# SSH certificates

Hub can sign a short-lived SSH certificate for one timed session instead of
relying on a key that is saved on every device. It is off until you set it up,
and it adds to what a device accepts: saved keys keep working.

## How it works

- A device trusts Hub's signing key. It accepts a certificate only when the
  certificate names that device.
- A certificate is made for one session. It stops working when the session
  ends as planned, and it only works through the hub's tunnel address. Ending
  a session early closes the port right away.
- `ssh-signer` holds the only access to the signing key. It looks up the
  session itself and refuses anything that is not open.
- Console SSH uses a certificate by itself when the device's certificate
  logins are working. Otherwise it uses the saved login.

## Set up Hub

Do these in order. Devices remember the first signing keys they accept, so the
recovery key has to be in place before the first device is turned on.

1. **Make a recovery key** on a computer that is not the hub, and keep it
   offline with its passphrase stored separately:

   ```bash
   ssh-keygen -t ecdsa -b 384 -f lockhaven-recovery -C lockhaven-recovery
   ```

   Only the `.pub` file goes to Hub.

2. **Create the signing key.** With `infra/terraform-aws`, set
   `ssh_certificate_key_p384 = true` and apply. Elsewhere, create an asymmetric
   KMS key of type `ECC_NIST_P384` for signing and allow the hub
   `kms:GetPublicKey` and `kms:Sign` on it.
3. **Limit who can use it.** Containers reach the instance role through the
   metadata address. Allow that address only from the `lh-signer` bridge, and
   from `lh-probe`, where the worker reads the database password.
   `infra/cloud-init/user-data.yaml` sets this up on a new hub. On a running
   hub, add the same rules once at the top of `DOCKER-USER` and `OUTPUT`, then
   run `netfilter-persistent save`. The host's user ID 1000 is blocked too,
   because guacd uses it, so run cloud commands on the host with `sudo`.
4. **Set the values** in `.env.deploy` and start the service:

   | Name                         | Value                                          |
   | ---------------------------- | ---------------------------------------------- |
   | `COMPOSE_PROFILES`           | `ssh-certificates`                             |
   | `SSH_SIGNER_URL`             | `http://ssh-signer:4600`                       |
   | `SSH_SIGNER_TOKEN`           | `openssl rand -hex 32`                         |
   | `SSH_CA_KMS_KEY_ID`          | ARN of the signing key                         |
   | `SSH_RECOVERY_CA_PUBLIC_KEY` | Type and key from the recovery `.pub` file     |
   | `SSH_CERT_LOGIN_USERS`       | Accounts people log in as, such as `root,tech` |

   The Console shows certificate settings once `SSH_SIGNER_URL` is set.

For local development, set `SSH_CA_KEY_FILE` to a P-384 private key in PEM form
instead of `SSH_CA_KMS_KEY_ID`. Production refuses a key file.

## Turn on a device

A device needs Linux and agent 0.6.0 or newer. Agents 0.4.0 and 0.5.0 only
accept the older P-256 signing key. Open its **Agent** tab and turn on
**Certificate logins**. On its next check-in the agent:

1. checks the new setting in a copy, and stops if any other option would change
2. adds it to the SSH server and reloads it, which keeps open connections
3. logs in to the device itself with a two-minute certificate
4. puts the old settings back if that login fails

The tab then shows **Working**, or why it didn't work. The agent tests the login
again every day. It won't turn certificate logins off while they are the only
way in.

The agent writes `/etc/ssh/sshd_config.d/50-lockhaven-certificates.conf` and
the files in `/etc/ssh/lockhaven`. It leaves devices alone that already trust
another signing key.

## New devices

**Enrollment** has a switch for each organization. While it is on, Linux
devices that enroll are set up for certificates and never receive the shared
SSH key. Leave it off until the installers you use include agent 0.6.0 or
newer. An older agent refuses a P-384 signing key, and the device would then
have no SSH login from Hub.

## Log in from your computer

1. Make a key once: `ssh-keygen -t ed25519 -f ~/.ssh/lockhaven`.
2. Start a timed session for SSH, then choose **Get certificate** and paste
   `~/.ssh/lockhaven.pub`.
3. Save the certificate as `~/.ssh/lockhaven-cert.pub` and connect:

   ```bash
   ssh -i ~/.ssh/lockhaven root@<address>
   ```

Ask for a new certificate after extending a session. A session with more than
250 devices gets several certificates; pass each with `-o CertificateFile=`.

## Screens through SSH

VNC has weak passwords and no encryption of its own. Hub can open a device's
screen through SSH instead, with a certificate that is good for the screen and
nothing else: no commands, no terminal, no other port. It is off until you set
it up, and then chosen for each device.

To set it up, add these to `.env.deploy` and start the service:

| Name                   | Value                             |
| ---------------------- | --------------------------------- |
| `COMPOSE_PROFILES`     | `ssh-certificates,screen-gateway` |
| `SCREEN_GATEWAY_URL`   | `http://screen-gateway:4610`      |
| `SCREEN_GATEWAY_TOKEN` | `openssl rand -hex 32`            |

`screen-gateway` makes a key for each browser session, signs in to the device
and gives the session gateway a local port. The host firewall lets it reach port
22 on devices and nothing else, so a device whose SSH server uses another port
keeps its direct connection.

On a device with agent 0.7.0 or newer and working certificate logins, open the
**Agent** tab and choose how its screen opens:

- **Direct** is how it was before.
- **Through SSH** uses SSH and leaves the VNC port open. Start here and open the
  screen once from the browser.
- **Only through SSH** also takes VNC off the network. When the agent runs the
  VNC server, the screen then has no password. The agent leaves a VNC server
  that something else installed alone, so set that one to listen on `127.0.0.1`
  without a password yourself. Hub deletes its saved password once the device
  reports that the screen needs none (agent 0.7.1 or newer for a server the
  agent doesn't run).

Without a password, every account on the device itself can open its screen.
Keep that in mind for computers that several people log in to.

To go back, choose **Direct**. The device starts asking for its old password
again. Read it over SSH and save it on the **Services** tab. When the agent runs
the VNC server, it is in `/var/lib/lockhaven/screen-password`.

From your own computer, start a timed VNC session from Claude or the app. With
another VNC viewer, use the certificate to forward a port:

```bash
ssh -N -i ~/.ssh/lockhaven -L 5901:127.0.0.1:5900 root@<address>
```

Then connect the viewer to `127.0.0.1:5901`.

## Recovery

If Hub or its signing key is gone, sign a certificate with the recovery key.
The principal is `lockhaven-device:` and the device's ID, which is also in
`/etc/ssh/lockhaven/principals/`:

```bash
ssh-keygen -s lockhaven-recovery -I recovery -n lockhaven-device:<device-id> \
  -V +1h ~/.ssh/lockhaven.pub
```

## Replace a signing key

A device refuses signing keys that differ from the ones it first accepted, even
from Hub. After changing either key, run this on each device with the old login
still in place:

```bash
sudo lockhaven-agent accept-ssh-keys
```

It allows one change, at the next check-in. The agent tests a login before it
keeps the new keys.

## Move from P-256 to P-384

Hubs set up before agent 0.6.0 have a P-256 signing key, and a recovery key that
may be Ed25519. Both kinds still work. Change them together, because each device
has to allow the change by hand.

1. Update every device that uses certificate logins to agent 0.6.0 or newer, and
   check that each still has another way in.
2. Make a new recovery key with the command under [Set up Hub](#set-up-hub).
3. Create the new signing key. With `infra/terraform-aws`, add
   `ssh_certificate_key_p384 = true`, keep `ssh_certificate_key = true`, and
   apply.
4. Shortly before the switch, run `sudo lockhaven-agent accept-ssh-keys` on each
   of those devices.
5. Set `SSH_CA_KMS_KEY_ID` and `SSH_RECOVERY_CA_PUBLIC_KEY` to the new keys and
   restart `ssh-signer`.
6. Check that each device's **Agent** tab shows **Working** again. Until then
   Console SSH uses the saved login.

To go back, put the old values in `.env.deploy`, restart `ssh-signer` and run
`accept-ssh-keys` on the devices that already moved. Keep the old keys until all
devices show **Working**.
