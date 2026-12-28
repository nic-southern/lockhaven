import "package:flutter/services.dart";

/// X keysyms for the keys that don't type a character.
final Map<LogicalKeyboardKey, int> _special = {
  LogicalKeyboardKey.backspace: 0xff08,
  LogicalKeyboardKey.tab: 0xff09,
  LogicalKeyboardKey.enter: 0xff0d,
  LogicalKeyboardKey.pause: 0xff13,
  LogicalKeyboardKey.scrollLock: 0xff14,
  LogicalKeyboardKey.escape: 0xff1b,
  LogicalKeyboardKey.home: 0xff50,
  LogicalKeyboardKey.arrowLeft: 0xff51,
  LogicalKeyboardKey.arrowUp: 0xff52,
  LogicalKeyboardKey.arrowRight: 0xff53,
  LogicalKeyboardKey.arrowDown: 0xff54,
  LogicalKeyboardKey.pageUp: 0xff55,
  LogicalKeyboardKey.pageDown: 0xff56,
  LogicalKeyboardKey.end: 0xff57,
  LogicalKeyboardKey.printScreen: 0xff61,
  LogicalKeyboardKey.insert: 0xff63,
  LogicalKeyboardKey.contextMenu: 0xff67,
  LogicalKeyboardKey.numpadEnter: 0xff8d,
  LogicalKeyboardKey.f1: 0xffbe,
  LogicalKeyboardKey.f2: 0xffbf,
  LogicalKeyboardKey.f3: 0xffc0,
  LogicalKeyboardKey.f4: 0xffc1,
  LogicalKeyboardKey.f5: 0xffc2,
  LogicalKeyboardKey.f6: 0xffc3,
  LogicalKeyboardKey.f7: 0xffc4,
  LogicalKeyboardKey.f8: 0xffc5,
  LogicalKeyboardKey.f9: 0xffc6,
  LogicalKeyboardKey.f10: 0xffc7,
  LogicalKeyboardKey.f11: 0xffc8,
  LogicalKeyboardKey.f12: 0xffc9,
  LogicalKeyboardKey.shiftLeft: 0xffe1,
  LogicalKeyboardKey.shiftRight: 0xffe2,
  LogicalKeyboardKey.controlLeft: 0xffe3,
  LogicalKeyboardKey.controlRight: 0xffe4,
  LogicalKeyboardKey.metaLeft: 0xffeb,
  LogicalKeyboardKey.metaRight: 0xffec,
  LogicalKeyboardKey.altLeft: 0xffe9,
  LogicalKeyboardKey.altRight: 0xffea,
  LogicalKeyboardKey.delete: 0xffff,
};

/// The keysym for a character, as X defines it.
int keysymFor(int character) {
  if (character == 0x0a || character == 0x0d) return 0xff0d;
  if (character == 0x09) return 0xff09;
  return character < 0x100 ? character : 0x01000000 + character;
}

/// The keysym to send for a key press, or null when there is none.
int? keysymOf(LogicalKeyboardKey key, String? character) {
  final special = _special[key];
  if (special != null) return special;
  // With Control held the character is a control code, so use the key itself.
  if (character != null && character.isNotEmpty) {
    final code = character.runes.first;
    if (code >= 0x20 && code != 0x7f) return keysymFor(code);
  }
  final id = key.keyId;
  return id >= 0x20 && id < 0x10000 ? keysymFor(id) : null;
}
