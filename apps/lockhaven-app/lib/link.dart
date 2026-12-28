import "package:lockhaven_app/session.dart";

final _uuid = RegExp(
  r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
);

/// A `lockhaven://connect` link from the Console. Any website can open one, so
/// it only names a device: the app still asks before it connects, and never
/// takes an address, a user or a session from it.
class ConnectLink {
  const ConnectLink(this.hub, this.deviceId, this.service);

  /// Null when [text] isn't a complete link.
  static ConnectLink? parse(String text) {
    final uri = Uri.tryParse(text);
    if (uri == null || uri.scheme != "lockhaven" || uri.host != "connect") {
      return null;
    }
    final Map<String, String> fields;
    try {
      fields = uri.queryParameters;
    } on Object {
      return null;
    }
    final service = Service.values.asNameMap()[fields["service"]];
    final device = fields["device"]?.toLowerCase() ?? "";
    final hub = Uri.tryParse(fields["hub"] ?? "");
    if (service == null || hub == null || !_uuid.hasMatch(device)) return null;
    if (!const ["https", "http"].contains(hub.scheme) || hub.host.isEmpty) {
      return null;
    }
    return ConnectLink(hub.origin, device, service);
  }

  final String hub;
  final String deviceId;
  final Service service;
}
