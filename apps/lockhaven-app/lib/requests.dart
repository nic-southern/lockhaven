import "dart:async";
import "dart:convert";

import "package:flutter/foundation.dart";
import "package:lockhaven_app/app_state.dart";
import "package:lockhaven_app/core.dart";
import "package:lockhaven_app/hub.dart";

const _phoneSecret = "requests";

/// Tells the person about requests while the app isn't on screen.
abstract interface class RequestAlerts {
  /// Starts waiting for requests with the phone's own [token]. With [ask],
  /// Android may ask for the permissions this needs.
  Future<void> start({
    required String hub,
    required String token,
    required DateTime signedInUntil,
    required bool ask,
  });

  Future<void> stop();
}

/// What waits for the person's answer: sessions Claude asked for, and those
/// of other people at sites that approve each one.
class Requests {
  Requests(this._core, this._settings, this._changed);

  final Core _core;
  final Settings _settings;
  final VoidCallback _changed;

  /// Set on a phone.
  RequestAlerts? alerts;

  /// Set on a computer: shows a notification, or takes it back.
  void Function(WaitingRequest request)? onNew;
  void Function(String id)? onGone;

  List<WaitingRequest> _waiting = const [];
  final _answering = <String>{};
  Hub? _hub;
  StreamSubscription<List<WaitingRequest>>? _following;
  Timer? _again;
  int _failures = 0;

  List<WaitingRequest> waiting(DateTime now) => [
        for (final request in _waiting)
          if (request.expiresAt.isAfter(now)) request,
      ];

  bool answering(WaitingRequest request) => _answering.contains(request.id);

  /// Keeps the list up to date while [hub] is signed in.
  void follow(Hub hub) {
    stop();
    _hub = hub;
    _failures = 0;
    _connect();
  }

  void stop() {
    _again?.cancel();
    unawaited(_following?.cancel());
    _following = null;
    _hub = null;
    _show(const []);
  }

  void _connect() {
    final hub = _hub;
    if (hub == null) return;
    var ended = false;
    void retry() {
      if (ended || _hub != hub) return;
      ended = true;
      unawaited(_following?.cancel());
      final wait = Duration(seconds: 2 << _failures.clamp(0, 5));
      _failures++;
      _again = Timer(wait, _connect);
    }

    _following = hub.requests().listen(
      (found) {
        _failures = 0;
        _show(found);
      },
      onError: (Object error) {
        // Signed out, or a Console from before this existed.
        if (error is HubException &&
            (error.status == 401 || error.status == 404)) {
          ended = true;
          return;
        }
        retry();
      },
      onDone: retry,
    );
  }

  void _show(List<WaitingRequest> found) {
    final before = {for (final request in _waiting) request.id};
    final after = {for (final request in found) request.id};
    if (before.isEmpty && after.isEmpty) return;
    _waiting = found;
    for (final request in found) {
      if (!before.contains(request.id)) onNew?.call(request);
    }
    before.difference(after).forEach((id) => onGone?.call(id));
    _changed();
  }

  /// Returns why it didn't work, or null.
  Future<String?> answer(WaitingRequest request, {required bool yes}) async {
    final hub = _hub;
    if (hub == null) return "Sign in again first.";
    if (!_answering.add(request.id)) return null;
    _changed();
    String? problem;
    try {
      await hub.answer(request, yes: yes);
    } on HubException catch (error) {
      problem = error.message;
    }
    _answering.remove(request.id);
    // Without an answer it may still be waiting; the Console will say.
    _show([
      for (final other in _waiting)
        if (other.id != request.id) other,
    ]);
    _changed();
    return problem;
  }

  bool get alertsOn => alerts != null && _settings.alerts == true;

  /// Whether to offer notifications, which is done once.
  bool get offerAlerts => alerts != null && _settings.alerts == null;

  void declineAlerts() {
    _settings.alerts = false;
    _changed();
  }

  /// Turns notifications on this phone on or off. Returns why it didn't work,
  /// or null.
  Future<String?> setAlerts(String label, {required bool on}) async {
    final hub = _hub;
    if (hub == null) return "Sign in again first.";
    try {
      await _removePhone(hub);
      if (on) await _addPhone(hub, label, ask: true);
      _settings.alerts = on;
      return null;
    } on HubException catch (error) {
      return error.message;
    } on CoreException {
      return "The keystore did not answer.";
    } finally {
      _changed();
    }
  }

  /// Carries on after the app starts, or after a new sign-in, which replaces
  /// the phone's token.
  Future<void> resumeAlerts(String label, {required bool fresh}) async {
    final hub = _hub;
    final alerts = this.alerts;
    if (hub == null || alerts == null || !alertsOn) return;
    try {
      final phone = await _savedPhone(hub);
      if (fresh || phone == null) {
        await _removePhone(hub);
        return await _addPhone(hub, label, ask: false);
      }
      if (!(await hub.phones()).contains(phone.id)) {
        // Removed in the Console, so it stays off until it is wanted again.
        await _removePhone(hub);
        _settings.alerts = false;
        return _changed();
      }
      await alerts.start(
        hub: hub.login.hub,
        token: phone.token,
        signedInUntil: hub.login.expiresAt,
        ask: false,
      );
    } on Exception {
      // Tried again the next time the app starts.
    }
  }

  /// Before signing out: this phone should hear nothing more.
  Future<void> forgetPhone(Hub hub) async {
    if (alerts == null) return;
    try {
      await _removePhone(hub);
    } on Exception {
      // The Console forgets a phone that stays away.
    }
  }

  Future<void> _addPhone(Hub hub, String label, {required bool ask}) async {
    final phone = await hub.addPhone(label);
    await _core.ask("secret.set", {
      "name": _phoneSecret,
      "value": jsonEncode({
        "hub": hub.login.hub,
        "id": phone.id,
        "token": phone.token,
      }),
    });
    await alerts!.start(
      hub: hub.login.hub,
      token: phone.token,
      signedInUntil: hub.login.expiresAt,
      ask: ask,
    );
  }

  Future<void> _removePhone(Hub hub) async {
    await alerts!.stop();
    final phone = await _savedPhone(hub);
    await _core.ask("secret.delete", {"name": _phoneSecret});
    if (phone != null) await hub.removePhone(phone.id);
  }

  Future<({String id, String token})?> _savedPhone(Hub hub) async {
    final saved = await _core.ask("secret.get", {"name": _phoneSecret});
    if (saved is! String) return null;
    final json = jsonDecode(saved) as Map<String, dynamic>;
    if (json["hub"] != hub.login.hub) return null;
    return (id: json["id"] as String, token: json["token"] as String);
  }
}
