#!/usr/bin/env bash
# Package the Lockhaven app for Linux after `flutter build linux --release`.
# Writes a tar.gz and its sha256 into DIST_DIR (default: dist/app).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DIST_DIR="${DIST_DIR:-$ROOT/dist/app}"

case "$(uname -m)" in
  x86_64) flutter_arch=x64 arch=amd64 ;;
  aarch64) flutter_arch=arm64 arch=arm64 ;;
  *) echo "Unsupported computer: $(uname -m)" >&2; exit 1 ;;
esac

bundle="$ROOT/apps/lockhaven-app/build/linux/$flutter_arch/release/bundle"
if [[ ! -x "$bundle/lockhaven" ]]; then
  echo "Build the app first: cd apps/lockhaven-app && flutter build linux --release" >&2
  exit 1
fi

mkdir -p "$DIST_DIR"
name="lockhaven-app-linux-$arch.tar.gz"
tar -czf "$DIST_DIR/$name" --owner=0 --group=0 \
  --transform 's,^\.,lockhaven-app,' \
  -C "$ROOT/apps/lockhaven-app/linux/packaging" ./install.sh ./lockhaven.svg \
  -C "$bundle" .
(cd "$DIST_DIR" && sha256sum "$name" >"$name.sha256")
echo "Wrote $DIST_DIR/$name"
