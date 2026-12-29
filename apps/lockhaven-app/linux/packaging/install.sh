#!/usr/bin/env bash
# Adds the app to your menu and lets the Console open it. Changes only your own
# account, and points at this folder, so run it again if you move the folder.
#   ./install.sh            add
#   ./install.sh --remove   take it away again
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
menu="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
entry="$menu/dev.lockhaven.app.desktop"

refresh() {
  if command -v update-desktop-database >/dev/null; then
    update-desktop-database -q "$menu" || true
  fi
}

if [[ "${1:-}" == "--remove" ]]; then
  rm -f "$entry"
  refresh
  echo "Removed. Your settings and this folder are still here."
  exit 0
fi

case "$here" in
  *[\"\`\$\\%]* | *$'\n'*)
    echo "Move the app to a folder without special characters first." >&2
    exit 1
    ;;
esac

mkdir -p "$menu"
cat >"$entry" <<EOF
[Desktop Entry]
Type=Application
Name=Keyonloan
Comment=Open timed SSH and VNC sessions
Exec="$here/lockhaven" %u
Icon=$here/lockhaven.svg
Terminal=false
Categories=Network;RemoteAccess;
MimeType=x-scheme-handler/lockhaven;
StartupWMClass=dev.lockhaven.app
EOF
refresh
if command -v xdg-mime >/dev/null; then
  xdg-mime default dev.lockhaven.app.desktop x-scheme-handler/lockhaven
fi
echo "Keyonloan is in your menu, and the Console can open it."
