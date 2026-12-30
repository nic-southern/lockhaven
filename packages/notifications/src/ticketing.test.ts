import assert from "node:assert/strict"
import { createServer, type IncomingHttpHeaders } from "node:http"
import type { AddressInfo } from "node:net"
import test from "node:test"

import {
  isTicketingIngestUrl,
  looksLikeLockhavenIngestUrl,
  mergeAlertTicketContext,
  pickTicketingWebhookUrl,
  postSignedJson,
  ticketingAssetUrl,
  ticketingIngestAcceptsEvent,
  ticketingIngestSecret,
  ticketingIngestUrl,
  ticketingLockhavenUrl,
  ticketingSessionUrl,
} from "./ticketing"
import { verifyWebhookSignature } from "./signature"

test("derives lockhaven, session, and asset ingest paths", () => {
  const url = "https://pm.example.com/ingest/lockhaven/"
  assert.equal(
    ticketingLockhavenUrl(url),
    "https://pm.example.com/ingest/lockhaven"
  )
  assert.equal(
    ticketingSessionUrl(url),
    "https://pm.example.com/ingest/session"
  )
  assert.equal(ticketingAssetUrl(url), "https://pm.example.com/ingest/asset")
})

test("matches tickets ingest URLs by path or configured host", () => {
  assert.equal(
    looksLikeLockhavenIngestUrl("https://pm.example.com/ingest/lockhaven"),
    true
  )
  assert.equal(
    isTicketingIngestUrl(
      "https://pm.example.com/ingest/lockhaven",
      "https://pm.example.com/ingest"
    ),
    true
  )
  assert.equal(
    isTicketingIngestUrl(
      "https://hooks.example.com/alerts",
      "https://pm.example.com/ingest/lockhaven"
    ),
    false
  )
})

test("reads ingest URL and secret from env without placeholders", () => {
  assert.equal(ticketingIngestUrl({}), null)
  assert.equal(
    ticketingIngestUrl({
      TICKETING_INGEST_URL: " https://pm.example.com/ingest/lockhaven ",
    }),
    "https://pm.example.com/ingest/lockhaven"
  )
  assert.equal(
    ticketingIngestSecret({ TICKETING_INGEST_SECRET: "replace_me" }),
    null
  )
  assert.equal(
    ticketingIngestSecret({ TICKETING_INGEST_SECRET: "short" }),
    null
  )
  assert.equal(
    ticketingIngestSecret({ TICKETING_INGEST_SECRET: "host-secret-value" }),
    "host-secret-value"
  )
})

test("prefers the configured tickets URL among webhook destinations", () => {
  assert.equal(
    pickTicketingWebhookUrl(
      [
        "https://hooks.example.com/alerts",
        "https://pm.example.com/ingest/lockhaven",
      ],
      "https://pm.example.com/ingest/lockhaven"
    ),
    "https://pm.example.com/ingest/lockhaven"
  )
  assert.equal(
    pickTicketingWebhookUrl(
      ["https://hooks.example.com/alerts"],
      "https://pm.example.com/ingest/lockhaven"
    ),
    null
  )
  assert.equal(
    pickTicketingWebhookUrl(
      ["https://other.example.com/ingest/lockhaven"],
      null
    ),
    "https://other.example.com/ingest/lockhaven"
  )
})

test("tickets ingest accepts alert and session events, not playbook review", () => {
  assert.equal(ticketingIngestAcceptsEvent("alert.opened"), true)
  assert.equal(ticketingIngestAcceptsEvent("alert.resolved"), true)
  assert.equal(ticketingIngestAcceptsEvent("access.requested"), true)
  assert.equal(ticketingIngestAcceptsEvent("channel.test"), true)
  assert.equal(ticketingIngestAcceptsEvent("playbook.requested"), false)
})

test("merges site, device, and asset names onto alert detail", () => {
  const merged = mergeAlertTicketContext(
    { device: "pos-01", message: "quiet" },
    {
      siteName: "Harbor",
      deviceName: "Front cabinet",
      hostname: "pos-01",
      assetId: "asset-1",
      assetTag: "CAB-014",
    }
  )
  assert.equal(merged.siteName, "Harbor")
  assert.equal(merged.deviceName, "pos-01")
  assert.equal(merged.hostname, "pos-01")
  assert.equal(merged.assetTag, "CAB-014")
  assert.equal(merged.message, "quiet")
})

test("does not overwrite names already on the alert", () => {
  const merged = mergeAlertTicketContext(
    { siteName: "Shop", deviceName: "office-01", assetTag: "SW-1" },
    {
      siteName: "Other",
      deviceName: "ignored",
      assetTag: "NOPE",
    }
  )
  assert.equal(merged.siteName, "Shop")
  assert.equal(merged.deviceName, "office-01")
  assert.equal(merged.assetTag, "SW-1")
})

async function withReceiver(
  answer: { status: number; body: string },
  run: (
    url: string,
    received: { headers: IncomingHttpHeaders; body: string }[]
  ) => Promise<void>
) {
  const received: { headers: IncomingHttpHeaders; body: string }[] = []
  const server = createServer((request, response) => {
    let body = ""
    request.on("data", (chunk) => (body += chunk))
    request.on("end", () => {
      received.push({ headers: request.headers, body })
      response.writeHead(answer.status).end(answer.body)
    })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const { port } = server.address() as AddressInfo
  const previous = process.env.OUTBOUND_ALLOWED_HOSTS
  process.env.OUTBOUND_ALLOWED_HOSTS = "127.0.0.1"
  try {
    await run(`http://127.0.0.1:${port}/ingest/session`, received)
  } finally {
    if (previous === undefined) delete process.env.OUTBOUND_ALLOWED_HOSTS
    else process.env.OUTBOUND_ALLOWED_HOSTS = previous
    server.close()
  }
}

test("posts a signed JSON body the ingest HMAC can verify", async () => {
  const secret = "channel-secret-value"
  const now = new Date("2026-09-17T12:00:00.000Z")
  const payload = {
    technicianName: "Jordan Lee",
    technicianEmail: "jordan@example.com",
    deviceName: "office-01",
  }
  await withReceiver(
    { status: 200, body: JSON.stringify({ ok: true, created: true }) },
    async (url, received) => {
      const result = await postSignedJson({ url, secret, payload, now })
      assert.equal(result.created, true)
      assert.equal(received.length, 1)
      const [{ headers, body }] = received
      assert.equal(
        verifyWebhookSignature({
          secret,
          timestamp: String(headers["x-lockhaven-timestamp"]),
          body,
          signature: String(headers["x-lockhaven-signature"]),
          now,
        }),
        true
      )
      assert.deepEqual(JSON.parse(body), payload)
    }
  )
})

test("failed ingest responses throw without swallowing the status", async () => {
  await withReceiver({ status: 401, body: "unauthorized" }, async (url) => {
    await assert.rejects(
      () =>
        postSignedJson({
          url,
          secret: "channel-secret-value",
          payload: { technicianName: "A", technicianEmail: "a@example.com" },
        }),
      /HTTP 401/
    )
  })
})
