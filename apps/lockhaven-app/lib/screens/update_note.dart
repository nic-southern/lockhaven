import "package:lockhaven_app/app_state.dart";
import "package:material_ui/material_ui.dart";

/// Says that a newer version is there. Installing or restarting would end open
/// sessions, so that is only offered when there are none.
class UpdateNote extends StatelessWidget {
  const UpdateNote(this.state, {super.key});

  final AppState state;

  @override
  Widget build(BuildContext context) {
    final install = state.installUpdate;
    final (String text, String label, VoidCallback? act) =
        switch (state.update) {
      "installed" => (
          "A new version is installed. It starts the next time you open the "
              "app.",
          "Restart now",
          state.restart,
        ),
      "by_hand" => (
          "A new version needs more permissions. Install it from your software "
              "app or with flatpak update.",
          "",
          null,
        ),
      "available" => (
          "A new version is out. It downloads by itself on Wi-Fi.",
          "Install now",
          install,
        ),
      "ready" => (
          "A new version is ready. The app closes to install it.",
          "Install now",
          install,
        ),
      "installing" => (
          "Installing the new version. The app closes, so open it again "
              "afterwards.",
          "",
          null,
        ),
      "allow" => (
          "Android needs your permission first. Allow installs from this app, "
              "then come back here.",
          "Install now",
          install,
        ),
      "failed" => (
          "The new version could not be installed.",
          "Try again",
          install,
        ),
      _ => ("", "", null),
    };
    if (text.isEmpty) return const SizedBox.shrink();
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 12),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(text, style: Theme.of(context).textTheme.bodySmall),
          if (act != null && !state.busy)
            TextButton(
              onPressed: act,
              style: TextButton.styleFrom(padding: EdgeInsets.zero),
              child: Text(label),
            ),
        ],
      ),
    );
  }
}
