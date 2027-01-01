import { TRPCError } from "@trpc/server"
import { and, eq, gt, or } from "drizzle-orm"

import { accessSessions, devices } from "@nms/db"
import {
  SCREEN_TUNNEL_SSH_PORT,
  sshSignResponseSchema,
  sshTrustSchema,
  type SshSignRequest,
  type SshTrust,
} from "@nms/shared"
import { parseSshEd25519PublicKey } from "@nms/remote-access"

import { requireActor } from "./access"
import { writeAuditEvent, writeAuditEvents } from "./audit"
import type { ApiContext } from "./context"

const SIGNER_TIMEOUT_MS = 5_000
const TRUST_TTL_MS = 5 * 60_000

/** The signer answered that nothing supports this request. */
export class SshSignerRefused extends Error {}

function signerConfig() {
  const url = process.env.SSH_SIGNER_URL
  const token = process.env.SSH_SIGNER_TOKEN
  return url && token ? { url, token } : null
}

/** Certificate logins stay off entirely until a signer is set up. */
export function sshCertificatesConfigured() {
  return signerConfig() !== null
}

async function callSigner(path: string, body?: SshSignRequest) {
  const config = signerConfig()
  if (!config) throw new Error("SSH signer is not configured")
  const response = await fetch(new URL(path, config.url), {
    method: body ? "POST" : "GET",
    headers: {
      authorization: `Bearer ${config.token}`,
      ...(body ? { "content-type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(SIGNER_TIMEOUT_MS),
    redirect: "error",
  })
  if (response.status === 403) throw new SshSignerRefused()
  if (!response.ok) throw new Error(`SSH signer returned ${response.status}`)
  return (await response.json()) as unknown
}

export async function requestSshCertificates(request: SshSignRequest) {
  return sshSignResponseSchema.parse(await callSigner("/sign", request))
}

let cachedTrust: { value: SshTrust; at: number } | null = null

/** What devices should trust, or null when the signer can't be reached. */
export async function loadSshTrust(): Promise<SshTrust | null> {
  if (!sshCertificatesConfigured()) return null
  if (cachedTrust && Date.now() - cachedTrust.at < TRUST_TTL_MS) {
    return cachedTrust.value
  }
  try {
    const value = sshTrustSchema.parse(await callSigner("/trust"))
    cachedTrust = { value, at: Date.now() }
    return value
  } catch (error) {
    console.error("[ssh-certificates] signer unavailable", {
      reason: error instanceof Error ? error.name : "unknown",
    })
    return null
  }
}

/**
 * Certificates for one of the actor's own live sessions that use SSH. They stop
 * working for new logins when the session's current end time passes, so an
 * extended session needs new ones.
 */
export async function issueSessionSshCertificates(
  ctx: ApiContext,
  input: { groupId: string; publicKey: string },
  now = new Date()
) {
  const actor = requireActor(ctx.actor)
  const publicKey = parseSshEd25519PublicKey(input.publicKey)?.publicKey
  if (!publicKey) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "Use an ssh-ed25519 public key. Create one with ssh-keygen -t ed25519.",
    })
  }
  if (!sshCertificatesConfigured()) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Certificate logins are not set up.",
    })
  }

  const rows = await ctx.db
    .select({
      deviceId: devices.id,
      deviceName: devices.displayName,
      organizationId: devices.organizationId,
      siteId: devices.siteId,
      enabled: devices.sshCertificatesEnabled,
      status: devices.sshCertificateStatus,
    })
    .from(accessSessions)
    .innerJoin(devices, eq(devices.id, accessSessions.deviceId))
    .where(
      and(
        eq(accessSessions.groupId, input.groupId),
        eq(accessSessions.userId, actor.id),
        or(
          eq(accessSessions.serviceType, "ssh"),
          and(
            eq(accessSessions.serviceType, "vnc"),
            eq(accessSessions.port, SCREEN_TUNNEL_SSH_PORT)
          )
        ),
        eq(accessSessions.status, "active"),
        gt(accessSessions.expiresAt, now)
      )
    )
  if (rows.length === 0) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "This SSH session has ended. Start a new one.",
    })
  }
  if (!rows.some((row) => row.enabled)) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "Certificate logins are off for these devices. Use the login you already have.",
    })
  }

  let issued
  try {
    issued = await requestSshCertificates({
      kind: "access",
      groupId: input.groupId,
      userId: actor.id,
      publicKey,
    })
  } catch (error) {
    if (error instanceof SshSignerRefused) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "This session doesn't allow a certificate.",
      })
    }
    console.error("[ssh-certificates] signing failed", {
      reason: error instanceof Error ? error.name : "unknown",
    })
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "We couldn't sign a certificate. Try again in a minute.",
    })
  }

  const covered = new Map(
    issued.certificates.flatMap((entry) =>
      entry.deviceIds.map((id) => [id, entry.serial] as const)
    )
  )
  const unique = [...new Map(rows.map((row) => [row.deviceId, row])).values()]
  await writeAuditEvents(
    ctx,
    unique
      .filter((row) => covered.has(row.deviceId))
      .map((row) => ({
        eventType: "ssh_certificate_issued" as const,
        organizationId: row.organizationId,
        siteId: row.siteId,
        deviceId: row.deviceId,
        eventData: {
          groupId: input.groupId,
          serial: covered.get(row.deviceId),
          keyFingerprint: issued.fingerprint,
          expiresAt: issued.expiresAt.toISOString(),
        },
      }))
  )

  return {
    certificates: issued.certificates.map((entry) => entry.certificate),
    expiresAt: issued.expiresAt,
    loginUsers: issued.loginUsers,
    /** In the session, but still on the login they had before. */
    notCovered: unique
      .filter((row) => !covered.has(row.deviceId) || row.status !== "ready")
      .map((row) => ({ deviceId: row.deviceId, deviceName: row.deviceName })),
  }
}

/** Turns certificate logins on or off; the agent acts at its next check-in. */
export async function setDeviceSshCertificates(
  ctx: ApiContext,
  device: {
    id: string
    organizationId: string
    siteId: string | null
    osFamily: string | null
    sshCertificatesEnabled: boolean
  },
  enabled: boolean,
  now = new Date()
) {
  if (enabled && !sshCertificatesConfigured()) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Certificate logins are not set up.",
    })
  }
  if (enabled && (device.osFamily ?? "").toLowerCase() !== "linux") {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Certificate logins need a Linux device.",
    })
  }
  if (device.sshCertificatesEnabled !== enabled) {
    await ctx.db
      .update(devices)
      .set({ sshCertificatesEnabled: enabled, updatedAt: now })
      .where(eq(devices.id, device.id))
    await writeAuditEvent(ctx, {
      eventType: "device_ssh_certificates_changed",
      organizationId: device.organizationId,
      siteId: device.siteId,
      deviceId: device.id,
      eventData: { enabled },
    })
  }
  return { id: device.id, enabled }
}
