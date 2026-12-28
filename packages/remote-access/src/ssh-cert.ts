import {
  createHash,
  createPrivateKey,
  createPublicKey,
  randomBytes,
  sign,
  type KeyObject,
} from "node:crypto"

/**
 * OpenSSH user certificates (PROTOCOL.certkeys). Only the parts Hub issues:
 * an Ed25519 key belonging to the person, signed by an ECDSA P-256 authority.
 */

const USER_KEY_TYPE = "ssh-ed25519"
const CERTIFICATE_TYPE = "ssh-ed25519-cert-v01@openssh.com"
const AUTHORITY_KEY_TYPE = "ecdsa-sha2-nistp256"
const AUTHORITY_CURVE = "nistp256"
const USER_CERTIFICATE = 1

/** OpenSSH refuses certificates with more than 256 principals. */
export const SSH_CERTIFICATE_MAX_PRINCIPALS = 250

export type SshCertificateAuthority = {
  /** `ecdsa-sha2-nistp256 AAAA…` line that devices trust. */
  publicKey: string
  /** ECDSA over SHA-256 of `data`, DER-encoded. */
  sign(data: Buffer): Promise<Buffer>
}

export type SshCertificateRequest = {
  /** The person's public key, as an `ssh-ed25519 AAAA…` line. */
  publicKey: string
  /** Written to the device's login log. */
  keyId: string
  principals: string[]
  validAfter: Date
  validBefore: Date
  /** Addresses the certificate may be used from, such as `10.80.0.1/32`. */
  sourceAddresses: string[]
  /** Runs this instead of whatever the client asks for. */
  forceCommand?: string
  /** Interactive use: terminal and port forwarding. */
  interactive: boolean
}

export function writeSshString(value: Buffer | string) {
  const payload = typeof value === "string" ? Buffer.from(value) : value
  const length = Buffer.alloc(4)
  length.writeUInt32BE(payload.length)
  return Buffer.concat([length, payload])
}

function uint32(value: number) {
  const out = Buffer.alloc(4)
  out.writeUInt32BE(value)
  return out
}

function uint64(value: bigint) {
  const out = Buffer.alloc(8)
  out.writeBigUInt64BE(value)
  return out
}

class SshReader {
  private offset = 0
  constructor(private readonly data: Buffer) {}

  string() {
    if (this.offset + 4 > this.data.length) throw new Error("Truncated key")
    const length = this.data.readUInt32BE(this.offset)
    const start = this.offset + 4
    if (start + length > this.data.length) throw new Error("Truncated key")
    this.offset = start + length
    return this.data.subarray(start, start + length)
  }

  done() {
    return this.offset === this.data.length
  }
}

function decodeKeyLine(line: string, type: string) {
  const trimmed = line.trim()
  if (/[\r\n]/.test(trimmed)) return null
  const [name, encoded] = trimmed.split(/\s+/)
  if (name !== type || !encoded || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
    return null
  }
  const blob = Buffer.from(encoded, "base64")
  try {
    const reader = new SshReader(blob)
    if (reader.string().toString() !== type) return null
    return { blob, reader }
  } catch {
    return null
  }
}

/** Returns the key without its comment, or null when it isn't Ed25519. */
export function parseSshEd25519PublicKey(line: string) {
  const decoded = decodeKeyLine(line, USER_KEY_TYPE)
  if (!decoded) return null
  try {
    const key = decoded.reader.string()
    if (key.length !== 32 || !decoded.reader.done()) return null
    return {
      key,
      blob: decoded.blob,
      publicKey: `${USER_KEY_TYPE} ${decoded.blob.toString("base64")}`,
    }
  } catch {
    return null
  }
}

/** `SHA256:…`, as `ssh-keygen -l` prints it. */
export function sshKeyFingerprint(blob: Buffer) {
  const digest = createHash("sha256").update(blob).digest("base64")
  return `SHA256:${digest.replace(/=+$/, "")}`
}

const trustedKeyTypes = new Set([
  "ssh-ed25519",
  "sk-ssh-ed25519@openssh.com",
  "ecdsa-sha2-nistp256",
  "sk-ecdsa-sha2-nistp256@openssh.com",
])

/**
 * Normalizes a public key devices may trust as an authority: type and key
 * only, with the comment dropped. Returns null for anything else.
 */
export function parseSshAuthorityPublicKey(line: string) {
  const type = line.trim().split(/\s+/)[0] ?? ""
  if (!trustedKeyTypes.has(type)) return null
  const decoded = decodeKeyLine(line, type)
  if (!decoded) return null
  return {
    publicKey: `${type} ${decoded.blob.toString("base64")}`,
    fingerprint: sshKeyFingerprint(decoded.blob),
  }
}

/** Encodes a P-256 public key as an OpenSSH line. */
export function exportOpenSshP256PublicKey(publicKey: KeyObject) {
  const jwk = publicKey.export({ format: "jwk" })
  if (jwk.kty !== "EC" || jwk.crv !== "P-256" || !jwk.x || !jwk.y) {
    throw new Error("The signing key must be ECDSA P-256")
  }
  const point = Buffer.concat([
    Buffer.from([4]),
    Buffer.from(jwk.x, "base64url"),
    Buffer.from(jwk.y, "base64url"),
  ])
  const blob = Buffer.concat([
    writeSshString(AUTHORITY_KEY_TYPE),
    writeSshString(AUTHORITY_CURVE),
    writeSshString(point),
  ])
  return `${AUTHORITY_KEY_TYPE} ${blob.toString("base64")}`
}

/** Authority backed by a private key in memory, for development and tests. */
export function localSshCertificateAuthority(
  privateKeyPem: string
): SshCertificateAuthority {
  const key = createPrivateKey(privateKeyPem)
  return {
    publicKey: exportOpenSshP256PublicKey(createPublicKey(key)),
    sign: async (data) => sign("sha256", data, { key, dsaEncoding: "der" }),
  }
}

function derInteger(der: Buffer, offset: number) {
  if (der[offset] !== 0x02) throw new Error("Unexpected signature encoding")
  const length = der[offset + 1]!
  const start = offset + 2
  if (length === 0 || length > 33 || start + length > der.length) {
    throw new Error("Unexpected signature encoding")
  }
  return { value: der.subarray(start, start + length), next: start + length }
}

/** Converts a DER ECDSA signature. DER integers already have mpint form. */
export function sshEcdsaSignature(der: Buffer) {
  if (der[0] !== 0x30 || der[1] !== der.length - 2) {
    throw new Error("Unexpected signature encoding")
  }
  const r = derInteger(der, 2)
  const s = derInteger(der, r.next)
  if (s.next !== der.length) throw new Error("Unexpected signature encoding")
  return Buffer.concat([
    writeSshString(AUTHORITY_KEY_TYPE),
    writeSshString(
      Buffer.concat([writeSshString(r.value), writeSshString(s.value)])
    ),
  ])
}

function options(entries: Record<string, string | null>) {
  return Buffer.concat(
    Object.keys(entries)
      .sort()
      .flatMap((name) => {
        const value = entries[name] ?? null
        return [
          writeSshString(name),
          writeSshString(value === null ? "" : writeSshString(value)),
        ]
      })
  )
}

function unixSeconds(value: Date) {
  return BigInt(Math.floor(value.getTime() / 1000))
}

/** Signs one certificate and returns its `…-cert-v01@openssh.com` line. */
export async function signSshUserCertificate(
  authority: SshCertificateAuthority,
  request: SshCertificateRequest
) {
  const user = parseSshEd25519PublicKey(request.publicKey)
  if (!user) throw new Error("Unsupported public key")
  const authorityBlob = parseSshAuthorityPublicKey(authority.publicKey)
  if (!authorityBlob) throw new Error("Unsupported signing key")
  // A certificate with no principals or addresses would work everywhere.
  if (
    request.principals.length === 0 ||
    request.principals.length > SSH_CERTIFICATE_MAX_PRINCIPALS ||
    request.principals.some((name) => !/^[a-z0-9:-]+$/.test(name))
  ) {
    throw new Error("Unsupported principals")
  }
  if (
    request.sourceAddresses.length === 0 ||
    request.sourceAddresses.some((entry) => !/^[0-9a-f.:]+\/\d+$/.test(entry))
  ) {
    throw new Error("Unsupported source address")
  }
  if (request.validBefore <= request.validAfter) {
    throw new Error("Unsupported validity")
  }

  const serial = randomBytes(8).readBigUInt64BE()
  const body = Buffer.concat([
    writeSshString(CERTIFICATE_TYPE),
    writeSshString(randomBytes(32)),
    writeSshString(user.key),
    uint64(serial),
    uint32(USER_CERTIFICATE),
    writeSshString(request.keyId),
    writeSshString(Buffer.concat(request.principals.map(writeSshString))),
    uint64(unixSeconds(request.validAfter)),
    uint64(unixSeconds(request.validBefore)),
    writeSshString(
      options({
        ...(request.forceCommand
          ? { "force-command": request.forceCommand }
          : {}),
        "source-address": request.sourceAddresses.join(","),
      })
    ),
    writeSshString(
      request.interactive
        ? options({ "permit-port-forwarding": null, "permit-pty": null })
        : ""
    ),
    writeSshString(""),
    writeSshString(
      Buffer.from(authorityBlob.publicKey.split(" ")[1]!, "base64")
    ),
  ])
  const signature = sshEcdsaSignature(await authority.sign(body))
  return {
    certificate: `${CERTIFICATE_TYPE} ${Buffer.concat([
      body,
      writeSshString(signature),
    ]).toString("base64")}`,
    serial: serial.toString(),
    fingerprint: sshKeyFingerprint(user.blob),
  }
}
