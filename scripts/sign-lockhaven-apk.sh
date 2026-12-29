#!/usr/bin/env bash
# Sign an APK with the permanent key, replacing the build's test signature.
#   sign-lockhaven-apk.sh KEY.pem IN.apk OUT.apk
# KEY.pem holds the private key and its certificate, as openssl writes them.
set -euo pipefail

[[ $# == 3 ]] || { sed -n '2,4s/^# *//p' "$0" >&2; exit 1; }
tools="$(ls -d "${ANDROID_HOME:?}"/build-tools/* | sort -V | tail -1)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
chmod 700 "$work"

openssl pkcs8 -topk8 -nocrypt -outform DER -in "$1" -out "$work/key.pk8"
openssl x509 -in "$1" -out "$work/cert.pem"
"$tools/apksigner" sign --key "$work/key.pk8" --cert "$work/cert.pem" \
  --out "$3" "$2"
rm -f "$3.idsig"
"$tools/apksigner" verify --print-certs "$3" | grep "certificate SHA-256"
