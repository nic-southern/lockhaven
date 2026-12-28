import "dart:io";
import "dart:ui" as ui;

import "package:flutter/foundation.dart";
import "package:flutter/gestures.dart";
import "package:flutter/rendering.dart";
import "package:flutter/services.dart";
import "package:flutter_test/flutter_test.dart";
import "package:lockhaven_app/app_state.dart";
import "package:lockhaven_app/core.dart";
import "package:lockhaven_app/hub.dart";
import "package:lockhaven_app/screens/home.dart";
import "package:lockhaven_app/screens/sign_in.dart";
import "package:lockhaven_app/screens/terminal_keys.dart";
import "package:lockhaven_app/session.dart";
import "package:lockhaven_app/theme.dart";
import "package:material_ui/material_ui.dart";

class RecordingCore implements Core {
  final typed = <String>[];
  final pointer = <(int, int, int)>[];
  final keys = <(int, bool)>[];
  int _next = 0;

  @override
  int newId() => ++_next;

  @override
  void type(int id, String text) => typed.add(text);

  @override
  void movePointer(int id, int x, int y, int buttons) =>
      pointer.add((x, y, buttons));

  @override
  void pressKey(int id, int keysym, {required bool down}) =>
      keys.add((keysym, down));

  @override
  void resizeShell(int id, int columns, int rows) {}

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

Device cabinet(int number, {bool online = true}) => Device(
      id: "d$number",
      organizationId: "o1",
      name: "Warehouse Demo Cabinet $number",
      hostname: "cabinet-$number",
      site: number < 3 ? "North Hall" : "Warehouse",
      system: "Debian 13",
      assetTag: "",
      lastSeenAt:
          online ? null : DateTime.now().subtract(const Duration(hours: 3)),
      online: online,
      infrastructure: false,
      certificates: true,
    );

void main() {
  late RecordingCore core;
  late AppState state;
  late Directory folder;

  setUp(() {
    folder = Directory.systemTemp.createTempSync("lockhaven-phone");
    core = RecordingCore();
    state = AppState(core, Settings.open(folder.path));
    state.devices = [
      cabinet(1),
      cabinet(2, online: false),
      cabinet(3),
      cabinet(4),
    ];
  });

  tearDown(() => folder.deleteSync(recursive: true));

  T openLink<T extends Link>(T link) {
    link
      ..id = core.newId()
      ..access = Access(
        groupId: "g${link.id}",
        expiresAt: DateTime.now().add(const Duration(minutes: 42)),
        address: "10.0.0.9",
        port: 22,
      )
      ..set(Phase.open, "");
    state.links.add(link);
    link.addListener(() => state.show(state.shown));
    state.show(link.device.id);
    return link;
  }

  Future<void> show(
    WidgetTester tester,
    Widget Function() screen, {
    Size size = const Size(412, 892),
  }) async {
    debugDefaultTargetPlatformOverride = TargetPlatform.android;
    addTearDown(() => debugDefaultTargetPlatformOverride = null);
    tester.view
      ..physicalSize = size * 2
      ..devicePixelRatio = 2;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(
      RepaintBoundary(
        child: MaterialApp(
          debugShowCheckedModeBanner: false,
          theme: appTheme(Brightness.dark),
          home: ListenableBuilder(
            listenable: state,
            builder: (_, _) => screen(),
          ),
        ),
      ),
    );
    await tester.pump();
  }

  /// Saves what is on screen when PHONE_PICTURES names a folder.
  Future<void> picture(WidgetTester tester, String name) async {
    final to = Platform.environment["PHONE_PICTURES"];
    if (to == null) return;
    final boundary = tester.renderObject<RenderRepaintBoundary>(
        find.byType(RepaintBoundary).first);
    await tester.runAsync(() async {
      final image = await boundary.toImage(pixelRatio: 2);
      final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
      File("$to/$name.png").writeAsBytesSync(bytes!.buffer.asUint8List());
    });
  }

  /// Timers of the app would otherwise fail the test.
  Future<void> finish(WidgetTester tester) async {
    await tester.pumpWidget(const SizedBox());
    state.dispose();
    debugDefaultTargetPlatformOverride = null;
  }

  setUpAll(() async {
    if (Platform.environment["PHONE_PICTURES"] == null) return;
    Future<void> load(String family, String path) async {
      final bytes = File(path).readAsBytesSync();
      final loader = FontLoader(family)
        ..addFont(Future.value(ByteData.sublistView(bytes)));
      await loader.load();
    }

    final fonts = Platform.environment["PHONE_FONTS"]!;
    await load("Roboto", "$fonts/Roboto-Regular.ttf");
    await load("MaterialIcons", "$fonts/MaterialIcons-Regular.otf");
    await load("JetBrains Mono", "$fonts/JetBrainsMono-Regular.ttf");
  });

  testWidgets("the device list fits a phone and opens sessions in a menu",
      (tester) async {
    await show(tester, () => HomeScreen(state));
    expect(find.text("SSH"), findsNWidgets(4));
    expect(tester.testTextInput.isVisible, isFalse);
    await picture(tester, "devices");
    openLink(ShellLink(core, cabinet(1), "tech", "Test"));
    state.show(null);
    await tester.pump();
    await tester.tap(find.text("1 open"));
    await tester.pumpAndSettle();
    expect(find.text("Open now"), findsOneWidget);
    await picture(tester, "menu");
    await tester.tap(find.text("Warehouse Demo Cabinet 1").last);
    await tester.pumpAndSettle();
    expect(state.shown, "d1");
    // Back goes to the devices instead of leaving the app.
    await tester.binding.handlePopRoute();
    await tester.pumpAndSettle();
    expect(state.shown, isNull);
    await finish(tester);
  });

  testWidgets("asking for a session fits above the keyboard", (tester) async {
    await show(tester, () => HomeScreen(state));
    await tester.tap(find.text("SSH").first);
    await tester.pumpAndSettle();
    tester.view.viewInsets = const FakeViewPadding(bottom: 320 * 2);
    await tester.pumpAndSettle();
    await picture(tester, "open");
    await finish(tester);
  });

  testWidgets("the sign-in fits a phone on its side", (tester) async {
    state.settings
      ..hub = "https://console.example.org"
      ..hub = "https://console.example.com";
    await show(tester, () => SignInScreen(state));
    await picture(tester, "sign-in");
    expect(find.text("console.example.com"), findsAtLeast(2));
    await tester.tap(find.text("console.example.org"));
    await tester.pump();
    expect(find.text("console.example.org"), findsAtLeast(2));
    await show(tester, () => SignInScreen(state), size: const Size(892, 412));
    tester.view.viewInsets = const FakeViewPadding(bottom: 220 * 2);
    await tester.pumpAndSettle();
    expect(find.text("Sign in with your browser"), findsOneWidget);
    await finish(tester);
  });

  testWidgets("a terminal gets the keys a phone lacks", (tester) async {
    final link = openLink(ShellLink(core, cabinet(1), "tech", "Test"));
    await show(tester, () => HomeScreen(state));
    link.login = "Certificate";
    link.terminal.write("tech@cabinet-1:~\$ uptime\r\n 16:20:01 up 12 days\r\n"
        "tech@cabinet-1:~\$ ");
    link.changed();
    await tester.pump(const Duration(milliseconds: 100));
    await picture(tester, "terminal");
    await tester.tap(find.text("Tab"));
    await tester.tap(find.text("Ctrl"));
    await tester.pump();
    link.terminal.textInput("c");
    link.terminal.textInput("c");
    await tester.tap(find.text("Alt"));
    await tester.tap(find.bySemanticsLabel("Up"));
    expect(core.typed, ["\t", "\x03", "c", "\x1b\x1b[A"]);

    // A keyboard that is ahead of the app still types each letter once.
    core.typed.clear();
    link.focus.requestFocus();
    await tester.pump();
    for (final text in ["  l", "  ls", "  ls x", "  ls", " ", ""]) {
      tester.testTextInput.updateEditingValue(
        TextEditingValue(
          text: text,
          selection: TextSelection.collapsed(offset: text.length),
        ),
      );
    }
    await tester.testTextInput.receiveAction(TextInputAction.done);
    expect(
      core.typed.join(),
      "ls x${"\x7f" * 2}${"\x7f" * 3}\x7f\r",
    );
    expect(find.byType(TerminalKeys), findsOneWidget);
    await finish(tester);
  });

  testWidgets("fingers click, right-click, drag and type on a screen",
      (tester) async {
    final link = openLink(ScreenLink(core, cabinet(1), "tech", "Test"));
    openLink(ShellLink(core, cabinet(1), "tech", "Test"));
    await tester.runAsync(() async {
      final recorder = ui.PictureRecorder();
      Canvas(recorder)
        ..drawColor(const Color(0xFF336699), BlendMode.src)
        ..drawRect(
          const Rect.fromLTWH(100, 100, 300, 200),
          Paint()..color = const Color(0xFFEEEEEE),
        );
      link.picture.value = await recorder.endRecording().toImage(824, 400);
    });
    await show(tester, () => HomeScreen(state));
    await tester.tap(find.text("VNC"));
    await tester.pump();
    final screen = find.byType(RawImage);
    var corner = tester.getTopLeft(screen);
    // Nothing happens on the device until the person takes control.
    await tester.tapAt(corner + const Offset(50, 60));
    expect(core.pointer, isEmpty);
    await tester.tap(find.text("Take control"));
    await tester.pump();
    await picture(tester, "screen");
    // The buttons that just appeared can move the picture.
    corner = tester.getTopLeft(screen);

    // The picture is half its real size here.
    await tester.tapAt(corner + const Offset(50, 60));
    await tester.pump();
    expect(core.pointer, [(100, 120, 0), (100, 120, 1), (100, 120, 0)]);

    core.pointer.clear();
    await tester.longPressAt(corner + const Offset(50, 60));
    await tester.pump();
    expect(core.pointer.skip(1), [(100, 120, 0), (100, 120, 4), (100, 120, 0)]);

    core.pointer.clear();
    final finger = await tester.startGesture(corner + const Offset(50, 60));
    await tester.pump(kLongPressTimeout + kPressTimeout);
    await finger.moveBy(const Offset(40, 0));
    await finger.up();
    await tester.pump();
    expect(core.pointer.skip(1), [(100, 120, 1), (180, 120, 1), (180, 120, 0)]);

    // Zoomed in, a tap still lands on the same spot of the device.
    core.pointer.clear();
    final viewer = tester.widget<InteractiveViewer>(
      find.byType(InteractiveViewer),
    );
    final middle = tester.getCenter(screen);
    final view = tester.getTopLeft(find.byType(InteractiveViewer));
    final at = middle - view;
    viewer.transformationController!.value = Matrix4.identity()
      ..translateByDouble(at.dx, at.dy, 0, 1)
      ..scaleByDouble(3, 3, 1, 1)
      ..translateByDouble(-at.dx, -at.dy, 0, 1);
    await tester.pump();
    await tester.tapAt(middle + const Offset(30.2, 0.2));
    expect(core.pointer.last, (432, 200, 0));

    await tester.tap(find.byTooltip("Keyboard"));
    await tester.pump();
    // The keyboard is ahead of the app here, so the app may not clear the
    // field in between.
    for (final text in ["  a", "  ab", "  a", "  ", " "]) {
      tester.testTextInput.updateEditingValue(
        TextEditingValue(
          text: text,
          selection: TextSelection.collapsed(offset: text.length),
        ),
      );
    }
    await tester.testTextInput.receiveAction(TextInputAction.done);
    await tester.pump();
    expect(core.keys, [
      for (final key in [0x61, 0x62, 0xff08, 0xff08, 0xff08, 0xff0d]) ...[
        (key, true),
        (key, false),
      ],
    ]);
    expect(find.byTooltip("Hide keyboard"), findsOneWidget);
    await finish(tester);
  });

  testWidgets("a phone on its side keeps the small layout", (tester) async {
    openLink(ShellLink(core, cabinet(1), "tech", "Test"));
    await show(tester, () => HomeScreen(state), size: const Size(892, 412));
    expect(find.byTooltip("Devices"), findsOneWidget);
    await tester.tap(find.byTooltip("More"));
    await tester.pumpAndSettle();
    expect(find.text("End SSH session"), findsOneWidget);
    // Back closes the menu and stays in the session.
    await tester.binding.handlePopRoute();
    await tester.pumpAndSettle();
    expect(find.text("End SSH session"), findsNothing);
    expect(state.shown, "d1");
    await finish(tester);
  });

  test("Control turns letters into control codes", () {
    expect(controlled("c"), "\x03");
    expect(controlled("["), "\x1b");
    expect(controlled(" "), "\x00");
    expect(controlled("1"), "1");
  });
}
