# Log export (OTLP / SIEM)

Lockhaven can forward its security-relevant activity to any log platform or
SIEM that accepts OpenTelemetry logs over OTLP/HTTP: an OpenTelemetry
Collector, Axiom, Grafana Cloud, Honeycomb, Datadog, Elastic, and so on.

Connectors are stored in the database per organization and managed in the
Console under **Settings → Log export**. Nothing is configured through
environment variables.

## What is sent

Each connector picks one or more streams:

| Stream   | Source              | Contents                                                                                                         |
| -------- | ------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `alerts` | `audit_events`      | `alert_raised`, `alert_acknowledged`, `alert_resolved`, `alert_snoozed`, `alert_escalated`                       |
| `vpn`    | `audit_events`      | Peer up/down, endpoint changes, firewall syncs, admin VPN profile changes, tunnel reissues, route policy changes |
| `audit`  | `audit_events`      | Every other audit event (sign-ins, user/device/settings changes)                                                 |
| `flows`  | `connection_events` | One record per connection the concentrator logged (NFLOG), with verdict, protocol, source, destination and port  |

The stream split lives in `packages/shared/src/events.ts`
(`logExportStreamForAuditEvent`). A minimum severity filter applies to every
stream; blocked flows are `notice`, allowed flows `info`.

Only rows for the connector's organization are sent. Hub-wide events (rows
with no organization, such as `firewall_sync_failed`) are included only
when **Include hub-wide events** is on, which only platform admins can set.

## Record format

Records are OTLP log records sent as JSON to `<endpoint>/v1/logs` (or to the
endpoint as given when it already ends in `/logs`).

- `resource`: `service.name` (default `lockhaven-hub`), `service.namespace`,
  `lockhaven.connector.id`, `lockhaven.hub.url`.
- `severityNumber` / `severityText`: info → 9 `INFO`, notice → 10 `NOTICE`,
  warning → 13 `WARN`, critical → 18 `CRITICAL`.
- `eventName` and the `event.name` attribute: `lockhaven.<stream>.<event_type>`,
  e.g. `lockhaven.vpn.vpn_peer_down`, or `lockhaven.flows.connection`.
- Attributes: `lockhaven.event.id`, `lockhaven.event.type`,
  `lockhaven.organization.{id,name}`, `lockhaven.site.{id,name}`,
  `lockhaven.device.{id,name}`, `user.id`, `user.email`, `client.address`,
  `user_agent.original`, `lockhaven.event.data` (the event's JSON). Flows add
  `source.address`, `destination.address`, `destination.port`,
  `network.transport`, `lockhaven.flow.{direction,verdict,bytes}`.

`lockhaven.event.id` is the row id, so a receiver can de-duplicate if it ever
sees a record twice.

## Delivery

The worker's `log-export` job runs every 15 seconds. For each enabled
connector it reads rows newer than its cursor (`log_export_cursors`, one per
source table, ordered by `(created_at, id)`), sends them in batches of up to
500, and advances the cursor after each accepted batch. Rows younger than 10
seconds wait for the next pass so a late-committing transaction is not
skipped.

- A new connector starts from its creation time; history is not backfilled.
- If the destination fails, the cursor stays put and the connector backs off
  (15 s, doubling, capped at 15 min). Saving the connector retries
  immediately. Nothing is dropped while the destination is down, as long as
  the rows are still within their retention window.
- Each pass sends at most 10 batches per source per connector, so a large
  backlog drains over several passes.

## Headers and secrets

Header values (API tokens, dataset names) are encrypted with
`REMOTE_CREDENTIALS_KEY`, like webhook secrets, and are never returned to the
browser. Only header names are shown. Leaving a saved value blank keeps it.

## Example: Axiom

- Endpoint: `https://api.axiom.co` (or your edge domain)
- Headers:
  - `Authorization`: `Bearer <API token with ingest access to the dataset>`
  - `X-Axiom-Dataset`: `<events dataset name>`

Then **Send test**; a `lockhaven.log_export.test` record should appear in the
dataset.
