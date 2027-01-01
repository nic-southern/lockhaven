#!/usr/bin/env bash
# Copy the newest GitHub Actions Field packages into Hub's /install tree.
# Used by the Deploy workflow so lockhaven-web keeps serving Field downloads without
# waiting on a Flutter build in this run. Only packages from a successful run
# on this repository's main branch are used.
set -euo pipefail

dest="${1:-apps/web/public/install}"
repo="${GITHUB_REPOSITORY:?GITHUB_REPOSITORY is required}"

mkdir -p "$dest"

# Print the id of the newest package that was built from main, if there is one.
newest_main_artifact() {
  local name="$1"
  local candidates id run_id sha run status

  # A fork can have a branch called main too, so compare repository ids.
  candidates="$(
    gh api "repos/${repo}/actions/artifacts?name=${name}&per_page=100" \
      --jq '.artifacts[]
        | select(.expired == false)
        | select(.workflow_run.head_branch == "main")
        | select(.workflow_run.head_repository_id == .workflow_run.repository_id)
        | "\(.id) \(.workflow_run.id) \(.workflow_run.head_sha)"'
  )"

  while read -r id run_id sha; do
    [ -n "$id" ] || continue
    run="$(
      gh api "repos/${repo}/actions/runs/${run_id}" \
        --jq '"\(.event) \(.conclusion)"'
    )"
    case "$run" in
      "push success" | "workflow_dispatch success") ;;
      *) continue ;;
    esac
    # head_branch is also "main" for a tag of that name, so check the commit.
    status="$(gh api "repos/${repo}/compare/${sha}...main" --jq '.status')"
    case "$status" in
      ahead | identical) ;;
      *) continue ;;
    esac
    echo "$id"
    return 0
  done <<<"$candidates"
}

copied=0
for name in lockhaven-field-linux lockhaven-field-macos lockhaven-field-windows; do
  id="$(newest_main_artifact "$name")"
  if [ -z "$id" ]; then
    echo "No unexpired ${name} package from main; skipping." >&2
    continue
  fi

  zip_path="$(mktemp "${TMPDIR:-/tmp}/${name}.XXXXXX.zip")"
  extract_dir="$(mktemp -d "${TMPDIR:-/tmp}/${name}.XXXXXX")"
  # Runner gh is older than the flag that writes the body to a file.
  # Stream the zip on stdout instead.
  gh api "repos/${repo}/actions/artifacts/${id}/zip" >"$zip_path"
  unzip -qo "$zip_path" -d "$extract_dir"
  while IFS= read -r -d '' file; do
    cp -f "$file" "$dest/"
    copied=$((copied + 1))
    echo "Copied $(basename "$file") from ${name} artifact ${id}."
  done < <(find "$extract_dir" -type f -name 'lockhaven-field-*' -print0)
  rm -rf "$zip_path" "$extract_dir"
done

if [ "$copied" -eq 0 ]; then
  echo "No Field desktop packages found. Hub will ship without Field installers until Actions → Field desktop succeeds." >&2
fi
