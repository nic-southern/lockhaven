import "package:flutter/foundation.dart";
import "package:material_ui/material_ui.dart";

/// Whether this is a phone or tablet.
bool get touch =>
    defaultTargetPlatform == TargetPlatform.android ||
    defaultTargetPlatform == TargetPlatform.iOS;

/// What the app runs on, in a sentence.
String get here => touch ? "this phone" : "this computer";

/// Whether the window is too small for a sidebar.
bool compact(BuildContext context) {
  final size = MediaQuery.sizeOf(context);
  return size.width < 720 || size.height < 480;
}

const online = Color(0xFF22A06B);
const offline = Color(0xFFA5B1B5);

ThemeData appTheme(Brightness brightness) {
  final dark = brightness == Brightness.dark;
  final colors = ColorScheme.fromSeed(
    seedColor: const Color(0xFF006A63),
    brightness: brightness,
  ).copyWith(
    primary: dark ? const Color(0xFF7EC8C0) : const Color(0xFF006A63),
    onPrimary: dark ? const Color(0xFF003733) : Colors.white,
    surface: dark ? const Color(0xFF101416) : const Color(0xFFF7FBFB),
    onSurface: dark ? const Color(0xFFE0E3E5) : const Color(0xFF111A1E),
    onSurfaceVariant: dark ? const Color(0xFFA9B5B5) : const Color(0xFF55656C),
    outlineVariant: dark ? const Color(0xFF2E3738) : const Color(0xFFD8E1E2),
    // The sidebar, and the row or button that is picked.
    surfaceContainer: dark ? const Color(0xFF171C1E) : const Color(0xFFEFF5F5),
    secondaryContainer:
        dark ? const Color(0xFF1F3534) : const Color(0xFFE0ECED),
    surfaceContainerLowest: dark ? const Color(0xFF161B1D) : Colors.white,
    error: dark ? const Color(0xFFFFB4AB) : const Color(0xFFBA1A1A),
  );
  final shape = RoundedRectangleBorder(borderRadius: BorderRadius.circular(8));
  const padding = EdgeInsets.symmetric(horizontal: 14, vertical: 12);
  return ThemeData(
    colorScheme: colors,
    scaffoldBackgroundColor: colors.surface,
    visualDensity: touch ? VisualDensity.standard : VisualDensity.compact,
    splashFactory: NoSplash.splashFactory,
    fontFamily: defaultTargetPlatform == TargetPlatform.linux ? "Inter" : null,
    fontFamilyFallback: const ["Noto Sans", "Cantarell", "DejaVu Sans"],
    dividerTheme: DividerThemeData(
      color: colors.outlineVariant,
      space: 1,
      thickness: 1,
    ),
    filledButtonTheme: FilledButtonThemeData(
      style: FilledButton.styleFrom(shape: shape, padding: padding),
    ),
    outlinedButtonTheme: OutlinedButtonThemeData(
      style: OutlinedButton.styleFrom(
        shape: shape,
        padding: padding,
        foregroundColor: colors.onSurface,
        backgroundColor: colors.surfaceContainerLowest,
        side: BorderSide(color: colors.outlineVariant),
      ),
    ),
    inputDecorationTheme: InputDecorationTheme(
      filled: true,
      fillColor: colors.surfaceContainerLowest,
      contentPadding: const EdgeInsets.symmetric(horizontal: 12, vertical: 14),
      enabledBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(8),
        borderSide: BorderSide(color: colors.outlineVariant),
      ),
      focusedBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(8),
        borderSide: BorderSide(color: colors.primary, width: 1.5),
      ),
      border: OutlineInputBorder(borderRadius: BorderRadius.circular(8)),
    ),
    dialogTheme: DialogThemeData(
      backgroundColor: colors.surfaceContainerLowest,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
    ),
  );
}

/// One of a few choices, drawn as a small button.
class Choice extends StatelessWidget {
  const Choice({
    required this.label,
    required this.onTap,
    this.picked = false,
    super.key,
  });

  final String label;
  final bool picked;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    return Semantics(
      selected: picked,
      child: OutlinedButton(
        onPressed: onTap,
        style: picked
            ? OutlinedButton.styleFrom(
                backgroundColor: colors.secondaryContainer,
                foregroundColor: colors.primary,
                side: BorderSide(color: colors.primary),
              )
            : null,
        child: Text(label),
      ),
    );
  }
}

typedef MenuChoice = ({String label, VoidCallback onTap, bool danger});

MenuChoice choice(String label, VoidCallback onTap, {bool danger = false}) =>
    (label: label, onTap: onTap, danger: danger);

/// Opens a menu next to the button that [button] belongs to. It is a page of
/// its own, so a phone's back gesture closes only the menu.
Future<void> openMenu(BuildContext button, List<MenuChoice> choices) async {
  final colors = Theme.of(button).colorScheme;
  final box = button.findRenderObject()! as RenderBox;
  final all =
      Navigator.of(button).overlay!.context.findRenderObject()! as RenderBox;
  final place = box.localToGlobal(Offset.zero, ancestor: all) & box.size;
  final picked = await showMenu<VoidCallback>(
    context: button,
    position: RelativeRect.fromRect(place, Offset.zero & all.size),
    items: [
      for (final choice in choices)
        PopupMenuItem(
          value: choice.onTap,
          child: Text(
            choice.label,
            style: choice.danger ? TextStyle(color: colors.error) : null,
          ),
        ),
    ],
  );
  picked?.call();
}

String clock(Duration left) {
  String two(int n) => "$n".padLeft(2, "0");
  final hours = left.inHours;
  final rest = "${two(left.inMinutes % 60)}:${two(left.inSeconds % 60)}";
  return hours > 0 ? "$hours:$rest" : rest;
}

String ago(DateTime? then, DateTime now) {
  if (then == null) return "Never seen";
  final gone = now.difference(then);
  String count(int n, String unit) =>
      "Last seen $n $unit${n == 1 ? "" : "s"} ago";
  if (gone.inMinutes < 1) return "Seen just now";
  if (gone.inHours < 1) return count(gone.inMinutes, "minute");
  if (gone.inDays < 1) return count(gone.inHours, "hour");
  return count(gone.inDays, "day");
}
