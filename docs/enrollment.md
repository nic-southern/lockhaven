# Enrollment

There are two ways to add a device. Install the [Debian package](#debian-package)
on a computer and approve its code, or use a token when nobody is there to read a
code, such as in an image.

## Debian package

1. In Console, open **Devices**, then **Add device**, and send the link it shows
   (`<hub>/get-agent`) to whoever is at the computer. The download holds this
   Hub's address and no secret.
2. They open the file, or run this in a terminal, which also suits a server
   without a desktop: `curl -fsSL <hub>/install/agent | sudo sh`. The computer then shows a
   code in **Lockhaven setup** and in `sudo lockhaven-agent status`. It lasts an
   hour and renews by itself.
3. Enter the code under **Add device**, check that it is the right computer,
   pick its site, and approve. The device finishes on its own.

What the package does:

- **Tunnel.** The device makes its own key. Existing tunnel settings named
  `lockhaven` are kept next to the new ones as `lockhaven.conf.replaced`.
- **SSH.** The device is set up for [certificate logins](ssh-certificates.md)
  and never receives a shared key. Without a signer, SSH is not set up. If the
  package had to add the SSH server, it turns password logins off in
  `/etc/ssh/sshd_config.d/40-lockhaven-no-passwords.conf`; until certificate
  logins work, such a computer can only be reached from its own keyboard. An
  SSH server that was already there keeps its settings.
- **Screen sharing.** The current X11 desktop is shared on the tunnel address
  only, with a password made on the device and kept in Hub. A VNC server that
  already listens on port 5900 is registered instead and left alone. Only
  X11 works. On a Wayland desktop, sign out and choose an X11 session.

An approval covers the computer that was shown. If its hostname, serial or the
listing it would replace changes before it finishes, Hub refuses it and the
computer asks for a new code. When the computer is already listed, Console says
so before you approve, and approving replaces that installation.

Removing the package stops the agent and keeps the device's identity and tunnel.
`sudo apt purge lockhaven-agent` removes those too. Revoke the device in Console
as well.

The package needs a kernel with WireGuard, which Debian's own kernels have. On a
computer with a custom kernel, use the terminal command: it leaves recommended
packages out, which can include a Debian kernel, and adds `x11vnc` only where
there is an X server.

For development, `go run ./cmd/package-deb` in `apps/lockhaven-agent` builds the
package. Hub fills in its address (`APP_BASE_URL`) when it is downloaded.

## Tokens

Hosts that can run an installer still enroll with a token (`POST /api/enroll`).
Gateways that cannot run those scripts can be created from Console with
**Create WireGuard config** — see [Tunnel-only devices from Console](#tunnel-only-devices-from-console).

1. Admin creates an enrollment token.
2. The device generates its WireGuard keypair locally.
3. The client submits metadata and its public key to `POST /api/enroll`.
4. The API allocates a VPN `/32`, creates the device row, issues a device
   check-in secret, and returns the client-side WireGuard settings. When the
   request matches exactly one existing, non-revoked device in the token's
   organization (and site, when the token is scoped to a site), Hub re-enrolls
   that listing in place instead: it keeps the VPN address and device history,
   replaces the tunnel public key, refreshes SSH/VNC (and similar) services,
   and issues a new check-in secret. The success payload is the same as a
   first-time enroll, so `enroll-linux.sh` does not need a separate path.
5. When SSH is requested, the API also returns an SSH username and public key
   and stores the matching private key for Console remote access.
6. The Linux installer writes that public key into `authorized_keys`.
7. When VNC (or RDP) is requested with an optional `password`, the API stores
   that password encrypted for Console remote sessions. The Linux installer
   registers VNC on port 5900 and pushes `/etc/manatee/vnc.password.txt` (or
   `LOCKHAVEN_VNC_PASSWORD`) when present.
8. The agent includes that secret on `POST /api/agent/check-in` so the API can
   accept status updates for the enrolled device.
9. Optional check-in fields `metrics`, `packages`, `titles`, `modules`, and
   `serial_number` report disk, memory, CPU load, uptime, network counters,
   WireGuard handshake age, installed packages, game/cabinet titles (build,
   config hash, and whether the process is running), Hub-assigned observations,
   and a real chassis / DMI serial when available. Linux reads
   `/sys/class/dmi/id/product_serial` (sysfs); Windows uses BIOS serial. Empty
   values and common BIOS placeholders (`To be filled by O.E.M.`, `Not
Specified`, `None`, `Default string`, `System Serial Number`, `0`,
   `XXXXXXXX`, and similar) are omitted so Hub can auto-link an existing
   unmatched asset by serial. Hub does not create a new asset on check-in;
   operators create assets from Console when needed. When a real chassis serial
   is reported, Hub replaces a stored device (and linked asset) serial that is
   empty, an OEM placeholder, or synthetic —
   DMI `product_uuid` / RFC UUID (with or without hyphens) or Linux
   `/etc/machine-id` (32 hex) from older enroll paths. A different real SMBIOS
   serial already stored is left alone. Existing hostname and secret fields
   stay required.
10. Check-in responses may include `desired_agent_version`, `download_url`,
    `sha256`, `commands`, and `modules`. The desired version and download are
    an offer only; the agent updates when a queued `update` command arrives
    (operator, playbook, or after-hours — not automatically from being
    behind). Commands are a closed whitelist (`reboot`, `restart`, `update`)
    — never a shell or SSH string. The client refuses anything else and
    reports the result on the next check-in. Module definitions are
    Hub-issued collector lists; the agent only reads local process and file
    state. Poisoned module payloads fail closed (400). `release_signature`
    accompanies a signed build, and `ssh_certificates` carries the signing keys
    a device should trust once [certificate logins](ssh-certificates.md) are
    on.
11. The worker reconciles the server peer and status tables.

The Linux and Windows endpoint agent is a static binary (`apps/lockhaven-agent`).
It attaches to a device Hub already has, or enrolls a new one, then installs as
a service:

```
curl -fsSL <hub>/install/install-lockhaven-agent.sh | sudo LOCKHAVEN_TOKEN=<token> LOCKHAVEN_BASE_URL=<hub> bash
```

```powershell
$Token = "<token>"; $BaseUrl = "<hub>"; $Script = "$env:TEMP\install-lockhaven-agent.ps1"; Invoke-WebRequest -Uri "$BaseUrl/install/install-lockhaven-agent.ps1" -OutFile $Script; powershell.exe -ExecutionPolicy Bypass -File $Script -Token $Token -BaseUrl $BaseUrl
```

On a listed device the agent installer binds to that record and leaves the
existing tunnel in place. It only calls `POST /api/enroll` when Hub has no
match, so it will not rotate a tunnel key after a reflash. Use the tunnel-only
`enroll-linux.sh` / `enroll-windows.ps1` commands (or `lockhaven-agent enroll`)
when the unit has a new keypair. Local agent state
(`/var/lib/lockhaven/agent.json` on Linux, `%ProgramData%\Lockhaven\agent.json`
on Windows) is enough to start the service without calling Hub again.

From a device page in Console, the Agent tab creates a Linux or Windows install
command that includes the device id so attach binds that listing even when
hostname or serial would be ambiguous. The tab also links agent downloads from
`/install/lockhaven-agent-linux-amd64`, `…-arm64`,
`/install/lockhaven-agent-windows-amd64.exe`, and `…-arm64.exe`.

The Enrollment tokens page is a full-width list. **New token** is in the
header. After create, and whenever you open a token, a side panel shows the
Linux and Windows agent commands (and the older tunnel-only `enroll-linux.sh`
and `enroll-windows.ps1` commands) plus the raw token. Hub stores the token hash
for auth plus an encrypted copy of the secret so those commands can be copied
later. Tokens created before that storage need a new secret issued once.

`POST /api/agent/attach` issues a new check-in secret for the matched device.
Attach never replaces an existing WireGuard tunnel. Use `POST /api/enroll` when
the unit was reflashed and has a new keypair: a unique match re-enrolls in
place.

Matching uses the enrollment token's organization, and its site when the token
has one. Hub binds in this order: explicit device id (agent attach only),
tunnel public key, serial, then hostname.

- A real, unique serial (or a unique DMI `product_uuid` that is not a known
  colliding value) is enough to match even if the hostname changed.
- Some boards share a generic DMI UUID
  (`03000200-0400-0500-0006-000700080009` on FUZHOU TITA TIP600 and similar).
  That value is never enough on its own; Hub also requires the hostname (MAC
  derived on those cabinets) to match. Two listed cabinets with that UUID and
  different hostnames re-enroll independently. A second cabinet must not take
  over the first.
- More than one candidate is `ambiguous` (409). Hub never picks one.
- A hostname match whose stored serial disagrees with the request is
  `hostname_conflict` (409).
- Revoked devices stay rejected (`revoked`, 409; check-ins get a 403). Revocation is not bypassed
  by re-enroll.

Re-enroll is allowed for any currently valid enrollment token. Imaging tokens
are the usual path for reflashing a fleet; they already authorize new enrolls
in the organization, and a unique identity match is a tighter bind than
creating a row. There is no per-token or per-site toggle: an extra flag that
defaults on would not change behavior, and defaulting off would still require
operators to delete the listing. Revoke the token to stop both new enrolls and
re-enrolls. Each re-enroll writes a `device_reenrolled` activity entry with
the token id, the old and new tunnel key fingerprints, and the unchanged VPN
address.

Optional `titles` on check-in is separate from package inventory. Linux agents
read a watch list from `LOCKHAVEN_TITLES_FILE`, or `/etc/lockhaven/titles.json`,
or `/var/lib/lockhaven/titles.json`. When that file is absent, the agent omits
`titles` and Hub keeps the last inventory. A sanitized watch list:

```json
{
  "titles": [
    {
      "key": "cabinet-a",
      "title": "Cabinet A",
      "process": "game-bin",
      "build_file": "/opt/game/BUILD",
      "config_path": "/opt/game/config.json"
    }
  ]
}
```

The TypeScript client in `apps/agent` remains a protocol reference. macOS still
uses that path until that installer ships the Go binary.

Windows installs the same Go agent as a Windows service (`LockhavenAgent`).
Attach never replaces an existing WireGuard tunnel. Greenfield enroll writes and
starts a tunnel. The Linux installer installs `wireguard-tools` when missing;
the Windows installer installs WireGuard when missing. Hub commands stay
`reboot`, `restart`, and `update`.

For tunnel-only Windows enrollment (no agent), the enrollment script can
generate the keypair, call the API over your app hostname, install WireGuard if
needed, import the tunnel, and start it.

## Tunnel-only devices from Console

Some hosts cannot run the enroll scripts or the agent — a UniFi gateway is
the usual example. From **Devices** or **Enrollment tokens**, use
**Create WireGuard config**:

1. Choose the organization, a unique device name, an optional site, and an
   optional route policy.
2. Optionally add an SSH service (port 22 by default). Console reaches that
   service at the device's VPN address. There is no agent on the host; add
   SSH credentials on the device page if you need Console sessions.
3. Hub generates the WireGuard keypair, stores only the public key, and
   shows the `.conf` once (download and QR). The private key is never stored
   or logged. The config includes `PersistentKeepalive = 25` so the peer can
   stay reachable behind CGNAT, and `DNS = 1.1.1.1` so UniFi VPN Client will
   import the file (it rejects a missing or hostname DNS line). That resolver
   is not Hub DNS; split-tunnel traffic still uses the gateway's WAN for it.
4. Import the config on the gateway and activate the tunnel. The listing
   appears in Devices like any other enrolled device. After the worker
   reconciles the peer, SSH and access grants work against the VPN `/32`.
   If the site ISP blocks UDP `51820`, set the UniFi VPN Client server port
   to `8443` (Hub redirects that to WireGuard; existing agents stay on
   `51820`). Use the Hub public IPv4 as the server address if the hostname
   does not resolve on the gateway.

A name that already exists in the organization is refused. That matches the
spirit of re-enroll from `POST /api/enroll`: Hub will not silently create a
second listing. Open the existing device and **Reissue config** (Settings)
to rotate keys. Reissue invalidates the previous public key, keeps the VPN
address, and shows a new one-time config. Agent-enrolled devices cannot use
this path — re-enroll from the host instead.

This does not advertise LAN routes behind the gateway. Route policies still
control what the _device_ may reach through the tunnel, not what sits on
its LAN. Site-to-site routing is a possible follow-up.

## Android

Android devices cannot run the Linux installer on-device. Use the operator-side
script served at `/install/enroll-android.sh`:

1. Create an enrollment token in the Console.
2. On a Mac or Linux workstation with `wg`, `curl`, and `python3` (optional
   `qrencode`), run the Android install command from the Console.
3. The script calls `POST /api/enroll` with `os_family: android`, allocates an
   address from the Android VPN pool (`10.80.60.0/24`), and writes a
   `lockhaven-<hostname>.conf` (plus a QR image when `qrencode` is available).
4. On the device, open the official WireGuard app and import the tunnel from
   file or QR code. Activate the tunnel.
5. Remote screen access is outside Console (for example `adb` / `scrcpy` over
   the VPN). Enrollment registers no SSH/VNC services.

The script does not bring up a WireGuard interface on the workstation — the
config is only for the Android device.

## Imaging tokens (no site)

Tokens can omit a site. Use a reusable shared token with no site when mass
imaging systems before you know their final location. Enrollment still creates
the device, allocates a VPN address, authenticates the tunnel, and installs SSH
access so remote sessions work out of the box. Assign the device to a site later
from the Console.

Imaging enrollments share one organization SSH keypair. Every Linux host that
enrolls with an imaging token gets the same public key in `authorized_keys`, and
Console sessions use the matching private key. That means you can reach every
imaged device after mass enrollment without per-host key setup.

New imaging tokens last 7 days, or 90 days when shared. Extend a shared token in
the Console before it ends, or images that contain it stop enrolling. Imaging
tokens created before this limit keep working until you revoke them. Site tokens
still require an expiration date.

Only one active shared imaging token is allowed per organization at a time.
Shared site tokens are still limited to one active token per site.

## SSH keys

Sites get an SSH keypair automatically when created. Organizations get an
imaging SSH keypair automatically when you create an imaging token or enroll
without a site. Enrollment installs the matching public key on Linux hosts with
no operator steps. Console sessions use the stored private key.

With **SSH on new devices** turned on for an organization, Linux enrollments get
no shared key and are set up for [SSH certificates](ssh-certificates.md)
instead.
