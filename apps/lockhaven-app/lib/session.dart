import "dart:async";
import "dart:convert";
import "dart:typed_data";
import "dart:ui" as ui;

import "package:flutter/widgets.dart";
import "package:lockhaven_app/core.dart";
import "package:lockhaven_app/hub.dart";
import "package:xterm2/xterm.dart";

enum Service {
  ssh("SSH"),
  vnc("VNC");

  const Service(this.label);

  final String label;
}

enum Phase { opening, open, needsPassword, changedIdentity, failed, ended }

/// One SSH or VNC connection to a device, inside a timed session.
abstract class Link extends ChangeNotifier implements CoreListener {
  Link(this.core, this.device, this.service, this.user, this.reason);

  final Core core;
  final Device device;
  final Service service;

  /// The account on the device. Changes when the device only has another one
  /// that certificates work for.
  String user;
  final String reason;

  /// Where typing goes, so a new connection can take the keyboard from the
  /// one next to it.
  final focus = FocusNode();

  int id = 0;
  Access? access;

  /// Whether the session was given back to the hub. A connection can drop
  /// while its session is still open.
  bool released = false;

  /// Whether the session was started somewhere else, such as in the Console.
  /// Closing the app then leaves it open.
  bool joined = false;
  Phase phase = Phase.opening;

  /// What is happening while opening, or why it stopped.
  String message = "Starting the session";
  String password = "";

  /// Whether the Console was already asked for this device's password.
  bool askedForPassword = false;

  /// Set when the connection closed, possibly before it counted as open.
  String? _closed;

  Duration left(DateTime now) {
    final end = access?.expiresAt;
    if (end == null || end.isBefore(now)) return Duration.zero;
    return end.difference(now);
  }

  /// Whether it can connect again without a new session.
  bool canReconnect(DateTime now) =>
      !released && access != null && left(now) > Duration.zero;

  bool get live => phase != Phase.failed && phase != Phase.ended;

  void set(Phase phase, String message) {
    this.phase = phase;
    this.message = message;
    notifyListeners();
  }

  /// Gets a new number in the core, so late events of an earlier try are
  /// ignored.
  void renew() {
    id = core.newId();
    _closed = null;
    core.listen(id, this);
  }

  Map<String, Object?> get _target => {
        "session": id,
        "deviceId": device.id,
        "address": access!.address,
        "port": access!.port,
        "user": user,
        "password": password,
      };

  Future<void> connect({
    List<String> certificates = const [],
    List<String> users = const [],
  });

  /// Ends the connection on this side, without waiting for the hub.
  void stop(String why) {
    if (!live) return;
    core.close(id);
    set(Phase.ended, why);
  }

  void changed() => notifyListeners();

  @override
  void dispose() {
    focus.dispose();
    super.dispose();
  }

  @override
  void onOutput(Uint8List data) {}

  @override
  void onFrame() {}

  @override
  void onText(String text) {}

  @override
  void onEnded(String message) {
    _closed = message.isEmpty ? "The device closed the connection." : message;
    if (phase == Phase.open) set(Phase.ended, _closed!);
  }

  /// Marks the connection as open and gives it the keyboard.
  void opened() {
    final closed = _closed;
    if (closed != null) return set(Phase.ended, closed);
    set(Phase.open, "");
    focus.requestFocus();
  }
}

class ShellLink extends Link {
  ShellLink(Core core, Device device, String user, String reason)
      : super(core, device, Service.ssh, user, reason) {
    terminal
      ..onOutput = ((text) => core.type(id, _held(text)))
      ..onResize = (columns, rows, _, _) {
        core.resizeShell(id, columns, rows);
      };
    _decoder = const Utf8Decoder(allowMalformed: true)
        .startChunkedConversion(_TerminalSink(terminal));
  }

  /// The text picked in the terminal.
  final selection = TerminalController();

  /// Set by the buttons a phone shows for these keys, for the next key only.
  final ctrl = ValueNotifier(false);
  final alt = ValueNotifier(false);

  String _held(String text) {
    if (!ctrl.value && !alt.value) return text;
    final withCtrl = ctrl.value ? controlled(text) : text;
    final all = alt.value ? "\x1b$withCtrl" : withCtrl;
    ctrl.value = alt.value = false;
    return all;
  }

  @override
  void dispose() {
    selection.dispose();
    ctrl.dispose();
    alt.dispose();
    super.dispose();
  }

  final terminal = Terminal(maxLines: 10000);
  late final ByteConversionSink _decoder;

  /// How the device let the person in, such as "Certificate".
  String login = "";

  /// Whether a certificate was expected but something else was used.
  bool missedCertificate = false;

  @override
  Future<void> connect({
    List<String> certificates = const [],
    List<String> users = const [],
  }) async {
    final used = await core.ask("shell.open", {
      ..._target,
      "certificates": certificates,
      "columns": terminal.viewWidth,
      "rows": terminal.viewHeight,
    });
    if (used case {"method": final String method}) {
      login = switch (method) {
        "certificate" => "Certificate",
        "key" => "Key ${used["key"]}",
        "password" => "Password",
        _ => "",
      };
      missedCertificate = device.certificates && method != "certificate";
    }
    core.resizeShell(id, terminal.viewWidth, terminal.viewHeight);
  }

  @override
  void onOutput(Uint8List data) =>
      _decoder.addSlice(data, 0, data.length, false);
}

/// What a terminal gets for Control and a character.
String controlled(String text) {
  if (text.length != 1) return text;
  final code = text.toUpperCase().codeUnitAt(0);
  if (code == 0x20) return "\x00";
  return code >= 0x40 && code < 0x60 ? String.fromCharCode(code - 0x40) : text;
}

class _TerminalSink implements Sink<String> {
  _TerminalSink(this.terminal);

  final Terminal terminal;

  @override
  void add(String data) => terminal.write(data);

  @override
  void close() {}
}

class ScreenLink extends Link {
  ScreenLink(Core core, Device device, String user, String reason)
      : super(core, device, Service.vnc, user, reason);

  /// The latest picture.
  final picture = ValueNotifier<ui.Image?>(null);

  /// Whether typing and clicking go to the device.
  bool control = false;
  void Function(String text)? onCopied;

  ScreenBuffer? _buffer;
  bool _drawing = false;
  bool _stale = false;
  bool _disposed = false;

  @override
  Future<void> connect({
    List<String> certificates = const [],
    List<String> users = const [],
  }) async {
    await core.ask("screen.open", {
      ..._target,
      if (access!.throughSsh) ...{
        "throughSsh": true,
        "certificates": certificates,
        "users": users,
      },
    });
  }

  @override
  void renew() {
    super.renew();
    if (!_drawing) _release();
  }

  void takeControl(bool on) {
    control = on;
    notifyListeners();
  }

  @override
  void onText(String text) {
    if (control) onCopied?.call(text);
  }

  @override
  void onFrame() {
    // One picture at a time: a slow computer skips pictures, not falls behind.
    _stale = true;
    if (!_drawing) unawaited(_draw());
  }

  Future<void> _draw() async {
    _drawing = true;
    try {
      while (_stale && !_disposed) {
        _stale = false;
        final buffer = _buffer ??= core.screenBuffer(id);
        final frame = buffer.read();
        if (frame == null) return;
        final done = Completer<ui.Image>();
        ui.decodeImageFromPixels(
          frame.pixels,
          frame.width,
          frame.height,
          ui.PixelFormat.rgba8888,
          done.complete,
        );
        final next = await done.future;
        if (_disposed) {
          next.dispose();
          return;
        }
        final old = picture.value;
        picture.value = next;
        old?.dispose();
      }
    } finally {
      _drawing = false;
      if (_disposed) _release();
    }
  }

  void _release() {
    _buffer?.dispose();
    _buffer = null;
  }

  @override
  void dispose() {
    _disposed = true;
    if (!_drawing) _release();
    picture.value?.dispose();
    picture.dispose();
    super.dispose();
  }
}
