#!/usr/bin/env bash
# Package the Lockhaven app as a Flatpak after `flutter build linux --release`.
# Adds it to the repository in REPO (default: dist/flatpak/repo), unsigned.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DIST_DIR="$ROOT/dist/flatpak"
REPO="${REPO:-$DIST_DIR/repo}"
app="$ROOT/apps/lockhaven-app"

case "$(uname -m)" in
  x86_64) flutter_arch=x64 ;;
  aarch64) flutter_arch=arm64 ;;
  *) echo "Unsupported computer: $(uname -m)" >&2; exit 1 ;;
esac

bundle="$app/build/linux/$flutter_arch/release/bundle"
if [[ ! -x "$bundle/lockhaven" ]]; then
  echo "Build the app first: cd apps/lockhaven-app && flutter build linux --release" >&2
  exit 1
fi

rm -rf "$DIST_DIR/source"
mkdir -p "$DIST_DIR/source"
cp "$app"/linux/flatpak/* "$app/linux/packaging/lockhaven.svg" "$DIST_DIR/source/"
cp -r "$bundle" "$DIST_DIR/source/bundle"

flatpak-builder --user --force-clean --disable-cache --disable-rofiles-fuse \
  --install-deps-from=flathub --default-branch=stable \
  --state-dir="$DIST_DIR/state" --repo="$REPO" \
  "$DIST_DIR/build" "$DIST_DIR/source/com.keyonloan.app.yml"
echo "Added to $REPO"
