/**
 * The one-line terminal install. It picks the package for the machine and lets
 * apt do the rest; the package prints the code. The hub address must come from
 * agentHubUrl, which only passes what is safe between single quotes.
 */
export function agentInstallScript(hubUrl: string) {
  return `#!/bin/sh
# Installs the Lockhaven agent and shows the code that adds this device.
set -eu

hub='${hubUrl}'

fail() {
  echo "$1" >&2
  exit 1
}

main() {
  [ "$(id -u)" -eq 0 ] || fail "Run this as root, for example with sudo."
  command -v apt-get >/dev/null 2>&1 && command -v dpkg >/dev/null 2>&1 ||
    fail "This installer needs Debian or a system based on it."

  arch="$(dpkg --print-architecture)"
  case "$arch" in
    amd64 | arm64) ;;
    *) fail "There is no package for $arch." ;;
  esac

  dir="$(mktemp -d)"
  trap 'rm -rf "$dir"' EXIT
  # apt reads the file as its own user.
  chmod 0755 "$dir"
  package="$dir/lockhaven-agent.deb"
  url="$hub/install/package/lockhaven-agent_$arch.deb"
  echo "Downloading the agent from $hub"
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL -o "$package" "$url" || fail "The download failed."
  else
    wget -qO "$package" "$url" || fail "The download failed."
  fi

  # Screen sharing is only worth its packages where there is a desktop.
  # Recommended packages stay out: they can include another kernel.
  set -- "$package"
  if command -v Xorg >/dev/null 2>&1; then
    set -- "$@" x11vnc
  fi

  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq || echo "Couldn't refresh the package lists. Continuing."
  if ! command -v wg >/dev/null 2>&1 &&
    ! apt-cache show wireguard-tools >/dev/null 2>&1; then
    codename="$(. /etc/os-release && echo "\${VERSION_CODENAME:-stable}")"
    echo "This machine can't install wireguard-tools, a standard package." >&2
    echo "It may only be set up to install from a disc. On Debian, add this" >&2
    echo "line to /etc/apt/sources.list and run the command again:" >&2
    fail "deb http://deb.debian.org/debian $codename main"
  fi
  apt-get install -y -qq --no-install-recommends "$@" </dev/null
  echo "To see this again: sudo lockhaven-agent status"
}

# Last, so a download that stops halfway runs nothing.
main
`
}
