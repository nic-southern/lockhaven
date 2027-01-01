# Deployment

## Local Development

- Use `pnpm install`.
- Start Postgres and Redis locally with Docker Compose.
- Use `DATABASE_URL=postgresql://postgres:<password>@127.0.0.1:5432/nms_vpn`.

## Production Deploy

Lockhaven has two host deployment paths, plus a **manual** GitHub Actions
workflow that builds the images and deploys them.

### Manual deploy from GitHub Actions

CI tests every pull request and every `main` push. It doesn't build container
images, and production is **not** updated automatically. When you are ready, run
the **Deploy** workflow on `main` (Actions → Deploy → Run workflow) and type
`deploy` to confirm. The run:

1. Waits for CI to pass on that commit, and stops if CI failed or was cancelled.
2. Builds `lockhaven-web` and `lockhaven-worker` and publishes them to GHCR,
   tagged `main` and with the commit.
3. Waits until a reviewer of the `production` environment approves it.
4. Updates the hub.

Field desktop is a separate workflow (**Actions → Field desktop**); it is not
part of PR CI. Deploy puts the newest Field packages built from `main` into
`lockhaven-web`; packages from other branches are ignored. To publish new Field
installers, run **Field desktop** on `main`, then **Deploy**. GitHub deletes the
packages after 90 days, so run **Field desktop** on `main` before then.

The last step connects through SSM, syncs
`deploy/production.compose.yml` plus the host helpers in `infra/systemd/`
(`vpnctl` and `install-flow-logging.sh`), pulls the new images, runs
migrations, and restarts the stack via
[`scripts/remote-compose-update.sh`](../scripts/remote-compose-update.sh).

One-time setup (AWS hub from `infra/terraform-aws`):

1. Add repository variables `AWS_DEPLOY_ROLE_ARN` and `AWS_HUB_INSTANCE_ID`
   from the Terraform outputs `deploy_role_arn` and `hub_instance_id`.
   `AWS_REGION` is optional and defaults to `us-east-1`.
2. Create the `production` environment (Settings → Environments). Add a
   required reviewer, turn off the administrator bypass, and allow only the
   `main` branch to deploy. The AWS role trusts any job in this environment,
   so these rules decide who can deploy.
3. Create `/opt/lockhaven/aws.env` on the hub as described in
   `infra/terraform-aws/README.md`.
4. Remove the old repository secrets `DEPLOY_HOST`, `DEPLOY_SSH_PRIVATE_KEY`
   and `DEPLOY_SSH_USER`; the workflow no longer uses SSH.
5. Remove repository variable `AUTO_DEPLOY` if it is still set (auto-deploy
   on `main` is no longer used).

You can also update the host with
`DEPLOY_ONLY=1 DEPLOY_HOST=<ip> bash scripts/deploy-production.sh`.

### Terraform Deploy

Use this path when Lockhaven should provision and bootstrap the production host.
The default Terraform provider config targets DigitalOcean.

- Copy `/.env.stage.example` to `/.env.stage`.
- Edit `/.env.stage` with hostnames, droplet settings, image pull credentials,
  admin credentials, and `PRODUCT_NAME`.
- Copy `infra/terraform/provider.tf.example` to
  `infra/terraform/provider.tf`; change it only if you are adapting the
  Terraform path away from the default DigitalOcean setup.
- Set `DO_TOKEN` in `/.env.stage` or export `TF_VAR_do_token`.
- Run [`scripts/deploy-production.sh`](../scripts/deploy-production.sh).

The script generates `.env.deploy` from `/.env.stage`, provisions the droplet,
copies the production Compose file, starts the stack, runs migrations, and
refreshes the admin user.

### DIY Existing Host

Use this path when Docker and Docker Compose already exist on the host. The full
repository does not need to be cloned onto the server.

Create this layout on the host:

```text
/opt/lockhaven/
  .env.deploy
  deploy/
    production.compose.yml
  scripts/
    remote-compose-update.sh
  infra/systemd/          # optional, enables VPN firewall sync and flow logging
    vpnctl
    install-flow-logging.sh
```

Copy [`deploy/production.compose.yml`](../deploy/production.compose.yml) into
the `deploy` directory, then create `.env.deploy` beside it. Start from
`/.env.example`, set `APP_ENV=production`, and include production values for
hostnames, secrets, database passwords, admin credentials, `PRODUCT_NAME`,
`MAIL_FROM`, `RESEND_API_KEY` or `SMTP_URL`, `WEB_IMAGE`, and `WORKER_IMAGE`.

You can use the published Lockhaven images directly; build and publish your own
images only when customizing the app. Point `WEB_IMAGE` and `WORKER_IMAGE` at
the desired `ghcr.io/nic-southern/lockhaven-*:<tag>` images.

Then run:

```bash
cd /opt/lockhaven
bash scripts/remote-compose-update.sh
```

Or the equivalent Compose commands:

```bash
cd /opt/lockhaven
docker compose --env-file .env.deploy -f deploy/production.compose.yml pull
docker compose --env-file .env.deploy -f deploy/production.compose.yml up -d --remove-orphans
docker compose --env-file .env.deploy -f deploy/production.compose.yml run --rm migrate
```

### Edge proxy

Public Console and remote-session hostnames (`APP_HOSTNAME`, `GUAC_HOSTNAME`)
are advertised with Docker labels on the `proxy` network. Set Caddy
(caddy-docker-proxy) or Traefik as the single listener on ports 80 and 443.
Do not run both, and do not add a second Caddy from this Compose file. Web and
the remote-session service already join `proxy` so a Caddy that watches Docker
on that network can route the same hostnames Traefik does. If Caddy is the
listener, leave the `traefik` service stopped so it does not also bind 80/443.

### Connection Flow Logging

`vpnctl sync-firewall` adds `log`/`counter` rules for every new connection
entering `wg0`, tagged with a prefix that encodes direction (`in` for traffic to
the hub itself, `fwd` for forwarded traffic) and verdict (`accept`/`drop`).
Admin connections to devices also end in `-session` or `-nosession`, which
records whether a timed session covered them. The Console lists the ones without
a session, so you can see what would stop before a profile requires sessions.
[`infra/systemd/install-flow-logging.sh`](../infra/systemd/install-flow-logging.sh)
installs `ulogd2`, subscribes it to that NFLOG group, and writes one JSON line
per connection to `/var/log/lockhaven/flows.jsonl` (rotated daily, kept 7
days). The worker mounts that directory read-only and its `flow-ingest` job
tails the file, attributes each connection to a device or admin profile, and
stores it in `connection_events`; `rollup-connections` aggregates per day into
`connection_daily` and `prune-history` applies retention. `rollup-uptime`
rebuilds daily device online time from tunnel samples into `device_uptime_daily`.
`send-report-schedules` emails weekly or monthly reports with spreadsheet
attachments to configured email channels.

Optional worker settings:

- `FLOW_LOG_PATH` — path inside the worker container (default
  `/var/log/lockhaven/flows.jsonl`).
- `FLOW_RETENTION_DAYS` — raw connection events to keep (default `30`).
- `FLOW_ROLLUP_RETENTION_DAYS` — daily rollups to keep (default `365`).

Both deploy scripts, Terraform, and the manual Deploy workflow run the installer; it is
idempotent and only restarts `ulogd2` when its config changes.

### Outbound mail

Invitations, password resets, and alert messages are sent through the Hub:

- `MAIL_FROM` — From address, for example `Lockhaven <noreply@example.com>`.
- `RESEND_API_KEY` — preferred provider. When set, the Hub uses Resend.
- `SMTP_URL` — fallback when `RESEND_API_KEY` is empty, for example
  `smtps://user:pass@smtp.example.com:465`.

Leave both provider variables empty to skip delivery. Invitations still create a
one-time link that an administrator can copy from the Console.

Webhook channels POST a versioned JSON body and sign it with
`X-Lockhaven-Signature: sha256=…` over `{timestamp}.{body}`, using
`X-Lockhaven-Timestamp` and the per-channel secret shown once at creation.

### Session recordings

Browser sessions are recorded on the session gateway. The recording directory
is shared with the Console so people can play or download a recording after
the session ends. Override with:

- `SESSION_RECORDING_ROOT` — directory inside the containers (default
  `/var/lib/guacamole/recordings`). <!-- pragma: allowlist secret -->
- `SESSION_RECORDING_RETENTION_DAYS` — how long to keep recordings (default
  `30`).
- `ACCESS_REQUEST_TTL_HOURS` — how long an access request stays valid
  (default `8`).

### Single sign-on

The Console can sign people in through the company identity provider.
Set `SSO_OIDC_*` in `.env.deploy` and keep the client secret on the host.
See [Single sign-on](sso.md).

- `SSO_OIDC_ISSUER` — default `https://auth.newmarketsecurity.com/realms/nms`.
- `SSO_OIDC_DISCOVERY_URL` — OpenID discovery document.
- `SSO_OIDC_CLIENT_ID` — default `lockhaven`.
- `SSO_OIDC_CLIENT_SECRET` — host-only; use `replace_me` in examples.
- `SSO_ALLOWED_DOMAINS` — comma-separated email domains allowed to join.
- `SSO_REQUIRED` — when `true`, matching people must use SSO. Default
  `false`; password and passkeys stay available.
- `SSO_TRUST_IDP_MFA` — skip the in-app authenticator after SSO.

### Production Expectations

- Use the published Lockhaven images, or build and push your own customized web
  and worker images.
- Prefer the manual Deploy workflow, or pull and restart Docker Compose
  manually.
- Run database migrations through the worker image after each deploy.
- Over the tunnel, the hub itself answers only on ports 80 and 443. Manage the
  host with SSM or SSH from outside the tunnel.
- Keep Postgres, Redis, and Guacamole on private Docker networks.
- Only the worker's service checks, the session gateway and the screen gateway
  reach devices. The containers have their own bridges, `lh-probe`, `lh-gateway`
  and `lh-screen`, which `vpnctl` matches by
  name when the worker sets `VPN_RESTRICT_CONTAINERS=1`. This needs Docker
  Engine 28 and Docker Compose 2.33 or newer. With your own compose file, copy
  these networks before setting it, or service checks and browser sessions stop.
- Keep domain names configurable through environment variables.
- Manage host firewall rules with `iptables` in the `DOCKER-USER` chain, not a
  standalone `nftables` ruleset.
- WireGuard listens on UDP `51820`. `vpnctl sync-firewall` also redirects
  UDP `8443` to that port so a gateway whose ISP blocks `51820` can still
  connect. TCP `443` (Console HTTPS) is unchanged. Allow **UDP 8443** on
  the DigitalOcean cloud firewall. Existing agents keep using `51820`;
  set the UniFi VPN Client port to `8443` when `51820` is blocked.

### Backups

Encrypted control-plane backups, restore, and the daily timer are documented in
[`docs/backup.md`](backup.md). The passphrase lives in `/opt/lockhaven/backup.env`,
not in `.env.deploy`.
