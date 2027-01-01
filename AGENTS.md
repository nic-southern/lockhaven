# AGENTS.md

## Product Context

Lockhaven is a WireGuard-backed access platform for remote infrastructure. It
enrolls remote clients, maintains private connectivity, tracks device inventory,
and reaches services like VNC, SSH, SQL, and internal web apps without exposing
devices directly.

The intended suite is:

- `Lockhaven Hub` - control plane for organizations, sites, devices, policies,
  sessions, audit history, and admin access.
- `Lockhaven Agent` - endpoint enrollment and check-in client.
- `Lockhaven Console` - web UI for inventory, access, health, and operations.
- `Lockhaven Gateway` - private service access and policy enforcement.
- `Lockhaven Relay` - connectivity layer for constrained environments.

Current repo scope includes Hub, Console, Gateway-adjacent service launch flow,
WireGuard reconciliation worker, deployment automation, and shared packages.
The current public repository is
`https://github.com/nic-southern/lockhaven.git`.

## Working In This Repo

- Install dependencies with `pnpm install`.
- Run the web app with `pnpm dev:web`.
- Run the worker with `pnpm dev:worker`.
- Run the field desktop app with
  `cd apps/lockhaven-field && flutter run -d linux`.
- Field desktop CI is **Actions → Field desktop** (manual). It is not
  part of PR / Hub CI.
- Run tests with `pnpm test`.
- Check formatting with `pnpm format:check`.
- Build everything with `pnpm build`.
- Typecheck everything with `pnpm typecheck`.
- Lint everything with `pnpm lint`.
- Run database migrations with `pnpm --filter @nms/db db:migrate`.
- Bootstrap an admin with `pnpm db:bootstrap-admin`.

## Core Paths

- `apps/web` - Next.js Console, session UI, tRPC route handlers, auth routes,
  enrollment endpoints, and health checks.
- `apps/lockhaven-field` - Flutter desktop field technician app (Linux,
  Windows, macOS) for site inventory and scan flows.
- `apps/lockhaven-agent` - static Linux and Windows endpoint agent (join, attach, enroll, check-in) and its Debian package.
- `apps/agent` - TypeScript enrollment and check-in client.
- `apps/worker` - WireGuard reconciliation and service health jobs.
- `packages/shared` - Domain schemas and shared product types.
- `packages/db` - Database schema, migrations, and admin bootstrap script.
- `packages/auth` - Authentication, roles, and permission helpers.
- `packages/vpn` - WireGuard command builders and VPN state parsing.
- `packages/remote-access` - Remote service connection provisioning.
- `packages/api-contract` - tRPC router, procedures, and API schemas.
- `infra` - Cloud-init, Terraform, and systemd helpers.
- `deploy` - Production Docker Compose definition.
- `docs` - Architecture, deployment, enrollment, and safety docs.

## Naming And Branding

- The product is called Keyonloan (Lockhaven until December 2026). The default
  product name is `Keyonloan`; the repository, images, agent, paths and package
  names keep `lockhaven`.
- `PRODUCT_NAME` controls customer-facing UI/auth naming for white-label
  deployments.
- Container image names are `lockhaven-web` and `lockhaven-worker`.
- Production host paths use `/opt/lockhaven`.

## Deployment Notes

- `scripts/deploy-production.sh` generates `.env.deploy`, starts the production
  Compose stack, applies database migrations, and refreshes the admin user.
- Production deploys pull images from GHCR and require `GHCR_USER` plus
  `GHCR_READ_TOKEN` during bootstrap.
- Production runs on AWS (`infra/terraform-aws`). Deploy
  manually via Actions → Deploy on `main` (type `deploy` to confirm). It waits
  for CI to pass on the commit, builds and publishes the images, then waits for
  approval in the `production` environment. CI itself builds no images. Deploy
  assumes an IAM role through GitHub OIDC and runs the update on the hub over
  SSM. Requires repository variables `AWS_DEPLOY_ROLE_ARN` and
  `AWS_HUB_INSTANCE_ID`, and `/opt/lockhaven/aws.env` on the hub (see
  `infra/terraform-aws/README.md`).
- `scripts/remote-compose-update.sh` runs pull, migrate, and restart on an
  existing `/opt/lockhaven` host.

## Safety Rules

- Do not commit secrets, private keys, state files, or real inventory.
- Keep example values sanitized.
- Prefer shared schemas and helpers over ad hoc duplication.
- Preserve shipped/deployed compatibility unless the user explicitly asks to
  migrate it, especially host paths, database names, and image references.
- Public-facing copy should be neutral product language. Do not expose vendor,
  framework, database, or implementation details in UI strings.

## Cursor Cloud specific instructions

This cloud environment is **production-oriented**: do **not** start local
Postgres/Redis via root `docker-compose.yml`. Prefer the deployed production
stack (`deploy/production.compose.yml` on the droplet) for end-to-end work.

### Commands

Standard install/lint/test/build/dev commands are listed under
**Working In This Repo** above and in `README.md`.

### Gotchas

- `pnpm --filter @nms/web dev` (`pnpm dev:web`) sources the root `.env`
  unconditionally (`set -a; . ../../.env`). Create a gitignored root `.env`
  before starting the web app, or the script fails immediately.
- Production Postgres/Redis live on the private Docker network on the host.
  Pointing a laptop/cloud `pnpm dev:web` at production requires an SSH tunnel
  (or equivalent). Otherwise exercise the **deployed** Console URL.
- Do not run a second `pnpm dev:worker` against production Redis/DB from this
  VM: the worker needs host WireGuard/`vpnctl` and a duplicate reconciler can
  fight the production worker. Keep VPN reconciliation on the droplet.
- Guacamole remote-session E2E needs the production Guacamole stack; console
  inventory/auth/enrollment UI does not.
- Pre-commit runs `pnpm format:check`. Pre-push also runs `pnpm lint`,
  `pnpm typecheck`, and `pnpm test`. Flutter Field is not in those hooks;
  trigger **Actions → Field desktop** when that app changes.
