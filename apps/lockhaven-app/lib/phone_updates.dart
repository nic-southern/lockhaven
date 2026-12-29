import "dart:async";
import "dart:convert";
import "dart:io";

import "package:flutter/services.dart";
import "package:http/http.dart" as http;
import "package:lockhaven_app/app_state.dart";

/// A version of the app on the releases page.
typedef Release = ({int code, Uri url, int size});

/// The newest Android version in GitHub's list of releases, or null. Their tags
/// look like `app-v0.1.57`, and the last number is Android's version code.
Release? newestRelease(Object? releases) {
  Release? newest;
  for (final release in releases as List<dynamic>) {
    if (release
        case {
          "tag_name": final String tag,
          "draft": false,
          "prerelease": false,
          "assets": final List<dynamic> assets,
        }) {
      final match = RegExp(r"^app-v\d+\.\d+\.(\d+)$").firstMatch(tag);
      if (match == null) continue;
      final code = int.parse(match[1]!);
      if (code <= (newest?.code ?? 0)) continue;
      for (final asset in assets) {
        if (asset
            case {
              "name": final String name,
              "size": final int size,
              "browser_download_url": final String url,
            } when name.endsWith("-arm64.apk")) {
          newest = (code: code, url: Uri.parse(url), size: size);
        }
      }
    }
  }
  return newest;
}

/// Looks for a newer version, downloads it, and has Android install it while
/// no session is open.
class PhoneUpdates {
  PhoneUpdates(
    this._state,
    this._folder, {
    http.Client? client,
    this.feed = const String.fromEnvironment("UPDATE_FEED"),
  }) : _client = client ?? http.Client();

  /// Where GitHub lists the releases. Empty in builds that can't be updated
  /// this way, because only the published ones share a signing key.
  final String feed;
  static const _every = Duration(hours: 6);

  /// How soon to try again without a network, or on mobile data.
  static const _soon = Duration(minutes: 10);
  static const _channel = MethodChannel("lockhaven/phone");

  final AppState _state;
  final Directory _folder;
  final http.Client _client;
  Release? _release;
  File? _ready;
  DateTime? _asked;

  /// Set once Android turned this version down, so only the button retries.
  bool _refused = false;
  bool _busy = false;

  void start() {
    if (feed.isEmpty) return;
    _state.installUpdate = install;
    unawaited(check());
    Timer.periodic(_soon, (_) => unawaited(check()));
  }

  Future<void> check() async {
    if (_busy) return;
    _busy = true;
    try {
      final asked = _asked;
      if (asked == null || DateTime.now().difference(asked) >= _every) {
        await _ask();
      }
      final found = _release;
      if (found == null || _ready != null) return;
      if (await _channel.invokeMethod<bool>("update.metered") ?? true) {
        // The person decides about mobile data.
        _state.setUpdate("available");
        return;
      }
      await _download(found);
      _state.setUpdate("ready");
    } on Exception {
      // Tried again later.
    } finally {
      _busy = false;
    }
  }

  Future<void> _ask() async {
    final answer = await _client.get(
      Uri.parse("$feed?per_page=50"),
      headers: {"accept": "application/vnd.github+json"},
    ).timeout(const Duration(seconds: 30));
    if (answer.statusCode != 200) {
      throw HttpException("GitHub answered ${answer.statusCode}");
    }
    final found = newestRelease(jsonDecode(answer.body));
    final version = await _channel.invokeMethod<int>("update.version") ?? 0;
    _asked = DateTime.now();
    if (found == null || found.code <= version) {
      _release = _ready = null;
      _state.setUpdate("");
      if (_folder.existsSync()) await _folder.delete(recursive: true);
    } else if (found.code != _release?.code) {
      _release = found;
      _ready = null;
      _refused = false;
    }
  }

  Future<File> _download(Release release) async {
    final file = File("${_folder.path}/${release.code}.apk");
    if (file.existsSync() && file.lengthSync() == release.size) {
      return _ready = file;
    }
    if (_folder.existsSync()) await _folder.delete(recursive: true);
    await _folder.create(recursive: true);
    final answer = await _client.send(http.Request("GET", release.url));
    if (answer.statusCode != 200) {
      throw HttpException("GitHub answered ${answer.statusCode}");
    }
    await answer.stream
        .timeout(const Duration(minutes: 1))
        .pipe(file.openWrite());
    if (file.lengthSync() != release.size) {
      throw const HttpException("The download is incomplete");
    }
    return _ready = file;
  }

  /// Installs the update for the person who pressed the button.
  Future<void> install() async {
    final release = _release;
    if (_busy || release == null) return;
    _busy = true;
    _state.setUpdate("installing");
    try {
      final file = await _download(release);
      final started = await _install(file, quiet: false);
      if (!started) _state.setUpdate("allow");
    } on Exception {
      _state.setUpdate("failed");
    } finally {
      _busy = false;
    }
  }

  /// Installs a downloaded update once the person leaves the app, if Android
  /// allows that without asking and nothing is open.
  Future<void> installQuietly() async {
    final file = _ready;
    if (_busy || _refused || file == null || _state.busy) return;
    try {
      if (await _channel.invokeMethod<bool>("update.quiet") ?? false) {
        await _install(file, quiet: true);
      }
    } on Exception {
      // The button is still there.
    }
  }

  Future<bool> _install(File file, {required bool quiet}) async =>
      await _channel.invokeMethod<bool>(
        "update.install",
        {"path": file.path, "quiet": quiet},
      ) ??
      false;

  /// Android's answer when it didn't install. Empty when the person said no.
  void refused(String why) {
    _refused = true;
    _state.setUpdate(why.isEmpty ? "ready" : "failed");
  }
}
