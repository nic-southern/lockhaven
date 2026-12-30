import "package:lockhaven_app/app_state.dart";
import "package:lockhaven_app/hub.dart";
import "package:lockhaven_app/theme.dart";
import "package:material_ui/material_ui.dart";

/// What waits for an answer, above the device list. Takes no room when there
/// is nothing.
class RequestCards extends StatelessWidget {
  const RequestCards(this.state, {super.key});

  final AppState state;

  @override
  Widget build(BuildContext context) {
    final waiting = state.requests.waiting(state.now);
    final offer = state.requests.offerAlerts;
    if (waiting.isEmpty && !offer) return const SizedBox.shrink();
    return ConstrainedBox(
      constraints: BoxConstraints(
        maxHeight: MediaQuery.sizeOf(context).height * 0.6,
      ),
      child: ListView(
        shrinkWrap: true,
        padding: const EdgeInsets.fromLTRB(20, 16, 20, 0),
        children: [
          for (final request in waiting)
            _RequestCard(state, request, key: ValueKey(request.id)),
          if (offer) _Offer(state),
        ],
      ),
    );
  }
}

void _tell(BuildContext context, String? problem) {
  if (problem == null) return;
  ScaffoldMessenger.of(context)
      .showSnackBar(SnackBar(content: Text(problem)));
}

Future<void> _setAlerts(
  BuildContext context,
  AppState state, {
  required bool on,
}) async {
  final problem = await state.setAlerts(on);
  if (context.mounted) _tell(context, problem);
}

class _Frame extends StatelessWidget {
  const _Frame({required this.children, required this.buttons});

  final List<Widget> children;
  final List<Widget> buttons;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    return Container(
      margin: const EdgeInsets.only(bottom: 12),
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: colors.surfaceContainerLowest,
        border: Border.all(color: colors.primary),
        borderRadius: BorderRadius.circular(12),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          ...children,
          const SizedBox(height: 12),
          Align(
            alignment: Alignment.centerRight,
            child: Wrap(spacing: 8, runSpacing: 8, children: buttons),
          ),
        ],
      ),
    );
  }
}

class _RequestCard extends StatelessWidget {
  const _RequestCard(this.state, this.request, {super.key});

  final AppState state;
  final WaitingRequest request;

  Future<void> _answer(BuildContext context, {required bool yes}) async {
    final problem = await state.answer(request, yes: yes);
    if (context.mounted) _tell(context, problem);
  }

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    final quiet = TextStyle(color: colors.onSurfaceVariant);
    final busy = state.requests.answering(request);
    return _Frame(
      buttons: [
        OutlinedButton(
          onPressed: busy ? null : () => _answer(context, yes: false),
          child: const Text("Decline"),
        ),
        FilledButton(
          onPressed: busy ? null : () => _answer(context, yes: true),
          child: const Text("Approve"),
        ),
      ],
      children: [
        Text(
          request.title,
          style: const TextStyle(fontWeight: FontWeight.w600),
        ),
        if (request.detail.isNotEmpty) ...[
          const SizedBox(height: 4),
          Text(request.detail),
        ],
        if (request.reason.isNotEmpty) ...[
          const SizedBox(height: 4),
          Text(request.reason, style: quiet),
        ],
        const SizedBox(height: 4),
        Text(
          "Expires in ${clock(request.expiresAt.difference(state.now))}",
          style: quiet.copyWith(
            fontFeatures: const [FontFeature.tabularFigures()],
          ),
        ),
      ],
    );
  }
}

class _Offer extends StatelessWidget {
  const _Offer(this.state);

  final AppState state;

  @override
  Widget build(BuildContext context) => _Frame(
        buttons: [
          OutlinedButton(
            onPressed: state.requests.declineAlerts,
            child: const Text("Not now"),
          ),
          FilledButton(
            onPressed: () => _setAlerts(context, state, on: true),
            child: const Text("Turn on"),
          ),
        ],
        children: const [
          Text(
            "Get approval requests as notifications",
            style: TextStyle(fontWeight: FontWeight.w600),
          ),
          SizedBox(height: 4),
          Text(
            "The app then stays connected to your Console in the background. "
            "Android will ask you to allow that.",
          ),
        ],
      );
}

/// Turns notifications on this phone on and off, in the drawer.
class AlertsSwitch extends StatelessWidget {
  const AlertsSwitch(this.state, {super.key});

  final AppState state;

  @override
  Widget build(BuildContext context) {
    if (state.requests.alerts == null) return const SizedBox.shrink();
    return SwitchListTile(
      contentPadding: const EdgeInsets.symmetric(horizontal: 10),
      title: const Text("Approval notifications"),
      value: state.requests.alertsOn,
      onChanged: state.login == null
          ? null
          : (on) => _setAlerts(context, state, on: on),
    );
  }
}
