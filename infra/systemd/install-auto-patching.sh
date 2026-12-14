#!/usr/bin/env bash
# Turns on automatic security patching for the hub: unattended-upgrades
# installs Ubuntu security updates every day, and when one needs a reboot
# (kernel, libc, systemd) the host reboots at REBOOT_TIME the same day.
# Safe to re-run. infra/cloud-init/user-data.yaml writes the same two files
# on new hosts; keep both in step.
#
# A reboot drops every WireGuard peer for a minute or two. Devices reconnect
# on their own. REBOOT_TIME is host time, which is UTC on EC2 and on the
# droplet; 09:45 UTC is 03:45 in Chicago (04:45 in summer) and falls after
# the Sunday RDS maintenance window (08:30-09:30 UTC).
set -euo pipefail

REBOOT_TIME="${LOCKHAVEN_REBOOT_TIME:-09:45}"
APT_CONF_DIR="${LOCKHAVEN_APT_CONF_DIR:-/etc/apt/apt.conf.d}"

if [ "$(id -u)" -ne 0 ]; then
  echo "install-auto-patching.sh must run as root" >&2
  exit 1
fi

if ! [[ "$REBOOT_TIME" =~ ^([01][0-9]|2[0-3]):[0-5][0-9]$ ]]; then
  echo "LOCKHAVEN_REBOOT_TIME must be HH:MM, got: $REBOOT_TIME" >&2
  exit 1
fi

export DEBIAN_FRONTEND=noninteractive
if ! dpkg-query -W -f='${Status}' unattended-upgrades 2>/dev/null | grep -q 'install ok installed'; then
  apt-get update
  apt-get install -y unattended-upgrades
fi

cat > "${APT_CONF_DIR}/20auto-upgrades" <<'EOF'
// Managed by Lockhaven (infra/systemd/install-auto-patching.sh).
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Download-Upgradeable-Packages "1";
APT::Periodic::Unattended-Upgrade "1";
APT::Periodic::AutocleanInterval "7";
EOF

# Allowed origins stay Ubuntu's default (the -security pockets), so Docker's
# own apt repository is not upgraded unattended: a dockerd upgrade restarts
# every container. Upgrade Docker by hand.
cat > "${APT_CONF_DIR}/52lockhaven-unattended-upgrades" <<EOF
// Managed by Lockhaven (infra/systemd/install-auto-patching.sh).
Unattended-Upgrade::Automatic-Reboot "true";
Unattended-Upgrade::Automatic-Reboot-WithUsers "true";
Unattended-Upgrade::Automatic-Reboot-Time "${REBOOT_TIME}";
Unattended-Upgrade::Remove-Unused-Kernel-Packages "true";
Unattended-Upgrade::Remove-New-Unused-Dependencies "true";
Unattended-Upgrade::SyslogEnable "true";
EOF
chmod 0644 "${APT_CONF_DIR}/20auto-upgrades" "${APT_CONF_DIR}/52lockhaven-unattended-upgrades"

systemctl enable --now unattended-upgrades.service apt-daily.timer apt-daily-upgrade.timer >/dev/null

echo "Unattended upgrades on; reboots when required at ${REBOOT_TIME} $(date +%Z)."
apt-config dump | grep -E '^(APT::Periodic::Unattended-Upgrade|Unattended-Upgrade::Automatic-Reboot)' || true

# Things a reboot depends on. Warn only: nothing here is changed.
warn() { echo "WARNING: $*" >&2; }
if [ -f /etc/wireguard/wg0.conf ] && ! systemctl is-enabled --quiet wg-quick@wg0; then
  warn "wg-quick@wg0 is not enabled; the tunnel will not come back after a reboot."
fi
if command -v docker >/dev/null 2>&1; then
  if ! systemctl is-enabled --quiet docker; then
    warn "docker is not enabled at boot."
  fi
  for c in $(docker ps -q); do
    policy="$(docker inspect -f '{{.HostConfig.RestartPolicy.Name}}' "$c")"
    case "$policy" in
      always | unless-stopped) ;;
      *) warn "container $(docker inspect -f '{{.Name}}' "$c") has restart policy '${policy:-no}'." ;;
    esac
  done
fi
if [ -f /var/run/reboot-required ]; then
  echo "A reboot is already pending for: $(tr '\n' ' ' < /var/run/reboot-required.pkgs 2>/dev/null)"
fi
