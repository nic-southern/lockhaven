#!/usr/bin/env bash
# Keeps the hub's tunnel up when the worker cannot, and says so when
# something is wrong. Runs every minute from lockhaven-tunnel-guard.timer.
#
# The kernel forgets every WireGuard peer and firewall rule on a reboot, and
# the worker needs the database to put them back. This script keeps the last
# working set on disk and loads it when the interface comes up empty, so a
# reboot during a database outage does not take every site offline. The
# worker stays in charge: its next pass corrects anything that changed.
#
# Only public keys, tunnel addresses and firewall rules are saved, without any
# timed sessions.
#
# Reads LOCKHAVEN_ALERT_WEBHOOK_URL (a Discord or Slack webhook) from the hub
# environment file. Without it, problems only reach the journal.
set -euo pipefail

ROOT_DIR="${LOCKHAVEN_ROOT:-/opt/lockhaven}"
ENV_FILE="${LOCKHAVEN_ENV_FILE:-${ROOT_DIR}/.env.deploy}"
STATE_DIR="${LOCKHAVEN_GUARD_STATE_DIR:-/var/lib/lockhaven/tunnel-guard}"
RUN_DIR="${LOCKHAVEN_GUARD_RUN_DIR:-/run/lockhaven-tunnel-guard}"
SYS_NET="${LOCKHAVEN_SYS_NET:-/sys/class/net}"
IFACE="${WIREGUARD_INTERFACE:-wg0}"
# A problem must last this long before anyone is told, so a planned reboot or
# a deploy stays quiet.
ALERT_AFTER="${LOCKHAVEN_GUARD_ALERT_AFTER:-180}"
ALERT_REPEAT="${LOCKHAVEN_GUARD_ALERT_REPEAT:-21600}"
STALE_AFTER="${LOCKHAVEN_GUARD_STALE_AFTER:-300}"
# Daily backups, plus half a day for one that is late or slow.
BACKUP_MARKER="${LOCKHAVEN_BACKUP_MARKER:-/var/lib/lockhaven/last-backup}"
BACKUP_MAX_AGE="${LOCKHAVEN_GUARD_BACKUP_MAX_AGE:-129600}"
HANDSHAKE_WINDOW="${LOCKHAVEN_GUARD_HANDSHAKE_WINDOW:-600}"

umask 077
mkdir -p "$STATE_DIR" "$RUN_DIR"
# WORKER_HEARTBEAT_KEY in packages/shared.
HEARTBEAT_KEY="lockhaven:worker:heartbeats"
now="$(date +%s)"

log() { printf '%s\n' "$*"; }

# Replaces a state file only when the content is new and complete.
save() {
  local dest="$1" content="$2"
  [ -n "$content" ] || return 0
  if [ -f "$dest" ] && [ "$(cat "$dest")" = "$content" ]; then return 0; fi
  printf '%s\n' "$content" > "${dest}.tmp"
  mv -f "${dest}.tmp" "$dest"
}

count_lines() { grep -c . <<<"$1" || true; }

restore_peers() {
  local key ips
  while IFS=$'\t' read -r key ips; do
    [ -n "$key" ] && [ -n "$ips" ] && [ "$ips" != "(none)" ] || continue
    wg set "$IFACE" peer "$key" allowed-ips "${ips// /,}" \
      || log "Could not restore one peer."
  done < "${STATE_DIR}/peers"
}

# Tables are only loaded when missing, never over the worker's own. The host
# keeps its DOCKER-USER rules across a reboot by itself, so leave them alone.
restore_firewall() {
  local name
  for name in "inet lockhaven_filter" "ip lockhaven_nat"; do
    # shellcheck disable=SC2086
    if ! nft list table $name >/dev/null 2>&1 \
      && [ -s "${STATE_DIR}/${name// /-}.nft" ]; then
      nft -f "${STATE_DIR}/${name// /-}.nft" \
        || log "Could not restore firewall table ${name}."
    fi
  done
}

# Timed sessions are left out: a saved copy has no record of the time already
# used, so loading one after a reboot would reopen access that has ended. The
# worker puts back the ones still running.
without_sessions() {
  awk '
    /^[[:space:]]*set sessions \{/ { in_set = 1 }
    in_set && /elements = \{/ { skip = 1 }
    !skip { print }
    skip { if (/\}/) skip = 0; next }
    in_set && /^[[:space:]]*\}/ { in_set = 0 }
  '
}

save_state() {
  save "${STATE_DIR}/peers" "$1"
  local name
  for name in "inet lockhaven_filter" "ip lockhaven_nat"; do
    # shellcheck disable=SC2086
    save "${STATE_DIR}/${name// /-}.nft" "$( (nft -s list table $name 2>/dev/null || true) | without_sessions)"
  done
}

# Seconds since the worker last finished applying peers, or empty.
reconcile_age() {
  local redis record finished
  redis="$(docker ps -q --filter label=com.docker.compose.service=redis | head -n 1)"
  [ -n "$redis" ] || return 0
  record="$(timeout 10 docker exec "$redis" redis-cli --raw hget "$HEARTBEAT_KEY" reconcile-vpn)"
  finished="$(jq -r '.lastCompletedAt // .seededAt // empty' <<<"$record" 2>/dev/null)"
  [ -n "$finished" ] || return 0
  echo $((now - $(date -d "$finished" +%s)))
}

send_alert() {
  local url
  url="$(sed -n 's/^LOCKHAVEN_ALERT_WEBHOOK_URL=//p' "$ENV_FILE" 2>/dev/null | tail -n 1)"
  url="${url#[\"\']}"
  url="${url%[\"\']}"
  log "$1"
  [ -n "$url" ] || return 0
  # The URL is a credential: pass it on stdin so it never shows in ps.
  jq -n --arg text "$1" '{content: $text, text: $text}' > "${RUN_DIR}/alert.json"
  printf 'url = "%s"\n' "$url" \
    | curl -fsS -o /dev/null --max-time 15 --config - \
      -H 'Content-Type: application/json' --data-binary "@${RUN_DIR}/alert.json"
}

problem=""
if ! peers="$(wg show "$IFACE" allowed-ips 2>/dev/null)"; then
  problem="the tunnel interface is down"
else
  # The interface index changes on every reboot and tunnel restart. Restoring
  # once per index leaves a deliberately emptied hub alone.
  index="$(cat "${SYS_NET}/${IFACE}/ifindex" 2>/dev/null || echo unknown)"
  if [ -z "$peers" ] && [ -s "${STATE_DIR}/peers" ] \
    && [ "$(cat "${RUN_DIR}/restored" 2>/dev/null || true)" != "$index" ]; then
    restore_firewall
    restore_peers
    echo "$index" > "${RUN_DIR}/restored"
    peers="$(wg show "$IFACE" allowed-ips 2>/dev/null || true)"
    log "Tunnel came up empty; restored $(count_lines "$peers") saved peers."
  elif [ -n "$peers" ]; then
    echo "$index" > "${RUN_DIR}/restored"
    save_state "$peers"
  fi

  if [ -z "$peers" ]; then
    problem="no devices are loaded on the tunnel"
  else
    active="$(wg show "$IFACE" latest-handshakes 2>/dev/null \
      | awk -v since=$((now - HANDSHAKE_WINDOW)) '$2 > since { n++ } END { print n + 0 }')"
    if [ "$active" -eq 0 ]; then
      problem="none of the $(count_lines "$peers") devices on the tunnel has connected in the last $((HANDSHAKE_WINDOW / 60)) minutes"
    fi
  fi
fi

# Checked even when the tunnel is up: a worker that cannot reach the database
# is invisible until the next reboot or device change.
age="$(reconcile_age || true)"
if [ -z "$age" ] || [ "$age" -gt "$STALE_AFTER" ]; then
  stale="the worker has not updated the tunnel"
  if [ -n "$age" ]; then stale="${stale} for $((age / 60)) minutes"; fi
  stale="${stale} (check its database connection)"
  problem="${problem:+${problem}; }${stale}"
fi

if systemctl is-enabled --quiet lockhaven-backup.timer 2>/dev/null; then
  # The clock starts when backups are first seen turned on.
  if [ ! -e "$BACKUP_MARKER" ]; then
    mkdir -p "$(dirname "$BACKUP_MARKER")"
    touch "$BACKUP_MARKER"
  fi
  backup_age=$((now - $(stat -c %Y "$BACKUP_MARKER")))
  if [ "$backup_age" -gt "$BACKUP_MAX_AGE" ]; then
    problem="${problem:+${problem}; }no backup has finished for $((backup_age / 3600)) hours"
  fi
fi

since_file="${STATE_DIR}/problem-since"
alerted_file="${STATE_DIR}/alerted-at"
host="$(hostname)"

if [ -n "$problem" ]; then
  [ -s "$since_file" ] || echo "$now" > "$since_file"
  since="$(cat "$since_file")"
  alerted="$(cat "$alerted_file" 2>/dev/null || echo 0)"
  if [ $((now - since)) -ge "$ALERT_AFTER" ] && [ $((now - alerted)) -ge "$ALERT_REPEAT" ]; then
    # Recorded only once delivered, so a failed send is retried next minute.
    if send_alert "VPN hub ${host}: ${problem}."; then
      echo "$now" > "$alerted_file"
    else
      log "Could not deliver the alert."
    fi
  fi
else
  if [ -s "$alerted_file" ]; then
    if send_alert "VPN hub ${host}: working again, $(count_lines "$peers") devices loaded."; then
      rm -f "$alerted_file" "$since_file"
    else
      log "Could not deliver the recovery message."
    fi
  else
    rm -f "$since_file"
  fi
fi
