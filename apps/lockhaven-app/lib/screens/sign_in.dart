import "package:lockhaven_app/app_state.dart";
import "package:lockhaven_app/hub.dart";
import "package:lockhaven_app/screens/update_note.dart";
import "package:lockhaven_app/theme.dart";
import "package:material_ui/material_ui.dart";

class SignInScreen extends StatefulWidget {
  const SignInScreen(this.state, {super.key});

  final AppState state;

  @override
  State<SignInScreen> createState() => _SignInScreenState();
}

class _SignInScreenState extends State<SignInScreen> {
  late final _address = TextEditingController(
    text: workspaceName(widget.state.settings.hub),
  );
  String _problem = "";

  @override
  void dispose() {
    _address.dispose();
    super.dispose();
  }

  void _submit() {
    final hub = hubAddress(_address.text);
    setState(() {
      _problem =
          hub == null ? "Enter the address of your workspace's Console." : "";
    });
    if (hub != null) widget.state.signIn(hub);
  }

  @override
  Widget build(BuildContext context) {
    final state = widget.state;
    final text = Theme.of(context).textTheme;
    final colors = Theme.of(context).colorScheme;
    final waiting = state.signingIn;
    final problem = _problem.isNotEmpty ? _problem : state.signInError;
    return Scaffold(
      body: Center(
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(24),
          child: SizedBox(
            width: 380,
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text(
                  "Lockhaven",
                  style: text.headlineSmall?.copyWith(
                    fontWeight: FontWeight.w600,
                  ),
                ),
                const SizedBox(height: 24),
                if (waiting != null) ...[
                  Text(
                    "Finish signing in with your browser.",
                    style: text.bodyLarge,
                  ),
                  const SizedBox(height: 16),
                  const LinearProgressIndicator(),
                  const SizedBox(height: 16),
                  OutlinedButton(
                    onPressed: waiting.cancel,
                    child: const Text("Cancel"),
                  ),
                ] else ...[
                  Text(
                    "Which workspace do you want to connect to?",
                    style: text.bodyLarge,
                  ),
                  const SizedBox(height: 16),
                  TextField(
                    controller: _address,
                    autofocus: true,
                    autocorrect: false,
                    keyboardType: TextInputType.url,
                    onSubmitted: (_) => _submit(),
                    decoration: const InputDecoration(
                      labelText: "Workspace",
                      hintText: "console.example.com",
                    ),
                  ),
                  if (state.settings.hubs.length > 1) ...[
                    const SizedBox(height: 12),
                    Wrap(
                      spacing: 8,
                      runSpacing: 8,
                      children: [
                        for (final hub in state.settings.hubs)
                          Choice(
                            label: workspaceName(hub),
                            onTap: () => _address.text = workspaceName(hub),
                          ),
                      ],
                    ),
                  ],
                  if (problem.isNotEmpty) ...[
                    const SizedBox(height: 12),
                    Text(problem, style: TextStyle(color: colors.error)),
                  ],
                  const SizedBox(height: 16),
                  FilledButton(
                    onPressed: _submit,
                    child: const Text("Sign in with your browser"),
                  ),
                ],
                UpdateNote(state),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
