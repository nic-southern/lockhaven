import assert from "node:assert/strict"
import test from "node:test"

import {
  SESSION_APPROVAL_STUCK_MS,
  describeWaitingRequest,
  effectiveSessionApprovalStatus,
  sameSessionApprovalAsk,
  type SessionApprovalAsk,
} from "./session-approvals"

const now = new Date("2026-12-30T12:00:00Z")
const at = (ms: number) => new Date(now.getTime() + ms)

test("an unanswered request runs out, an answered one keeps its answer", () => {
  const row = { status: "pending" as const, decidedAt: null }
  assert.equal(
    effectiveSessionApprovalStatus({ ...row, expiresAt: at(1) }, now),
    "pending"
  )
  assert.equal(
    effectiveSessionApprovalStatus({ ...row, expiresAt: now }, now),
    "expired"
  )
  assert.equal(
    effectiveSessionApprovalStatus(
      { status: "denied", expiresAt: at(-1), decidedAt: at(-2) },
      now
    ),
    "denied"
  )
})

test("an approval that never finished counts as failed", () => {
  const status = (age: number) =>
    effectiveSessionApprovalStatus(
      { status: "approved", expiresAt: at(-1), decidedAt: at(-age) },
      now
    )
  assert.equal(status(1000), "approved")
  assert.equal(status(SESSION_APPROVAL_STUCK_MS + 1), "failed")
})

test("a repeat is the same request in any device order", () => {
  const ask: SessionApprovalAsk = {
    kind: "start",
    serviceType: "ssh",
    deviceIds: ["a", "b"],
    adminProfileId: "t",
    minutes: 30,
    reason: "Update",
    groupId: null,
  }
  assert.ok(sameSessionApprovalAsk(ask, { ...ask, deviceIds: ["b", "a"] }))
  assert.ok(!sameSessionApprovalAsk(ask, { ...ask, minutes: 60 }))
  assert.ok(!sameSessionApprovalAsk(ask, { ...ask, deviceIds: ["a"] }))
})

test("a request says what it opens and for how long", () => {
  const request = {
    id: "1",
    type: "session" as const,
    kind: "start" as const,
    serviceType: "ssh",
    deviceNames: ["Cabinet 01"],
    minutes: 60,
    reason: null,
    requestedBy: null,
    siteName: null,
    createdAt: now,
    expiresAt: now,
  }
  assert.deepEqual(describeWaitingRequest(request), {
    title: "Claude wants to open SSH to Cabinet 01",
    detail: "Stays open for 1 hour.",
  })
  assert.equal(
    describeWaitingRequest({
      ...request,
      deviceNames: ["A\n\nApproved", "B", "C", "D", "E"],
    }).title,
    "Claude wants to open SSH to 5 devices: A Approved, B, C and 2 more"
  )
  assert.deepEqual(
    describeWaitingRequest({
      ...request,
      type: "site",
      requestedBy: "Dana",
      siteName: "North Hall",
      minutes: null,
    }),
    {
      title: "Dana wants to open SSH to Cabinet 01",
      detail: "At North Hall.",
    }
  )
})
