import "dart:async";
import "dart:convert";
import "dart:io";

import "package:flutter_test/flutter_test.dart";
import "package:http/http.dart" as http;
import "package:http/testing.dart";
import "package:lockhaven_app/app_state.dart";
import "package:lockhaven_app/core.dart";
import "package:lockhaven_app/hub.dart";
import "package:lockhaven_app/requests.dart";
import "package:lockhaven_app/screens/requests.dart";
import "package:lockhaven_app/theme.dart";
import "package:material_ui/material_ui.dart";

class SecretCore implements Core {
  final secrets = <String, String>{};

  @override
  Future<Object?> ask(
    String what, [
    Map<String, Object?> fields = const {},
  ]) async {
    final name = fields["name"] as String? ?? "";
    switch (what) {
      case "secret.get":
        return secrets[name];
      case "secret.set":
        secrets[name] = fields["value"]! as String;
      case "secret.delete":
        secrets.remove(name);
    }
    return null;
  }

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class RecordingAlerts implements RequestAlerts {
  final did = <String>[];

  @override
  Future<void> start({
    required String hub,
    required String token,
    required DateTime signedInUntil,
    required bool ask,
  }) async =>
      did.add("start $token${ask ? " and ask" : ""}");

  @override
  Future<void> stop() async => did.add("stop");
}

Map<String, Object?> row(String id, {String type = "session"}) => {
      "id": id,
      "type": type,
      "title": "Claude wants to open SSH to Cabinet 03",
      "detail": "For 30 minutes.",
      "reason": "Update the kiosk app",
      "expiresAt": DateTime.now()
          .add(const Duration(minutes: 5))
          .toUtc()
          .toIso8601String(),
    };

void main() {
  late SecretCore core;
  late Directory folder;
  late Settings settings;
  late StreamController<List<int>> console;
  late List<(String, Object?)> calls;
  late List<String> phones;
  late RecordingAlerts alerts;
  int streamStatus = 200;
  String? refusal;

  final login = Login(
    hub: "https://console.example",
    token: "token",
    expiresAt: DateTime.now().add(const Duration(hours: 1)),
    userId: "u1",
    name: "Person",
  );

  Hub hub() => Hub(
        login,
        client: MockClient.streaming((request, body) async {
          final path = request.url.path;
          if (path == "/api/app/requests") {
            return http.StreamedResponse(console.stream, streamStatus);
          }
          final name = path.split("/").last;
          final text = await body.bytesToString();
          calls.add((name, text.isEmpty ? null : jsonDecode(text)));
          if (refusal != null && name.endsWith(".decide")) {
            return http.StreamedResponse(
              Stream.value(
                utf8.encode(
                  jsonEncode({
                    "error": {"message": refusal},
                  }),
                ),
              ),
              400,
            );
          }
          if (name == "sessionApprovals.addPhone") phones = ["phone"];
          if (name == "sessionApprovals.removePhone") phones = [];
          final data = switch (name) {
            "sessionApprovals.addPhone" => {"id": "phone", "token": "lhl_1"},
            "sessionApprovals.settings" => {
                "phones": [
                  for (final id in phones) {"id": id},
                ],
              },
            _ => <String, Object>{},
          };
          return http.StreamedResponse(
            Stream.value(
              utf8.encode(
                jsonEncode({
                  "result": {"data": data},
                }),
              ),
            ),
            200,
          );
        }),
      );

  void send(List<Map<String, Object?>> rows) => console
      .add(utf8.encode("data: ${jsonEncode({"requests": rows})}\n\n"));

  Future<void> settle() =>
      Future<void>.delayed(const Duration(milliseconds: 20));

  setUp(() {
    core = SecretCore();
    folder = Directory.systemTemp.createTempSync("lockhaven-requests");
    addTearDown(() => folder.deleteSync(recursive: true));
    settings = Settings.open(folder.path);
    console = StreamController();
    calls = [];
    phones = [];
    alerts = RecordingAlerts();
    streamStatus = 200;
    refusal = null;
  });

  test("new requests are announced once and taken back when gone", () async {
    final did = <String>[];
    final requests = Requests(core, settings, () {})
      ..onNew = ((request) => did.add("new ${request.id}"))
      ..onGone = ((id) => did.add("gone $id"))
      ..follow(hub());
    addTearDown(requests.stop);
    send([row("a")]);
    await settle();
    // The Console repeats the list once a minute.
    send([row("a"), row("b")]);
    await settle();
    send([row("b")]);
    await settle();
    expect(did, ["new a", "new b", "gone a"]);
    final waiting = requests.waiting(DateTime.now());
    expect(waiting.single.reason, "Update the kiosk app");
    expect(
      requests.waiting(DateTime.now().add(const Duration(minutes: 6))),
      isEmpty,
    );
  });

  test("an answer goes to the list the request came from", () async {
    final requests = Requests(core, settings, () {})..follow(hub());
    addTearDown(requests.stop);
    send([row("a"), row("b", type: "site")]);
    await settle();
    final [own, other] = requests.waiting(DateTime.now());
    expect(await requests.answer(own, yes: true), isNull);
    expect(await requests.answer(other, yes: false), isNull);
    expect(calls.map((call) => call.$1), [
      "sessionApprovals.decide",
      "accessRequests.decide",
    ]);
    expect(calls.first.$2, {"id": "a", "decision": "approved"});
    expect(calls.last.$2, {"id": "b", "decision": "denied"});
    expect(requests.waiting(DateTime.now()), isEmpty);
  });

  test("a refused answer says why", () async {
    final requests = Requests(core, settings, () {})..follow(hub());
    addTearDown(requests.stop);
    send([row("a")]);
    await settle();
    refusal = "This request has expired.";
    final problem = await requests.answer(
      requests.waiting(DateTime.now()).single,
      yes: true,
    );
    expect(problem, "This request has expired.");
  });

  test("a Console without this feature is left alone", () async {
    streamStatus = 404;
    final requests = Requests(core, settings, () {})..follow(hub());
    addTearDown(requests.stop);
    await settle();
    expect(requests.waiting(DateTime.now()), isEmpty);
  });

  test("turning notifications on registers the phone, off removes it",
      () async {
    final requests = Requests(core, settings, () {})
      ..alerts = alerts
      ..follow(hub());
    addTearDown(requests.stop);
    expect(requests.offerAlerts, isTrue);
    expect(await requests.setAlerts("Phone", on: true), isNull);
    expect(requests.alertsOn, isTrue);
    expect(requests.offerAlerts, isFalse);
    expect(alerts.did, ["stop", "start lhl_1 and ask"]);
    // The token is a secret, so it stays out of the settings.
    final saved = File("${folder.path}/settings.json").readAsStringSync();
    expect(saved, isNot(contains("lhl_1")));

    alerts.did.clear();
    expect(await requests.setAlerts("Phone", on: false), isNull);
    expect(alerts.did, ["stop"]);
    expect(phones, isEmpty);
    expect(core.secrets, isEmpty);
    expect(requests.offerAlerts, isFalse);
  });

  test("notifications carry on after a restart without asking", () async {
    final before = Requests(core, settings, () {})
      ..alerts = alerts
      ..follow(hub());
    await before.setAlerts("Phone", on: true);
    before.stop();
    alerts.did.clear();
    console = StreamController();

    final after = Requests(core, settings, () {})
      ..alerts = alerts
      ..follow(hub());
    addTearDown(after.stop);
    await after.resumeAlerts("Phone", fresh: false);
    expect(alerts.did, ["start lhl_1"]);

    // Removed in the Console.
    phones = [];
    alerts.did.clear();
    await after.resumeAlerts("Phone", fresh: false);
    expect(alerts.did, ["stop"]);
    expect(after.alertsOn, isFalse);
  });

  testWidgets("a request shows what is asked and can be approved",
      (tester) async {
    final state = AppState(core, settings);
    await tester.runAsync(() async {
      state.requests.follow(hub());
      send([row("a")]);
      await settle();
    });
    await tester.pumpWidget(
      MaterialApp(
        theme: appTheme(Brightness.light),
        home: Scaffold(
          body: ListenableBuilder(
            listenable: state,
            builder: (_, _) => RequestCards(state),
          ),
        ),
      ),
    );
    expect(find.text("Claude wants to open SSH to Cabinet 03"), findsOneWidget);
    expect(find.text("For 30 minutes."), findsOneWidget);
    expect(find.text("Update the kiosk app"), findsOneWidget);
    expect(find.textContaining(RegExp("Expires in 0[45]:")), findsOneWidget);
    await tester.runAsync(() async {
      await tester.tap(find.text("Approve"));
      await settle();
    });
    await tester.pump();
    expect(calls.first.$1, "sessionApprovals.decide");
    expect(find.text("Approve"), findsNothing);
    state.dispose();
  });
}
