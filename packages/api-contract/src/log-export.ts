import { and, asc, eq, lte, sql, type AnyColumn, type SQL } from "drizzle-orm"

import {
  auditEvents,
  connectionEvents,
  devices,
  logExportConnectors,
  logExportCursors,
  organizations,
  sites,
  user,
  type LogExportConnector,
} from "@nms/db"
import { db } from "@nms/db/client"
import {
  auditEventToLogRecord,
  buildOtlpLogsPayload,
  connectionEventToLogRecord,
  otlpConnectorConfigSchema,
  otlpHeadersSchema,
  resolveOtlpLogsUrl,
  sendOtlpLogs,
  severityRank,
  type LogExportRecord,
  type OtlpHeaders,
} from "@nms/notifications"
import { decryptSecret, encryptSecret } from "@nms/remote-access"
import {
  logExportStreamForAuditEvent,
  type AuditSeverity,
  type LogExportStream,
} from "@nms/shared"

/** Rows newer than this are left for the next pass, so a transaction that
 * commits a little late is not skipped by a cursor that already moved on. */
export const LOG_EXPORT_LAG_MS = 10_000
export const LOG_EXPORT_BATCH_SIZE = 500
/** Batches per source per pass; a backlog drains over several passes. */
export const LOG_EXPORT_MAX_BATCHES = 10
const MAX_BACKOFF_MS = 15 * 60 * 1000
const ZERO_UUID = "00000000-0000-0000-0000-000000000000"

type LogExportSource = "audit_events" | "connection_events"

function credentialSecret() {
  const secret = process.env.REMOTE_CREDENTIALS_KEY
  if (!secret) {
    throw new Error("REMOTE_CREDENTIALS_KEY is not set")
  }
  return secret
}

export function encryptLogExportHeaders(headers: OtlpHeaders) {
  if (Object.keys(headers).length === 0) return null
  return encryptSecret(JSON.stringify(headers), credentialSecret())
}

export function decryptLogExportHeaders(
  config: LogExportConnector["config"]
): OtlpHeaders {
  const parsed = otlpConnectorConfigSchema.parse(config)
  if (!parsed.headers) return {}
  const raw = decryptSecret(parsed.headers, credentialSecret())
  return otlpHeadersSchema.parse(JSON.parse(raw))
}

export function logExportBackoffMs(failures: number) {
  const attempt = Math.max(1, Math.trunc(failures))
  return Math.min(MAX_BACKOFF_MS, 15_000 * 2 ** (attempt - 1))
}

async function sendRecords(
  connector: LogExportConnector,
  records: LogExportRecord[],
  headers: OtlpHeaders
) {
  const config = otlpConnectorConfigSchema.parse(connector.config)
  const result = await sendOtlpLogs({
    url: resolveOtlpLogsUrl(config.endpoint),
    headers,
    payload: buildOtlpLogsPayload({
      records,
      serviceName: config.serviceName,
      resourceAttributes: {
        "lockhaven.connector.id": connector.id,
        "lockhaven.connector.organization.id": connector.organizationId,
        "lockhaven.hub.url":
          process.env.APP_BASE_URL ?? process.env.BETTER_AUTH_URL ?? null,
      },
    }),
  })
  if (result.rejected > 0) {
    console.warn("log export: receiver rejected records", {
      connectorId: connector.id,
      rejected: result.rejected,
      message: result.message,
    })
  }
  return result
}

/** Sends one test record and reports the receiver's answer. */
export async function sendLogExportTest(
  connector: LogExportConnector,
  now = new Date()
) {
  const headers = decryptLogExportHeaders(connector.config)
  const result = await sendRecords(
    connector,
    [
      {
        timestamp: now,
        observedAt: now,
        stream: "audit",
        eventName: "lockhaven.log_export.test",
        severity: "info",
        body: `Test record from log export "${connector.name}"`,
        attributes: {
          "lockhaven.organization.id": connector.organizationId,
          "lockhaven.connector.name": connector.name,
        },
      },
    ],
    headers
  )
  return `HTTP ${result.status}${result.rejected ? `, ${result.rejected} rejected` : ""}`
}

function organizationScope(
  column: AnyColumn,
  connector: LogExportConnector
): SQL {
  return connector.includeHubEvents
    ? sql`(${column} = ${connector.organizationId} OR ${column} IS NULL)`
    : sql`${column} = ${connector.organizationId}`
}

type Cursor = { id: string; at: string; rowId: string }

async function loadCursor(
  connector: LogExportConnector,
  source: LogExportSource
): Promise<Cursor> {
  // Start from when the connector was created: no history backfill.
  await db
    .insert(logExportCursors)
    .values({
      connectorId: connector.id,
      source,
      cursorAt: connector.createdAt,
      cursorId: ZERO_UUID,
    })
    .onConflictDoNothing()
  const [row] = await db
    .select({
      id: logExportCursors.id,
      at: sql<string>`${logExportCursors.cursorAt}::text`,
      rowId: logExportCursors.cursorId,
    })
    .from(logExportCursors)
    .where(
      and(
        eq(logExportCursors.connectorId, connector.id),
        eq(logExportCursors.source, source)
      )
    )
  return { id: row.id, at: row.at, rowId: row.rowId ?? ZERO_UUID }
}

async function saveCursor(cursor: Cursor, now: Date) {
  // Timestamps travel as text so microseconds survive the round trip.
  await db
    .update(logExportCursors)
    .set({
      cursorAt: sql`${cursor.at}::timestamptz`,
      cursorId: cursor.rowId,
      updatedAt: now,
    })
    .where(eq(logExportCursors.id, cursor.id))
}

function after(createdAt: AnyColumn, id: AnyColumn, cursor: Cursor) {
  return sql`(${createdAt}, ${id}) > (${cursor.at}::timestamptz, ${cursor.rowId}::uuid)`
}

function auditStreamWanted(
  streams: LogExportStream[],
  minSeverity: AuditSeverity,
  eventType: string,
  severity: AuditSeverity
) {
  const stream = logExportStreamForAuditEvent(eventType)
  if (!streams.includes(stream)) return null
  if (severityRank(severity) < severityRank(minSeverity)) return null
  return stream
}

async function exportAuditEvents(
  connector: LogExportConnector,
  headers: OtlpHeaders,
  upTo: Date,
  now: Date
) {
  const cursor = await loadCursor(connector, "audit_events")
  let sent = 0
  for (let batch = 0; batch < LOG_EXPORT_MAX_BATCHES; batch += 1) {
    const rows = await db
      .select({
        id: auditEvents.id,
        createdAtRaw: sql<string>`${auditEvents.createdAt}::text`,
        createdAt: auditEvents.createdAt,
        eventType: auditEvents.eventType,
        severity: auditEvents.severity,
        organizationId: auditEvents.organizationId,
        organizationName: organizations.name,
        siteId: auditEvents.siteId,
        siteName: sites.name,
        deviceId: auditEvents.deviceId,
        deviceName: devices.displayName,
        actorUserId: auditEvents.actorUserId,
        actorEmail: user.email,
        actorIp: sql<string | null>`host(${auditEvents.actorIp})`,
        userAgent: auditEvents.userAgent,
        eventData: auditEvents.eventData,
      })
      .from(auditEvents)
      .leftJoin(organizations, eq(organizations.id, auditEvents.organizationId))
      .leftJoin(sites, eq(sites.id, auditEvents.siteId))
      .leftJoin(devices, eq(devices.id, auditEvents.deviceId))
      .leftJoin(user, eq(user.id, auditEvents.actorUserId))
      .where(
        and(
          organizationScope(auditEvents.organizationId, connector),
          after(auditEvents.createdAt, auditEvents.id, cursor),
          lte(auditEvents.createdAt, upTo)
        )
      )
      .orderBy(asc(auditEvents.createdAt), asc(auditEvents.id))
      .limit(LOG_EXPORT_BATCH_SIZE)
    if (rows.length === 0) break

    const records: LogExportRecord[] = []
    for (const row of rows) {
      const stream = auditStreamWanted(
        connector.streams,
        connector.minSeverity,
        row.eventType,
        row.severity
      )
      if (stream) records.push(auditEventToLogRecord(row, stream))
    }
    if (records.length > 0) {
      await sendRecords(connector, records, headers)
      sent += records.length
    }
    const last = rows[rows.length - 1]
    cursor.at = last.createdAtRaw
    cursor.rowId = last.id
    await saveCursor(cursor, now)
    if (rows.length < LOG_EXPORT_BATCH_SIZE) break
  }
  return sent
}

async function exportConnectionEvents(
  connector: LogExportConnector,
  headers: OtlpHeaders,
  upTo: Date,
  now: Date
) {
  const cursor = await loadCursor(connector, "connection_events")
  let sent = 0
  for (let batch = 0; batch < LOG_EXPORT_MAX_BATCHES; batch += 1) {
    const rows = await db
      .select({
        id: connectionEvents.id,
        createdAtRaw: sql<string>`${connectionEvents.createdAt}::text`,
        createdAt: connectionEvents.createdAt,
        occurredAt: connectionEvents.occurredAt,
        organizationId: connectionEvents.organizationId,
        organizationName: organizations.name,
        siteId: connectionEvents.siteId,
        siteName: sites.name,
        deviceId: connectionEvents.deviceId,
        deviceName: devices.displayName,
        adminProfileId: connectionEvents.adminProfileId,
        direction: connectionEvents.direction,
        verdict: connectionEvents.verdict,
        protocol: connectionEvents.protocol,
        srcIp: sql<string>`host(${connectionEvents.srcIp})`,
        dstIp: sql<string>`host(${connectionEvents.dstIp})`,
        dstPort: connectionEvents.dstPort,
        bytes: connectionEvents.bytes,
        provisioned: connectionEvents.provisioned,
      })
      .from(connectionEvents)
      .leftJoin(
        organizations,
        eq(organizations.id, connectionEvents.organizationId)
      )
      .leftJoin(sites, eq(sites.id, connectionEvents.siteId))
      .leftJoin(devices, eq(devices.id, connectionEvents.deviceId))
      .where(
        and(
          organizationScope(connectionEvents.organizationId, connector),
          after(connectionEvents.createdAt, connectionEvents.id, cursor),
          lte(connectionEvents.createdAt, upTo)
        )
      )
      .orderBy(asc(connectionEvents.createdAt), asc(connectionEvents.id))
      .limit(LOG_EXPORT_BATCH_SIZE)
    if (rows.length === 0) break

    const minimum = severityRank(connector.minSeverity)
    const records = rows
      .map((row) => connectionEventToLogRecord(row))
      .filter((record) => severityRank(record.severity) >= minimum)
    if (records.length > 0) {
      await sendRecords(connector, records, headers)
      sent += records.length
    }
    const last = rows[rows.length - 1]
    cursor.at = last.createdAtRaw
    cursor.rowId = last.id
    await saveCursor(cursor, now)
    if (rows.length < LOG_EXPORT_BATCH_SIZE) break
  }
  return sent
}

export async function exportConnector(
  connector: LogExportConnector,
  now = new Date()
) {
  const headers = decryptLogExportHeaders(connector.config)
  const upTo = new Date(now.getTime() - LOG_EXPORT_LAG_MS)
  const streams = connector.streams
  let sent = 0
  if (streams.some((stream) => stream !== "flows")) {
    sent += await exportAuditEvents(connector, headers, upTo, now)
  }
  if (streams.includes("flows")) {
    sent += await exportConnectionEvents(connector, headers, upTo, now)
  }
  return sent
}

/**
 * One export pass: every enabled connector that isn't backing off reads
 * what's new since its cursor and forwards it. A failed send leaves the
 * cursor where it was, so nothing is lost while the receiver is down.
 */
export async function runLogExport(now = new Date()) {
  const due = await db
    .select()
    .from(logExportConnectors)
    .where(
      and(
        eq(logExportConnectors.enabled, true),
        lte(logExportConnectors.nextAttemptAt, now)
      )
    )

  let total = 0
  for (const connector of due) {
    try {
      const sent = await exportConnector(connector, now)
      total += sent
      await db
        .update(logExportConnectors)
        .set({
          consecutiveFailures: 0,
          nextAttemptAt: now,
          exportedRecords: sql`${logExportConnectors.exportedRecords} + ${sent}`,
          ...(sent > 0 ? { lastExportedAt: now } : {}),
          ...(connector.consecutiveFailures > 0 ? { lastError: null } : {}),
        })
        .where(eq(logExportConnectors.id, connector.id))
    } catch (error) {
      const failures = connector.consecutiveFailures + 1
      const message =
        error instanceof Error ? error.message.slice(0, 1000) : String(error)
      console.warn("log export failed", {
        connectorId: connector.id,
        failures,
        error: message,
      })
      await db
        .update(logExportConnectors)
        .set({
          consecutiveFailures: failures,
          lastError: message,
          lastErrorAt: now,
          nextAttemptAt: new Date(now.getTime() + logExportBackoffMs(failures)),
        })
        .where(eq(logExportConnectors.id, connector.id))
    }
  }
  return total
}
