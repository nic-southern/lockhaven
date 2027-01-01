import "dart:async";
import "dart:convert";
import "dart:io";

import "package:flutter/foundation.dart";
import "package:lockhaven_app/core.dart";
import "package:lockhaven_app/hub.dart";
import "package:lockhaven_app/link.dart";
import "package:lockhaven_app/requests.dart";
import "package:lockhaven_app/session.dart";
import "package:lockhaven_app/theme.dart";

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
  set hub(String value) {
    _set("hub", value);
    _set("hubs", {value, ...hubs}.take(5).toList());
  }

  /// Workspaces the person signed in to before, newest first.
  List<String> get hubs => {if (hub.isNotEmpty) hub, ..._list("hubs")}.toList();

  /// Whether this phone shows approval notifications; null before that was
  /// asked.
  bool? get alerts => _values["alerts"] as bool?;
  set alerts(bool? value) => _set("alerts", value ?? false);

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
  AppState(
    this.core,
    this.settings, {
    String? computer,
    Hub Function(Login login)? connect,
  })  : _computer = computer ?? Platform.localHostname,
        tunnelLabel = "Keyonloan app on ${computer ?? Platform.localHostname}",
        formerTunnelLabel =
            "Lockhaven app on ${computer ?? Platform.localHostname}",
        _connect = connect ?? Hub.new {
    _clock = Timer.periodic(const Duration(seconds: 1), (_) => _tick());
  }

  final Core core;
  final Settings settings;
  final String _computer;

  /// What waits for the person's answer.
  late final requests = Requests(core, settings, notifyListeners);
  final Hub Function(Login login) _connect;
  late final Timer _clock;

  bool starting = true;

  /// Set when the system has no working keyring: the login then lasts until
  /// the app closes, and is never written to a file instead.
  bool keyringMissing = false;

  /// What is known about a newer version, or empty. A Flatpak says `installed`
  /// when the next start uses it and `by_hand` when the person has to install
  /// it. A phone says `available` before the download and `ready` after it,
  /// then `installing`, `allow` or `failed`.
  String update = "";

  /// Installs the update on a phone.
  Future<void> Function()? installUpdate;

  void setUpdate(String value) {
    if (value == update) return;
    update = value;
    notifyListeners();
  }

  /// Whether closing the app now would interrupt something.
  bool get busy => signingIn != null || links.any((link) => link.live);
  Hub? hub;
  BrowserSignIn? signingIn;
  String signInError = "";

  List<Device> devices = const [];
  bool loadingDevices = false;
  String devicesError = "";
  int _sinceRefresh = 0;

  /// Live sessions the hub knows, including those of this app.
  List<HubSession> _sessions = const [];

  /// What a link from the Console asked for, until it can be shown.
  ConnectLink? _asked;

  /// Why such a link did nothing.
  String linkProblem = "";

  /// This computer's VPN profile in the Console.
  final String tunnelLabel;

  /// The name such a profile got before the app was renamed. A profile with
  /// this name is still this computer's.
  final String formerTunnelLabel;

  /// Newest last.
  final links = <Link>[];

  /// The device whose sessions are on screen, or null for the device list.
  String? shown;

  DateTime now = DateTime.now();

  Future<({String id, String config})>? _tunnel;

  /// VNC passwords that worked, kept until the app closes.
  final _screenPasswords = <String, String>{};

  Login? get login => hub?.login;

  Future<void> _waitForUpdate() async {
    try {
      update = await core.ask("update.wait") as String? ?? "";
    } on CoreException {
      return;
    }
    notifyListeners();
  }

  /// Closes the app and starts the version that was just installed.
  Future<void> restart() async {
    try {
      await core.ask("update.restart");
    } on CoreException {
      return;
    }
    await endAll();
    exit(0);
  }

  Future<void> start() async {
    if (Platform.isLinux) unawaited(_waitForUpdate());
    try {
      final saved = await core.ask("secret.get", {"name": _loginSecret});
      if (saved is String) {
        final login = Login.fromJson(jsonDecode(saved) as Map<String, dynamic>);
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

  void _use(Login login, {bool fresh = false}) {
    final hub = this.hub = _connect(login);
    unawaited(refresh());
    requests.follow(hub);
    unawaited(requests.resumeAlerts(_computer, fresh: fresh));
  }

  /// Answers a request. Returns why it didn't work, or null.
  Future<String?> answer(WaitingRequest request, {required bool yes}) async {
    final problem = await requests.answer(request, yes: yes);
    // An approved session shows up in the list.
    if (problem == null && yes) unawaited(refresh());
    return problem;
  }

  Future<String?> setAlerts(bool on) => requests.setAlerts(_computer, on: on);

  Future<void> signIn(String address) async {
    final signIn = BrowserSignIn(address);
    signingIn = signIn;
    signInError = "";
    notifyListeners();
    try {
      final login = await signIn.run();
      settings.hub = address;
      await _save(_loginSecret, jsonEncode(login));
      _use(login, fresh: true);
    } on HubException catch (error) {
      signInError = error.message;
    } on SocketException {
      signInError = "Could not start the sign-in on $here.";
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
    requests.stop();
    links.clear();
    devices = const [];
    _sessions = const [];
    shown = null;
    _tunnel = null;
    _screenPasswords.clear();
    signInError = "";
    notifyListeners();
    await core.ask("tunnel.down");
    await _forget(_loginSecret);
    await _forget(_tunnelSecret);
    await requests.forgetPhone(old);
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
      _follow(await hub.sessions());
    } on HubException catch (error) {
      devicesError = error.message;
      if (error.status == 401) _loginEnded();
    }
    loadingDevices = false;
    notifyListeners();
  }

  /// Takes over changes made to open sessions somewhere else.
  void _follow(List<HubSession> found) {
    final before = {for (final session in _sessions) session.groupId};
    final live = {for (final session in found) session.groupId: session};
    _sessions = found;
    for (final link in links) {
      final access = link.access;
      if (access == null || !link.live) continue;
      final session = live[access.groupId];
      if (session != null) {
        link.access = access.until(session.expiresAt);
      } else if (before.contains(access.groupId)) {
        link.released = true;
        link.stop("This session was ended somewhere else.");
      }
    }
  }

  /// The hub no longer accepts the login. Open sessions keep their own time.
  void _loginEnded() {
    signInError = "Your sign-in ended. Sign in again.";
    requests.stop();
    hub?.close();
    hub = null;
    unawaited(_forget(_loginSecret));
  }

  /// The person's sessions that aren't on screen in this app.
  List<HubSession> get otherSessions => [
        for (final session in _sessions)
          if (session.expiresAt.isAfter(now) &&
              // One that covers more devices stays listed for the others.
              !(session.devices.length == 1 &&
                  links.any(
                    (link) =>
                        link.access?.groupId == session.groupId &&
                        !link.released &&
                        (link.live || !link.joined),
                  )))
            session,
      ];

  /// Whether this app may connect inside a session started somewhere else.
  bool covers(HubSession session) =>
      (session.tunnels.contains(tunnelLabel) ||
          session.tunnels.contains(formerTunnelLabel)) &&
      Service.values.asNameMap().containsKey(session.service);

  /// Connects to a device of a session that was started somewhere else.
  Future<void> join(HubSession session, Device device) {
    final target = session.devices.firstWhere((d) => d.id == device.id);
    return _begin(
      device,
      Service.values.byName(session.service),
      user: settings.userFor(device.id),
      reason: session.reason,
      joined: true,
      access: (hub, tunnelId) async => Access(
        groupId: session.groupId,
        expiresAt: session.expiresAt,
        address: target.address,
        port: target.port,
        throughSsh: target.throughSsh,
      ),
    );
  }

  /// Ends a session that isn't on screen here.
  Future<void> endOther(HubSession session) async {
    await _end(session.groupId);
    notifyListeners();
  }

  void openUri(String text) {
    final link = ConnectLink.parse(text);
    linkProblem = link == null ? "That link is not one the app can open." : "";
    _asked = link;
    notifyListeners();
  }

  /// The device a link asks for, once the person is signed in and the devices
  /// are known. Each link is given out once.
  (Device, Service)? takeAsked() {
    final link = _asked;
    final login = this.login;
    if (link == null || login == null) return null;
    if (Uri.parse(login.hub).origin != link.hub) {
      _asked = null;
      linkProblem = "That link is for another Console than the one you are "
          "signed in to.";
      return null;
    }
    final device = devices.where((d) => d.id == link.deviceId).firstOrNull;
    if (device == null) {
      if (loadingDevices || devices.isEmpty) return null;
      _asked = null;
      linkProblem = "The device in that link is not in your list.";
      return null;
    }
    _asked = null;
    return (device, link.service);
  }

  String? takeLinkProblem() {
    final problem = linkProblem;
    linkProblem = "";
    return problem.isEmpty ? null : problem;
  }

  void show(String? deviceId) {
    shown = deviceId;
    notifyListeners();
  }

  List<Link> linksFor(String deviceId) => [
        for (final link in links)
          if (link.device.id == deviceId) link
      ];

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
  }) {
    settings.remember(device.id, reason);
    if (service == Service.ssh) settings.rememberUser(device.id, user);
    return _begin(
      device,
      service,
      user: user,
      reason: reason,
      access: (hub, tunnelId) => hub.start(
        service: service.name,
        device: device,
        tunnelId: tunnelId,
        minutes: minutes,
        reason: reason,
      ),
    );
  }

  Future<void> _begin(
    Device device,
    Service service, {
    required String user,
    required String reason,
    required Future<Access> Function(Hub hub, String tunnelId) access,
    bool joined = false,
  }) async {
    for (final old in linksFor(device.id)) {
      if (old.service == service) dismiss(old);
    }
    final link = service == Service.ssh
        ? ShellLink(core, device, user, reason)
        : ScreenLink(core, device, user, reason);
    link.joined = joined;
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
      final given = await access(hub, tunnel.id);
      link.access = given;
      if (!link.live) {
        // Closed while the hub was still working on it.
        return joined ? null : unawaited(_end(given.groupId));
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
    final wanted = link.user;
    final refused = <String>{};
    var users = const <String>[];
    // A new tunnel can take the hub a while to let in, so an unanswered try
    // gets a second one.
    for (var attempt = 0;; attempt++) {
      link.renew();
      final id = link.id;
      try {
        final given = await _certificates(link);
        users = given.users;
        await link.connect(
          certificates: given.certificates,
          users: given.users,
        );
        if (!link.live) return;
        if (link.user != wanted) {
          settings.rememberUser(link.device.id, link.user);
        }
        if (link.service == Service.vnc) {
          _screenPasswords[link.device.id] = link.password;
        }
        return link.opened();
      } on CoreException catch (error) {
        if (link.id != id || !link.live) return;
        if ((error.code == "login" || error.code == "no_keys") &&
            access.throughSsh) {
          // The screen has no login of its own to ask the person for.
          return link.set(
            Phase.failed,
            "This device did not accept a certificate for its screen.",
          );
        }
        if ((error.code == "login" || error.code == "no_keys") &&
            link.password.isEmpty) {
          // Not every device has each account that certificates work for. A
          // name the person came up with is left alone.
          refused.add(link.user);
          final next = users.contains(wanted)
              ? users.where((user) => !refused.contains(user)).firstOrNull
              : null;
          link.user = next ?? wanted;
          if (next != null) continue;
        }
        switch (error.code) {
          case "no_answer" when attempt == 0:
            link.set(Phase.opening, "Still waiting for the device");
            continue;
          case "password" when !link.askedForPassword:
            link.askedForPassword = true;
            final saved = await _savedScreenPassword(link);
            if (link.id != id || !link.live) return;
            if (saved != null && saved != link.password) {
              link.password = saved;
              continue;
            }
            link.set(Phase.needsPassword, _passwordWanted(link));
          case "no_keys":
            link.set(
              Phase.needsPassword,
              touch
                  ? "This device did not accept a certificate."
                  : "The app found no SSH key on this computer.",
            );
          case "login" || "password":
            link.set(Phase.needsPassword, _passwordWanted(link));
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

  /// Forgets a password that didn't work, and says why one is needed.
  static String _passwordWanted(Link link) {
    final again = link.password.isNotEmpty;
    link.password = "";
    if (again) return "That password was not accepted.";
    return link.service == Service.ssh
        ? "Your keys were not accepted for ${link.user}."
        : "This screen has its own password.";
  }

  /// The password saved in the Console, given only to the person whose session
  /// this is. Null when there is none, or the Console is too old to give it.
  Future<String?> _savedScreenPassword(Link link) async {
    try {
      return await hub?.screenPassword(link.access!.groupId, link.device.id);
    } on Exception {
      return null;
    }
  }

  /// Login certificates for this session, where the device accepts them.
  /// Without one, the person's own keys are tried.
  Future<({List<String> certificates, List<String> users})> _certificates(
    Link link,
  ) async {
    const none = (certificates: <String>[], users: <String>[]);
    final hub = this.hub;
    final wanted = link.service == Service.ssh
        ? link.device.certificates
        : link.access!.throughSsh;
    if (!wanted || hub == null) {
      return none;
    }
    try {
      final key = await core.ask("shell.key", {"session": link.id}) as String;
      return await hub.certificates(link.access!.groupId, key);
    } on Exception {
      return none;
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
    final label = tunnelLabel;
    final known = [
      ...await hub.tunnels(label),
      ...await hub.tunnels(formerTunnelLabel),
    ];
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
      link.access = access.until(until);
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

  /// Hangs up, and ends the session unless it was started somewhere else.
  Future<void> _leave(Link link) async {
    if (!link.joined) return end(link);
    link.stop("You closed this connection.");
  }

  Future<void> _end(String groupId) async {
    _sessions = [
      for (final session in _sessions)
        if (session.groupId != groupId) session,
    ];
    try {
      await hub?.end(groupId);
    } on HubException {
      // The hub closes it by itself when the time is up.
    }
  }

  Future<void> endAll() => Future.wait([...links].map(_leave));

  /// Takes a finished connection off the screen, ending it first if needed.
  void dismiss(Link link) {
    unawaited(_leave(link));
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
    requests.stop();
    super.dispose();
  }
}
