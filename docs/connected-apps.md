# Connected apps

An assistant such as Claude can start, extend and end timed sessions for the
person who connected it. It works as that person: the same devices, roles,
reasons, time limits and site approvals apply, and each session is recorded as
started from Claude.

## Connect

1. In the Console, open your account and copy the address under **Connected
   apps**. It is `{APP_BASE_URL}/api/mcp`.
2. Add it as a custom connector in Claude, or run
   `claude mcp add --transport http lockhaven {APP_BASE_URL}/api/mcp`.
3. Sign in when asked and choose **Allow**.

The session opens from your own computer's tunnel, so that computer has to be
connected to the VPN. The app gets addresses and ports, never passwords or
private keys. If [SSH certificates](ssh-certificates.md) are on, it can also
send your computer's public key and get a certificate for the session.

## What it can do

| Tool                  | Does                                                    |
| --------------------- | ------------------------------------------------------- |
| `find_devices`        | Searches the devices you can see                        |
| `list_sessions`       | Lists open sessions and your own tunnels                |
| `start_session`       | Opens SSH, VNC or RDP to a device, or SSH to several    |
| `extend_session`      | Keeps your own session open longer, up to its limit     |
| `check_request`       | Tells whether you approved a session                    |
| `end_session`         | Closes a session and cuts off what is connected through |
| `get_ssh_certificate` | Makes an SSH certificate for your open session          |

## Approve each session

Turn on **Approve each session** in your account, under **Connected
apps**, and nothing opens until you say so. The app gets no address or port
before that.

A request names the devices, the reason and the length. You answer it in the
Console or in the [Keyonloan app](../apps/lockhaven-app/README.md), which can
also notify your phone.

- An app can't approve its own request. `check_request` only tells it how you
  answered.
- A request expires after five minutes. The session's time starts when you
  approve it.
- Making a session longer needs approval too. Ending one doesn't.
- At most three requests wait at a time.
- If a site approves each session, that approval comes first.

Each person sets this for themselves, and it is off at first. It covers sessions
that connected apps start, not ones you start yourself. An app that can control a
browser where you are signed in to the Console could press **Approve** there, so
don't give it that browser.

## Limits

- Connecting always shows a page to allow it, even for an app that is already
  connected.
- Disconnecting takes effect on the next request. Changing or resetting the
  password, signing out everywhere else, and an administrator signing the
  person out all disconnect every app. Suspending the person blocks them.
- A connection that is not used for 14 days has to be made again.
- Apps identify themselves with a document on their own site. Only `claude.ai`
  and `claude.com` are accepted. Set `CONNECTED_APP_HOSTS` to a comma-separated
  list to replace them.
- The Console has to be served over HTTPS and be reachable from the app.
