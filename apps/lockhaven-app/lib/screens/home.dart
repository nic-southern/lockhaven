import "package:flutter/services.dart";
import "package:lockhaven_app/app_state.dart";
import "package:lockhaven_app/hub.dart";
import "package:lockhaven_app/screens/devices.dart";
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

  @override
  void dispose() {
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
                    _open(device, colors, quiet),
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

  Widget _open(Device device, ColorScheme colors, TextStyle? quiet) {
    final links = state.linksFor(device.id);
    final live = links.where((link) => link.live && link.access != null);
    final left = live.isEmpty
        ? null
        : live.map((l) => l.left(state.now)).reduce((a, b) => a < b ? a : b);
    return _Item(
      picked: state.shown == device.id,
      onTap: () => state.show(device.id),
      child: Row(
        children: [
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(device.name, overflow: TextOverflow.ellipsis),
                Text(
                  links.map((link) => link.service.label).join(" and "),
                  style: quiet,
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
      ),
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
