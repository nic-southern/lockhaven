import assert from "node:assert/strict"
import test from "node:test"

import { imagingTokenExpiry } from "./enrollment-tokens"

const now = new Date("2027-01-01T00:00:00Z")
const inDays = (days: number) =>
  new Date(now.getTime() + days * 24 * 60 * 60 * 1000)

test("new imaging tokens last 7 days, or 90 when shared", () => {
  assert.deepEqual(imagingTokenExpiry({ siteWide: false, now }), inDays(7))
  assert.deepEqual(imagingTokenExpiry({ siteWide: true, now }), inDays(90))
})

test("a requested end date is kept up to the limit", () => {
  assert.deepEqual(
    imagingTokenExpiry({ siteWide: true, requested: inDays(30), now }),
    inDays(30)
  )
  assert.deepEqual(
    imagingTokenExpiry({ siteWide: true, requested: inDays(365), now }),
    inDays(90)
  )
})

test("editing an imaging token keeps its end date unless its kind changes", () => {
  const existing = { siteId: null, siteWide: true, expiresAt: null }
  assert.equal(imagingTokenExpiry({ siteWide: true, existing, now }), null)
  assert.deepEqual(
    imagingTokenExpiry({ siteWide: false, existing, now }),
    inDays(7)
  )
  assert.deepEqual(
    imagingTokenExpiry({
      siteWide: true,
      existing: { ...existing, siteId: "site" },
      now,
    }),
    inDays(90)
  )
})
