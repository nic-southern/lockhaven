import "dart:async";
import "dart:convert";
import "dart:io";

import "package:flutter/foundation.dart";
import "package:lockhaven_app/core.dart";
import "package:lockhaven_app/hub.dart";
import "package:lockhaven_app/session.dart";

const _loginSecret = "login";
const _tunnelSecret = "tunnel";

/// Choices kept between runs. Nothing secret goes in here.
class Settings {
  Settings(this._file, this._values);

  static Settings open(String dataDir) {
    final file = File("$dataDir/settings.json");
    try {
      return Settings(
        file,
        jsonDecode(file.readAsStringSync()) as Map<String, dynamic>,
      );
    } catch (_) {
      return Settings(file, {});
    }
  }

  final File _file;
  final Map<String, dynamic> _values;

  String get hub => _values["hub"] as String? ?? "";
  set hub(String value) => _set("hub", value);

  List<String> get recent => _list("recent");
  List<String> get reasons => _list("reasons");

  void remember(String deviceId, String reason) {
    _set(
      "recent",
      {deviceId, ...recent}.take(20).toList(),
    );
    _set("reasons", {reason, ...reasons}.take(3).toList());
  }

  String userFor(String deviceId) =>
      (_values["users"] as Map<String, dynamic>?)?[deviceId] as String? ??
      "tech";

  void rememberUser(String deviceId, String user) => _set("users", {
        ...?_values["users"] as Map<String, dynamic>?,
        deviceId: user,
      });

  List<String> _list(String name) =>
      (_values[name] as List<dynamic>? ?? const []).cast<String>();

  void _set(String name, Object value) {
    _values[name] = value;
    try {
      _file.writeAsStringSync(jsonEncode(_values));
    } on FileSystemException {
      // The app still works; the choice is only forgotten next time.
    }
  }
}

class AppState extends ChangeNotifier {
  AppState(this.core, this.settings, {Hub Function(Login login)? connect})
      : _connect = connect ?? Hub.new {
    _clock = Timer.periodic(const Duration(seconds: 1), (_) => _tick());
  }

  final Core core;
  final Settings settings;
  final Hub Function(Login login) _connect;
  late final Timer _clock;

  bool starting = true;

  /// Set when the system has no working keyring: the login then lasts until
  /// the app closes, and is never written to a file instead.
  bool keyringMissing = false;
  Hub? hub;
  BrowserSignIn? signingIn;
  String signInError = "";

  List<Device> devices = const [];
  bool loadingDevices = false;
  String devicesError = "";
  int _sinceRefresh = 0;

  /// Newest last.
  final links = <Link>[];

  /// The device whose sessions are on screen, or null for the device list.
  String? shown;

  DateTime now = DateTime.now();

  Future<({String id, String config})>? _tunnel;

  /// VNC passwords that worked, kept until the app closes.
  final _screenPasswords = <String, String>{};

  Login? get login => hub?.login;

  Future<void> start() async {
    try {
      final saved = await core.ask("secret.get", {"name": _loginSecret});
      if (saved is String) {
        final login =
            Login.fromJson(jsonDecode(saved) as Map<String, dynamic>);
        if (login.expiresAt.isAfter(DateTime.now())) _use(login);
      }
    } on CoreException {
      keyringMissing = true;
    } on Object {
      // An unreadable login is the same as none.
    }
    starting = false;
    notifyListeners();
  }

  void _use(Login login) {
    hub = _connect(login);
    unawaited(refresh());
  }

  Future<void> signIn(String address) async {
    final signIn = BrowserSignIn(address);
    signingIn = signIn;
    signInError = "";
    notifyListeners();
    try {
      final login = await signIn.run();
      settings.hub = address;
      await _save(_loginSecret, jsonEncode(login));
      _use(login);
    } on HubException catch (error) {
      signInError = error.message;
    } on SocketException {
      signInError = "Could not start the sign-in on this computer.";
    } finally {
      signingIn = null;
      notifyListeners();
    }
  }

  Future<void> signOut() async {
    final old = hub;
    if (old == null) return;
    await endAll();
    hub = null;
    links.clear();
    devices = const [];
    shown = null;
    _tunnel = null;
    _screenPasswords.clear();
    signInError = "";
    notifyListeners();
    await core.ask("tunnel.down");
    await _forget(_loginSecret);
    await _forget(_tunnelSecret);
    try {
      await old.signOut();
    } on HubException {
      // The login still ends by itself.
    }
    old.close();
  }

  Future<void> _save(String name, String value) async {
    try {
      await core.ask("secret.set", {"name": name, "value": value});
      keyringMissing = false;
    } on CoreException {
      keyringMissing = true;
    }
  }

  Future<void> _forget(String name) async {
    try {
      await core.ask("secret.delete", {"name": name});
    } on CoreException {
      // Nothing is stored when there is no keyring.
    }
  }

  Future<void> refresh() async {
    final hub = this.hub;
    if (hub == null || loadingDevices) return;
    loadingDevices = true;
    _sinceRefresh = 0;
    notifyListeners();
    try {
      final found = await hub.devices();
      found.sort((a, b) {
        final site = a.site.toLowerCase().compareTo(b.site.toLowerCase());
        return site != 0
            ? site
            : a.name.toLowerCase().compareTo(b.name.toLowerCase());
      });
      devices = found;
      devicesError = "";
    } on HubException catch (error) {
      devicesError = error.message;
      if (error.status == 401) _loginEnded();
    }
    loadingDevices = false;
    notifyListeners();
  }

  /// The hub no longer accepts the login. Open sessions keep their own time.
  void _loginEnded() {
    signInError = "Your sign-in ended. Sign in again.";
    hub?.close();
    hub = null;
    unawaited(_forget(_loginSecret));
  }

  void show(String? deviceId) {
    shown = deviceId;
    notifyListeners();
  }

  List<Link> linksFor(String deviceId) =>
      [for (final link in links) if (link.device.id == deviceId) link];

  Link? openLink(String deviceId, Service service) => links
      .where(
        (link) =>
            link.device.id == deviceId && link.service == service && link.live,
      )
      .firstOrNull;

  /// Devices with something on screen, in the order they were opened.
  List<Device> get openDevices =>
      {for (final link in links) link.device.id: link.device}.values.toList();

  Future<void> open(
    Device device,
    Service service, {
    required String user,
    required int minutes,
    required String reason,
  }) async {
    settings.remember(device.id, reason);
    if (service == Service.ssh) settings.rememberUser(device.id, user);
    for (final old in linksFor(device.id)) {
      if (old.service == service) dismiss(old);
    }
    final link = service == Service.ssh
        ? ShellLink(core, device, user, reason)
        : ScreenLink(core, device, user, reason);
    if (service == Service.vnc) {
      link.password = _screenPasswords[device.id] ?? "";
    }
    links.add(link);
    link.addListener(notifyListeners);
    shown = device.id;
    notifyListeners();

    final hub = this.hub;
    if (hub == null) return link.set(Phase.failed, "Sign in again first.");
    try {
      link.set(Phase.opening, "Starting the private tunnel");
      final tunnel = await _tunnelFor(hub, device);
      if (!link.live) return;
      link.set(Phase.opening, "Starting the session");
      final access = await hub.start(
        service: service.name,
        device: device,
        tunnelId: tunnel.id,
        minutes: minutes,
        reason: reason,
      );
      link.access = access;
      if (!link.live) {
        // Closed while the hub was still working on it.
        return unawaited(_end(access.groupId));
      }
      await connect(link);
    } on NeedsApproval {
      link.set(
        Phase.failed,
        "Sent for approval. Open it again once someone has approved it.",
      );
    } on HubException catch (error) {
      link.set(Phase.failed, error.message);
      if (error.status == 401) {
        _loginEnded();
        notifyListeners();
      }
    } on CoreException catch (error) {
      link.set(Phase.failed, "The tunnel did not start: ${error.message}.");
    }
  }

  /// Connects inside a session that already started.
  Future<void> connect(Link link) async {
    final access = link.access;
    if (access == null) return;
    link.set(Phase.opening, "Connecting");
    // A new tunnel can take the hub a while to let in, so an unanswered try
    // gets a second one.
    for (var attempt = 0;; attempt++) {
      link.renew();
      final id = link.id;
      try {
        await link.connect(certificates: await _certificates(link));
        if (!link.live) return;
        if (link.service == Service.vnc) {
          _screenPasswords[link.device.id] = link.password;
        }
        return link.opened();
      } on CoreException catch (error) {
        if (link.id != id || !link.live) return;
        switch (error.code) {
          case "no_answer" when attempt == 0:
            link.set(Phase.opening, "Still waiting for the device");
            continue;
          case "login" || "password":
            final again = link.password.isNotEmpty;
            link.password = "";
            link.set(
              Phase.needsPassword,
              again
                  ? "That password was not accepted."
                  : link.service == Service.ssh
                      ? "Your keys were not accepted for ${link.user}."
                      : "This screen has its own password.",
            );
          case "host_changed":
            link.set(Phase.changedIdentity, "");
          case "canceled":
            break;
          default:
            link.set(Phase.failed, _explain(error));
        }
        return;
      }
    }
  }

  static String _explain(CoreException error) => switch (error.code) {
        "no_answer" => "The device did not answer.",
        "refused" => "The device is on, but this service is not running there.",
        "no_hub" => "The private tunnel got no answer. "
            "Check your internet connection.",
        "security" => "This screen uses a sign-in the app does not support.",
        _ => "Could not connect: ${error.message}.",
      };

  /// Login certificates for this session, where the device accepts them.
  /// Without one, the person's own keys are tried.
  Future<List<String>> _certificates(Link link) async {
    final hub = this.hub;
    if (link.service != Service.ssh ||
        !link.device.certificates ||
        hub == null) {
      return const [];
    }
    try {
      final key = await core.ask("shell.key", {"session": link.id}) as String;
      return await hub.certificates(link.access!.groupId, key);
    } on Exception {
      return const [];
    }
  }

  Future<void> submitPassword(Link link, String password) {
    link.password = password;
    return connect(link);
  }

  Future<void> trustNewIdentity(Link link) async {
    await core.ask("shell.forget", {"deviceId": link.device.id});
    await connect(link);
  }

  Future<({String id, String config})> _tunnelFor(Hub hub, Device device) {
    return _tunnel ??= _startTunnel(hub, device).then(
      (tunnel) => tunnel,
      onError: (Object error, StackTrace trace) {
        _tunnel = null;
        Error.throwWithStackTrace(error, trace);
      },
    );
  }

  Future<({String id, String config})> _startTunnel(
    Hub hub,
    Device device,
  ) async {
    final label = "Lockhaven app on ${Platform.localHostname}";
    final known = await hub.tunnels(label);
    var tunnel = await _savedTunnel(hub, known.map((t) => t.id).toSet());
    if (tunnel == null) {
      // Reuse this computer's own entry, so they don't pile up on the hub.
      tunnel = known.isEmpty
          ? await hub.createTunnel(device.organizationId, label)
          : await hub.reissueTunnel(known.first.id);
      await hub.requireSessions(tunnel.id);
      await _save(
        _tunnelSecret,
        jsonEncode({
          "hub": hub.login.hub,
          "id": tunnel.id,
          "config": tunnel.config,
        }),
      );
    }
    await core.ask("tunnel.up", {"config": tunnel.config});
    return tunnel;
  }

  Future<({String id, String config})?> _savedTunnel(
    Hub hub,
    Set<String> valid,
  ) async {
    try {
      final saved = await core.ask("secret.get", {"name": _tunnelSecret});
      if (saved is! String) return null;
      final json = jsonDecode(saved) as Map<String, dynamic>;
      if (json["hub"] != hub.login.hub || !valid.contains(json["id"])) {
        return null;
      }
      return (id: json["id"] as String, config: json["config"] as String);
    } on Object {
      return null;
    }
  }

  Future<String?> extend(Link link, int minutes) async {
    final access = link.access;
    final hub = this.hub;
    if (access == null) return null;
    if (hub == null) return "Sign in again first.";
    try {
      final until = await hub.extend(access.groupId, minutes);
      link.access = Access(
        groupId: access.groupId,
        expiresAt: until,
        address: access.address,
        port: access.port,
      );
      link.changed();
      return null;
    } on HubException catch (error) {
      return error.message;
    }
  }

  /// Ends one connection and its session.
  Future<void> end(Link link) async {
    link.stop("You ended this session.");
    if (!link.canReconnect(DateTime.now())) return;
    link.released = true;
    await _end(link.access!.groupId);
  }

  Future<void> _end(String groupId) async {
    try {
      await hub?.end(groupId);
    } on HubException {
      // The hub closes it by itself when the time is up.
    }
  }

  Future<void> endAll() => Future.wait([...links].map(end));

  /// Takes a finished connection off the screen, ending it first if needed.
  void dismiss(Link link) {
    unawaited(end(link));
    links.remove(link);
    link.removeListener(notifyListeners);
    // The view still uses it until the next frame.
    Timer(const Duration(seconds: 1), link.dispose);
    if (shown == link.device.id && linksFor(link.device.id).isEmpty) {
      shown = null;
    }
    notifyListeners();
  }

  void _tick() {
    now = DateTime.now();
    for (final link in links) {
      final end = link.access?.expiresAt;
      // The hub only stops the traffic, so the app has to hang up itself.
      if (link.live && end != null && !end.isAfter(now)) {
        link.stop("Time is up.");
      }
    }
    final login = this.login;
    if (login != null && !login.expiresAt.isAfter(now)) _loginEnded();
    if (hub != null && ++_sinceRefresh >= 30) unawaited(refresh());
    if (links.isNotEmpty || login != null) notifyListeners();
  }

  @override
  void dispose() {
    _clock.cancel();
    super.dispose();
  }
}
