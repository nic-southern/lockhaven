import assert from "node:assert/strict"
import test from "node:test"

import { mayHoldTunnel } from "./admin-tunnels"

const owner = {
  userStatus: "active",
  userDisabledAt: null,
  platformRole: "member" as const,
  organizationRole: "owner" as const,
}

test("a tunnel follows its person's account and role", () => {
  assert.equal(mayHoldTunnel(owner), true)
  assert.equal(mayHoldTunnel({ ...owner, userStatus: "suspended" }), false)
  assert.equal(mayHoldTunnel({ ...owner, userDisabledAt: new Date() }), false)
  assert.equal(mayHoldTunnel({ ...owner, organizationRole: "admin" }), false)
  assert.equal(mayHoldTunnel({ ...owner, organizationRole: null }), false)
})

test("platform administrators need no organization role", () => {
  assert.equal(
    mayHoldTunnel({ ...owner, platformRole: "admin", organizationRole: null }),
    true
  )
})
