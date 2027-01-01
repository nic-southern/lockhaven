import "dotenv/config"

import { readFileSync } from "node:fs"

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

import { createPrivateApi, requiredEnv } from "./private-api"
import { kmsSshCertificateAuthority } from "./ssh-signer-kms"

/**
 * Signs SSH login certificates. It runs on its own so that only this process
 * needs access to the signing key. Import from the narrow entry point only: the
 * package index also starts the Console's login code, which needs its secrets.
 */

async function loadAuthority(): Promise<SshCertificateAuthority> {
  const keyId = process.env.SSH_CA_KMS_KEY_ID
  if (keyId) return kmsSshCertificateAuthority(keyId)
  if (process.env.NODE_ENV === "production") {
    throw new Error("SSH_CA_KMS_KEY_ID is required")
  }
  return localSshCertificateAuthority(
    readFileSync(requiredEnv("SSH_CA_KEY_FILE"), "utf8")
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

async function main() {
  const token = requiredEnv("SSH_SIGNER_TOKEN")
  const settings = await loadSettings()
  const trust = sshTrust(settings)

  const server = createPrivateApi({
    name: "ssh-signer",
    token,
    async handle({ method, path, body }) {
      if (method === "GET" && path === "/trust") {
        return { status: 200, body: trust }
      }
      if (method !== "POST" || path !== "/sign") {
        return { status: 404, body: { error: "not_found" } }
      }
      const parsed = sshSignRequestSchema.safeParse(await body())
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
    },
  })
  const port = Number(process.env.SSH_SIGNER_PORT ?? 4600)
  server.listen(port, () => console.log("[ssh-signer] ready", { port }))
  process.on("SIGTERM", () => server.close(() => process.exit(0)))
}

main().catch((error: unknown) => {
  console.error("[ssh-signer] could not start", error)
  process.exit(1)
})
