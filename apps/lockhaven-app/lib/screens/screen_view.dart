import "dart:ui" as ui;

import "package:flutter/gestures.dart";
import "package:flutter/services.dart";
import "package:lockhaven_app/keys.dart";
import "package:lockhaven_app/session.dart";
import "package:lockhaven_app/theme.dart";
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
  final _zoom = TransformationController();
  final _typed = TextEditingController();
  final _typing = FocusNode();
  bool _fit = true;
  bool _dragging = false;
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
    _typed.value = _nothing;
  }

  @override
  void dispose() {
    link.onCopied = null;
    _focus.removeListener(_onFocus);
    _zoom.dispose();
    _typed.dispose();
    _typing.dispose();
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
    if (on && !touch) _focus.requestFocus();
    if (!on) _typing.unfocus();
  }

  KeyEventResult _onKey(FocusNode _, KeyEvent event) {
    if (!_active) return KeyEventResult.ignored;
    if (event is KeyUpEvent) {
      final keysym = _down.remove(event.physicalKey);
      if (keysym != null) link.core.pressKey(link.id, keysym, down: false);
      return KeyEventResult.handled;
    }
    final keysym =
        _down[event.physicalKey] ?? keysymOf(event.logicalKey, event.character);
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
    // On a phone that would put its keyboard away.
    if (!touch) _focus.requestFocus();
  }

  /// A phone's keyboard edits text instead of sending keys. The field always
  /// holds two spaces, so that deleting shows as well.
  static const _nothing = TextEditingValue(
    text: "  ",
    selection: TextSelection.collapsed(offset: 2),
  );

  void _onTyped(String text) {
    _typed.value = _nothing;
    if (!_active) return;
    if (text.length < _nothing.text.length) return _press([0xff08]);
    for (final rune in text.substring(_nothing.text.length).runes) {
      _press([keysymFor(rune)]);
    }
  }

  void _moveTo(Offset position, double scale, int buttons) {
    final image = link.picture.value;
    if (!_active || image == null) return;
    _x = (position.dx / scale).floor().clamp(0, image.width - 1);
    _y = (position.dy / scale).floor().clamp(0, image.height - 1);
    link.core.movePointer(link.id, _x, _y, buttons);
  }

  void _click(Offset position, double scale, int button) {
    _moveTo(position, scale, 0);
    _moveTo(position, scale, button);
    _moveTo(position, scale, 0);
  }

  void _turnWheel(int button) => link.core
    ..movePointer(link.id, _x, _y, button)
    ..movePointer(link.id, _x, _y, 0);

  Future<void> _typeClipboard() async {
    final data = await Clipboard.getData(Clipboard.kTextPlain);
    for (final rune in (data?.text ?? "").runes) {
      if (rune != 0x0d) _press([keysymFor(rune)]);
    }
  }

  void _onPointer(PointerEvent event, double scale) {
    // Fingers have gestures of their own.
    if (event.kind == PointerDeviceKind.touch) return;
    var buttons = 0;
    if (event.buttons & kPrimaryButton != 0) buttons |= 1;
    if (event.buttons & kMiddleMouseButton != 0) buttons |= 2;
    if (event.buttons & kSecondaryButton != 0) buttons |= 4;
    _moveTo(event.localPosition, scale, buttons);
  }

  void _onScroll(PointerSignalEvent event) {
    if (!_active || event is! PointerScrollEvent) return;
    // Handled here, so the view itself doesn't scroll as well.
    GestureBinding.instance.pointerSignalResolver.register(event, (_) {
      _turnWheel(event.scrollDelta.dy < 0 ? 8 : 16);
    });
  }

  /// A tap clicks. Holding a finger down gives a right click, or drags once
  /// the finger moves. Two fingers zoom, and one moves a zoomed picture.
  Widget _fingers(double scale, Widget child) => GestureDetector(
        supportedDevices: const {PointerDeviceKind.touch},
        onTapUp: (tap) => _click(tap.localPosition, scale, 1),
        onLongPressStart: (press) {
          if (!_active) return;
          _dragging = false;
          HapticFeedback.mediumImpact();
          _moveTo(press.localPosition, scale, 0);
        },
        onLongPressMoveUpdate: (press) {
          if (!_dragging) {
            if (press.localOffsetFromOrigin.distance < 6) return;
            _dragging = true;
            _moveTo(
              press.localPosition - press.localOffsetFromOrigin,
              scale,
              1,
            );
          }
          _moveTo(press.localPosition, scale, 1);
        },
        onLongPressEnd: (press) {
          if (_dragging) {
            _moveTo(press.localPosition, scale, 0);
          } else {
            _click(press.localPosition, scale, 4);
          }
          _dragging = false;
        },
        child: child,
      );

  Widget _picture(ui.Image image, double scale) => Listener(
        onPointerDown: (event) {
          if (event.kind != PointerDeviceKind.touch) _focus.requestFocus();
          _onPointer(event, scale);
        },
        onPointerMove: (event) => _onPointer(event, scale),
        onPointerUp: (event) => _onPointer(event, scale),
        onPointerHover: (event) => _onPointer(event, scale),
        onPointerSignal: _onScroll,
        child: _fingers(
          scale,
          SizedBox(
            width: image.width * scale,
            height: image.height * scale,
            child: RawImage(
              image: image,
              fit: BoxFit.fill,
              filterQuality:
                  scale < 1 ? FilterQuality.medium : FilterQuality.low,
            ),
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
                      if (!_fit && !touch) {
                        return SingleChildScrollView(
                          child: SingleChildScrollView(
                            scrollDirection: Axis.horizontal,
                            child: _picture(image, 1 / ratio),
                          ),
                        );
                      }
                      final wide = space.maxWidth / image.width;
                      final high = space.maxHeight / image.height;
                      final whole = Center(
                        child: _picture(image, wide < high ? wide : high),
                      );
                      return touch
                          ? InteractiveViewer(
                              transformationController: _zoom,
                              minScale: 1,
                              maxScale: 10,
                              child: whole,
                            )
                          : whole;
                    },
                  ),
                ),
              ),
            ),
            if (link.phase == Phase.open) _controls(),
          ],
        ),
      );

  /// Opens the phone's keyboard. The field it types into isn't visible.
  Widget _keyboard() => Stack(
        children: [
          Positioned(
            left: 0,
            bottom: 0,
            width: 1,
            height: 1,
            child: Opacity(
              opacity: 0,
              child: TextField(
                controller: _typed,
                focusNode: _typing,
                autocorrect: false,
                enableSuggestions: false,
                enableInteractiveSelection: false,
                keyboardType: TextInputType.visiblePassword,
                textInputAction: TextInputAction.done,
                onChanged: _onTyped,
                onEditingComplete: () => _press([0xff0d]),
              ),
            ),
          ),
          ListenableBuilder(
            listenable: _typing,
            builder: (_, _) => IconButton.outlined(
              onPressed: () =>
                  _typing.hasFocus ? _typing.unfocus() : _typing.requestFocus(),
              tooltip: _typing.hasFocus ? "Hide keyboard" : "Keyboard",
              icon: Icon(
                _typing.hasFocus ? Icons.keyboard_hide : Icons.keyboard,
              ),
            ),
          ),
        ],
      );

  Widget _controls() => Padding(
        padding: EdgeInsets.all(touch ? 4 : 10),
        child: Wrap(
          spacing: 8,
          runSpacing: 8,
          alignment: WrapAlignment.center,
          children: [
            FilledButton(
              onPressed: () => _setControl(!link.control),
              child: Text(link.control ? "Stop control" : "Take control"),
            ),
            if (!touch)
              OutlinedButton(
                onPressed: () => setState(() => _fit = !_fit),
                child: Text(_fit ? "Actual size" : "Fit"),
              ),
            if (touch && link.control) _keyboard(),
            if (touch && link.control)
              for (final (label, icon, button) in const [
                ("Scroll up", Icons.keyboard_arrow_up, 8),
                ("Scroll down", Icons.keyboard_arrow_down, 16),
              ])
                IconButton.outlined(
                  onPressed: () => _turnWheel(button),
                  tooltip: label,
                  icon: Icon(icon),
                ),
            if (link.control)
              Builder(
                builder: (button) => OutlinedButton(
                  onPressed: () => openMenu(button, [
                    for (final (label, keysyms) in [
                      if (touch) ...const [
                        ("Escape", [0xff1b]),
                        ("Tab", [0xff09]),
                        ("Page up", [0xff55]),
                        ("Page down", [0xff56]),
                      ],
                      ...const [
                        ("Ctrl Alt Delete", [0xffe3, 0xffe9, 0xffff]),
                        ("Alt Tab", [0xffe9, 0xff09]),
                        ("Alt F4", [0xffe9, 0xffc1]),
                        ("Super", [0xffeb]),
                      ],
                    ])
                      choice(label, () => _press(keysyms)),
                    choice("Type my clipboard", _typeClipboard),
                  ]),
                  child: const Text("Keys"),
                ),
              ),
          ],
        ),
      );
}
