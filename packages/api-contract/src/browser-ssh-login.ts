import { eq } from "drizzle-orm"

import { remoteSessions } from "@nms/db"
import { generateSiteSshKeyPair } from "@nms/remote-access"

import { requireActor } from "./access"
import { writeAuditEvent } from "./audit"
import type { ApiContext } from "./context"
import {
  requestSshCertificates,
  sshCertificatesConfigured,
} from "./ssh-certificates"

/**
 * Makes a key and certificate for one browser session, on devices that have
 * proven certificate logins. Returns null when the saved login should be used,
 * including when signing fails: the device still accepts it.
 *
 * The session row is written first because the signer looks it up.
 */
export async function prepareBrowserSshLogin(
  ctx: ApiContext,
  input: {
    device: {
      id: string
      organizationId: string
      siteId: string | null
      sshCertificatesEnabled: boolean
      sshCertificateStatus: string | null
    }
    serviceId: string
    username: string | null
    connectionMethod: string
    reason: string | null
  }
) {
  const { device } = input
  if (
    !sshCertificatesConfigured() ||
    !device.sshCertificatesEnabled ||
    device.sshCertificateStatus !== "ready"
  ) {
    return null
  }

  const actor = requireActor(ctx.actor)
  const [row] = await ctx.db
    .insert(remoteSessions)
    .values({
      adminUserId: actor.id,
      deviceId: device.id,
      managementServiceId: input.serviceId,
      status: "starting",
      connectionMethod: input.connectionMethod,
      reason: input.reason,
    })
    .returning({ id: remoteSessions.id })
  if (!row) return null

  try {
    const keyPair = generateSiteSshKeyPair("lockhaven-browser")
    const issued = await requestSshCertificates({
      kind: "browser",
      remoteSessionId: row.id,
      publicKey: keyPair.publicKey,
    })
    const [entry] = issued.certificates
    await writeAuditEvent(ctx, {
      eventType: "ssh_certificate_issued",
      organizationId: device.organizationId,
      siteId: device.siteId,
      deviceId: device.id,
      eventData: {
        remoteSessionId: row.id,
        serial: entry!.serial,
        keyFingerprint: issued.fingerprint,
        expiresAt: issued.expiresAt.toISOString(),
      },
    })
    return {
      remoteSessionId: row.id,
      username:
        input.username && issued.loginUsers.includes(input.username)
          ? input.username
          : issued.loginUsers[0]!,
      privateKey: keyPair.privateKey,
      certificate: entry!.certificate,
    }
  } catch (error) {
    console.error("[ssh-certificates] browser session uses the saved login", {
      reason: error instanceof Error ? error.name : "unknown",
    })
    await ctx.db.delete(remoteSessions).where(eq(remoteSessions.id, row.id))
    return null
  }
}
