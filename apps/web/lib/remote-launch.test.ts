import assert from "node:assert/strict"
import test from "node:test"

import {
  LOCKHAVEN_APP_METHOD,
  lockhavenAppUrl,
  openRemoteLaunchResult,
  preferredConnectionMethod,
  resolveConnectChoice,
} from "./remote-launch"

test("prefers native launch for VNC and SSH when on VPN", () => {
  assert.equal(
    preferredConnectionMethod({ vpnConnected: true, serviceType: "vnc" }),
    "native"
  )
  assert.equal(
    preferredConnectionMethod({ vpnConnected: true, serviceType: "ssh" }),
    "native"
  )
  assert.equal(
    preferredConnectionMethod({ vpnConnected: true, serviceType: "rdp" }),
    "guacamole"
  )
  assert.equal(
    preferredConnectionMethod({ vpnConnected: false, serviceType: "vnc" }),
    "guacamole"
  )
})

test("a saved choice wins unless it can't work", () => {
  const args = { vpnConnected: false, serviceType: "ssh" }
  assert.equal(
    resolveConnectChoice({ ...args, chosen: LOCKHAVEN_APP_METHOD }),
    LOCKHAVEN_APP_METHOD
  )
  assert.equal(resolveConnectChoice({ ...args, chosen: "native" }), "guacamole")
  assert.equal(
    resolveConnectChoice({ ...args, vpnConnected: true, chosen: null }),
    "native"
  )
})

test("the app link names a device and nothing else", () => {
  const url = new URL(
    lockhavenAppUrl({
      hub: "https://console.example.com",
      deviceId: "11111111-1111-4111-8111-111111111111",
      serviceType: "ssh",
    })
  )
  assert.equal(url.protocol, "lockhaven:")
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    hub: "https://console.example.com",
    device: "11111111-1111-4111-8111-111111111111",
    service: "ssh",
  })
})

test("openRemoteLaunchResult is a no-op for empty results", async () => {
  assert.equal(await openRemoteLaunchResult(null), null)
})

test("pending approval does not open a session window", async () => {
  const opened = await openRemoteLaunchResult({
    url: null,
    nativeUrl: null,
    launchTicket: null,
    mode: "pending_approval",
    request: {
      id: "11111111-1111-4111-8111-111111111111",
      status: "pending",
      expiresAt: "2026-09-16T20:00:00.000Z",
      reason: "Replace a failed disk",
    },
  })
  assert.deepEqual(opened, { mode: "pending_approval", copiedSecret: false })
})
