# Keyonloan app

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

The app asks which workspace to connect to. That is the address of your
Console, such as `console.example.com`. The browser opens, and your usual
sign-in works there. Workspaces you used before are offered next time. Your account needs
permission to create VPN profiles; the app shows up in the Console as
"Keyonloan app on" and the computer's name. A profile made before the rename
keeps its "Lockhaven app on" name and still works.

Run `./install.sh` from the unpacked folder once to add the app to your menu.
The Console's **Connect** tab can then open it: choose **Keyonloan app** there.
Such a link only names a device. The app still asks before it connects, because
any website could open one.

The list on the left also shows your sessions that were started somewhere else,
such as in the Console. Closing the app leaves those open.

For SSH the app tries a certificate made for that session where the device
accepts them, then the keys in your SSH agent, then asks for a password. The
bar above the terminal shows which one was used. A device may not have every
account that certificates work for. If it refuses the one you chose, the app
tries the others from that list and remembers the one that worked. It never
swaps an account that isn't on the list.

For VNC the app uses the password saved for the device in the Console, and asks
for one when none is saved or it doesn't work. The Console gives it only to the
person whose VNC session is running, and records that in the audit log. The app
keeps it in memory and never writes it down.

### Approve requests

The app shows what waits for your answer: sessions that Claude asked for, if you
[approve those yourself](../../docs/connected-apps.md#approve-each-session), and
requests from other people at sites that approve each session. On Linux you
also get a desktop notification while the app is open. On a phone you can get
notifications all the time, see below.

### As a Flatpak

A Flatpak checks for a new version every half hour while it is open and
installs it in the background. Your desktop asks once whether the app may do
that. The new version starts the next time you open the app, or when you choose
**Restart now**, which is offered while no session is open.

If you move from the unpacked folder, run `./install.sh --remove` there first.
Otherwise both copies answer the Console's links. You stay signed in, because
both keep the sign-in in the system keyring. The list of workspaces you used
before starts empty.

## On an Android phone

The app needs Android 8 or newer and no Google services. While a connection is
open, a notification keeps it alive in the background. Swiping the app away
ends your sessions.

- In a terminal, the row above the keyboard has Esc, Tab, Ctrl, Alt, the arrow
  keys, copy and paste. Ctrl and Alt apply to the next key.
- On a device's screen, a tap clicks and holding a finger down right-clicks.
  Hold and then move to drag. Two fingers zoom.
- There are no SSH agents on a phone, so SSH needs a device with certificate
  logins or a password.
- The sign-in is encrypted with a key from the phone's own key store.

Approval notifications are off until you turn them on in the app. They don't
use Google's push service or another app, so they also work on GrapheneOS. The
app keeps its own connection to your Console instead:

- Android shows a small permanent notification for it, and it uses some battery.
  You can hide that one in the phone's settings.
- Android asks whether the app may run in the background without limits. Without
  that, a phone that lies still gets requests late or not at all.
- The connection can only read what is waiting for you. Approving also needs
  your sign-in, which lasts 12 hours. After that a tap on the notification opens
  the app, and you sign in there first.
- **Approve** on the notification asks for your screen lock. Before Android 12
  it is only in the app.
- A locked phone shows the device and the reason too, unless you hide sensitive
  notifications in its settings.
- The Console lists your phones under **Connected apps** and can remove one.

Install it from the [releases page](https://github.com/nic-southern/lockhaven/releases):
open the `.apk` on the phone. The app looks for a newer version every six hours
and downloads it on Wi-Fi. It asks once to be allowed to install apps. From
then on, Android 12 and newer install updates without asking, when you leave
the app and no session is open. Older versions ask each time.

## Build

You need Flutter, Go, and on Linux the GTK 3 development packages.

```bash
cd apps/lockhaven-app
flutter build linux --release
./build/linux/x64/release/bundle/lockhaven
```

For Android you also need the Android SDK with its NDK:

```bash
flutter build apk --release --target-platform android-arm64
```

The file is `build/app/outputs/flutter-apk/app-release.apk`. A phone only
updates an app when the new file is signed with the same key. Put your key's
details in `android/key.properties`, which git ignores:

```properties
storeFile=/path/to/key.jks
storePassword=...
keyAlias=...
keyPassword=...
```

Without that file the build uses your computer's debug key, which is fine for
trying it out.

For a Flatpak you also need `flatpak-builder` and the Flathub remote:

```bash
scripts/package-lockhaven-flatpak.sh
flatpak remote-add --user --no-gpg-verify lockhaven-local dist/flatpak/repo
flatpak install --user lockhaven-local com.keyonloan.app
```

Linux and Android are the only packaged platforms for now. The connection core also compiles
for Windows and macOS, and CI keeps it that way.

## Publish the Android app

The `Keyonloan app for Android` workflow builds each change on main, signs it
and adds it to the releases page. It does nothing until these are set in the
repository's settings:

1. Under Environments, make `android-release`, allow only main to deploy, and
   add the secret `ANDROID_SIGNING_KEY`.
2. Under Actions variables, set `ANDROID_RELEASES` to `on`.

Make the key like this and keep a copy of the file somewhere safe. Phones only
accept updates signed with it. If you lose it, everyone has to uninstall the
app and install it again.

```bash
openssl req -x509 -newkey rsa:4096 -nodes -days 10950 -subj "/CN=Keyonloan app" -keyout android-signing-key.pem -out android-signing-key.pem
```

An APK you build yourself doesn't look for updates.

## Publish the Flatpak

The `Lockhaven app Flatpak` workflow builds each change on main, signs it and
puts it on GitHub Pages. It does nothing until these are set in the
repository's settings:

1. Under Pages, choose GitHub Actions as the source and enter your domain. Use
   a domain of your own, because installed apps keep looking at the address
   they were installed from.
2. Under Environments, `github-pages`, add the secret `FLATPAK_SIGNING_KEY`
   and allow only main to deploy.
3. Under Actions variables, set `FLATPAK_URL` to the address, such as
   `https://flatpak.example.com`.

Make the key like this and keep a copy of the file somewhere safe. Installed
apps only accept updates signed with it. If you lose it, everyone has to
install the app again.

```bash
gpg --batch --passphrase '' --quick-gen-key "Lockhaven app updates" ed25519 sign never
gpg --armor --export-secret-keys "Lockhaven app updates" > flatpak-signing-key.asc
```

An app can't update itself to a version that asks for more permissions. Changes
to `finish-args` in `linux/flatpak/com.keyonloan.app.yml` make everybody run
`flatpak update` once.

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

`curl http://127.0.0.1:3900/lab/ask` adds a request that waits for approval.

## Test

```bash
cd apps/lockhaven-app && flutter analyze && flutter test
cd core && go test ./...
```

The VNC tests compare pictures with real servers. They are skipped when
`Xtigervnc`, `x11vnc`, `Xvfb`, `xterm`, `xdotool`, `xwd` or ImageMagick is
missing.
