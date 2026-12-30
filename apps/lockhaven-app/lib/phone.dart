import "dart:async";

import "package:flutter/services.dart";
import "package:lockhaven_app/app_state.dart";
import "package:lockhaven_app/core.dart";
import "package:lockhaven_app/phone_updates.dart";
import "package:lockhaven_app/requests.dart";
import "package:lockhaven_app/session.dart";

/// What only Android offers: its keystore, links, and staying connected while
/// another app is on screen.
abstract final class Phone {
  static const _channel = MethodChannel("lockhaven/phone");
  static String? _kept;
  static bool _awake = false;

  static Future<String> name() async =>
      await _channel.invokeMethod<String>("name") ?? "a phone";

  static Future<Object?> secret(
      String what, Map<String, Object?> fields) async {
    try {
      return await _channel.invokeMethod<Object?>(what, fields);
    } on PlatformException catch (error) {
      throw CoreException(error.message ?? "The keystore failed", "keyring");
    }
  }

  static Future<void> attach(AppState state, PhoneUpdates updates) async {
    _channel.setMethodCallHandler((call) async {
      switch (call.method) {
        case "link":
          state.openUri(call.arguments as String);
        case "close":
          // Swiped away. Nothing should stay open on the hub.
          await state.endAll();
        case "update.refused":
          updates.refused(call.arguments as String);
        case "requests":
          // A notification was tapped; the requests are on the device list.
          state.show(null);
      }
    });
    state.requests.alerts = const _PhoneAlerts();
    state.addListener(() => _follow(state));
    final link = await _channel.invokeMethod<String>("firstLink");
    if (link != null) state.openUri(link);
    updates.start();
  }

  static void _follow(AppState state) {
    final open = {
      for (final link in state.links)
        if (link.live) link.device.name,
    };
    final text = open.isNotEmpty
        ? "Connected to ${open.join(", ")}"
        : state.signingIn != null
            ? "Waiting for you to sign in"
            : null;
    if (text != _kept) {
      _kept = text;
      unawaited(_tell("keep", {"text": text}));
    }
    final awake = state.linksFor(state.shown ?? "").any(
          (link) => link.service == Service.vnc && link.phase == Phase.open,
        );
    if (awake != _awake) {
      _awake = awake;
      unawaited(_tell("awake", awake));
    }
  }

  static Future<void> _tell(String what, Object? value) async {
    try {
      await _channel.invokeMethod<void>(what, value);
    } on PlatformException {
      // The app works without it, until Android stops it in the background.
    }
  }
}

/// Hands waiting for requests to a service that runs without the app.
class _PhoneAlerts implements RequestAlerts {
  const _PhoneAlerts();

  @override
  Future<void> start({
    required String hub,
    required String token,
    required DateTime signedInUntil,
    required bool ask,
  }) =>
      Phone._tell("requests.start", {
        "hub": hub,
        "token": token,
        "until": signedInUntil.millisecondsSinceEpoch,
        "ask": ask,
      });

  @override
  Future<void> stop() => Phone._tell("requests.stop", null);
}
