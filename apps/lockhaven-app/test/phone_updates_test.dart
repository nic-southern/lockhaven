import "dart:convert";
import "dart:io";

import "package:flutter/services.dart";
import "package:flutter_test/flutter_test.dart";
import "package:http/http.dart" as http;
import "package:http/testing.dart";
import "package:lockhaven_app/app_state.dart";
import "package:lockhaven_app/core.dart";
import "package:lockhaven_app/phone_updates.dart";

class NoCore implements Core {
  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

Map<String, Object?> release(
  String tag, {
  bool draft = false,
  String file = "keyonloan-app-android-arm64.apk",
}) =>
    {
      "tag_name": tag,
      "draft": draft,
      "prerelease": false,
      "assets": [
        {
          "name": "$file.sha256",
          "size": 1,
          "browser_download_url": "https://example.com/$tag/$file.sha256",
        },
        {
          "name": file,
          "size": 5,
          "browser_download_url": "https://example.com/$tag/$file",
        },
      ],
    };

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  const channel = MethodChannel("lockhaven/phone");

  test("picks the newest published Android version", () {
    final found = newestRelease([
      release("app-v0.1.9"),
      release("app-v0.1.12", draft: true),
      release("app-v0.1.10"),
      release("agent-v0.1.99"),
      release("app-v0.1.11", file: "keyonloan-app-linux-amd64.tar.gz"),
    ]);
    expect(found?.code, 10);
    expect(
      "${found?.url}",
      "https://example.com/app-v0.1.10/keyonloan-app-android-arm64.apk",
    );
    expect(newestRelease(const <Object>[]), null);
  });

  group("on a phone", () {
    late Directory folder;
    late AppState state;
    late PhoneUpdates updates;
    late List<MethodCall> installs;
    late bool metered, allowed;
    late int downloads, asked;
    late bool online;
    late String body;

    setUp(() {
      folder = Directory.systemTemp.createTempSync("updates");
      state = AppState(NoCore(), Settings.open(folder.path));
      installs = [];
      metered = false;
      allowed = true;
      downloads = asked = 0;
      online = true;
      body = "12345";
      updates = PhoneUpdates(
        state,
        Directory("${folder.path}/updates"),
        feed: "https://example.com/releases",
        client: MockClient((request) async {
          if (!online) throw http.ClientException("no network");
          if (request.url.path == "/releases") {
            asked++;
            return http.Response(jsonEncode([release("app-v0.1.8")]), 200);
          }
          downloads++;
          return http.Response(body, 200);
        }),
      );
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(channel, (call) async {
        switch (call.method) {
          case "update.version":
            return 7;
          case "update.metered":
            return metered;
          case "update.quiet":
            return allowed;
          case "update.install":
            installs.add(call);
            return allowed;
        }
        return null;
      });
    });

    tearDown(() {
      state.dispose();
      folder.deleteSync(recursive: true);
    });

    test("downloads once and installs when the person leaves", () async {
      await updates.check();
      await updates.check();
      expect((state.update, downloads), ("ready", 1));
      await updates.installQuietly();
      expect(installs.single.arguments["quiet"], true);
      expect(
          File(installs.single.arguments["path"] as String).existsSync(), true);
    });

    test("waits for the person without permission to install", () async {
      allowed = false;
      await updates.check();
      await updates.installQuietly();
      expect(installs, isEmpty);
      await updates.install();
      expect(state.update, "allow");
    });

    test("tries again without a network and downloads later on Wi-Fi",
        () async {
      online = false;
      await updates.check();
      expect((state.update, asked), ("", 0));
      online = metered = true;
      await updates.check();
      expect((state.update, asked, downloads), ("available", 1, 0));
      metered = false;
      await updates.check();
      expect((state.update, asked, downloads), ("ready", 1, 1));
    });

    test("leaves mobile data to the person", () async {
      metered = true;
      await updates.check();
      expect((state.update, downloads), ("available", 0));
      await updates.install();
      expect((installs.length, downloads), (1, 1));
    });

    test("does not install half a download", () async {
      body = "123";
      await updates.check();
      expect(state.update, "");
      await updates.installQuietly();
      expect(installs, isEmpty);
    });

    test("reports what Android answered", () async {
      await updates.check();
      updates.refused("signatures do not match");
      expect(state.update, "failed");
      await updates.installQuietly();
      expect(installs, isEmpty);
      updates.refused("");
      expect(state.update, "ready");
    });
  });
}
