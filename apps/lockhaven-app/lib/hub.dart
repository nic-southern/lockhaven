import "dart:async";
import "dart:convert";
import "dart:io";
import "dart:math";

import "package:http/http.dart" as http;
import "package:url_launcher/url_launcher.dart";

/// A live session as the hub knows it. It can cover several devices.
class HubSession {
  const HubSession({
    required this.groupId,
    required this.service,
    required this.reason,
    required this.expiresAt,
    required this.tunnels,
    required this.devices,
  });

  factory HubSession.fromJson(Map<String, dynamic> json) => HubSession(
        groupId: json["groupId"] as String,
        service: json["serviceType"] as String,
        reason: json["reason"] as String? ?? "",
        expiresAt: DateTime.parse(json["expiresAt"] as String),
        tunnels: (json["tunnels"] as List<dynamic>).cast<String>(),
        devices: [
          for (final row in json["devices"] as List<dynamic>)
            (
              id: row["deviceId"] as String,
              name: row["deviceName"] as String? ?? "",
              address: row["address"] as String,
              port: row["port"] as int,
              throughSsh: row["screenTunnel"] == true,
            ),
        ],
      );

  final String groupId;
  final String service;
  final String reason;
  final DateTime expiresAt;

  /// Names of the VPN profiles that may use it.
  final List<String> tunnels;
  final List<
    ({String id, String name, String address, int port, bool throughSsh})
  >
  devices;
}

/// Something that waits for the person's answer.
class WaitingRequest {
  const WaitingRequest({
    required this.id,
    required this.own,
    required this.title,
    required this.detail,
    required this.reason,
    required this.expiresAt,
  });

  factory WaitingRequest.fromJson(Map<String, dynamic> json) => WaitingRequest(
        id: json["id"] as String,
        own: json["type"] == "session",
        title: json["title"] as String,
        detail: json["detail"] as String? ?? "",
        reason: json["reason"] as String? ?? "",
        expiresAt: DateTime.parse(json["expiresAt"] as String),
      );

  final String id;

  /// Whether Claude asked it for this person. Otherwise somebody else wants
  /// to open a session at a site that approves each one.
  final bool own;
  final String title;
  final String detail;
  final String reason;
  final DateTime expiresAt;
}

class HubException implements Exception {
  HubException(this.message, {this.status});

  final String message;
  final int? status;

  @override
  String toString() => message;
}

class Login {
  const Login({
    required this.hub,
    required this.token,
    required this.expiresAt,
    required this.userId,
    required this.name,
  });

  factory Login.fromJson(Map<String, dynamic> json) => Login(
        hub: json["hub"] as String,
        token: json["token"] as String,
        expiresAt: DateTime.parse(json["expiresAt"] as String),
        userId: json["userId"] as String,
        name: json["name"] as String,
      );

  final String hub;
  final String token;
  final DateTime expiresAt;
  final String userId;
  final String name;

  Map<String, String> toJson() => {
        "hub": hub,
        "token": token,
        "expiresAt": expiresAt.toIso8601String(),
        "userId": userId,
        "name": name,
      };
}

class Device {
  const Device({
    required this.id,
    required this.organizationId,
    required this.name,
    required this.hostname,
    required this.site,
    required this.system,
    required this.assetTag,
    required this.lastSeenAt,
    required this.online,
    required this.infrastructure,
    required this.certificates,
  });

  factory Device.fromJson(Map<String, dynamic> json) {
    final hostname = json["hostname"] as String? ?? "";
    final name = json["displayName"] as String? ?? "";
    final family = json["osFamily"] as String? ?? "";
    final version = json["osVersion"] as String? ?? "";
    final kind =
        family.isEmpty ? "" : family[0].toUpperCase() + family.substring(1);
    return Device(
      id: json["id"] as String,
      organizationId: json["organizationId"] as String,
      name: name.isEmpty ? hostname : name,
      hostname: hostname,
      site: json["siteName"] as String? ?? "No site",
      system: version.toLowerCase().startsWith(family.toLowerCase()) ||
              version.contains(RegExp("[A-Za-z]"))
          ? version
          : "$kind $version".trim(),
      assetTag: json["assetTag"] as String? ?? "",
      lastSeenAt: DateTime.tryParse(json["lastSeenAt"] as String? ?? ""),
      online: json["connectivity"] == "online",
      infrastructure: json["infrastructure"] == true,
      certificates: json["sshCertificatesEnabled"] == true,
    );
  }

  final String id;
  final String organizationId;
  final String name;
  final String hostname;
  final String site;
  final String system;
  final String assetTag;
  final DateTime? lastSeenAt;
  final bool online;
  final bool infrastructure;
  final bool certificates;

  bool matches(String query) => "$name $hostname $site $assetTag"
      .toLowerCase()
      .contains(query.trim().toLowerCase());
}

class Access {
  const Access({
    required this.groupId,
    required this.expiresAt,
    required this.address,
    required this.port,
    this.throughSsh = false,
  });

  final String groupId;
  final DateTime expiresAt;
  final String address;
  final int port;

  /// Whether the port is for SSH, which leads on to the screen.
  final bool throughSsh;

  Access until(DateTime end) => Access(
        groupId: groupId,
        expiresAt: end,
        address: address,
        port: port,
        throughSsh: throughSsh,
      );
}

/// The hub accepted the request but a person has to approve it first.
class NeedsApproval implements Exception {}

class Hub {
  Hub(this.login, {http.Client? client}) : _http = client ?? http.Client();

  final Login login;
  final http.Client _http;

  static const _timeout = Duration(seconds: 20);

  Map<String, String> get _headers => {
        "Accept": "application/json",
        "Content-Type": "application/json",
        "Authorization": "Bearer ${login.token}",
      };

  Future<dynamic> _read(String procedure, [Object? input]) => _call(
        () => _http.get(
          Uri.parse("${login.hub}/api/trpc/$procedure").replace(
            queryParameters:
                input == null ? null : {"input": jsonEncode(input)},
          ),
          headers: _headers,
        ),
      );

  Future<dynamic> _write(String procedure, Object input) => _call(
        () => _http.post(
          Uri.parse("${login.hub}/api/trpc/$procedure"),
          headers: _headers,
          body: jsonEncode(input),
        ),
      );

  static Future<dynamic> _call(Future<http.Response> Function() send) async {
    final response = await _reach(send);
    final body = _object(response.body);
    if (response.statusCode >= 400 || body == null) {
      final error = body?["error"];
      final message = error is Map ? error["message"] : null;
      throw HubException(
        message is String && message.isNotEmpty
            ? message
            : "The Console could not do that (${response.statusCode}).",
        status: response.statusCode,
      );
    }
    return (body["result"] as Map<String, dynamic>?)?["data"];
  }

  static Future<http.Response> _reach(
    Future<http.Response> Function() send,
  ) async {
    try {
      return await send().timeout(_timeout);
    } on Exception {
      throw HubException("The Console did not answer. Check your connection.");
    }
  }

  static Map<String, dynamic>? _object(String body) {
    try {
      return jsonDecode(body) as Map<String, dynamic>;
    } catch (_) {
      return null;
    }
  }

  Future<List<Device>> devices() async => [
        for (final row in await _read("devices.list") as List<dynamic>)
          if ((row as Map<String, dynamic>)["archivedAt"] == null)
            Device.fromJson(row),
      ];

  /// The person's own working tunnels with this name.
  Future<List<({String id, String organizationId})>> tunnels(
    String label,
  ) async =>
      [
        for (final row in await _read("adminVpn.list") as List<dynamic>)
          if (row["isOwnProfile"] == true &&
              row["revokedAt"] == null &&
              row["label"] == label)
            (
              id: row["id"] as String,
              organizationId: row["organizationId"] as String,
            ),
      ];

  Future<({String id, String config})> createTunnel(
    String organizationId,
    String label,
  ) async =>
      _tunnel(
        await _write("adminVpn.create", {
          "organizationId": organizationId,
          "label": label,
        }),
      );

  /// New keys for a tunnel; the old ones stop working.
  Future<({String id, String config})> reissueTunnel(String id) async =>
      _tunnel(await _write("adminVpn.reissue", {"id": id}));

  static ({String id, String config}) _tunnel(dynamic data) => (
        id: data["profile"]["id"] as String,
        config: data["config"] as String,
      );

  /// Limits a tunnel to devices with a live session.
  Future<void> requireSessions(String id) =>
      _write("adminVpn.update", {"id": id, "requireSessions": true});

  Future<Access> start({
    required String service,
    required Device device,
    required String tunnelId,
    required int minutes,
    required String reason,
  }) async {
    final data = await _write("accessSessions.start", {
      "serviceType": service,
      "target": {
        "kind": "devices",
        "deviceIds": [device.id],
      },
      "adminProfileId": tunnelId,
      "minutes": minutes,
      "reason": reason,
      "screenTunnel": true,
    }) as Map<String, dynamic>;
    if (data["status"] == "pending_approval") throw NeedsApproval();
    final row = (data["devices"] as List<dynamic>).firstOrNull;
    if (row == null) {
      throw HubException("The Console could not open this device.");
    }
    return Access(
      groupId: data["groupId"] as String,
      expiresAt: DateTime.parse(data["expiresAt"] as String),
      address: row["address"] as String,
      port: row["port"] as int,
      throughSsh: row["screenTunnel"] == true,
    );
  }

  /// The person's own live sessions, wherever they were started.
  Future<List<HubSession>> sessions() async => [
        for (final row in await _read("accessSessions.active") as List<dynamic>)
          if (row["isOwn"] == true)
            HubSession.fromJson(row as Map<String, dynamic>),
      ];

  Future<DateTime> extend(String groupId, int minutes) async {
    final data = await _write("accessSessions.extend", {
      "groupId": groupId,
      "minutes": minutes,
    });
    return DateTime.parse(data["expiresAt"] as String);
  }

  Future<void> end(String groupId) =>
      _write("accessSessions.end", {"groupId": groupId});

  /// Certificates for a session, and the accounts they can sign in as.
  Future<({List<String> certificates, List<String> users})> certificates(
    String groupId,
    String publicKey,
  ) async {
    final data = await _write("accessSessions.sshCertificate", {
      "groupId": groupId,
      "publicKey": publicKey,
    });
    return (
      certificates: (data["certificates"] as List<dynamic>).cast<String>(),
      users: (data["loginUsers"] as List<dynamic>? ?? const []).cast<String>(),
    );
  }

  /// The VNC password the Console has saved for a device in this session, or
  /// null when it has none.
  Future<String?> screenPassword(String groupId, String deviceId) async {
    final data = await _write("accessSessions.screenPassword", {
      "groupId": groupId,
      "deviceId": deviceId,
    });
    return data["password"] as String?;
  }

  /// The list of requests, now and each time it changes. The Console repeats
  /// it about once a minute, so silence means the connection is gone.
  Stream<List<WaitingRequest>> requests() async* {
    final ask = http.Request("GET", Uri.parse("${login.hub}/api/app/requests"))
      ..headers.addAll(_headers)
      ..headers["Accept"] = "text/event-stream";
    final response = await _http.send(ask).timeout(_timeout);
    if (response.statusCode != 200) {
      throw HubException("No requests", status: response.statusCode);
    }
    final lines = response.stream
        .timeout(const Duration(seconds: 150))
        .transform(utf8.decoder)
        .transform(const LineSplitter());
    await for (final line in lines) {
      if (!line.startsWith("data: ")) continue;
      final body = _object(line.substring(6));
      if (body == null) continue;
      yield [
        for (final row in body["requests"] as List<dynamic>)
          WaitingRequest.fromJson(row as Map<String, dynamic>),
      ];
    }
  }

  Future<void> answer(WaitingRequest request, {required bool yes}) => _write(
        request.own ? "sessionApprovals.decide" : "accessRequests.decide",
        {"id": request.id, "decision": yes ? "approved" : "denied"},
      );

  /// Lets a phone hear about requests after the sign-in has run out. The
  /// token can't do anything else.
  Future<({String id, String token})> addPhone(String label) async {
    final data = await _write("sessionApprovals.addPhone", {"label": label});
    return (id: data["id"] as String, token: data["token"] as String);
  }

  Future<List<String>> phones() async {
    final data = await _read("sessionApprovals.settings");
    return [
      for (final row in data["phones"] as List<dynamic>) row["id"] as String,
    ];
  }

  Future<void> removePhone(String id) =>
      _write("sessionApprovals.removePhone", {"id": id});

  Future<void> signOut() => _reach(
        () => _http.post(
          Uri.parse("${login.hub}/api/field/auth/revoke"),
          headers: _headers,
          body: "{}",
        ),
      );

  void close() => _http.close();
}

/// Turns what the person typed into a Console address, or null if it isn't one.
String? hubAddress(String typed) {
  var text = typed.trim().replaceAll(RegExp(r"/+$"), "");
  if (text.isEmpty) return null;
  if (!text.contains("://")) text = "https://$text";
  final uri = Uri.tryParse(text);
  if (uri == null || uri.host.isEmpty) return null;
  // Without encryption the login could be read on the way.
  final local = uri.host == "127.0.0.1" || uri.host == "localhost";
  if (!uri.isScheme("https") && !(uri.isScheme("http") && local)) return null;
  return uri.origin;
}

/// How a workspace is shown to the person: its address, without https.
String workspaceName(String hub) =>
    hub.startsWith("https://") ? hub.substring(8) : hub;

/// A sign-in that finishes in the person's browser, where their passkey works.
class BrowserSignIn {
  BrowserSignIn(this.hub);

  final String hub;
  final _code = Completer<String>();
  HttpServer? _server;

  Future<Login> run() async {
    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    _server = server;
    final random = Random.secure();
    final state = base64UrlEncode(
      List.generate(24, (_) => random.nextInt(256)),
    ).replaceAll("=", "");
    server.listen((request) => _answer(request, state));
    try {
      final page = Uri.parse("$hub/field/auth").replace(
        queryParameters: {
          "redirect_uri": "http://127.0.0.1:${server.port}/callback",
          "state": state,
        },
      );
      if (!await launchUrl(
        page,
        // On a phone the browser opens on top of the app, not instead of it.
        mode: Platform.isAndroid
            ? LaunchMode.inAppBrowserView
            : LaunchMode.externalApplication,
      )) {
        throw HubException("Could not open your browser.");
      }
      final code = await _code.future.timeout(
        const Duration(minutes: 5),
        onTimeout: () => throw HubException("Sign-in took too long."),
      );
      return await _exchange(code);
    } finally {
      await server.close(force: true);
    }
  }

  static const _closeTab =
      "<p>Go back to Keyonloan. You can close this tab.</p>";
  static const _backToApp = "<meta name=viewport content='width=device-width'>"
      "<p><a href='lockhaven://signed-in' style='display:inline-block;"
      "padding:.9rem 1.4rem;border-radius:8px;background:#006a63;color:#fff;"
      "text-decoration:none'>Back to Keyonloan</a></p>";

  void cancel() {
    if (!_code.isCompleted) {
      _code.completeError(HubException("Sign-in was cancelled."));
    }
    unawaited(_server?.close(force: true));
  }

  Future<void> _answer(HttpRequest request, String state) async {
    final query = request.uri.queryParameters;
    final code = query["code"] ?? "";
    // Anything on this computer can call this port, so only our own state
    // counts.
    final ours = request.uri.path == "/callback" &&
        query["state"] == state &&
        code.isNotEmpty;
    request.response
      ..statusCode = ours ? 200 : 404
      ..headers.contentType = ContentType.html
      ..write(
        ours
            ? "<!doctype html><title>Signed in</title>"
                "<body style='font-family:sans-serif;padding:2rem'>"
                "<h1>You're signed in</h1>"
                "${Platform.isAndroid ? _backToApp : _closeTab}"
            : "Not found",
      );
    await request.response.close();
    if (ours && !_code.isCompleted) _code.complete(code);
  }

  Future<Login> _exchange(String code) async {
    final response = await Hub._reach(
      () => http.post(
        Uri.parse("$hub/api/field/auth/exchange"),
        headers: {"Content-Type": "application/json"},
        body: jsonEncode({"code": code}),
      ),
    );
    final body = Hub._object(response.body);
    if (response.statusCode >= 400 || body == null) {
      throw HubException("Sign-in could not be finished. Try again.");
    }
    final user = body["user"] as Map<String, dynamic>;
    return Login(
      hub: hub,
      token: body["token"] as String,
      expiresAt: DateTime.parse(body["expiresAt"] as String),
      userId: user["id"] as String,
      name: user["name"] as String? ?? user["email"] as String? ?? "",
    );
  }
}
