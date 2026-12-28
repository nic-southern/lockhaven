import "dotenv/config"

import { createHash, timingSafeEqual } from "node:crypto"
import { readFileSync } from "node:fs"
import { createServer, type IncomingMessage } from "node:http"

import {
  signSshRequest,
  SshSignRefusal,
  sshTrust,
  type SshSignerSettings,
} from "@nms/api-contract/ssh-signer"
import { db } from "@nms/db/client"
import {
  localSshCertificateAuthority,
  type SshCertificateAuthority,
} from "@nms/remote-access"
import { sshLoginUserSchema, sshSignRequestSchema } from "@nms/shared"

import { kmsSshCertificateAuthority } from "./ssh-signer-kms"

/**
 * Signs SSH login certificates. It runs on its own so that only this process
 * needs access to the signing key. Import from the narrow entry point only: the
 * package index also starts the Console's login code, which needs its secrets.
 */

const MAX_BODY_BYTES = 8 * 1024

function required(name: string) {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is required`)
  return value
}

async function loadAuthority(): Promise<SshCertificateAuthority> {
  const keyId = process.env.SSH_CA_KMS_KEY_ID
  if (keyId) return kmsSshCertificateAuthority(keyId)
  if (process.env.NODE_ENV === "production") {
    throw new Error("SSH_CA_KMS_KEY_ID is required")
  }
  return localSshCertificateAuthority(
    readFileSync(required("SSH_CA_KEY_FILE"), "utf8")
  )
}

async function loadSettings(): Promise<SshSignerSettings> {
  return {
    authority: await loadAuthority(),
    sourceAddresses: [`${process.env.VPN_SERVER_IP ?? "10.80.0.1"}/32`],
    loginUsers: (process.env.SSH_CERT_LOGIN_USERS || "root")
      .split(",")
      .map((name) => sshLoginUserSchema.parse(name.trim())),
    recoveryPublicKey: process.env.SSH_RECOVERY_CA_PUBLIC_KEY || null,
  }
}

const digest = (value: string) => createHash("sha256").update(value).digest()

async function readBody(request: IncomingMessage) {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length
    if (size > MAX_BODY_BYTES) return null
    chunks.push(chunk)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown
  } catch {
    return null
  }
}

async function main() {
  const token = digest(`Bearer ${required("SSH_SIGNER_TOKEN")}`)
  const settings = await loadSettings()
  const trust = sshTrust(settings)

  async function handle(
    request: IncomingMessage
  ): Promise<{ status: number; body: unknown }> {
    if (request.url === "/health") return { status: 200, body: { ok: true } }
    if (!timingSafeEqual(digest(request.headers.authorization ?? ""), token)) {
      return { status: 401, body: { error: "unauthorized" } }
    }
    if (request.method === "GET" && request.url === "/trust") {
      return { status: 200, body: trust }
    }
    if (request.method !== "POST" || request.url !== "/sign") {
      return { status: 404, body: { error: "not_found" } }
    }
    const parsed = sshSignRequestSchema.safeParse(await readBody(request))
    if (!parsed.success) return { status: 400, body: { error: "invalid" } }

    const { publicKey: _publicKey, ...subject } = parsed.data
    try {
      const result = await signSshRequest(db, settings, parsed.data)
      console.log("[ssh-signer] signed", {
        ...subject,
        serials: result.certificates.map((entry) => entry.serial),
        fingerprint: result.fingerprint,
        expiresAt: result.expiresAt.toISOString(),
      })
      return { status: 200, body: result }
    } catch (error) {
      if (!(error instanceof SshSignRefusal)) throw error
      console.warn("[ssh-signer] refused", {
        ...subject,
        reason: error.message,
      })
      return { status: 403, body: { error: "refused" } }
    }
  }

  const server = createServer((request, response) => {
    handle(request)
      .catch((error: unknown) => {
        console.error("[ssh-signer] failed", {
          reason: error instanceof Error ? error.name : "unknown",
        })
        return { status: 500, body: { error: "failed" } }
      })
      .then(({ status, body }) => {
        response.writeHead(status, {
          "content-type": "application/json",
          "cache-control": "no-store",
        })
        response.end(JSON.stringify(body))
      })
  })
  server.requestTimeout = 10_000
  const port = Number(process.env.SSH_SIGNER_PORT ?? 4600)
  server.listen(port, () => console.log("[ssh-signer] ready", { port }))
  process.on("SIGTERM", () => server.close(() => process.exit(0)))
}

main().catch((error: unknown) => {
  console.error("[ssh-signer] could not start", error)
  process.exit(1)
})
