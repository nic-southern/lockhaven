import assert from "node:assert/strict"
import { createServer } from "node:http"
import test from "node:test"

import {
  auditEventToLogRecord,
  buildOtlpLogsPayload,
  connectionEventToLogRecord,
  otlpHeadersSchema,
  resolveOtlpLogsUrl,
  sendOtlpLogs,
  toAnyValue,
} from "./otlp"

test("appends /v1/logs to a base endpoint", () => {
  assert.equal(
    resolveOtlpLogsUrl("https://api.axiom.co"),
    "https://api.axiom.co/v1/logs"
  )
  assert.equal(
    resolveOtlpLogsUrl("https://collector.example.com:4318/"),
    "https://collector.example.com:4318/v1/logs"
  )
  assert.equal(
    resolveOtlpLogsUrl("https://otel.example.com/prefix"),
    "https://otel.example.com/prefix/v1/logs"
  )
})

test("keeps an endpoint that already names the logs path", () => {
  assert.equal(
    resolveOtlpLogsUrl("https://api.axiom.co/v1/logs"),
    "https://api.axiom.co/v1/logs"
  )
  assert.equal(
    resolveOtlpLogsUrl("https://api.axiom.co/v1/ingest/lockhaven/logs"),
    "https://api.axiom.co/v1/ingest/lockhaven/logs"
  )
})

test("rejects non-http endpoints", () => {
  assert.throws(() => resolveOtlpLogsUrl("ftp://example.com"))
})

test("validates header names and values", () => {
  assert.equal(
    otlpHeadersSchema.safeParse({
      Authorization: "Bearer xaat-123",
      "X-Axiom-Dataset": "lockhaven",
    }).success,
    true
  )
  assert.equal(otlpHeadersSchema.safeParse({ "bad name": "x" }).success, false)
  assert.equal(
    otlpHeadersSchema.safeParse({ "Content-Type": "text/plain" }).success,
    false
  )
  assert.equal(otlpHeadersSchema.safeParse({ "X-A": "a\r\nb" }).success, false)
  assert.equal(
    otlpHeadersSchema.safeParse({ "X-A": "1", "x-a": "2" }).success,
    false
  )
})

test("encodes values as OTLP AnyValue", () => {
  assert.deepEqual(toAnyValue("x"), { stringValue: "x" })
  assert.deepEqual(toAnyValue(3), { intValue: "3" })
  assert.deepEqual(toAnyValue(1.5), { doubleValue: 1.5 })
  assert.deepEqual(toAnyValue(true), { boolValue: true })
  assert.equal(toAnyValue(null), null)
  assert.deepEqual(toAnyValue({ a: [1, null, "b"] }), {
    kvlistValue: {
      values: [
        {
          key: "a",
          value: {
            arrayValue: { values: [{ intValue: "1" }, { stringValue: "b" }] },
          },
        },
      ],
    },
  })
})

const createdAt = new Date("2026-12-10T12:00:00.000Z")

test("maps an audit event to a log record", () => {
  const record = auditEventToLogRecord(
    {
      id: "00000000-0000-4000-8000-000000000001",
      eventType: "vpn_peer_down",
      severity: "notice",
      createdAt,
      organizationId: "org-1",
      organizationName: "Acme",
      siteId: null,
      deviceId: "dev-1",
      deviceName: "Front desk",
      actorUserId: null,
      actorIp: null,
      userAgent: null,
      eventData: { endpoint: "203.0.113.4:51820", rxBytes: 10 },
    },
    "vpn"
  )
  assert.equal(record.eventName, "lockhaven.vpn.vpn_peer_down")
  assert.equal(record.body, "Vpn peer down: Front desk")
  assert.equal(record.severity, "notice")
  assert.equal(record.attributes["lockhaven.device.name"], "Front desk")
})

test("maps a connection flow to a log record", () => {
  const record = connectionEventToLogRecord({
    id: "00000000-0000-4000-8000-000000000002",
    occurredAt: createdAt,
    createdAt,
    organizationId: "org-1",
    siteId: null,
    deviceId: "dev-1",
    adminProfileId: null,
    direction: "hub",
    verdict: "drop",
    protocol: "tcp",
    srcIp: "10.8.0.5",
    dstIp: "10.8.0.1",
    dstPort: 22,
    provisioned: false,
    bytes: 60,
  })
  assert.equal(record.severity, "notice")
  assert.equal(record.body, "TCP 10.8.0.5 → 10.8.0.1:22 drop")
  assert.equal(record.attributes["destination.port"], 22)
})

test("builds an OTLP logs payload", () => {
  const record = auditEventToLogRecord(
    {
      id: "id-1",
      eventType: "alert_raised",
      severity: "warning",
      createdAt,
      organizationId: "org-1",
      siteId: null,
      deviceId: null,
      actorUserId: null,
      actorIp: null,
      userAgent: null,
      eventData: { title: "Device offline" },
    },
    "alerts"
  )
  const payload = buildOtlpLogsPayload({
    records: [record],
    serviceName: "lockhaven-hub",
    resourceAttributes: { "lockhaven.connector.id": "c-1" },
  })
  const logRecord = payload.resourceLogs[0].scopeLogs[0].logRecords[0]
  assert.equal(logRecord.timeUnixNano, `${createdAt.getTime()}000000`)
  assert.equal(logRecord.severityNumber, 13)
  assert.equal(logRecord.severityText, "WARN")
  assert.deepEqual(logRecord.body, {
    stringValue: "Alert raised: Device offline",
  })
  const resourceKeys = payload.resourceLogs[0].resource.attributes.map(
    (attribute) => attribute.key
  )
  assert.ok(resourceKeys.includes("service.name"))
  assert.ok(resourceKeys.includes("lockhaven.connector.id"))
})

async function withServer(
  handler: Parameters<typeof createServer>[1],
  run: (url: string) => Promise<void>
) {
  const server = createServer(handler)
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("no port")
  const previous = process.env.OUTBOUND_ALLOWED_HOSTS
  process.env.OUTBOUND_ALLOWED_HOSTS = "127.0.0.1"
  try {
    await run(`http://127.0.0.1:${address.port}/v1/logs`)
  } finally {
    if (previous === undefined) delete process.env.OUTBOUND_ALLOWED_HOSTS
    else process.env.OUTBOUND_ALLOWED_HOSTS = previous
    await new Promise((resolve) => server.close(resolve))
  }
}

test("sends a batch with custom headers", async () => {
  let seen: { auth?: string; type?: string; body?: string } = {}
  await withServer(
    (req, res) => {
      let body = ""
      req.on("data", (chunk) => (body += chunk))
      req.on("end", () => {
        seen = {
          auth: req.headers.authorization,
          type: req.headers["content-type"],
          body,
        }
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify({ partialSuccess: {} }))
      })
    },
    async (url) => {
      const result = await sendOtlpLogs({
        url,
        headers: { Authorization: "Bearer test-token" },
        payload: buildOtlpLogsPayload({ records: [], serviceName: "x" }),
      })
      assert.equal(result.status, 200)
      assert.equal(result.rejected, 0)
    }
  )
  assert.equal(seen.auth, "Bearer test-token")
  assert.equal(seen.type, "application/json")
  assert.ok(seen.body?.includes("resourceLogs"))
})

test("throws with the status on a failed send", async () => {
  await withServer(
    (_req, res) => {
      res.writeHead(401)
      res.end("invalid token")
    },
    async (url) => {
      await assert.rejects(
        sendOtlpLogs({
          url,
          headers: {},
          payload: buildOtlpLogsPayload({ records: [], serviceName: "x" }),
        }),
        /HTTP 401: invalid token/
      )
    }
  )
})
