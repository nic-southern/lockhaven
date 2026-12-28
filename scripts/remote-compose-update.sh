#!/usr/bin/env bash
set -euo pipefail

# Host-side update for an existing Lockhaven install.
# Expects /opt/lockhaven/.env.deploy and deploy/production.compose.yml.

ROOT_DIR="${LOCKHAVEN_ROOT:-/opt/lockhaven}"
COMPOSE_FILE="${LOCKHAVEN_COMPOSE_FILE:-deploy/production.compose.yml}"
ENV_FILE="${LOCKHAVEN_ENV_FILE:-.env.deploy}"
# Optional second compose file layered over the first, for example
# deploy/production.aws.compose.yml on hosts that use Amazon RDS.
COMPOSE_OVERRIDE_FILE="${LOCKHAVEN_COMPOSE_OVERRIDE_FILE:-}"
# Set to 1 when both databases live outside this host. The local Postgres
# containers are then neither started nor waited for.
EXTERNAL_DB="${LOCKHAVEN_EXTERNAL_DB:-0}"

cd "$ROOT_DIR"

if [ ! -f "$ENV_FILE" ]; then
  echo "Missing ${ROOT_DIR}/${ENV_FILE}" >&2
  exit 1
fi

if [ ! -f "$COMPOSE_FILE" ]; then
  echo "Missing ${ROOT_DIR}/${COMPOSE_FILE}" >&2
  exit 1
fi

if [ -n "$COMPOSE_OVERRIDE_FILE" ] && [ ! -f "$COMPOSE_OVERRIDE_FILE" ]; then
  echo "Missing ${ROOT_DIR}/${COMPOSE_OVERRIDE_FILE}" >&2
  exit 1
fi

compose() {
  if [ -n "$COMPOSE_OVERRIDE_FILE" ]; then
    docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" \
      -f "$COMPOSE_OVERRIDE_FILE" "$@"
  else
    docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" "$@"
  fi
}

# Host-side helpers shipped alongside the compose file. The worker container
# runs vpnctl through a read-only bind mount, and ulogd2 writes the connection
# flow log the worker tails, so both must be refreshed on the host itself.
if [ -f infra/systemd/vpnctl ]; then
  echo "Updating host vpnctl..."
  install -m 0755 infra/systemd/vpnctl /usr/local/sbin/vpnctl
fi

if [ -f infra/systemd/install-flow-logging.sh ]; then
  echo "Configuring connection flow logging..."
  bash infra/systemd/install-flow-logging.sh
fi

if [ -f infra/systemd/install-backup.sh ]; then
  echo "Installing backup timer units..."
  bash infra/systemd/install-backup.sh
fi

if [ -f infra/systemd/install-tunnel-guard.sh ] && [ -f scripts/tunnel-guard.sh ]; then
  echo "Installing tunnel guard timer..."
  bash infra/systemd/install-tunnel-guard.sh
fi

echo "Pulling images..."
compose pull

echo "Ensuring data plane is up..."
if [ "$EXTERNAL_DB" = "1" ]; then
  compose up -d redis guacd traefik
else
  compose up -d postgres redis guacamole-db guacd traefik

  echo "Waiting for Postgres..."
  for _ in $(seq 1 60); do
    if compose exec -T postgres pg_isready -h 127.0.0.1 -U postgres -d nms_vpn >/dev/null 2>&1; then
      break
    fi
    sleep 2
  done
  compose exec -T postgres pg_isready -h 127.0.0.1 -U postgres -d nms_vpn
fi

echo "Waiting for Redis..."
for _ in $(seq 1 60); do
  if compose exec -T redis redis-cli ping >/dev/null 2>&1; then
    break
  fi
  sleep 2
done
compose exec -T redis redis-cli ping

# With an external database the env file is rendered from the parameter store
# and must already carry these values.
if [ "$EXTERNAL_DB" != "1" ] && ! grep -q '^WEB_DB_PASSWORD=' "$ENV_FILE"; then
  echo "Adding restricted web database credentials..."
  web_db_password="$(openssl rand -hex 16)"
  {
    echo "WEB_DB_PASSWORD=${web_db_password}"
    echo "WEB_DATABASE_URL=postgresql://lockhaven_web:${web_db_password}@postgres:5432/nms_vpn"
  } >> "$ENV_FILE"
fi

echo "Applying database migrations..."
compose run --rm migrate

echo "Starting application services..."
compose up -d --remove-orphans

# Each pull leaves the replaced image behind without a tag. Only those are
# removed; a failure here must not fail a finished deploy.
echo "Removing replaced images..."
docker image prune --force || echo "Could not remove old images." >&2

echo "Update complete."
