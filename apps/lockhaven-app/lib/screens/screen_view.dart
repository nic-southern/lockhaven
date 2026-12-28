import "dart:ui" as ui;

import "package:flutter/gestures.dart";
import "package:flutter/services.dart";
import "package:lockhaven_app/keys.dart";
import "package:lockhaven_app/session.dart";
import "package:material_ui/material_ui.dart";

/// A device's screen. It only shows until the person takes control.
class ScreenView extends StatefulWidget {
  const ScreenView(this.link, {super.key});

  final ScreenLink link;

  @override
  State<ScreenView> createState() => _ScreenViewState();
}

class _ScreenViewState extends State<ScreenView> {
  final _down = <PhysicalKeyboardKey, int>{};
  bool _fit = true;
  int _x = 0;
  int _y = 0;

  ScreenLink get link => widget.link;
  FocusNode get _focus => link.focus;
  bool get _active => link.control && link.phase == Phase.open;

  @override
  void initState() {
    super.initState();
    link.onCopied = (text) => Clipboard.setData(ClipboardData(text: text));
    _focus.addListener(_onFocus);
  }

  @override
  void dispose() {
    link.onCopied = null;
    _focus.removeListener(_onFocus);
    super.dispose();
  }

  void _onFocus() {
    if (!_focus.hasFocus) _releaseKeys();
  }

  /// Without this a key held while switching away stays down on the device.
  void _releaseKeys() {
    for (final keysym in _down.values) {
      link.core.pressKey(link.id, keysym, down: false);
    }
    _down.clear();
  }

  void _setControl(bool on) {
    if (!on) _releaseKeys();
    link.takeControl(on);
    if (on) _focus.requestFocus();
  }

  KeyEventResult _onKey(FocusNode _, KeyEvent event) {
    if (!_active) return KeyEventResult.ignored;
    if (event is KeyUpEvent) {
      final keysym = _down.remove(event.physicalKey);
      if (keysym != null) link.core.pressKey(link.id, keysym, down: false);
      return KeyEventResult.handled;
    }
    final keysym = _down[event.physicalKey] ??
        keysymOf(event.logicalKey, event.character);
    if (keysym != null) {
      _down[event.physicalKey] = keysym;
      link.core.pressKey(link.id, keysym, down: true);
    }
    return KeyEventResult.handled;
  }

  void _press(List<int> keysyms) {
    for (final keysym in keysyms) {
      link.core.pressKey(link.id, keysym, down: true);
    }
    for (final keysym in keysyms.reversed) {
      link.core.pressKey(link.id, keysym, down: false);
    }
    _focus.requestFocus();
  }

  Future<void> _typeClipboard() async {
    final data = await Clipboard.getData(Clipboard.kTextPlain);
    for (final rune in (data?.text ?? "").runes) {
      if (rune != 0x0d) _press([keysymFor(rune)]);
    }
  }

  void _onPointer(PointerEvent event, double scale) {
    if (!_active) return;
    final image = link.picture.value;
    if (image == null) return;
    _x = (event.localPosition.dx / scale).floor().clamp(0, image.width - 1);
    _y = (event.localPosition.dy / scale).floor().clamp(0, image.height - 1);
    var buttons = 0;
    if (event.buttons & kPrimaryButton != 0) buttons |= 1;
    if (event.buttons & kMiddleMouseButton != 0) buttons |= 2;
    if (event.buttons & kSecondaryButton != 0) buttons |= 4;
    link.core.movePointer(link.id, _x, _y, buttons);
  }

  void _onScroll(PointerSignalEvent event) {
    if (!_active || event is! PointerScrollEvent) return;
    // Handled here, so the view itself doesn't scroll as well.
    GestureBinding.instance.pointerSignalResolver.register(event, (_) {
      final button = event.scrollDelta.dy < 0 ? 8 : 16;
      link.core
        ..movePointer(link.id, _x, _y, button)
        ..movePointer(link.id, _x, _y, 0);
    });
  }

  Widget _picture(ui.Image image, double scale) => Listener(
        onPointerDown: (event) {
          _focus.requestFocus();
          _onPointer(event, scale);
        },
        onPointerMove: (event) => _onPointer(event, scale),
        onPointerUp: (event) => _onPointer(event, scale),
        onPointerHover: (event) => _onPointer(event, scale),
        onPointerSignal: _onScroll,
        child: SizedBox(
          width: image.width * scale,
          height: image.height * scale,
          child: RawImage(
            image: image,
            fit: BoxFit.fill,
            filterQuality: scale < 1 ? FilterQuality.medium : FilterQuality.low,
          ),
        ),
      );

  @override
  Widget build(BuildContext context) => ColoredBox(
        color: const Color(0xFF24313B),
        child: Column(
          children: [
            Expanded(
              child: Focus(
                focusNode: _focus,
                onKeyEvent: _onKey,
                child: LayoutBuilder(
                  builder: (context, space) => ValueListenableBuilder(
                    valueListenable: link.picture,
                    builder: (context, image, _) {
                      if (image == null) return const SizedBox.expand();
                      final ratio = MediaQuery.devicePixelRatioOf(context);
                      if (!_fit) {
                        return SingleChildScrollView(
                          child: SingleChildScrollView(
                            scrollDirection: Axis.horizontal,
                            child: _picture(image, 1 / ratio),
                          ),
                        );
                      }
                      final wide = space.maxWidth / image.width;
                      final high = space.maxHeight / image.height;
                      return Center(
                        child: _picture(image, wide < high ? wide : high),
                      );
                    },
                  ),
                ),
              ),
            ),
            if (link.phase == Phase.open) _controls(),
          ],
        ),
      );

  Widget _controls() => Padding(
        padding: const EdgeInsets.all(10),
        child: Wrap(
          spacing: 8,
          runSpacing: 8,
          alignment: WrapAlignment.center,
          children: [
            FilledButton(
              onPressed: () => _setControl(!link.control),
              child: Text(link.control ? "Stop control" : "Take control"),
            ),
            OutlinedButton(
              onPressed: () => setState(() => _fit = !_fit),
              child: Text(_fit ? "Actual size" : "Fit"),
            ),
            if (link.control)
              MenuAnchor(
                menuChildren: [
                  MenuItemButton(
                    onPressed: () => _press([0xffe3, 0xffe9, 0xffff]),
                    child: const Text("Ctrl Alt Delete"),
                  ),
                  MenuItemButton(
                    onPressed: () => _press([0xffe9, 0xff09]),
                    child: const Text("Alt Tab"),
                  ),
                  MenuItemButton(
                    onPressed: () => _press([0xffe9, 0xffc1]),
                    child: const Text("Alt F4"),
                  ),
                  MenuItemButton(
                    onPressed: () => _press([0xffeb]),
                    child: const Text("Super"),
                  ),
                  MenuItemButton(
                    onPressed: _typeClipboard,
                    child: const Text("Type my clipboard"),
                  ),
                ],
                builder: (context, menu, _) => OutlinedButton(
                  onPressed: () => menu.isOpen ? menu.close() : menu.open(),
                  child: const Text("Keys"),
                ),
              ),
          ],
        ),
      );
}
