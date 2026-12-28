import "package:lockhaven_app/app_state.dart";
import "package:lockhaven_app/hub.dart";
import "package:material_ui/material_ui.dart";

class SignInScreen extends StatefulWidget {
  const SignInScreen(this.state, {super.key});

  final AppState state;

  @override
  State<SignInScreen> createState() => _SignInScreenState();
}

class _SignInScreenState extends State<SignInScreen> {
  late final _address = TextEditingController(text: widget.state.settings.hub);
  String _problem = "";

  @override
  void dispose() {
    _address.dispose();
    super.dispose();
  }

  void _submit() {
    final hub = hubAddress(_address.text);
    setState(() {
      _problem = hub == null ? "Enter an address that starts with https://" : "";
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
                TextField(
                  controller: _address,
                  autofocus: true,
                  onSubmitted: (_) => _submit(),
                  decoration: const InputDecoration(
                    labelText: "Console address",
                    hintText: "https://console.example.com",
                  ),
                ),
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
            ],
          ),
        ),
      ),
    );
  }
}
