import "package:flutter/services.dart";
import "package:lockhaven_app/session.dart";
import "package:material_ui/material_ui.dart";
import "package:xterm2/xterm.dart";

/// The keys a terminal needs that a phone's keyboard doesn't have.
class TerminalKeys extends StatelessWidget {
  const TerminalKeys(this.link, {super.key});

  final ShellLink link;

  Future<void> _paste() async {
    final data = await Clipboard.getData(Clipboard.kTextPlain);
    if (data?.text case final text?) link.terminal.paste(text);
  }

  Future<void> _copy() async {
    final picked = link.selection.selectionFor(link.terminal.buffer);
    if (picked == null) return;
    final text = link.terminal.buffer.getText(picked, true);
    link.selection.clearSelection();
    await Clipboard.setData(ClipboardData(text: text));
  }

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    Widget key(
      String label,
      VoidCallback onTap, {
      bool held = false,
      IconData? icon,
    }) =>
        Semantics(
          button: true,
          selected: held,
          child: InkWell(
            // Keeps the keyboard where it is.
            canRequestFocus: false,
            onTap: onTap,
            child: Container(
              constraints: const BoxConstraints(minWidth: 44),
              alignment: Alignment.center,
              padding: const EdgeInsets.symmetric(horizontal: 10),
              color: held ? colors.primary : null,
              child: icon != null
                  ? Icon(icon, size: 18, semanticLabel: label)
                  : Text(
                      label,
                      style: TextStyle(
                        color: held ? colors.onPrimary : colors.onSurface,
                      ),
                    ),
            ),
          ),
        );
    Widget press(String label, TerminalKey what, [IconData? icon]) =>
        key(label, () => link.terminal.keyInput(what), icon: icon);
    Widget type(String text) => key(text, () => link.terminal.textInput(text));
    Widget hold(String label, ValueNotifier<bool> on) => ValueListenableBuilder(
          valueListenable: on,
          builder: (_, held, _) =>
              key(label, () => on.value = !held, held: held),
        );
    return Material(
      color: colors.surfaceContainer,
      child: SizedBox(
        height: 44,
        child: ListenableBuilder(
          listenable: link.selection,
          builder: (_, _) => ListView(
            scrollDirection: Axis.horizontal,
            children: [
              if (link.selection.selection != null) key("Copy", _copy),
              press("Esc", TerminalKey.escape),
              press("Tab", TerminalKey.tab),
              hold("Ctrl", link.ctrl),
              hold("Alt", link.alt),
              press("Up", TerminalKey.arrowUp, Icons.arrow_upward),
              press("Down", TerminalKey.arrowDown, Icons.arrow_downward),
              press("Left", TerminalKey.arrowLeft, Icons.arrow_back),
              press("Right", TerminalKey.arrowRight, Icons.arrow_forward),
              type("/"),
              type("-"),
              type("|"),
              type("~"),
              key("Paste", _paste),
              press("Home", TerminalKey.home),
              press("End", TerminalKey.end),
              press("PgUp", TerminalKey.pageUp),
              press("PgDn", TerminalKey.pageDown),
            ],
          ),
        ),
      ),
    );
  }
}
