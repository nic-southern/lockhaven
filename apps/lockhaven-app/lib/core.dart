import "dart:async";
import "dart:convert";
import "dart:ffi";
import "dart:io";
import "dart:typed_data";

import "package:ffi/ffi.dart";
import "package:lockhaven_app/phone.dart";

typedef _EventNative = Void Function(Int32, Int64, Pointer<Void>, Int64);

class CoreException implements Exception {
  CoreException(this.message, this.code);

  final String message;

  /// Why it failed, such as `login` or `no_answer`; empty when unknown.
  final String code;

  @override
  String toString() => message;
}

/// What a terminal or screen gets back from the core.
abstract interface class CoreListener {
  void onOutput(Uint8List data);
  void onFrame();
  void onText(String text);
  void onEnded(String message);
}

/// The Go side of the app: secrets, the tunnel, SSH and VNC.
class Core {
  Core(String dataDir) : _lib = DynamicLibrary.open(_path()) {
    _event = NativeCallable<_EventNative>.listener(_onEvent);
    final dir = dataDir.toNativeUtf8();
    _lib.lookupFunction<
        Void Function(Pointer<NativeFunction<_EventNative>>, Pointer<Utf8>),
        void Function(Pointer<NativeFunction<_EventNative>>,
            Pointer<Utf8>)>("lh_start")(_event.nativeFunction, dir);
    calloc.free(dir);
  }

  final DynamicLibrary _lib;
  late final NativeCallable<_EventNative> _event;
  final _replies = <int, Completer<Object?>>{};
  final _listeners = <int, CoreListener>{};
  int _next = 0;

  late final _free = _lib.lookupFunction<Void Function(Pointer<Void>),
      void Function(Pointer<Void>)>("lh_free");
  late final _request = _lib.lookupFunction<
      Void Function(Int64, Pointer<Uint8>, Int64),
      void Function(int, Pointer<Uint8>, int)>("lh_request");
  late final _shellWrite = _lib.lookupFunction<
      Int32 Function(Int64, Pointer<Uint8>, Int64),
      int Function(int, Pointer<Uint8>, int)>("lh_shell_write");
  late final _shellRead =
      _lib.lookupFunction<Void Function(Int64, Int64), void Function(int, int)>(
          "lh_shell_read");
  late final _shellResize = _lib.lookupFunction<
      Void Function(Int64, Int32, Int32),
      void Function(int, int, int)>("lh_shell_resize");
  late final _screenCopy = _lib.lookupFunction<
      Int32 Function(
          Int64, Pointer<Uint8>, Int64, Pointer<Int32>, Pointer<Int32>),
      int Function(int, Pointer<Uint8>, int, Pointer<Int32>,
          Pointer<Int32>)>("lh_screen_copy");
  late final _screenPointer = _lib.lookupFunction<
      Void Function(Int64, Int32, Int32, Int32),
      void Function(int, int, int, int)>("lh_screen_pointer");
  late final _screenKey = _lib.lookupFunction<
      Void Function(Int64, Uint32, Int32),
      void Function(int, int, int)>("lh_screen_key");
  late final _close =
      _lib.lookupFunction<Void Function(Int64), void Function(int)>("lh_close");

  static String _path() {
    if (Platform.isAndroid) return "liblockhaven_core.so";
    const override = String.fromEnvironment("CORE_LIBRARY");
    if (override.isNotEmpty) return override;
    final app = File(Platform.resolvedExecutable).parent.path;
    if (Platform.isWindows) return "$app/lockhaven_core.dll";
    if (Platform.isMacOS) return "$app/../Frameworks/liblockhaven_core.dylib";
    return "$app/lib/liblockhaven_core.so";
  }

  /// A number for a new terminal or screen.
  int newId() => ++_next;

  void listen(int id, CoreListener listener) => _listeners[id] = listener;

  void _onEvent(int kind, int id, Pointer<Void> data, int size) {
    final bytes = size == 0
        ? Uint8List(0)
        : Uint8List.fromList(data.cast<Uint8>().asTypedList(size));
    if (data != nullptr) _free(data);
    final listener = _listeners[id];
    switch (kind) {
      case 1:
        final reply = jsonDecode(utf8.decode(bytes)) as Map<String, dynamic>;
        final waiting = _replies.remove(id);
        if (reply["error"] case final String error) {
          waiting?.completeError(
            CoreException(error, reply["code"] as String? ?? ""),
          );
        } else {
          waiting?.complete(reply["value"]);
        }
      case 2:
        listener?.onOutput(bytes);
        _shellRead(id, size);
      case 3:
        listener?.onFrame();
      case 4:
        listener?.onText(utf8.decode(bytes, allowMalformed: true));
      case 5:
        listener?.onEnded(utf8.decode(bytes, allowMalformed: true));
        _listeners.remove(id);
    }
  }

  Future<Object?> ask(String what, [Map<String, Object?> fields = const {}]) {
    if (Platform.isAndroid && what.startsWith("secret.")) {
      return Phone.secret(what, fields);
    }
    final id = newId();
    final done = Completer<Object?>();
    _replies[id] = done;
    _send(
      utf8.encode(jsonEncode({"do": what, ...fields})),
      (data, size) => _request(id, data, size),
    );
    return done.future;
  }

  T _send<T>(Uint8List bytes, T Function(Pointer<Uint8>, int) use) {
    final data = malloc<Uint8>(bytes.isEmpty ? 1 : bytes.length);
    data.asTypedList(bytes.length).setAll(0, bytes);
    try {
      return use(data, bytes.length);
    } finally {
      malloc.free(data);
    }
  }

  void type(int id, String text) => _send(
        utf8.encode(text),
        (data, size) => _shellWrite(id, data, size),
      );

  void resizeShell(int id, int columns, int rows) =>
      _shellResize(id, columns, rows);

  void movePointer(int id, int x, int y, int buttons) =>
      _screenPointer(id, x, y, buttons);

  void pressKey(int id, int keysym, {required bool down}) =>
      _screenKey(id, keysym, down ? 1 : 0);

  void close(int id) => _close(id);

  ScreenBuffer screenBuffer(int id) => ScreenBuffer._(this, id);
}

/// Memory the core copies a device's picture into.
class ScreenBuffer {
  ScreenBuffer._(this._core, this._id);

  final Core _core;
  final int _id;
  final _size = calloc<Int32>(2);
  Pointer<Uint8> _pixels = nullptr;
  int _length = 0;

  /// The current picture as RGBA, or null when the screen is closed. The bytes
  /// are only valid until the next call.
  ({Uint8List pixels, int width, int height})? read() {
    for (var attempt = 0; attempt < 3; attempt++) {
      final copied = _core._screenCopy(_id, _pixels, _length, _size, _size + 1);
      final width = _size[0], height = _size[1];
      if (copied == 1) {
        return (
          pixels: _pixels.asTypedList(width * height * 4),
          width: width,
          height: height,
        );
      }
      if (width == 0 || height == 0) return null;
      if (_pixels != nullptr) malloc.free(_pixels);
      _length = width * height * 4;
      _pixels = malloc<Uint8>(_length);
    }
    return null;
  }

  void dispose() {
    if (_pixels != nullptr) malloc.free(_pixels);
    calloc.free(_size);
  }
}
