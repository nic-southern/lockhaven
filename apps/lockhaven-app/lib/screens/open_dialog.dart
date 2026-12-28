import "package:lockhaven_app/app_state.dart";
import "package:lockhaven_app/hub.dart";
import "package:lockhaven_app/session.dart";
import "package:lockhaven_app/theme.dart";
import "package:material_ui/material_ui.dart";

/// Asks for the reason and time, then opens the session. With [again] the last
/// reason is filled in, so Enter is enough.
Future<void> askToOpen(
  BuildContext context,
  AppState state,
  Device device,
  Service service, {
  bool again = false,
}) =>
    showDialog<void>(
      context: context,
      builder: (_) => _OpenDialog(state, device, service, again),
    );

String _length(int minutes) => minutes < 60
    ? "$minutes min"
    : "${minutes ~/ 60} hour${minutes == 60 ? "" : "s"}";

class _OpenDialog extends StatefulWidget {
  const _OpenDialog(this.state, this.device, this.service, this.again);

  final AppState state;
  final Device device;
  final Service service;
  final bool again;

  @override
  State<_OpenDialog> createState() => _OpenDialogState();
}

class _OpenDialogState extends State<_OpenDialog> {
  // A second connection to a device is usually for the same job.
  late final _reason = TextEditingController(
    text: widget.state
            .linksFor(widget.device.id)
            .where((link) => link.live)
            .firstOrNull
            ?.reason ??
        (widget.again ? widget.state.settings.reasons.firstOrNull : null) ??
        "",
  );
  @override
  void initState() {
    super.initState();
    // Typing replaces a reason that was filled in.
    _reason.selection =
        TextSelection(baseOffset: 0, extentOffset: _reason.text.length);
  }

  late final _user = TextEditingController(
    text: widget.state.settings.userFor(widget.device.id),
  );
  late int _minutes = widget.device.infrastructure ? 30 : 60;

  @override
  void dispose() {
    _reason.dispose();
    _user.dispose();
    super.dispose();
  }

  bool get _ready =>
      _reason.text.trim().isNotEmpty &&
      (widget.service != Service.ssh || _user.text.trim().isNotEmpty);

  void _submit() {
    if (!_ready) return;
    Navigator.of(context).pop();
    widget.state.open(
      widget.device,
      widget.service,
      user: _user.text.trim(),
      minutes: _minutes,
      reason: _reason.text.trim(),
    );
  }

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    final service = widget.service.label;
    const label = TextStyle(fontWeight: FontWeight.w600);
    return Dialog(
      insetPadding: compact(context) ? const EdgeInsets.all(16) : null,
      // The keyboard of a phone leaves little room.
      child: SingleChildScrollView(
        padding: EdgeInsets.all(compact(context) ? 16 : 24),
        child: SizedBox(
          width: 432,
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text(
                "Open $service to ${widget.device.name}",
                style: Theme.of(context)
                    .textTheme
                    .titleLarge
                    ?.copyWith(fontWeight: FontWeight.w700),
              ),
              const SizedBox(height: 4),
              Text(
                "${widget.device.site}. Closes by itself when the time is up.",
                style: TextStyle(color: colors.onSurfaceVariant),
              ),
              const SizedBox(height: 20),
              const Text("Reason", style: label),
              const SizedBox(height: 6),
              TextField(
                controller: _reason,
                autofocus: true,
                maxLength: 500,
                onChanged: (_) => setState(() {}),
                onSubmitted: (_) => _submit(),
                decoration: const InputDecoration(counterText: ""),
              ),
              if (widget.state.settings.reasons.isNotEmpty) ...[
                const SizedBox(height: 8),
                Wrap(
                  spacing: 8,
                  runSpacing: 8,
                  children: [
                    for (final reason in widget.state.settings.reasons)
                      Choice(
                        label: reason.length > 40
                            ? "${reason.substring(0, 39)}…"
                            : reason,
                        onTap: () => setState(() => _reason.text = reason),
                      ),
                  ],
                ),
              ],
              const SizedBox(height: 20),
              const Text("Time", style: label),
              const SizedBox(height: 6),
              Wrap(
                spacing: 8,
                runSpacing: 8,
                children: [
                  for (final minutes in widget.device.infrastructure
                      ? const [15, 30, 60, 120]
                      : const [30, 60, 120, 240])
                    Choice(
                      label: _length(minutes),
                      picked: minutes == _minutes,
                      onTap: () => setState(() => _minutes = minutes),
                    ),
                ],
              ),
              if (widget.service == Service.ssh) ...[
                const SizedBox(height: 20),
                const Text("Sign in as", style: label),
                const SizedBox(height: 6),
                TextField(
                  controller: _user,
                  onChanged: (_) => setState(() {}),
                  onSubmitted: (_) => _submit(),
                ),
              ],
              const SizedBox(height: 24),
              Row(
                mainAxisAlignment: MainAxisAlignment.end,
                spacing: 8,
                children: [
                  OutlinedButton(
                    onPressed: () => Navigator.of(context).pop(),
                    child: const Text("Cancel"),
                  ),
                  FilledButton(
                    onPressed: _ready ? _submit : null,
                    child: Text("Open $service"),
                  ),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// How much longer a session should stay open.
Future<int?> askForTime(BuildContext context) => showDialog<int>(
      context: context,
      builder: (context) => SimpleDialog(
        title: const Text("Add time"),
        children: [
          for (final minutes in const [15, 30, 60])
            SimpleDialogOption(
              onPressed: () => Navigator.of(context).pop(minutes),
              child: Text(_length(minutes)),
            ),
        ],
      ),
    );
