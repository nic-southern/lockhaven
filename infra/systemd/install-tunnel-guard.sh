#!/usr/bin/env bash
# Installs the timer for scripts/tunnel-guard.sh. Safe to re-run.
set -euo pipefail

ROOT_DIR="${LOCKHAVEN_ROOT:-/opt/lockhaven}"
UNIT_DIR="${LOCKHAVEN_SYSTEMD_DIR:-/etc/systemd/system}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if [ "$(id -u)" -ne 0 ]; then
  echo "install-tunnel-guard.sh must run as root" >&2
  exit 1
fi

chmod 0755 "${ROOT_DIR}/scripts/tunnel-guard.sh"
install -m 0644 "${SCRIPT_DIR}/lockhaven-tunnel-guard.service" "${UNIT_DIR}/"
install -m 0644 "${SCRIPT_DIR}/lockhaven-tunnel-guard.timer" "${UNIT_DIR}/"
systemctl daemon-reload
systemctl enable lockhaven-tunnel-guard.timer
systemctl restart lockhaven-tunnel-guard.timer

# Save the working state now rather than a minute from now.
systemctl start lockhaven-tunnel-guard.service \
  || echo "First tunnel check failed; see: journalctl -u lockhaven-tunnel-guard" >&2
echo "Tunnel guard installed and running every minute."
