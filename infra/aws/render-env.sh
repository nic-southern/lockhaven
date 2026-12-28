#!/usr/bin/env bash
# Renders /opt/lockhaven/.env.deploy on an AWS hub from SSM Parameter Store,
# so no secret has to be copied to the host by hand or kept in a repository.
#
# Every parameter under <prefix>/env/ becomes one NAME=value line, where NAME
# is the last path segment. The database password comes from the Secrets
# Manager secret that RDS manages, and is combined into DATABASE_URL.
#
# Runs on the hub with its instance role. Requires the AWS CLI and jq.
#
#   LOCKHAVEN_PARAMETER_PREFIX   e.g. /lockhaven/prod (Terraform output)
#   LOCKHAVEN_DB_SECRET_ARN      Terraform output database_password_secret_arn
#   LOCKHAVEN_DB_HOST            Terraform output database_endpoint
set -euo pipefail

ROOT_DIR="${LOCKHAVEN_ROOT:-/opt/lockhaven}"
ENV_FILE="${LOCKHAVEN_ENV_FILE:-${ROOT_DIR}/.env.deploy}"
PREFIX="${LOCKHAVEN_PARAMETER_PREFIX:?Set LOCKHAVEN_PARAMETER_PREFIX}"
DB_SECRET_ARN="${LOCKHAVEN_DB_SECRET_ARN:?Set LOCKHAVEN_DB_SECRET_ARN}"
DB_HOST="${LOCKHAVEN_DB_HOST:?Set LOCKHAVEN_DB_HOST}"
CA_FILE="${ROOT_DIR}/rds-ca.pem"

for tool in aws jq curl; do
  command -v "$tool" >/dev/null 2>&1 || {
    echo "render-env.sh needs ${tool}" >&2
    exit 1
  }
done

urlencode() {
  jq -rn --arg value "$1" '$value | @uri'
}

umask 077
tmp_file="$(mktemp "${ENV_FILE}.XXXXXX")"
trap 'rm -f "$tmp_file"' EXIT

aws ssm get-parameters-by-path \
  --path "${PREFIX}/env/" \
  --with-decryption \
  --recursive \
  --output json \
  | jq -r '.Parameters[] | "\(.Name | split("/") | last)=\(.Value)"' \
  | sort > "$tmp_file"

db_password="$(
  aws secretsmanager get-secret-value \
    --secret-id "$DB_SECRET_ARN" \
    --query SecretString \
    --output text | jq -r .password
)"
encoded_password="$(urlencode "$db_password")"

{
  echo "DATABASE_HOST=${DB_HOST}"
  echo "LOCKHAVEN_DB_SECRET_ARN=${DB_SECRET_ARN}"
  echo "POSTGRES_PASSWORD=${db_password}"
  echo "DATABASE_URL=postgresql://postgres:${encoded_password}@${DB_HOST}:5432/nms_vpn?sslmode=require"
} >> "$tmp_file"

# The Console connects as a restricted role. Its password is an ordinary
# parameter (WEB_DB_PASSWORD); build the URL here so it tracks the endpoint.
web_db_password="$(grep '^WEB_DB_PASSWORD=' "$tmp_file" | head -n 1 | cut -d= -f2- || true)"
if [ -n "$web_db_password" ]; then
  echo "WEB_DATABASE_URL=postgresql://lockhaven_web:$(urlencode "$web_db_password")@${DB_HOST}:5432/nms_vpn?sslmode=require" >> "$tmp_file"
else
  echo "WEB_DB_PASSWORD is missing under ${PREFIX}/env/" >&2
  exit 1
fi

# Certificate bundle the containers trust for the RDS connection.
if [ ! -s "$CA_FILE" ]; then
  curl -fsSL https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem -o "${CA_FILE}.tmp"
  install -m 0644 "${CA_FILE}.tmp" "$CA_FILE"
  rm -f "${CA_FILE}.tmp"
fi

install -m 0600 "$tmp_file" "$ENV_FILE"
echo "Wrote ${ENV_FILE} ($(wc -l < "$ENV_FILE") values)."
