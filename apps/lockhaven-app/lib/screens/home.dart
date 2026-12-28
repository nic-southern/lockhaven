import "package:flutter/services.dart";
import "package:lockhaven_app/app_state.dart";
import "package:lockhaven_app/hub.dart";
import "package:lockhaven_app/screens/devices.dart";
import "package:lockhaven_app/screens/open_dialog.dart";
import "package:lockhaven_app/screens/other_session.dart";
import "package:lockhaven_app/screens/session.dart";
import "package:lockhaven_app/theme.dart";
import "package:material_ui/material_ui.dart";

class HomeScreen extends StatefulWidget {
  const HomeScreen(this.state, {super.key});

  final AppState state;

  @override
  State<HomeScreen> createState() => _HomeScreenState();
}

class _HomeScreenState extends State<HomeScreen> {
  final _search = FocusNode();
  bool _asking = false;

  @override
  void initState() {
    super.initState();
    widget.state.addListener(_followLink);
    WidgetsBinding.instance.addPostFrameCallback((_) => _followLink());
  }

  /// Shows what a link from the Console asked for. It never connects without
  /// the person, because any website can open such a link.
  Future<void> _followLink() async {
    if (_asking || !mounted) return;
    final state = widget.state;
    final asked = state.takeAsked();
    final problem = state.takeLinkProblem();
    if (problem != null) {
      ScaffoldMessenger.of(context)
          .showSnackBar(SnackBar(content: Text(problem)));
    }
    if (asked == null) return;
    final (device, service) = asked;
    if (state.openLink(device.id, service) != null) {
      return state.show(device.id);
    }
    _asking = true;
    await askToOpen(context, state, device, service, again: true);
    _asking = false;
  }

  @override
  void dispose() {
    widget.state.removeListener(_followLink);
    _search.dispose();
    super.dispose();
  }

  void _find() {
    widget.state.show(null);
    WidgetsBinding.instance
        .addPostFrameCallback((_) => _search.requestFocus());
  }

  @override
  Widget build(BuildContext context) {
    final state = widget.state;
    final open = state.openDevices;
    return CallbackShortcuts(
      bindings: {
        const SingleActivator(LogicalKeyboardKey.keyK, control: true): _find,
      },
      child: Scaffold(
        body: Row(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            SizedBox(width: 216, child: _Sidebar(state)),
            const VerticalDivider(),
            Expanded(
              // Every session stays built, so terminals and screens keep
              // their place while another one is on screen.
              child: IndexedStack(
                index: 1 + open.indexWhere((d) => d.id == state.shown),
                sizing: StackFit.expand,
                children: [
                  DevicesScreen(state, search: _search),
                  for (final device in open)
                    ExcludeFocus(
                      key: ValueKey(device.id),
                      excluding: device.id != state.shown,
                      child: SessionScreen(state, device),
                    ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _Sidebar extends StatelessWidget {
  const _Sidebar(this.state);

  final AppState state;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    final text = Theme.of(context).textTheme;
    final quiet = text.bodySmall?.copyWith(color: colors.onSurfaceVariant);
    final login = state.login;
    return ColoredBox(
      color: colors.surfaceContainer,
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 20),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 10),
              child: Text(
                "Lockhaven",
                style: text.titleMedium?.copyWith(fontWeight: FontWeight.w700),
              ),
            ),
            const SizedBox(height: 16),
            _Item(
              picked: state.shown == null,
              onTap: () => state.show(null),
              child: Text(
                "Devices",
                style: TextStyle(
                  fontWeight: FontWeight.w500,
                  color: state.shown == null ? colors.primary : null,
                ),
              ),
            ),
            Expanded(
              child: ListView(
                children: [
                  if (state.openDevices.isNotEmpty)
                    Padding(
                      padding: const EdgeInsets.fromLTRB(10, 24, 10, 6),
                      child: Text(
                        "Open now",
                        style: quiet?.copyWith(fontWeight: FontWeight.w600),
                      ),
                    ),
                  for (final device in state.openDevices)
                    _open(device),
                  if (state.otherSessions.isNotEmpty)
                    Padding(
                      padding: const EdgeInsets.fromLTRB(10, 24, 10, 6),
                      child: Text(
                        "Your other sessions",
                        style: quiet?.copyWith(fontWeight: FontWeight.w600),
                      ),
                    ),
                  for (final session in state.otherSessions)
                    _Item(
                      picked: false,
                      onTap: () => showOtherSession(context, state, session),
                      child: _Row(
                        title: sessionTitle(session),
                        detail: session.service.toUpperCase(),
                        left: session.expiresAt.difference(state.now),
                      ),
                    ),
                ],
              ),
            ),
            if (state.keyringMissing)
              Padding(
                padding: const EdgeInsets.fromLTRB(10, 0, 10, 12),
                child: Text(
                  "No system keyring found, so you'll sign in again next time.",
                  style: quiet,
                ),
              ),
            if (login != null)
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: 10),
                child: Text(
                  "Signed in until "
                  "${TimeOfDay.fromDateTime(login.expiresAt.toLocal()).format(context)}",
                  style: quiet,
                ),
              ),
            Align(
              alignment: Alignment.centerLeft,
              child: TextButton(
                onPressed: login == null
                    ? () => state.signIn(state.settings.hub)
                    : state.signOut,
                child: Text(login == null ? "Sign in again" : "Sign out"),
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _open(Device device) {
    final links = state.linksFor(device.id);
    final live = links.where((link) => link.live && link.access != null);
    final left = live.isEmpty
        ? null
        : live.map((l) => l.left(state.now)).reduce((a, b) => a < b ? a : b);
    return _Item(
      picked: state.shown == device.id,
      onTap: () => state.show(device.id),
      child: _Row(
        title: device.name,
        detail: links.map((link) => link.service.label).join(" and "),
        left: left,
      ),
    );
  }
}

class _Row extends StatelessWidget {
  const _Row({required this.title, required this.detail, required this.left});

  final String title;
  final String detail;
  final Duration? left;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final colors = theme.colorScheme;
    final left = this.left;
    return Row(
      spacing: 8,
      children: [
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(title, maxLines: 2, overflow: TextOverflow.ellipsis),
              Text(
                detail,
                style: theme.textTheme.bodySmall
                    ?.copyWith(color: colors.onSurfaceVariant),
              ),
            ],
          ),
        ),
        if (left != null)
          Text(
            clock(left),
            style: TextStyle(
              color: left.inMinutes < 5 ? colors.error : colors.primary,
              fontWeight: FontWeight.w600,
              fontFeatures: const [FontFeature.tabularFigures()],
            ),
          ),
      ],
    );
  }
}

class _Item extends StatelessWidget {
  const _Item({required this.picked, required this.onTap, required this.child});

  final bool picked;
  final VoidCallback onTap;
  final Widget child;

  @override
  Widget build(BuildContext context) => Semantics(
        selected: picked,
        button: true,
        child: Material(
          color: picked
              ? Theme.of(context).colorScheme.secondaryContainer
              : Colors.transparent,
          borderRadius: BorderRadius.circular(8),
          clipBehavior: Clip.antiAlias,
          child: InkWell(
            onTap: onTap,
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 9),
              child: child,
            ),
          ),
        ),
      );
}
