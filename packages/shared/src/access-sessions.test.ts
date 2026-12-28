import assert from "node:assert/strict"
import test from "node:test"

import {
  accessSessionIsLive,
  accessSessionLimits,
  chooseAccessSessionTunnel,
  extendedAccessSessionExpiry,
  liveTunnelSessions,
  resolveAccessSessionMinutes,
} from "./access-sessions"

const now = new Date("2026-01-01T12:00:00Z")
const at = (minutes: number) => new Date(now.getTime() + minutes * 60_000)

test("a session is live only while active and before it expires", () => {
  const live = { status: "active", expiresAt: at(1), endedAt: null }
  assert.equal(accessSessionIsLive(live, now), true)
  assert.equal(accessSessionIsLive({ ...live, expiresAt: now }, now), false)
  assert.equal(accessSessionIsLive({ ...live, endedAt: now }, now), false)
  assert.equal(accessSessionIsLive({ ...live, status: "ended" }, now), false)
})

test("several devices or infrastructure get the shorter limits", () => {
  const single = accessSessionLimits({ deviceCount: 1, infrastructure: false })
  assert.deepEqual(single, { defaultMinutes: 60, maxMinutes: 240 })
  const short = { defaultMinutes: 30, maxMinutes: 120 }
  assert.deepEqual(
    accessSessionLimits({ deviceCount: 2, infrastructure: false }),
    short
  )
  assert.deepEqual(
    accessSessionLimits({ deviceCount: 1, infrastructure: true }),
    short
  )
  assert.deepEqual(resolveAccessSessionMinutes(null, short), {
    ok: true,
    minutes: 30,
  })
  assert.equal(resolveAccessSessionMinutes(121, short).ok, false)
  assert.equal(resolveAccessSessionMinutes(0, short).ok, false)
  assert.equal(resolveAccessSessionMinutes(1.5, short).ok, false)
})

test("extending stops at the longest allowed end and never shortens", () => {
  const base = { now, expiresAt: at(10), maxExpiresAt: at(90) }
  assert.deepEqual(
    extendedAccessSessionExpiry({ ...base, minutes: 60 }),
    at(60)
  )
  assert.deepEqual(
    extendedAccessSessionExpiry({ ...base, minutes: 120 }),
    at(90)
  )
  assert.equal(extendedAccessSessionExpiry({ ...base, minutes: 5 }), null)
  assert.equal(
    extendedAccessSessionExpiry({ ...base, expiresAt: at(90), minutes: 120 }),
    null
  )
})

test("picks the only tunnel, or the only connected one", () => {
  const tunnel = (id: string, lastHandshakeAt: Date | null) => ({
    id,
    organizationId: "org",
    lastHandshakeAt,
  })
  assert.equal(chooseAccessSessionTunnel([], now).ok, false)

  const only = chooseAccessSessionTunnel([tunnel("a", null)], now)
  assert.equal(only.ok && only.tunnel.id, "a")

  const connected = chooseAccessSessionTunnel(
    [tunnel("a", at(-60)), tunnel("b", at(-1))],
    now
  )
  assert.equal(connected.ok && connected.tunnel.id, "b")

  assert.equal(
    chooseAccessSessionTunnel([tunnel("a", at(-1)), tunnel("b", at(-1))], now)
      .ok,
    false
  )
})

test("only live sessions of the same tunnel and organization open ports", () => {
  const row = {
    adminProfileId: "laptop",
    organizationId: "org",
    vpnIpv4: "10.80.30.5",
    port: 22,
    reachable: true,
    status: "active",
    expiresAt: at(5),
    endedAt: null,
  }
  assert.deepEqual(
    liveTunnelSessions({
      sessions: [
        row,
        { ...row, adminProfileId: "phone" },
        { ...row, organizationId: "other" },
        { ...row, reachable: false },
        { ...row, expiresAt: at(-1) },
        { ...row, endedAt: now },
      ],
      adminProfileId: "laptop",
      organizationId: "org",
      now,
    }),
    [{ destinationIp: "10.80.30.5", port: 22, expiresAt: at(5) }]
  )
})
