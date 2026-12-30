import "package:flutter/services.dart";
import "package:lockhaven_app/app_state.dart";
import "package:lockhaven_app/hub.dart";
import "package:lockhaven_app/screens/devices.dart";
import "package:lockhaven_app/screens/open_dialog.dart";
import "package:lockhaven_app/screens/other_session.dart";
import "package:lockhaven_app/screens/requests.dart";
import "package:lockhaven_app/screens/session.dart";
import "package:lockhaven_app/screens/update_note.dart";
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
  final _pages = GlobalKey();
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
    WidgetsBinding.instance.addPostFrameCallback((_) => _search.requestFocus());
  }

  @override
  Widget build(BuildContext context) {
    final state = widget.state;
    final open = state.openDevices;
    final small = compact(context);
    // Every session stays built, so terminals and screens keep their place
    // while another one is on screen.
    final pages = IndexedStack(
      key: _pages,
      index: 1 + open.indexWhere((d) => d.id == state.shown),
      sizing: StackFit.expand,
      children: [
        Column(
          children: [
            if (small) _Header(state),
            Expanded(child: DevicesScreen(state, search: _search)),
          ],
        ),
        for (final device in open)
          ExcludeFocus(
            key: ValueKey(device.id),
            excluding: device.id != state.shown,
            child: SessionScreen(state, device),
          ),
      ],
    );
    return PopScope(
      canPop: !small || state.shown == null,
      onPopInvokedWithResult: (popped, _) {
        if (!popped) state.show(null);
      },
      child: CallbackShortcuts(
        bindings: {
          const SingleActivator(LogicalKeyboardKey.keyK, control: true): _find,
        },
        child: Scaffold(
          drawer: small
              ? Drawer(
                  width: 288,
                  child: SafeArea(child: _Sidebar(state, inDrawer: true)),
                )
              : null,
          // A swipe from the edge would get in the way of a device's screen.
          drawerEnableOpenDragGesture: state.shown == null,
          body: SafeArea(
            child: small
                ? pages
                : Row(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      SizedBox(width: 216, child: _Sidebar(state)),
                      const VerticalDivider(),
                      Expanded(child: pages),
                    ],
                  ),
          ),
        ),
      ),
    );
  }
}

/// The top of the device list on a phone, where the sidebar is a drawer.
class _Header extends StatelessWidget {
  const _Header(this.state);

  final AppState state;

  @override
  Widget build(BuildContext context) {
    final text = Theme.of(context).textTheme;
    final open = state.openDevices.length + state.otherSessions.length;
    void show() => Scaffold.of(context).openDrawer();
    return Padding(
      padding: const EdgeInsets.fromLTRB(8, 8, 16, 0),
      child: Row(
        spacing: 8,
        children: [
          IconButton(
            onPressed: show,
            tooltip: "Menu",
            icon: const Icon(Icons.menu),
          ),
          Expanded(
            child: Text(
              "Keyonloan",
              style: text.titleMedium?.copyWith(fontWeight: FontWeight.w700),
            ),
          ),
          if (open > 0)
            OutlinedButton(onPressed: show, child: Text("$open open")),
        ],
      ),
    );
  }
}

class _Sidebar extends StatelessWidget {
  const _Sidebar(this.state, {this.inDrawer = false});

  final AppState state;
  final bool inDrawer;

  void _show(BuildContext context, String? device) {
    if (inDrawer) Scaffold.of(context).closeDrawer();
    state.show(device);
  }

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    final text = Theme.of(context).textTheme;
    final quiet = text.bodySmall?.copyWith(color: colors.onSurfaceVariant);
    final login = state.login;
    final waiting = state.requests.waiting(state.now).length;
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
                "Keyonloan",
                style: text.titleMedium?.copyWith(fontWeight: FontWeight.w700),
              ),
            ),
            const SizedBox(height: 16),
            _Item(
              picked: state.shown == null,
              onTap: () => _show(context, null),
              child: Text(
                "Devices",
                style: TextStyle(
                  fontWeight: FontWeight.w500,
                  color: state.shown == null ? colors.primary : null,
                ),
              ),
            ),
            // Requests are on the device list, which an open session covers.
            if (state.shown != null && waiting > 0)
              _Item(
                picked: false,
                onTap: () => _show(context, null),
                child: Text(
                  "$waiting waiting for you",
                  style: TextStyle(
                    fontWeight: FontWeight.w600,
                    color: colors.primary,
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
                    _open(context, device),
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
                      onTap: () {
                        final page = Scaffold.of(context);
                        if (inDrawer) page.closeDrawer();
                        showOtherSession(page.context, state, session);
                      },
                      child: _Row(
                        title: sessionTitle(session),
                        detail: session.service.toUpperCase(),
                        left: session.expiresAt.difference(state.now),
                      ),
                    ),
                ],
              ),
            ),
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 10),
              child: UpdateNote(state),
            ),
            AlertsSwitch(state),
            if (state.keyringMissing)
              Padding(
                padding: const EdgeInsets.fromLTRB(10, 0, 10, 12),
                child: Text(
                  "${touch ? "The keystore did not answer" : "No system keyring found"}, "
                  "so you'll sign in again next time.",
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

  Widget _open(BuildContext context, Device device) {
    final links = state.linksFor(device.id);
    final live = links.where((link) => link.live && link.access != null);
    final left = live.isEmpty
        ? null
        : live.map((l) => l.left(state.now)).reduce((a, b) => a < b ? a : b);
    return _Item(
      picked: state.shown == device.id,
      onTap: () => _show(context, device.id),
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
