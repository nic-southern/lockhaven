#!/usr/bin/env bash
# Sign the repository made by package-lockhaven-flatpak.sh and lay out the
# website that people install and update the app from.
#   URL      address the website will have, such as https://flatpak.example.com
#   KEY      fingerprint of the signing key in GNUPGHOME
#   SITE     where to write it (default: dist/flatpak/site)
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REPO="${REPO:-$ROOT/dist/flatpak/repo}"
SITE="${SITE:-$ROOT/dist/flatpak/site}"
URL="${URL%/}"
: "${KEY:?set KEY to the fingerprint of the signing key}"
app=com.keyonloan.app

rm -rf "$SITE"
mkdir -p "$SITE"
cp -r "$REPO" "$SITE/repo"
flatpak build-sign --gpg-sign="$KEY" "$SITE/repo"
flatpak build-update-repo --gpg-sign="$KEY" --generate-static-deltas \
  --title="Keyonloan" --default-branch=stable "$SITE/repo"

cat >"$SITE/lockhaven.flatpakref" <<EOF
[Flatpak Ref]
Name=$app
Branch=stable
Title=Keyonloan
IsRuntime=false
Url=$URL/repo/
SuggestRemoteName=lockhaven
RuntimeRepo=https://dl.flathub.org/repo/flathub.flatpakrepo
GPGKey=$(gpg --export "$KEY" | base64 --wrap=0)
EOF

cat >"$SITE/index.html" <<EOF
<!doctype html>
<html lang="en">
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width" />
  <title>Install the Keyonloan app</title>
  <style>
    body { font: 1rem/1.6 system-ui, sans-serif; max-width: 40rem; margin: 3rem auto; padding: 0 1rem; }
    pre { overflow-x: auto; }
  </style>
  <h1>Install the Keyonloan app</h1>
  <p>On Linux with Flatpak, run:</p>
  <pre><code>flatpak install --user $URL/lockhaven.flatpakref</code></pre>
  <p>
    The app then installs its own updates. It asks for your permission the
    first time.
  </p>
</html>
EOF
echo "Wrote $SITE"
