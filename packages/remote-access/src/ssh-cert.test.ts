import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { generateKeyPairSync, verify } from "node:crypto"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import test from "node:test"

import {
  generateSiteSshKeyPair,
  localSshCertificateAuthority,
  parseSshAuthorityPublicKey,
  parseSshEd25519PublicKey,
  signSshUserCertificate,
  sshEcdsaSignature,
  SSH_CERTIFICATE_MAX_PRINCIPALS,
  type SshCertificateRequest,
} from "./index"

function newAuthority(namedCurve: string) {
  return localSshCertificateAuthority(
    generateKeyPairSync("ec", { namedCurve })
      .privateKey.export({ type: "pkcs8", format: "pem" })
      .toString()
  )
}

const authority = newAuthority("P-384")
const userKey = generateSiteSshKeyPair("someone@laptop").publicKey
const hasSshKeygen =
  spawnSync("ssh-keygen", ["-?"], { stdio: "ignore" }).error === undefined

function request(
  overrides: Partial<SshCertificateRequest> = {}
): SshCertificateRequest {
  return {
    publicKey: userKey,
    keyId: "session 1 person@example.com",
    principals: ["lockhaven-device:a"],
    validAfter: new Date("2030-01-01T00:00:00Z"),
    validBefore: new Date("2030-01-01T01:00:00Z"),
    sourceAddresses: ["10.80.0.1/32"],
    interactive: true,
    ...overrides,
  }
}

function inspect(certificate: string) {
  const dir = mkdtempSync(path.join(tmpdir(), "ssh-cert-"))
  try {
    const file = path.join(dir, "key-cert.pub")
    writeFileSync(file, `${certificate}\n`)
    return execFileSync("ssh-keygen", ["-L", "-f", file], {
      encoding: "utf8",
      env: { ...process.env, TZ: "UTC" },
    })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test(
  "ssh-keygen reads an issued certificate",
  { skip: !hasSshKeygen },
  async () => {
    const issued = await signSshUserCertificate(authority, request())
    const text = inspect(issued.certificate)
    assert.match(text, /ssh-ed25519-cert-v01@openssh\.com user certificate/)
    assert.match(text, /Signing CA: ECDSA .*using ecdsa-sha2-nistp384/)
    assert.match(text, /Key ID: "session 1 person@example\.com"/)
    assert.match(text, new RegExp(`Serial: ${issued.serial}`))
    assert.match(text, /from 2030-01-01T00:00:00 to 2030-01-01T01:00:00/)
    assert.match(text, /lockhaven-device:a/)
    assert.match(text, /source-address 10\.80\.0\.1\/32/)
    assert.match(text, /permit-pty/)
    assert.doesNotMatch(text, /force-command|permit-agent/)
  }
)

test(
  "a P-256 signing key that devices already trust still works",
  { skip: !hasSshKeygen },
  async () => {
    const older = newAuthority("P-256")
    assert.match(older.publicKey, /^ecdsa-sha2-nistp256 /)
    const issued = await signSshUserCertificate(older, request())
    assert.match(
      inspect(issued.certificate),
      /Signing CA: ECDSA .*using ecdsa-sha2-nistp256/
    )
  }
)

test("signs with the hash that belongs to the curve", async () => {
  // Numbers of every length turn up, so short ones must survive too.
  for (const [curve, hash] of [
    ["P-256", "sha256"],
    ["P-384", "sha384"],
  ] as const) {
    const { privateKey, publicKey } = generateKeyPairSync("ec", {
      namedCurve: curve,
    })
    const local = localSshCertificateAuthority(
      privateKey.export({ type: "pkcs8", format: "pem" }).toString()
    )
    const type = local.publicKey.split(" ")[0]!
    for (let index = 0; index < 300; index += 1) {
      const data = Buffer.from(`body ${index}`)
      const der = await local.sign(data)
      assert.equal(verify(hash, data, publicKey, der), true)
      assert.equal(
        sshEcdsaSignature(type, der)
          .subarray(4, 4 + type.length)
          .toString(),
        type
      )
    }
  }
})

test("refuses signing keys of other kinds", () => {
  assert.throws(() => newAuthority("P-521"))
  assert.throws(() => newAuthority("secp256k1"))
  assert.throws(() =>
    localSshCertificateAuthority(
      generateKeyPairSync("ed25519")
        .privateKey.export({ type: "pkcs8", format: "pem" })
        .toString()
    )
  )
})

test(
  "a test certificate can only run its command",
  { skip: !hasSshKeygen },
  async () => {
    const issued = await signSshUserCertificate(
      authority,
      request({ interactive: false, forceCommand: "true" })
    )
    const text = inspect(issued.certificate)
    assert.match(text, /force-command true/)
    assert.match(text, /Extensions: \(none\)/)
  }
)

test("refuses certificates that would work more widely than asked", async () => {
  const refused: Array<Partial<SshCertificateRequest>> = [
    { principals: [] },
    { principals: ["root,tech"] },
    {
      principals: Array.from(
        { length: SSH_CERTIFICATE_MAX_PRINCIPALS + 1 },
        (_, index) => `lockhaven-device:${index}`
      ),
    },
    { sourceAddresses: [] },
    { sourceAddresses: ["10.80.0.1"] },
    { validBefore: new Date("2030-01-01T00:00:00Z") },
    { publicKey: authority.publicKey },
  ]
  for (const overrides of refused) {
    await assert.rejects(signSshUserCertificate(authority, request(overrides)))
  }
})

test("accepts only a single plain Ed25519 key", () => {
  assert.equal(
    parseSshEd25519PublicKey(` ${userKey}\n`)?.publicKey,
    userKey.split(" ").slice(0, 2).join(" ")
  )
  const encoded = userKey.split(" ")[1]!
  for (const line of [
    "",
    "ssh-ed25519",
    `command="id" ${userKey}`,
    `${userKey}\n${userKey}`,
    `ssh-rsa ${encoded}`,
    `ssh-ed25519 ${encoded.slice(0, -8)}`,
    `ssh-ed25519 ${encoded}AAAA`,
  ]) {
    assert.equal(parseSshEd25519PublicKey(line), null, line)
  }
})

test("drops the comment from a trusted authority", () => {
  const parsed = parseSshAuthorityPublicKey(`${userKey} extra words`)
  assert.equal(parsed?.publicKey, userKey.split(" ").slice(0, 2).join(" "))
  assert.match(parsed!.fingerprint, /^SHA256:[A-Za-z0-9+/]{43}$/)
  assert.equal(parseSshAuthorityPublicKey(`cert-authority ${userKey}`), null)
  assert.equal(
    parseSshAuthorityPublicKey(`${authority.publicKey} recovery`)?.publicKey,
    authority.publicKey
  )
})

test("rejects malformed ECDSA signatures", () => {
  const type = "ecdsa-sha2-nistp384"
  for (const hex of ["3003020101", "deadbeef"]) {
    assert.throws(() => sshEcdsaSignature(type, Buffer.from(hex, "hex")))
  }
})
