#!/usr/bin/env bash
# Offline check that CI reuses the newest Field packages built from main.
# Needs jq and zip.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

bin="$tmp/bin"
dest="$tmp/install"
mkdir -p "$bin" "$dest" "$tmp/payloads"

fake_zip() {
  local name="$1"
  local file="$2"
  local payload="$tmp/payloads/$name"
  mkdir -p "$payload/nested"
  printf 'field-package\n' >"$payload/nested/$file"
  (cd "$payload" && zip -qr "$tmp/$name.zip" .)
}

fake_zip lockhaven-field-linux lockhaven-field-linux-amd64.tar.gz
fake_zip lockhaven-field-macos lockhaven-field-macos-arm64.zip
# No usable windows artifact: script should skip, not fail.

# Newest first, as the API returns them. Only 101 (linux) and 202 (macos) come
# from a successful run on this repository's main branch.
artifact() {
  jq -n --argjson id "$1" --argjson run "$2" --arg branch "$3" \
    --argjson head_repo "$4" --argjson expired "$5" --arg sha "$6" \
    '{id: $id, expired: $expired, workflow_run: {id: $run, head_branch: $branch,
      head_sha: $sha, repository_id: 1, head_repository_id: $head_repo}}'
}
{
  artifact 110 1 feature 1 false good       # another branch
  artifact 109 2 main 2 false good          # a fork's main
  artifact 108 3 main 1 false good          # pull request run
  artifact 107 4 main 1 false good          # failed run
  artifact 106 5 main 1 false stray         # tag named main, commit not on main
  artifact 105 6 main 1 true good           # expired
  artifact 101 6 main 1 false good
  artifact 100 6 main 1 false good          # older
} | jq -s '{artifacts: .}' >"$tmp/lockhaven-field-linux.json"
artifact 202 7 main 1 false good |
  jq -s '{artifacts: .}' >"$tmp/lockhaven-field-macos.json"
artifact 303 1 feature 1 false good |
  jq -s '{artifacts: .}' >"$tmp/lockhaven-field-windows.json"
cat >"$tmp/runs.json" <<'EOF'
{
  "1": { "event": "push", "conclusion": "success" },
  "2": { "event": "push", "conclusion": "success" },
  "3": { "event": "pull_request", "conclusion": "success" },
  "4": { "event": "push", "conclusion": "failure" },
  "5": { "event": "push", "conclusion": "success" },
  "6": { "event": "push", "conclusion": "success" },
  "7": { "event": "workflow_dispatch", "conclusion": "success" }
}
EOF

cat >"$bin/gh" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
args=("$@")
joined="${args[*]}"

if [[ "$joined" == *"--output"* ]]; then
  echo "unknown flag: --output" >&2
  exit 1
fi

if [[ "$joined" == *"/zip"* ]]; then
  if [[ "$joined" == *"/101/zip"* ]]; then
    cat "$FAKE_GH_ROOT/lockhaven-field-linux.zip"
    exit 0
  fi
  if [[ "$joined" == *"/202/zip"* ]]; then
    cat "$FAKE_GH_ROOT/lockhaven-field-macos.zip"
    exit 0
  fi
  echo "unexpected zip id: $joined" >&2
  exit 1
fi

filter=""
for ((i = 0; i < ${#args[@]}; i++)); do
  if [ "${args[$i]}" = "--jq" ]; then
    filter="${args[$((i + 1))]}"
  fi
done

if [[ "$joined" =~ name=(lockhaven-field-[a-z]+) ]]; then
  jq -r "$filter" "$FAKE_GH_ROOT/${BASH_REMATCH[1]}.json"
  exit 0
fi
if [[ "$joined" =~ /actions/runs/([0-9]+) ]]; then
  jq --arg id "${BASH_REMATCH[1]}" '.[$id]' "$FAKE_GH_ROOT/runs.json" |
    jq -r "$filter"
  exit 0
fi
if [[ "$joined" == *"/compare/good...main"* ]]; then
  echo '{"status":"ahead"}' | jq -r "$filter"
  exit 0
fi
if [[ "$joined" == *"/compare/stray...main"* ]]; then
  echo '{"status":"diverged"}' | jq -r "$filter"
  exit 0
fi

echo "unexpected gh invocation: $joined" >&2
exit 1
EOF
chmod +x "$bin/gh"

export PATH="$bin:$PATH"
export GITHUB_REPOSITORY="example/lockhaven"
export FAKE_GH_ROOT="$tmp"

bash "$ROOT/scripts/ci-download-field-artifacts.sh" "$dest"

test -f "$dest/lockhaven-field-linux-amd64.tar.gz"
test -f "$dest/lockhaven-field-macos-arm64.zip"
test ! -e "$dest/lockhaven-field-windows-amd64.zip"
grep -qx 'field-package' "$dest/lockhaven-field-linux-amd64.tar.gz"
if grep -E -q 'gh api .*--output' "$ROOT/scripts/ci-download-field-artifacts.sh"; then
  echo "ci-download-field-artifacts.sh must not pass --output to gh api (runner gh lacks it)" >&2
  exit 1
fi
echo "ci-download-field-artifacts: ok"
