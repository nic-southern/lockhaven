# Lockhaven app

A client app for opening SSH and VNC to devices. It is a prototype: it doesn't
cover assets and label printing yet, so [Field](../lockhaven-field/README.md)
stays the app for site visits.

- Every connection is a timed session with a reason, admins included. The app
  hangs up when the time is over.
- It has its own WireGuard tunnel inside the app. No VPN client or admin rights
  are needed, and nothing else on the computer can use the tunnel.
- The tunnel is set to require sessions before it is used, so it reaches
  nothing on its own.
- The sign-in and the tunnel's key are kept in the system keyring. Without a
  keyring they are only kept until the app closes, never in a file.
- A device's screen is view-only until you choose **Take control**.

## Use

Sign in with the Console address. The browser opens, and your usual sign-in
works there. Your account needs permission to create VPN profiles; the app
shows up in the Console as "Lockhaven app on" and the computer's name.

Run `./install.sh` from the unpacked folder once to add the app to your menu.
The Console's **Connect** tab can then open it: choose **Lockhaven app** there.
Such a link only names a device. The app still asks before it connects, because
any website could open one.

The list on the left also shows your sessions that were started somewhere else,
such as in the Console. Closing the app leaves those open.

For SSH the app tries a certificate made for that session where the device
accepts them, then the keys in your SSH agent, then asks for a password. The
bar above the terminal shows which one was used.

For VNC the app uses the password saved for the device in the Console, and asks
for one when none is saved or it doesn't work. The Console gives it only to the
person whose VNC session is running, and records that in the audit log. The app
keeps it in memory and never writes it down.

## Build

You need Flutter, Go, and on Linux the GTK 3 development packages.

```bash
cd apps/lockhaven-app
flutter build linux --release
./build/linux/x64/release/bundle/lockhaven
```

Linux is the only packaged platform for now. The connection core also compiles
for Windows and macOS, and CI keeps it that way.

## How it fits together

| Path           | What it does                                                   |
| -------------- | -------------------------------------------------------------- |
| `lib/`         | The window, in Flutter, and the calls to the Console           |
| `core/`        | Tunnel, SSH, VNC and keyring, in Go, built as a shared library |
| `core/lab`     | A VPN server for tests, which blocks ports like the real one   |
| `core/cmd/lab` | A stand-in Console for working on the app without a real one   |

## Work on it without a Console

Point the stand-in Console at an SSH and a VNC server on your computer, then
sign in to `http://127.0.0.1:3900`. It lets anybody in, so keep it local.

```bash
cd apps/lockhaven-app/core
go run ./cmd/lab -ssh 127.0.0.1:22 -vnc 127.0.0.1:5900
```

## Test

```bash
cd apps/lockhaven-app && flutter analyze && flutter test
cd core && go test ./...
```

The VNC tests compare pictures with real servers. They are skipped when
`Xtigervnc`, `x11vnc`, `Xvfb`, `xterm`, `xdotool`, `xwd` or ImageMagick is
missing.
