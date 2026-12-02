#!/usr/bin/env bash
# Fail when a file holds nothing but one random-looking token, such as the
# output of `openssl rand -hex 32` or `openssl rand -base64 32` pasted into a
# new file. Gitleaks does not flag these because there is no key name around
# the value. With no arguments, every tracked file is checked.
set -euo pipefail

if [ "$#" -eq 0 ]; then
  mapfile -t files < <(git ls-files)
else
  files=("$@")
fi

found=0
for f in "${files[@]}"; do
  [ -f "$f" ] || continue
  size=$(wc -c <"$f")
  [ "$size" -le 256 ] || continue
  content=$(tr -d '[:space:]' <"$f")
  if [[ "$content" =~ ^[0-9a-fA-F]{32,}$ ]] ||
    [[ "$content" =~ ^[A-Za-z0-9+/]{40,}={0,2}$ ]]; then
    echo "error: $f contains only a bare secret-like token; do not commit it" >&2
    found=1
  fi
done

exit "$found"
