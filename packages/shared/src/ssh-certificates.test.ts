import assert from "node:assert/strict"
import test from "node:test"

import {
  deviceSupportsSshCertificates,
  hubSshCertificateSettings,
  sshPublicKeyLineSchema,
} from "./ssh-certificates"

const trust = { trustedKeys: ["ssh-ed25519 AAAA"], loginUsers: ["root"] }

test("a device that was never turned on gets no SSH settings", () => {
  assert.equal(
    hubSshCertificateSettings({ enabled: false, status: null, trust }),
    undefined
  )
})

test("a signer outage leaves the device as it is", () => {
  assert.equal(
    hubSshCertificateSettings({ enabled: true, status: "ready", trust: null }),
    undefined
  )
})

test("turning it off is sent until the device confirms", () => {
  assert.deepEqual(
    hubSshCertificateSettings({ enabled: false, status: "ready", trust: null }),
    { enabled: false }
  )
  assert.equal(
    hubSshCertificateSettings({ enabled: false, status: "off", trust }),
    undefined
  )
})

test("only current Linux agents qualify", () => {
  const supports = (osFamily: string | null, agentVersion: string | null) =>
    deviceSupportsSshCertificates({ osFamily, agentVersion })
  assert.equal(supports("linux", "0.4.0"), true)
  assert.equal(supports("linux", "0.3.1"), false)
  assert.equal(supports("windows", "0.4.0"), false)
  assert.equal(supports("linux", null), false)
})

test("a public key is one plain line", () => {
  assert.equal(
    sshPublicKeyLineSchema.safeParse("ssh-ed25519 AAAA me@host").success,
    true
  )
  for (const value of [
    "ssh-rsa AAAA",
    "ssh-ed25519 AAAA\nssh-ed25519 BBBB",
    'command="id" ssh-ed25519 AAAA',
  ]) {
    assert.equal(sshPublicKeyLineSchema.safeParse(value).success, false)
  }
})
