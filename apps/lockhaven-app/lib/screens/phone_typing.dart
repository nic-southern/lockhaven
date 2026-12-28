import "dart:math";

import "package:material_ui/material_ui.dart";

/// Takes what is typed on a phone's keyboard, which edits text instead of
/// sending keys. The field it types into isn't visible.
class PhoneTyping extends StatefulWidget {
  const PhoneTyping({
    required this.focus,
    required this.onText,
    required this.onBackspace,
    required this.onEnter,
    super.key,
  });

  final FocusNode focus;
  final ValueChanged<String> onText;
  final VoidCallback onBackspace;
  final VoidCallback onEnter;

  @override
  State<PhoneTyping> createState() => _PhoneTypingState();
}

class _PhoneTypingState extends State<PhoneTyping> {
  /// The field starts with two spaces, so that deleting shows as well.
  static const _empty = TextEditingValue(
    text: "  ",
    selection: TextSelection.collapsed(offset: 2),
  );

  final _field = TextEditingController.fromValue(_empty);

  /// What the field held at the last change.
  String _before = _empty.text;

  @override
  void dispose() {
    _field.dispose();
    super.dispose();
  }

  void _clear() {
    _field.value = _empty;
    _before = _empty.text;
  }

  /// Passes on what changed. Clearing the field after each letter would send
  /// some twice, because a fast keyboard is ahead of the clearing.
  void _onChanged(String text) {
    final old = _before.runes.toList();
    final now = text.runes.toList();
    var same = 0;
    while (same < old.length && same < now.length && old[same] == now[same]) {
      same++;
    }
    _before = text;
    final start = _empty.text.length;
    // However much of the two spaces is gone, it was one press.
    final gone = old.length - max(same, start) + (same < start ? 1 : 0);
    for (var i = 0; i < gone; i++) {
      widget.onBackspace();
    }
    if (same < now.length) {
      widget.onText(String.fromCharCodes(now.skip(same)));
    }
    if (same < start || now.length > 1000) _clear();
  }

  @override
  Widget build(BuildContext context) => SizedBox.square(
        dimension: 1,
        child: Opacity(
          opacity: 0,
          child: TextField(
            controller: _field,
            focusNode: widget.focus,
            autocorrect: false,
            enableSuggestions: false,
            enableInteractiveSelection: false,
            keyboardType: TextInputType.visiblePassword,
            textInputAction: TextInputAction.done,
            onChanged: _onChanged,
            onEditingComplete: () {
              widget.onEnter();
              _clear();
            },
          ),
        ),
      );
}
