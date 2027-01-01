import "dart:convert";
import "dart:io";

import "package:flutter_test/flutter_test.dart";
import "package:http/http.dart" as http;
import "package:http/testing.dart";
import "package:lockhaven_app/app_state.dart";
import "package:lockhaven_app/core.dart";
import "package:lockhaven_app/hub.dart";
import "package:lockhaven_app/link.dart";
import "package:lockhaven_app/session.dart";

class FakeCore implements Core {
  final asked = <String>[];
  final closed = <int>[];
  final secrets = <String, String>{};
  final requests = <String, Map<String, Object?>>{};
  Map<String, List<String>> failures = {};
  bool keyring = true;
  Object? login;
  int _next = 0;

  @override
  int newId() => ++_next;

  @override
  void listen(int id, CoreListener listener) {}

  @override
  void close(int id) => closed.add(id);

  @override
  void resizeShell(int id, int columns, int rows) {}

  @override
  Future<Object?> ask(
    String what, [
    Map<String, Object?> fields = const {},
  ]) async {
    asked.add(what);
    requests[what] = fields;
    if (what.startsWith("secret.") && !keyring) {
      throw CoreException("no keyring", "keyring");
    }
    final waiting = failures[what];
    if (waiting != null && waiting.isNotEmpty) {
      throw CoreException("failed", waiting.removeAt(0));
    }
    switch (what) {
      case "secret.get":
        return secrets[fields["name"]];
      case "secret.set":
        secrets[fields["name"]! as String] = fields["value"]! as String;
      case "secret.delete":
        secrets.remove(fields["name"]);
      case "shell.key":
        return "ssh-ed25519 AAAA";
      case "shell.open":
        return login;
    }
    return null;
  }

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

const device = Device(
  id: "d1",
  organizationId: "o1",
  name: "Cabinet 03",
  hostname: "cabinet-03",
  site: "North Hall",
  system: "Debian 13",
  assetTag: "",
  lastSeenAt: null,
  online: true,
  infrastructure: false,
  certificates: true,
);

void main() {
  late FakeCore core;
  late List<(String, Map<String, dynamic>)> calls;
  late List<Map<String, Object?>> profiles;
  late Map<String, Object?> started;
  late Directory folder;
  String? savedPassword;
  late List<Map<String, Object?>> active;
  late List<Map<String, Object?>> rows;

  Future<AppState> signedIn() async {
    core.secrets["login"] = jsonEncode(
      Login(
        hub: "https://console.example",
        token: "token",
        expiresAt: DateTime.now().add(const Duration(hours: 1)),
        userId: "u1",
        name: "Person",
      ),
    );
    final client = MockClient((request) async {
      final name = request.url.pathSegments.last;
      calls.add(
        (
          name,
          request.body.isEmpty
              ? {}
              : jsonDecode(request.body) as Map<String, dynamic>
        ),
      );
      final data = switch (name) {
        "devices.list" => rows,
        "accessSessions.active" => active,
        "adminVpn.list" => profiles,
        "adminVpn.create" || "adminVpn.reissue" => {
            "profile": {"id": "p1"},
            "config": "new config",
          },
        "accessSessions.start" => started,
        "accessSessions.sshCertificate" => {
            "certificates": ["certificate"],
            "loginUsers": ["root", "tech"],
          },
        "accessSessions.screenPassword" => {"password": savedPassword},
        _ => <String, Object>{},
      };
      return http.Response(
        jsonEncode({
          "result": {"data": data},
        }),
        200,
      );
    });
    final state = AppState(
      core,
      Settings.open(folder.path),
      connect: (login) => Hub(login, client: client),
    );
    addTearDown(state.dispose);
    await state.start();
    return state;
  }

  Future<Link> open(AppState state, Service service) async {
    await state.open(
      device,
      service,
      user: "tech",
      minutes: 60,
      reason: "Test",
    );
    return state.links.last;
  }

  Iterable<String> names() => calls.map((call) => call.$1);

  setUp(() {
    TestWidgetsFlutterBinding.ensureInitialized();
    core = FakeCore();
    calls = [];
    profiles = [];
    savedPassword = null;
    active = [];
    rows = [];
    folder = Directory.systemTemp.createTempSync("lockhaven-app-test");
    addTearDown(() => folder.deleteSync(recursive: true));
    started = {
      "status": "active",
      "groupId": "g1",
      "expiresAt": DateTime.now()
          .add(const Duration(minutes: 60))
          .toUtc()
          .toIso8601String(),
      "devices": [
        {"address": "10.99.0.10", "port": 22},
      ],
    };
  });

  test("a new tunnel requires sessions before it is used", () async {
    final link = await open(await signedIn(), Service.ssh);
    expect(link.phase, Phase.open);
    expect(
      names(),
      containsAllInOrder([
        "adminVpn.create",
        "adminVpn.update",
        "accessSessions.start",
        "accessSessions.sshCertificate",
      ]),
    );
    final update = calls.firstWhere((call) => call.$1 == "adminVpn.update");
    expect(update.$2, {"id": "p1", "requireSessions": true});
    expect(core.requests["shell.open"]!["certificates"], ["certificate"]);
    // Nothing secret may reach the settings file.
    final settings = File("${folder.path}/settings.json").readAsStringSync();
    expect(settings, isNot(contains("new config")));
    expect(settings, isNot(contains("token")));
  });

  test("this computer's tunnel is used again", () async {
    final label = "Keyonloan app on ${Platform.localHostname}";
    profiles = [
      {
        "id": "p1",
        "organizationId": "o1",
        "label": label,
        "isOwnProfile": true,
        "revokedAt": null,
      },
    ];
    core.secrets["tunnel"] = jsonEncode({
      "hub": "https://console.example",
      "id": "p1",
      "config": "saved config",
    });
    await open(await signedIn(), Service.ssh);
    expect(names(), isNot(contains("adminVpn.create")));
    expect(names(), isNot(contains("adminVpn.reissue")));
    expect(core.requests["tunnel.up"], {"config": "saved config"});
  });

  test("a tunnel made before the app was renamed is used again", () async {
    final label = "Lockhaven app on ${Platform.localHostname}";
    profiles = [
      {
        "id": "p1",
        "organizationId": "o1",
        "label": label,
        "isOwnProfile": true,
        "revokedAt": null,
      },
    ];
    core.secrets["tunnel"] = jsonEncode({
      "hub": "https://console.example",
      "id": "p1",
      "config": "saved config",
    });
    await open(await signedIn(), Service.ssh);
    expect(names(), isNot(contains("adminVpn.create")));
    expect(names(), isNot(contains("adminVpn.reissue")));
    expect(core.requests["tunnel.up"], {"config": "saved config"});
  });

  test("without a keyring the app works and stores nothing", () async {
    final state = await signedIn();
    core.keyring = false;
    final link = await open(state, Service.ssh);
    expect(link.phase, Phase.open);
    expect(state.keyringMissing, isTrue);
    for (final file in folder.listSync().whereType<File>()) {
      expect(file.readAsStringSync(), isNot(contains("new config")));
    }
  });

  test("a password is asked for, and a wrong one is asked again", () async {
    core.failures = {
      "screen.open": ["password", "password"],
    };
    final state = await signedIn();
    final link = await open(state, Service.vnc);
    expect(link.phase, Phase.needsPassword);
    await state.submitPassword(link, "wrong");
    expect(link.message, contains("not accepted"));
    await state.submitPassword(link, "right");
    expect(link.phase, Phase.open);
    expect(names().where((name) => name == "accessSessions.start").length, 1);
  });

  test("the password saved in the Console is used without asking", () async {
    core.failures = {
      "screen.open": ["password"],
    };
    savedPassword = "from the hub";
    final link = await open(await signedIn(), Service.vnc);
    expect(link.phase, Phase.open);
    expect(core.requests["screen.open"]!["password"], "from the hub");
    final asked =
        calls.singleWhere((c) => c.$1 == "accessSessions.screenPassword");
    expect(asked.$2, {"groupId": "g1", "deviceId": "d1"});
    final settings = File("${folder.path}/settings.json").readAsStringSync();
    expect(settings, isNot(contains("from the hub")));
  });

  test("a saved password that no longer works is asked for once", () async {
    core.failures = {
      "screen.open": ["password", "password", "password"],
    };
    savedPassword = "old";
    final state = await signedIn();
    final link = await open(state, Service.vnc);
    expect(link.phase, Phase.needsPassword);
    await state.submitPassword(link, "wrong");
    expect(link.phase, Phase.needsPassword);
    await state.submitPassword(link, "right");
    expect(link.phase, Phase.open);
    expect(
      names().where((n) => n == "accessSessions.screenPassword").length,
      1,
    );
  });

  test("a screen without a password never asks the Console for one", () async {
    await open(await signedIn(), Service.vnc);
    expect(names(), isNot(contains("accessSessions.screenPassword")));
  });

  test("a screen behind SSH is opened with a certificate", () async {
    final row = (started["devices"]! as List<dynamic>).first as Map;
    row["port"] = 22;
    row["screenTunnel"] = true;
    final link = await open(await signedIn(), Service.vnc);
    expect(link.phase, Phase.open);
    final asked = core.requests["screen.open"]!;
    expect(asked["throughSsh"], isTrue);
    expect(asked["port"], 22);
    expect(asked["certificates"], ["certificate"]);
    expect(asked["users"], ["root", "tech"]);
  });

  test("a screen behind SSH never asks for an SSH password", () async {
    final row = (started["devices"]! as List<dynamic>).first as Map;
    row["screenTunnel"] = true;
    core.failures = {
      "screen.open": ["login"],
    };
    final link = await open(await signedIn(), Service.vnc);
    expect(link.phase, Phase.failed);
    expect(link.message, contains("certificate"));
  });

  test("the login that was used is shown", () async {
    core.login = {"method": "key", "key": "laptop"};
    final link = await open(await signedIn(), Service.ssh) as ShellLink;
    expect(link.login, "Key laptop");
    expect(link.missedCertificate, isTrue);
    core.login = {"method": "certificate"};
    final other = await open(await signedIn(), Service.ssh) as ShellLink;
    expect(other.login, "Certificate");
    expect(other.missedCertificate, isFalse);
  });

  test("a device without the usual account is opened with the other", () async {
    core.failures = {
      "shell.open": ["login"],
    };
    final state = await signedIn();
    final link = await open(state, Service.ssh);
    expect(link.phase, Phase.open);
    expect(core.requests["shell.open"]!["user"], "root");
    expect(core.requests["shell.open"]!["certificates"], ["certificate"]);
    expect(state.settings.userFor(device.id), "root");
    expect(names().where((name) => name == "accessSessions.start").length, 1);
  });

  test("when no account is accepted the first one is asked about", () async {
    core.failures = {
      "shell.open": ["login", "no_keys", "login"],
    };
    final state = await signedIn();
    final link = await open(state, Service.ssh);
    expect(link.phase, Phase.needsPassword);
    expect(link.user, "tech");
    // A password belongs to one account, so it is not tried on the other.
    await state.submitPassword(link, "wrong");
    expect(link.phase, Phase.needsPassword);
    expect(core.requests["shell.open"]!["user"], "tech");
    expect(core.asked.where((name) => name == "shell.open").length, 3);
    expect(state.settings.userFor(device.id), "tech");
  });

  test("a name the person typed is not swapped for another", () async {
    core.failures = {
      "shell.open": ["login"],
    };
    final state = await signedIn();
    await state.open(
      device,
      Service.ssh,
      user: "someone",
      minutes: 60,
      reason: "Test",
    );
    expect(state.links.last.phase, Phase.needsPassword);
    expect(core.requests["shell.open"]!["user"], "someone");
  });

  test("a device that never answers is tried twice", () async {
    core.failures = {
      "shell.open": ["no_answer", "no_answer"],
    };
    final link = await open(await signedIn(), Service.ssh);
    expect(link.phase, Phase.failed);
    expect(core.asked.where((what) => what == "shell.open").length, 2);
  });

  test("the app hangs up when the time is up", () async {
    started["expiresAt"] = DateTime.now()
        .add(const Duration(seconds: 1))
        .toUtc()
        .toIso8601String();
    final link = await open(await signedIn(), Service.ssh);
    expect(link.phase, Phase.open);
    await Future<void>.delayed(const Duration(milliseconds: 2200));
    expect(link.phase, Phase.ended);
    expect(core.closed, [link.id]);
  });

  test("ending closes the connection and the session", () async {
    final state = await signedIn();
    final link = await open(state, Service.ssh);
    await state.end(link);
    expect(link.phase, Phase.ended);
    expect(core.closed, [link.id]);
    expect(calls.last.$1, "accessSessions.end");
    expect(calls.last.$2, {"groupId": "g1"});
  });

  test("a dropped connection can come back in the same session", () async {
    final state = await signedIn();
    final link = await open(state, Service.ssh);
    link.onEnded("");
    expect(link.phase, Phase.ended);
    expect(names(), isNot(contains("accessSessions.end")));
    await state.connect(link);
    expect(link.phase, Phase.open);
    link.onEnded("");
    state.dismiss(link);
    await Future<void>.delayed(Duration.zero);
    expect(names().where((name) => name == "accessSessions.start").length, 1);
    expect(names().where((name) => name == "accessSessions.end").length, 1);
  });

  test("a request that needs approval opens nothing", () async {
    started = {"status": "pending_approval", "requestId": "r1"};
    final link = await open(await signedIn(), Service.ssh);
    expect(link.phase, Phase.failed);
    expect(link.message, contains("approval"));
    expect(core.asked, isNot(contains("shell.open")));
  });

  Map<String, Object?> elsewhere({bool here = true}) => {
        "groupId": "g9",
        "serviceType": "ssh",
        "reason": "From the Console",
        "isOwn": true,
        "expiresAt": DateTime.now()
            .add(const Duration(minutes: 20))
            .toUtc()
            .toIso8601String(),
        "tunnels": [
          "Laptop",
          if (here) "Keyonloan app on ${Platform.localHostname}",
        ],
        "devices": [
          {
            "deviceId": "d1",
            "deviceName": "Cabinet 03",
            "address": "10.99.0.10",
            "port": 22,
          },
        ],
      };

  test("sessions started somewhere else are listed and can be used", () async {
    active = [
      elsewhere(),
      {...elsewhere(), "groupId": "g8", "isOwn": false},
    ];
    final state = await signedIn();
    await pumpEventQueue();
    final session = state.otherSessions.single;
    expect(session.groupId, "g9");
    expect(state.covers(session), isTrue);

    await state.join(session, device);
    final link = state.links.single;
    expect(link.phase, Phase.open);
    expect(core.requests["shell.open"]!["address"], "10.99.0.10");
    expect(names(), isNot(contains("accessSessions.start")));
    expect(state.otherSessions, isEmpty);

    // Leaving the app must not end what was started somewhere else.
    await state.endAll();
    expect(link.phase, Phase.ended);
    expect(names(), isNot(contains("accessSessions.end")));
    expect(state.otherSessions.single.groupId, "g9");
    await state.endOther(state.otherSessions.single);
    expect(calls.last.$2, {"groupId": "g9"});
    expect(state.otherSessions, isEmpty);
  });

  test("a session of another computer can't be used here", () async {
    active = [elsewhere(here: false)];
    final state = await signedIn();
    await pumpEventQueue();
    expect(state.covers(state.otherSessions.single), isFalse);
  });

  test("a session changed in the Console changes here", () async {
    final state = await signedIn();
    await pumpEventQueue();
    final link = await open(state, Service.ssh);
    final longer = DateTime.now().add(const Duration(hours: 2)).toUtc();
    active = [
      {
        ...elsewhere(),
        "groupId": "g1",
        "expiresAt": longer.toIso8601String(),
      },
    ];
    await state.refresh();
    expect(link.access!.expiresAt, longer);
    active = [];
    await state.refresh();
    expect(link.phase, Phase.ended);
    expect(link.canReconnect(DateTime.now()), isFalse);
  });

  group("a link from the Console", () {
    const id = "00000000-0000-4000-8000-000000000001";
    String link({
      String hub = "https://console.example",
      String device = id,
      String service = "ssh",
    }) =>
        "lockhaven://connect?hub=${Uri.encodeComponent(hub)}"
        "&device=$device&service=$service";

    setUp(() {
      rows = [
        {
          "id": id,
          "organizationId": "o1",
          "displayName": "Cabinet 03",
          "connectivity": "online",
        },
      ];
    });

    test("names a device but never connects by itself", () async {
      final state = await signedIn();
      state.openUri(link(service: "vnc"));
      await pumpEventQueue();
      final asked = state.takeAsked()!;
      expect(asked.$1.name, "Cabinet 03");
      expect(asked.$2, Service.vnc);
      expect(state.takeAsked(), isNull);
      expect(names(), isNot(contains("accessSessions.start")));
    });

    test("waits for the sign-in", () async {
      final state = AppState(core, Settings.open(folder.path));
      addTearDown(state.dispose);
      await state.start();
      state.openUri(link());
      expect(state.takeAsked(), isNull);
      expect(state.takeLinkProblem(), isNull);
    });

    test("is refused for another Console or an unknown device", () async {
      final state = await signedIn();
      await pumpEventQueue();
      for (final wrong in [
        link(hub: "https://other.example"),
        link(device: id.replaceFirst("1", "2", 30)),
      ]) {
        state.openUri(wrong);
        expect(state.takeAsked(), isNull);
        expect(state.takeLinkProblem(), isNotNull);
      }
    });

    test("is ignored when it isn't well formed", () {
      for (final wrong in [
        "",
        "--help",
        "https://console.example",
        "lockhaven://other?device=$id",
        link(device: "1; reboot"),
        link(service: "rdp"),
        link(hub: "javascript:alert(1)"),
        "${link()}%zz%",
      ]) {
        expect(ConnectLink.parse(wrong), isNull, reason: wrong);
      }
      expect(ConnectLink.parse(link())?.deviceId, id);
    });
  });

  test("signing out removes what was saved", () async {
    final state = await signedIn();
    await open(state, Service.ssh);
    expect(core.secrets.keys, containsAll(["login", "tunnel"]));
    await state.signOut();
    expect(core.secrets, isEmpty);
    expect(names(), containsAll(["accessSessions.end", "revoke"]));
    expect(state.login, isNull);
  });
}
