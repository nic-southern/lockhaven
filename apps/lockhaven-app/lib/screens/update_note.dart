import "package:lockhaven_app/app_state.dart";
import "package:material_ui/material_ui.dart";

/// Says that a newer version is there. Restarting would end open sessions, so
/// that is only offered when there are none.
class UpdateNote extends StatelessWidget {
  const UpdateNote(this.state, {super.key});

  final AppState state;

  @override
  Widget build(BuildContext context) {
    if (state.update != "installed" && state.update != "by_hand") {
      return const SizedBox.shrink();
    }
    final installed = state.update == "installed";
    final busy = state.links.any((link) => link.live);
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 12),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            installed
                ? "A new version is installed. It starts the next time you "
                    "open the app."
                : "A new version needs more permissions. Install it from your "
                    "software app or with flatpak update.",
            style: Theme.of(context).textTheme.bodySmall,
          ),
          if (installed && !busy)
            TextButton(
              onPressed: state.restart,
              style: TextButton.styleFrom(padding: EdgeInsets.zero),
              child: const Text("Restart now"),
            ),
        ],
      ),
    );
  }
}
