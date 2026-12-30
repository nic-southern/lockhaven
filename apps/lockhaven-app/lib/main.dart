import "dart:async";
import "dart:io";
import "dart:ui";

import "package:flutter/services.dart";
import "package:lockhaven_app/app_state.dart";
import "package:lockhaven_app/core.dart";
import "package:lockhaven_app/phone.dart";
import "package:lockhaven_app/phone_updates.dart";
import "package:lockhaven_app/screens/home.dart";
import "package:lockhaven_app/screens/sign_in.dart";
import "package:lockhaven_app/theme.dart";
import "package:material_ui/material_ui.dart";
import "package:path_provider/path_provider.dart";

Future<void> main(List<String> arguments) async {
  WidgetsFlutterBinding.ensureInitialized();
  final directory = await getApplicationSupportDirectory();
  await directory.create(recursive: true);
  final state = AppState(
    Core(directory.path),
    Settings.open(directory.path),
    computer: Platform.isAndroid ? await Phone.name() : null,
  );
  PhoneUpdates? updates;
  if (Platform.isAndroid) {
    final cache = await getApplicationCacheDirectory();
    updates = PhoneUpdates(state, Directory("${cache.path}/updates"));
    await Phone.attach(state, updates);
  }
  // Links that arrive while the app is already open.
  const desktop = MethodChannel("lockhaven/links");
  desktop.setMethodCallHandler((call) async {
    if (call.arguments case final String link) state.openUri(link);
  });
  if (Platform.isLinux) {
    state.requests
      ..onNew = (request) {
        unawaited(
          desktop.invokeMethod<void>("notify", {
            "id": request.id,
            "title": request.title,
            "body": [request.detail, request.reason]
                .where((part) => part.isNotEmpty)
                .join("\n"),
          }),
        );
      }
      ..onGone = (id) {
        unawaited(desktop.invokeMethod<void>("withdraw", id));
      };
  }
  if (arguments.firstOrNull case final link?) state.openUri(link);
  runApp(LockhavenApp(state, updates));
  await state.start();
}

class LockhavenApp extends StatefulWidget {
  const LockhavenApp(this.state, this.updates, {super.key});

  final AppState state;
  final PhoneUpdates? updates;

  @override
  State<LockhavenApp> createState() => _LockhavenAppState();
}

class _LockhavenAppState extends State<LockhavenApp> {
  late final AppLifecycleListener _lifecycle;

  @override
  void initState() {
    super.initState();
    _lifecycle = AppLifecycleListener(
      onHide: () => widget.updates?.installQuietly(),
      onExitRequested: () async {
        // Nothing should stay open on the hub after the window is gone.
        await widget.state
            .endAll()
            .timeout(const Duration(seconds: 3), onTimeout: () {});
        return AppExitResponse.exit;
      },
    );
  }

  @override
  void dispose() {
    _lifecycle.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final state = widget.state;
    return MaterialApp(
      title: "Keyonloan",
      debugShowCheckedModeBanner: false,
      theme: appTheme(Brightness.light),
      darkTheme: appTheme(Brightness.dark),
      home: ListenableBuilder(
        listenable: state,
        builder: (context, _) {
          if (state.starting) return const Scaffold();
          // Open sessions stay on screen when the sign-in runs out.
          if (state.login == null && state.links.isEmpty) {
            return SignInScreen(state);
          }
          return HomeScreen(state);
        },
      ),
    );
  }
}
