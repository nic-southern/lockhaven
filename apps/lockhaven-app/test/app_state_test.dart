import "dart:convert";
import "dart:io";

import "package:flutter_test/flutter_test.dart";
import "package:http/http.dart" as http;
import "package:http/testing.dart";
import "package:lockhaven_app/app_state.dart";
import "package:lockhaven_app/core.dart";
import "package:lockhaven_app/hub.dart";
import "package:lockhaven_app/session.dart";

class FakeCore implements Core {
  final asked = <String>[];
  final closed = <int>[];
  final secrets = <String, String>{};
  final requests = <String, Map<String, Object?>>{};
  Map<String, List<String>> failures = {};
  bool keyring = true;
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
        "devices.list" => <Object>[],
        "adminVpn.list" => profiles,
        "adminVpn.create" || "adminVpn.reissue" => {
            "profile": {"id": "p1"},
            "config": "new config",
          },
        "accessSessions.start" => started,
        "accessSessions.sshCertificate" => {
            "certificates": ["certificate"],
          },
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
