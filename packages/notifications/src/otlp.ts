import { z } from "zod"

import type { AuditSeverity, LogExportStream } from "@nms/shared"

import { encryptedSecretSchema } from "./payload"
import { getProductName } from "./product"

/**
 * OTLP/HTTP log export. Records are sent as OTLP JSON (`application/json`),
 * which every OTLP/HTTP receiver accepts for logs, including the
 * OpenTelemetry Collector, Axiom, Grafana Cloud, Honeycomb and Datadog.
 */

export const otlpConnectorConfigSchema = z.object({
  /** Collector base URL, or a full `/v1/logs` (or `/logs`) URL. */
  endpoint: z.string().url().max(2048),
  /** JSON object of header name → value, encrypted at rest. */
  headers: encryptedSecretSchema.nullable(),
  /** Header names only, so the Console can list them without decrypting. */
  headerNames: z.array(z.string()).max(20),
  /** `service.name` resource attribute. */
  serviceName: z.string().min(1).max(120),
})

export type OtlpConnectorConfig = z.infer<typeof otlpConnectorConfigSchema>

const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/

/** Headers the exporter sets itself or that fetch refuses to send. */
const RESERVED_HEADERS = new Set([
  "host",
  "content-length",
  "content-type",
  "connection",
  "transfer-encoding",
  "keep-alive",
  "upgrade",
  "te",
  "trailer",
])

export const otlpHeadersSchema = z
  .record(z.string(), z.string().max(4096))
  .superRefine((headers, ctx) => {
    const entries = Object.entries(headers)
    if (entries.length > 20) {
      ctx.addIssue({ code: "custom", message: "Use 20 headers or fewer." })
    }
    const seen = new Set<string>()
    for (const [name, value] of entries) {
      const lower = name.toLowerCase()
      if (!HEADER_NAME.test(name) || name.length > 128) {
        ctx.addIssue({
          code: "custom",
          message: `"${name}" isn't a valid header name.`,
        })
      }
      if (RESERVED_HEADERS.has(lower)) {
        ctx.addIssue({
          code: "custom",
          message: `The ${name} header is set automatically.`,
        })
      }
      if (seen.has(lower)) {
        ctx.addIssue({
          code: "custom",
          message: `The ${name} header is listed twice.`,
        })
      }
      if (/[\r\n]/.test(value)) {
        ctx.addIssue({
          code: "custom",
          message: `The ${name} header value can't span lines.`,
        })
      }
      seen.add(lower)
    }
  })

export type OtlpHeaders = z.infer<typeof otlpHeadersSchema>

/**
 * Resolves where log batches are POSTed. A base URL gets the standard
 * `/v1/logs` path appended (the OTLP exporter convention); a URL that
 * already ends in `/logs` is used as given, which covers Axiom's
 * `/v1/ingest/<dataset>/logs` form and collectors on custom paths.
 */
export function resolveOtlpLogsUrl(endpoint: string) {
  const url = new URL(endpoint)
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error("The endpoint must be an http or https URL.")
  }
  const path = url.pathname.replace(/\/+$/, "")
  if (!/\/logs$/.test(path)) {
    url.pathname = `${path}/v1/logs`
  }
  return url.toString()
}

export type LogExportRecord = {
  /** When the event happened. */
  timestamp: Date
  /** When Lockhaven recorded it. */
  observedAt: Date
  stream: LogExportStream
  /** Stable event name, e.g. `lockhaven.audit.vpn_peer_down`. */
  eventName: string
  severity: AuditSeverity
  body: string
  attributes: Record<string, unknown>
}

/** Maps Lockhaven severities onto OTel SeverityNumber ranges. */
export const otlpSeverity: Record<
  AuditSeverity,
  { number: number; text: string }
> = {
  info: { number: 9, text: "INFO" },
  notice: { number: 10, text: "NOTICE" },
  warning: { number: 13, text: "WARN" },
  critical: { number: 18, text: "CRITICAL" },
}

type AnyValue =
  | { stringValue: string }
  | { boolValue: boolean }
  | { intValue: string }
  | { doubleValue: number }
  | { arrayValue: { values: AnyValue[] } }
  | { kvlistValue: { values: KeyValue[] } }

type KeyValue = { key: string; value: AnyValue }

const MAX_DEPTH = 6

export function toAnyValue(value: unknown, depth = 0): AnyValue | null {
  if (value === null || value === undefined) return null
  if (typeof value === "string") return { stringValue: value }
  if (typeof value === "boolean") return { boolValue: value }
  if (typeof value === "bigint") return { intValue: value.toString() }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return { stringValue: String(value) }
    return Number.isInteger(value)
      ? { intValue: String(value) }
      : { doubleValue: value }
  }
  if (value instanceof Date) return { stringValue: value.toISOString() }
  if (depth >= MAX_DEPTH) return { stringValue: JSON.stringify(value) }
  if (Array.isArray(value)) {
    return {
      arrayValue: {
        values: value
          .map((item) => toAnyValue(item, depth + 1))
          .filter((item): item is AnyValue => item !== null),
      },
    }
  }
  if (typeof value === "object") {
    return { kvlistValue: { values: toKeyValues(value, depth + 1) } }
  }
  return { stringValue: String(value) }
}

export function toKeyValues(record: object, depth = 0): KeyValue[] {
  const values: KeyValue[] = []
  for (const [key, raw] of Object.entries(record)) {
    const value = toAnyValue(raw, depth)
    if (value) values.push({ key, value })
  }
  return values
}

function unixNanos(date: Date) {
  return `${BigInt(date.getTime()) * 1_000_000n}`
}

export function buildOtlpLogsPayload(input: {
  records: LogExportRecord[]
  serviceName: string
  resourceAttributes?: Record<string, unknown>
  scopeVersion?: string
}) {
  return {
    resourceLogs: [
      {
        resource: {
          attributes: toKeyValues({
            "service.name": input.serviceName,
            "service.namespace": getProductName().toLowerCase(),
            ...input.resourceAttributes,
          }),
        },
        scopeLogs: [
          {
            scope: {
              name: "lockhaven.log-export",
              version: input.scopeVersion ?? "1",
            },
            logRecords: input.records.map((record) => {
              const severity = otlpSeverity[record.severity]
              return {
                timeUnixNano: unixNanos(record.timestamp),
                observedTimeUnixNano: unixNanos(record.observedAt),
                severityNumber: severity.number,
                severityText: severity.text,
                eventName: record.eventName,
                body: { stringValue: record.body },
                attributes: toKeyValues({
                  "event.name": record.eventName,
                  "lockhaven.stream": record.stream,
                  ...record.attributes,
                }),
              }
            }),
          },
        ],
      },
    ],
  }
}

export type OtlpSendResult = {
  status: number
  rejected: number
  message: string | null
}

/** POSTs one OTLP/HTTP JSON batch. Throws on a non-2xx response. */
export async function sendOtlpLogs(input: {
  url: string
  headers: OtlpHeaders
  payload: ReturnType<typeof buildOtlpLogsPayload>
  timeoutMs?: number
}): Promise<OtlpSendResult> {
  const response = await fetch(input.url, {
    method: "POST",
    headers: {
      ...input.headers,
      "content-type": "application/json",
      "user-agent": `${getProductName()}-log-export/1`,
    },
    body: JSON.stringify(input.payload),
    signal: AbortSignal.timeout(input.timeoutMs ?? 15_000),
    redirect: "error",
  })
  const text = await response.text().catch(() => "")
  if (!response.ok) {
    const preview = text.slice(0, 500)
    throw new Error(`HTTP ${response.status}${preview ? `: ${preview}` : ""}`)
  }
  let rejected = 0
  let message: string | null = null
  if (text) {
    try {
      const parsed = JSON.parse(text) as {
        partialSuccess?: {
          rejectedLogRecords?: string | number
          errorMessage?: string
        }
      }
      rejected = Number(parsed.partialSuccess?.rejectedLogRecords ?? 0) || 0
      message = parsed.partialSuccess?.errorMessage || null
    } catch {
      // Some receivers answer with plain text or an empty body.
    }
  }
  return { status: response.status, rejected, message }
}

export type AuditEventExportRow = {
  id: string
  eventType: string
  severity: AuditSeverity
  createdAt: Date
  organizationId: string | null
  organizationName?: string | null
  siteId: string | null
  siteName?: string | null
  deviceId: string | null
  deviceName?: string | null
  actorUserId: string | null
  actorEmail?: string | null
  actorIp: string | null
  userAgent: string | null
  eventData: Record<string, unknown>
}

function humanize(eventType: string) {
  const text = eventType.replace(/_/g, " ")
  return text.charAt(0).toUpperCase() + text.slice(1)
}

export function auditEventToLogRecord(
  row: AuditEventExportRow,
  stream: Exclude<LogExportStream, "flows">
): LogExportRecord {
  const subject = row.deviceName ?? row.siteName ?? row.organizationName
  const title =
    typeof row.eventData.title === "string" ? row.eventData.title : null
  const body = [humanize(row.eventType), title ?? subject]
    .filter(Boolean)
    .join(": ")
  return {
    timestamp: row.createdAt,
    observedAt: row.createdAt,
    stream,
    eventName: `lockhaven.${stream}.${row.eventType}`,
    severity: row.severity,
    body,
    attributes: {
      "lockhaven.event.id": row.id,
      "lockhaven.event.type": row.eventType,
      "lockhaven.organization.id": row.organizationId,
      "lockhaven.organization.name": row.organizationName,
      "lockhaven.site.id": row.siteId,
      "lockhaven.site.name": row.siteName,
      "lockhaven.device.id": row.deviceId,
      "lockhaven.device.name": row.deviceName,
      "user.id": row.actorUserId,
      "user.email": row.actorEmail,
      "client.address": row.actorIp,
      "user_agent.original": row.userAgent,
      "lockhaven.event.data": row.eventData,
    },
  }
}

export type ConnectionEventExportRow = {
  id: string
  occurredAt: Date
  createdAt: Date
  organizationId: string | null
  organizationName?: string | null
  siteId: string | null
  siteName?: string | null
  deviceId: string | null
  deviceName?: string | null
  adminProfileId: string | null
  direction: string
  verdict: string
  protocol: string
  srcIp: string
  dstIp: string
  dstPort: number | null
  bytes: number
  provisioned: boolean | null
}

export function connectionEventToLogRecord(
  row: ConnectionEventExportRow
): LogExportRecord {
  const target = row.dstPort ? `${row.dstIp}:${row.dstPort}` : row.dstIp
  const blocked = row.verdict === "drop"
  return {
    timestamp: row.occurredAt,
    observedAt: row.createdAt,
    stream: "flows",
    eventName: "lockhaven.flows.connection",
    severity: blocked ? "notice" : "info",
    body: `${row.protocol.toUpperCase()} ${row.srcIp} → ${target} ${row.verdict}`,
    attributes: {
      "lockhaven.event.id": row.id,
      "lockhaven.organization.id": row.organizationId,
      "lockhaven.organization.name": row.organizationName,
      "lockhaven.site.id": row.siteId,
      "lockhaven.site.name": row.siteName,
      "lockhaven.device.id": row.deviceId,
      "lockhaven.device.name": row.deviceName,
      "lockhaven.admin_profile.id": row.adminProfileId,
      "lockhaven.flow.direction": row.direction,
      "lockhaven.flow.verdict": row.verdict,
      "lockhaven.flow.provisioned": row.provisioned,
      "network.transport": row.protocol,
      "source.address": row.srcIp,
      "destination.address": row.dstIp,
      "destination.port": row.dstPort,
      "lockhaven.flow.bytes": row.bytes,
    },
  }
}
