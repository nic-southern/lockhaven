import "package:lockhaven_app/app_state.dart";
import "package:lockhaven_app/hub.dart";
import "package:lockhaven_app/screens/open_dialog.dart";
import "package:lockhaven_app/session.dart";
import "package:lockhaven_app/theme.dart";
import "package:material_ui/material_ui.dart";

enum _Filter {
  all("All"),
  recent("Recent"),
  online("Online"),
  infrastructure("Infrastructure");

  const _Filter(this.label);

  final String label;
}

class DevicesScreen extends StatefulWidget {
  const DevicesScreen(this.state, {required this.search, super.key});

  final AppState state;
  final FocusNode search;

  @override
  State<DevicesScreen> createState() => _DevicesScreenState();
}

class _DevicesScreenState extends State<DevicesScreen> {
  final _query = TextEditingController();
  _Filter _filter = _Filter.all;

  @override
  void dispose() {
    _query.dispose();
    super.dispose();
  }

  List<Device> _visible() {
    final state = widget.state;
    final recent = state.settings.recent;
    final found = [
      for (final device in state.devices)
        if (device.matches(_query.text) &&
            switch (_filter) {
              _Filter.all => true,
              _Filter.recent => recent.contains(device.id),
              _Filter.online => device.online,
              _Filter.infrastructure => device.infrastructure,
            })
          device,
    ];
    if (_filter == _Filter.recent) {
      found.sort(
        (a, b) => recent.indexOf(a.id).compareTo(recent.indexOf(b.id)),
      );
    }
    return found;
  }

  @override
  Widget build(BuildContext context) {
    final state = widget.state;
    final colors = Theme.of(context).colorScheme;
    final devices = _visible();
    final grouped = _filter != _Filter.recent;
    final rows = <Widget>[];
    for (var i = 0; i < devices.length; i++) {
      final device = devices[i];
      if (grouped && (i == 0 || devices[i - 1].site != device.site)) {
        rows.add(_SiteName(device.site));
      }
      rows.add(_DeviceRow(state, device));
    }
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(20, 16, 20, 12),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            spacing: 12,
            children: [
              TextField(
                controller: _query,
                focusNode: widget.search,
                autofocus: true,
                onChanged: (_) => setState(() {}),
                decoration: InputDecoration(
                  hintText: "Find a device, site or asset tag",
                  suffixIcon: Padding(
                    padding: const EdgeInsets.only(right: 12),
                    child: Align(
                      widthFactor: 1,
                      child: Text(
                        "Ctrl K",
                        style: Theme.of(context)
                            .textTheme
                            .bodySmall
                            ?.copyWith(color: colors.onSurfaceVariant),
                      ),
                    ),
                  ),
                ),
              ),
              Wrap(
                spacing: 8,
                runSpacing: 8,
                children: [
                  for (final filter in _Filter.values)
                    Choice(
                      label: filter.label,
                      picked: filter == _filter,
                      onTap: () => setState(() => _filter = filter),
                    ),
                ],
              ),
              if (state.devicesError.isNotEmpty)
                Row(
                  children: [
                    Expanded(
                      child: Text(
                        state.devicesError,
                        style: TextStyle(color: colors.error),
                      ),
                    ),
                    OutlinedButton(
                      onPressed: state.refresh,
                      child: const Text("Try again"),
                    ),
                  ],
                ),
            ],
          ),
        ),
        Expanded(
          child: rows.isEmpty
              ? Center(
                  child: Text(
                    state.loadingDevices && state.devices.isEmpty
                        ? "Loading devices"
                        : "No devices found",
                    style: TextStyle(color: colors.onSurfaceVariant),
                  ),
                )
              : ListView.builder(
                  itemCount: rows.length,
                  itemBuilder: (_, index) => rows[index],
                ),
        ),
      ],
    );
  }
}

class _SiteName extends StatelessWidget {
  const _SiteName(this.name);

  final String name;

  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.fromLTRB(20, 16, 20, 8),
        child: Text(
          name,
          style: TextStyle(
            fontWeight: FontWeight.w600,
            color: Theme.of(context).colorScheme.onSurfaceVariant,
          ),
        ),
      );
}

class _DeviceRow extends StatelessWidget {
  const _DeviceRow(this.state, this.device);

  final AppState state;
  final Device device;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    final quiet = TextStyle(color: colors.onSurfaceVariant, fontSize: 13);
    final live = state.linksFor(device.id).where((link) => link.live);
    final left = live
        .where((link) => link.access != null)
        .map((link) => link.left(state.now))
        .fold<Duration?>(null, (a, b) => a == null || b < a ? b : a);
    return Container(
      height: 56,
      padding: const EdgeInsets.symmetric(horizontal: 20),
      decoration: BoxDecoration(
        color: live.isEmpty ? null : colors.secondaryContainer,
        border: Border(top: BorderSide(color: colors.outlineVariant)),
      ),
      child: Row(
        children: [
          Container(
            width: 8,
            height: 8,
            decoration: BoxDecoration(
              color: device.online ? online : offline,
              shape: BoxShape.circle,
            ),
          ),
          const SizedBox(width: 16),
          Expanded(
            flex: 3,
            child: Column(
              mainAxisAlignment: MainAxisAlignment.center,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(device.name, overflow: TextOverflow.ellipsis),
                Text(
                  device.system,
                  style: quiet,
                  overflow: TextOverflow.ellipsis,
                ),
              ],
            ),
          ),
          Expanded(
            flex: 2,
            child: Text(
              live.isNotEmpty
                  ? left == null
                      ? "Opening"
                      : "Open, ${clock(left)} left"
                  : device.online
                      ? "Online"
                      : ago(device.lastSeenAt, state.now),
              style: live.isEmpty
                  ? quiet
                  : TextStyle(
                      color: colors.primary,
                      fontWeight: FontWeight.w600,
                    ),
              overflow: TextOverflow.ellipsis,
            ),
          ),
          if (live.isNotEmpty)
            FilledButton(
              onPressed: () => state.show(device.id),
              child: const Text("Go to session"),
            )
          else
            for (final service in Service.values)
              Padding(
                padding: const EdgeInsets.only(left: 8),
                child: OutlinedButton(
                  onPressed: device.online
                      ? () => askToOpen(context, state, device, service)
                      : null,
                  child: Text(service.label),
                ),
              ),
        ],
      ),
    );
  }
}
