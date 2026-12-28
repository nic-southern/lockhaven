import "dart:ui" show ParagraphBuilder, ParagraphConstraints;

import "package:lockhaven_app/app_state.dart";
import "package:lockhaven_app/hub.dart";
import "package:lockhaven_app/screens/open_dialog.dart";
import "package:lockhaven_app/screens/screen_view.dart";
import "package:lockhaven_app/session.dart";
import "package:lockhaven_app/theme.dart";
import "package:material_ui/material_ui.dart";
import "package:xterm2/xterm.dart";

const _terminalColors = TerminalTheme(
  cursor: Color(0xFFD5DEE3),
  selection: Color(0x557EC8C0),
  foreground: Color(0xFFD5DEE3),
  background: Color(0xFF0F181F),
  black: Color(0xFF1B262E),
  red: Color(0xFFF07178),
  green: Color(0xFF7FD6A4),
  yellow: Color(0xFFE6C27A),
  blue: Color(0xFF7FB2F0),
  magenta: Color(0xFFC79BEA),
  cyan: Color(0xFF7EC8C0),
  white: Color(0xFFD5DEE3),
  brightBlack: Color(0xFF6C7B85),
  brightRed: Color(0xFFFF8F95),
  brightGreen: Color(0xFFA0EABD),
  brightYellow: Color(0xFFF5D897),
  brightBlue: Color(0xFFA3CBFA),
  brightMagenta: Color(0xFFDDBBF7),
  brightCyan: Color(0xFFA6E3DC),
  brightWhite: Color(0xFFFFFFFF),
  searchHitBackground: Color(0xFFE6C27A),
  searchHitBackgroundCurrent: Color(0xFF7FD6A4),
  searchHitForeground: Color(0xFF0F181F),
);

const _terminalPadding = 12.0;

const _terminalText = TerminalStyle(
  fontSize: 14,
  fontFamily: "JetBrains Mono",
  fontFamilyFallback: [
    "Noto Sans Mono",
    "Hack",
    "DejaVu Sans Mono",
    "Consolas",
    "Menlo",
    "monospace",
  ],
);

/// Everything open to one device: the terminal, the screen, or both.
class SessionScreen extends StatefulWidget {
  const SessionScreen(this.state, this.device, {super.key});

  final AppState state;
  final Device device;

  @override
  State<SessionScreen> createState() => _SessionScreenState();
}

class _SessionScreenState extends State<SessionScreen> {
  /// The connection that has the whole width, or null to show them all.
  Link? _alone;

  AppState get state => widget.state;
  Device get device => widget.device;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    final links = state.linksFor(device.id);
    final alone = links.length > 1 && links.contains(_alone) ? _alone : null;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Container(
          height: 56,
          padding: const EdgeInsets.symmetric(horizontal: 16),
          color: colors.surfaceContainerLowest,
          child: Row(
            spacing: 8,
            children: [
              Text(
                device.name,
                style: const TextStyle(fontWeight: FontWeight.w600),
              ),
              Expanded(
                child: Text(
                  device.site,
                  style: TextStyle(color: colors.onSurfaceVariant),
                  overflow: TextOverflow.ellipsis,
                ),
              ),
              for (final service in Service.values)
                if (state.openLink(device.id, service) == null)
                  OutlinedButton(
                    onPressed: () => askToOpen(context, state, device, service),
                    child: Text("Open ${service.label}"),
                  ),
            ],
          ),
        ),
        const Divider(),
        Expanded(
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              for (final (index, link) in [
                for (final link in links)
                  if (alone == null || link == alone) link,
              ].indexed) ...[
                if (index > 0) const VerticalDivider(),
                Expanded(
                  key: ObjectKey(link),
                  child: _LinkPane(
                    state,
                    link,
                    alone: alone != null,
                    onAlone: links.length < 2
                        ? null
                        : () => setState(
                              () => _alone = alone == null ? link : null,
                            ),
                  ),
                ),
              ],
            ],
          ),
        ),
      ],
    );
  }
}

class _LinkPane extends StatelessWidget {
  const _LinkPane(
    this.state,
    this.link, {
    required this.alone,
    required this.onAlone,
  });

  final AppState state;
  final Link link;
  final bool alone;
  final VoidCallback? onAlone;

  Future<void> _addTime(BuildContext context) async {
    final messenger = ScaffoldMessenger.of(context);
    final minutes = await askForTime(context);
    if (minutes == null) return;
    final problem = await state.extend(link, minutes);
    if (problem != null) {
      messenger.showSnackBar(SnackBar(content: Text(problem)));
    }
  }

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    final link = this.link;
    final left = link.left(state.now);
    final timed = link.live && link.access != null;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Container(
          height: 52,
          padding: const EdgeInsets.symmetric(horizontal: 12),
          color: colors.surfaceContainer,
          child: Row(
            spacing: 8,
            children: [
              Expanded(
                child: Column(
                  mainAxisAlignment: MainAxisAlignment.center,
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      link.reason.isEmpty
                          ? link.service.label
                          : "${link.service.label}: ${link.reason}",
                      style: const TextStyle(fontWeight: FontWeight.w600),
                      overflow: TextOverflow.ellipsis,
                    ),
                    if (link is ShellLink && link.login.isNotEmpty)
                      _LoginUsed(link),
                  ],
                ),
              ),
              if (onAlone != null)
                OutlinedButton(
                  onPressed: onAlone,
                  child: Text(alone ? "Show both" : "Expand"),
                ),
              if (timed) ...[
                Text(
                  "${clock(left)} left",
                  style: TextStyle(
                    color: left.inMinutes < 5 ? colors.error : colors.primary,
                    fontWeight: FontWeight.w600,
                    fontFeatures: const [FontFeature.tabularFigures()],
                  ),
                ),
                OutlinedButton(
                  onPressed: () => _addTime(context),
                  child: const Text("Add time"),
                ),
              ],
              OutlinedButton(
                style: link.live
                    ? OutlinedButton.styleFrom(foregroundColor: colors.error)
                    : null,
                onPressed: () =>
                    link.live ? state.end(link) : state.dismiss(link),
                child: Text(link.live ? "End session" : "Close"),
              ),
            ],
          ),
        ),
        const Divider(),
        Expanded(
          child: Stack(
            fit: StackFit.expand,
            children: [
              if (link is ShellLink)
                _WholeRows(
                  child: TerminalView(
                    link.terminal,
                    focusNode: link.focus,
                    theme: _terminalColors,
                    textStyle: _terminalText,
                    padding: const EdgeInsets.all(_terminalPadding),
                    readOnly: link.phase != Phase.open,
                  ),
                )
              else if (link is ScreenLink)
                ScreenView(link),
              if (link.phase != Phase.open) _Notice(state, link),
            ],
          ),
        ),
      ],
    );
  }
}

/// Gives a terminal the height of whole rows. It scrolls to its end, so any
/// height left over would cut the row at the top in half.
class _WholeRows extends StatelessWidget {
  const _WholeRows({required this.child});

  final Widget child;

  static double _rowHeight(TextScaler scaler) {
    // Measured the way the terminal does it.
    final style = _terminalText.toTextStyle();
    final builder = ParagraphBuilder(style.getParagraphStyle())
      ..pushStyle(style.getTextStyle(textScaler: scaler))
      ..addText("mmmmmmmmmm");
    final paragraph = builder.build()
      ..layout(const ParagraphConstraints(width: double.infinity));
    final height = paragraph.height;
    paragraph.dispose();
    return height;
  }

  @override
  Widget build(BuildContext context) {
    final row = _rowHeight(MediaQuery.textScalerOf(context));
    return ColoredBox(
      color: _terminalColors.background,
      child: LayoutBuilder(
        builder: (_, box) {
          const edges = 2 * _terminalPadding;
          final rows = ((box.maxHeight - edges) / row).floor();
          return Align(
            alignment: Alignment.topCenter,
            child: SizedBox(
              // The hair on top keeps rounding from losing a row.
              height: rows < 1 ? box.maxHeight : rows * row + edges + 0.01,
              child: child,
            ),
          );
        },
      ),
    );
  }
}

/// Says how the device let the person in.
class _LoginUsed extends StatelessWidget {
  const _LoginUsed(this.link);

  final ShellLink link;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final missed = link.missedCertificate;
    return Tooltip(
      message: missed
          ? "This device takes certificates, but this login did not use one."
          : "How you signed in to this device",
      child: Text(
        missed ? "${link.login}, no certificate" : link.login,
        style: theme.textTheme.bodySmall?.copyWith(
          color: missed
              ? theme.colorScheme.error
              : theme.colorScheme.onSurfaceVariant,
        ),
        overflow: TextOverflow.ellipsis,
      ),
    );
  }
}

/// Covers a connection that isn't open, and says what to do about it.
class _Notice extends StatelessWidget {
  const _Notice(this.state, this.link);

  final AppState state;
  final Link link;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    return ColoredBox(
      color: const Color(0xB30F181F),
      child: Center(
        child: Container(
          width: 360,
          margin: const EdgeInsets.all(16),
          padding: const EdgeInsets.all(20),
          decoration: BoxDecoration(
            color: colors.surfaceContainerLowest,
            borderRadius: BorderRadius.circular(12),
          ),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            spacing: 12,
            children: switch (link.phase) {
              Phase.opening || Phase.open => [
                  Text(link.message),
                  const LinearProgressIndicator(),
                ],
              Phase.needsPassword => [
                  _PasswordForm(state, link, key: ValueKey(link.id)),
                ],
              Phase.changedIdentity => [
                  const Text(
                    "This device's identity changed",
                    style: TextStyle(fontWeight: FontWeight.w600),
                  ),
                  const Text(
                    "It's expected after a reinstall. Otherwise another "
                    "machine may be answering in its place, so check first.",
                  ),
                  OutlinedButton(
                    onPressed: () => state.trustNewIdentity(link),
                    child: const Text("It was reinstalled, connect"),
                  ),
                ],
              Phase.failed || Phase.ended => [
                  Text(link.message),
                  if (link.canReconnect(state.now))
                    FilledButton(
                      onPressed: () => state.connect(link),
                      child: const Text("Connect again"),
                    )
                  else
                    FilledButton(
                      onPressed: () => askToOpen(
                        context,
                        state,
                        link.device,
                        link.service,
                      ),
                      child: Text("Open ${link.service.label} again"),
                    ),
                ],
            },
          ),
        ),
      ),
    );
  }
}

class _PasswordForm extends StatefulWidget {
  const _PasswordForm(this.state, this.link, {super.key});

  final AppState state;
  final Link link;

  @override
  State<_PasswordForm> createState() => _PasswordFormState();
}

class _PasswordFormState extends State<_PasswordForm> {
  final _password = TextEditingController();
  final _focus = FocusNode();

  @override
  void initState() {
    super.initState();
    // Autofocus would leave the keyboard with a terminal that's already open,
    // and the password would be typed into it.
    WidgetsBinding.instance.addPostFrameCallback((_) => _focus.requestFocus());
  }

  @override
  void dispose() {
    _password.dispose();
    _focus.dispose();
    super.dispose();
  }

  void _submit() {
    if (_password.text.isEmpty) return;
    widget.state.submitPassword(widget.link, _password.text);
  }

  @override
  Widget build(BuildContext context) {
    final ssh = widget.link.service == Service.ssh;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: 12,
      children: [
        Text(widget.link.message),
        if (ssh)
          Text(
            "To use a key, load it with ssh-add and try again. Or enter the "
            "password.",
            style: TextStyle(
              color: Theme.of(context).colorScheme.onSurfaceVariant,
            ),
          ),
        TextField(
          controller: _password,
          focusNode: _focus,
          obscureText: true,
          onSubmitted: (_) => _submit(),
          decoration: InputDecoration(
            labelText: ssh ? "Password" : "VNC password",
          ),
        ),
        Row(
          spacing: 8,
          mainAxisAlignment: MainAxisAlignment.end,
          children: [
            if (ssh)
              OutlinedButton(
                onPressed: () => widget.state.connect(widget.link),
                child: const Text("Try keys again"),
              ),
            FilledButton(onPressed: _submit, child: const Text("Connect")),
          ],
        ),
      ],
    );
  }
}
