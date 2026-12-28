import "package:flutter/services.dart";
import "package:flutter_test/flutter_test.dart";
import "package:lockhaven_app/hub.dart";
import "package:lockhaven_app/keys.dart";

void main() {
  test("keys become the numbers VNC expects", () {
    expect(keysymOf(LogicalKeyboardKey.enter, "\r"), 0xff0d);
    expect(keysymOf(LogicalKeyboardKey.f12, null), 0xffc9);
    expect(keysymOf(LogicalKeyboardKey.keyA, "A"), 0x41);
    expect(keysymOf(LogicalKeyboardKey.keyE, "é"), 0xe9);
    expect(keysymOf(LogicalKeyboardKey.keyE, "€"), 0x010020ac);
    // Control and C: the character is a control code.
    expect(keysymOf(LogicalKeyboardKey.keyC, "\x03"), 0x63);
    expect(keysymOf(LogicalKeyboardKey.audioVolumeUp, null), isNull);
  });

  test("only encrypted or local Console addresses are accepted", () {
    expect(hubAddress(" console.example.com/ "), "https://console.example.com");
    expect(hubAddress("https://hub.example/x/y"), "https://hub.example");
    expect(hubAddress("http://127.0.0.1:3000"), "http://127.0.0.1:3000");
    expect(hubAddress("http://console.example.com"), isNull);
    expect(hubAddress("ftp://console.example.com"), isNull);
    expect(hubAddress(""), isNull);
  });
}
