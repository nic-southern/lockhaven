import "package:lockhaven_app/app_state.dart";
import "package:lockhaven_app/hub.dart";
import "package:lockhaven_app/screens/open_dialog.dart";
import "package:lockhaven_app/session.dart";
import "package:lockhaven_app/theme.dart";
import "package:material_ui/material_ui.dart";

String sessionTitle(HubSession session) => session.devices.length == 1
    ? session.devices.single.name
    : "${session.devices.length} devices";

/// A session of this person that isn't on screen here: what it is, and what
/// can be done with it.
Future<void> showOtherSession(
  BuildContext context,
  AppState state,
  HubSession session,
) =>
    showDialog<void>(
      context: context,
      builder: (dialog) => _OtherSession(context, state, session),
    );

class _OtherSession extends StatelessWidget {
  const _OtherSession(this.parent, this.state, this.session);

  /// Outlives this dialog, for the one that may follow it.
  final BuildContext parent;
  final AppState state;
  final HubSession session;

  void _connect(BuildContext context, Device device) {
    Navigator.of(context).pop();
    if (state.covers(session)) {
      state.join(session, device);
    } else {
      askToOpen(parent, state, device, Service.values.byName(session.service));
    }
  }

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    final quiet = TextStyle(color: colors.onSurfaceVariant);
    final known = {for (final device in state.devices) device.id: device};
    final usable = Service.values.asNameMap().containsKey(session.service);
    final covered = state.covers(session);
    final single =
        session.devices.length == 1 ? known[session.devices.single.id] : null;
    final connect = covered ? "Connect here" : "Open here";
    return Dialog(
      child: Container(
        width: 480,
        padding: EdgeInsets.all(compact(context) ? 16 : 24),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(
              "${session.service.toUpperCase()} to ${sessionTitle(session)}",
              style: Theme.of(context)
                  .textTheme
                  .titleLarge
                  ?.copyWith(fontWeight: FontWeight.w700),
            ),
            const SizedBox(height: 4),
            Text("Open for ${session.tunnels.join(", ")}.", style: quiet),
            if (session.reason.isNotEmpty) ...[
              const SizedBox(height: 16),
              Text(session.reason),
            ],
            const SizedBox(height: 16),
            ListenableBuilder(
              listenable: state,
              builder: (_, _) => Text(
                "${clock(session.expiresAt.difference(state.now))} left",
                style: TextStyle(
                  color: colors.primary,
                  fontWeight: FontWeight.w600,
                  fontFeatures: const [FontFeature.tabularFigures()],
                ),
              ),
            ),
            if (usable && !covered) ...[
              const SizedBox(height: 16),
              Text(
                "This session is not open for the app on $here, so "
                "opening it here starts a new one.",
                style: quiet,
              ),
            ],
            if (session.devices.length > 1) ...[
              const SizedBox(height: 16),
              Flexible(
                child: ListView(
                  shrinkWrap: true,
                  children: [
                    for (final target in session.devices)
                      ListTile(
                        contentPadding: EdgeInsets.zero,
                        title: Text(target.name),
                        trailing: usable && known[target.id] != null
                            ? OutlinedButton(
                                onPressed: () =>
                                    _connect(context, known[target.id]!),
                                child: Text(connect),
                              )
                            : null,
                      ),
                  ],
                ),
              ),
            ],
            const SizedBox(height: 24),
            Row(
              mainAxisAlignment: MainAxisAlignment.end,
              spacing: 8,
              children: [
                OutlinedButton(
                  style: OutlinedButton.styleFrom(
                    foregroundColor: colors.error,
                  ),
                  onPressed: () {
                    Navigator.of(context).pop();
                    state.endOther(session);
                  },
                  child: const Text("End session"),
                ),
                const Spacer(),
                OutlinedButton(
                  onPressed: () => Navigator.of(context).pop(),
                  child: const Text("Close"),
                ),
                if (usable && single != null)
                  FilledButton(
                    autofocus: true,
                    onPressed: () => _connect(context, single),
                    child: Text(connect),
                  ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}
