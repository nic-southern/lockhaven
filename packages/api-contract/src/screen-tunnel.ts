import { TRPCError } from "@trpc/server"
import { eq } from "drizzle-orm"

import { devices, remoteSessions } from "@nms/db"
import {
  gatewayConnectionName,
  screenGatewayFromEnv,
  ScreenTunnelError,
  type ScreenTunnelFailure,
} from "@nms/remote-access"
import {
  deviceSupportsScreenTunnel,
  screenIsLocalOnly,
  screenTunnelReady,
  type ScreenTunnelMode,
  type ScreenTunnelReport,
} from "@nms/shared"

import { requireActor } from "./access"
import { writeAuditEvent } from "./audit"
import type { ApiContext } from "./context"
import { sshCertificatesConfigured } from "./ssh-certificates"

/** Whether this Hub can open screens through SSH at all. */
export function screenTunnelsConfigured() {
  return sshCertificatesConfigured() && screenGatewayFromEnv() !== null
}

const failureMessages: Record<ScreenTunnelFailure, string> = {
  login: "The device didn't accept Hub's certificate for its screen.",
  host_key:
    "The device's SSH key isn't the one it reported. Wait for its next check-in, then try again.",
  no_answer: "The device's SSH server didn't answer.",
  no_screen: "SSH works, but nothing on the device shares its screen.",
  signer: "We couldn't sign a certificate. Try again in a minute.",
}

/**
 * Opens the way to a device's screen for one browser session. Returns null
 * when the device doesn't use SSH for its screen, so the session goes straight
 * to the VNC port.
 *
 * The session row is written first because the signer looks it up.
 */
export async function prepareBrowserScreen(
  ctx: ApiContext,
  input: {
    device: {
      id: string
      organizationId: string
      siteId: string | null
      sshCertificatesEnabled: boolean
      sshCertificateStatus: string | null
      screenTunnelMode: ScreenTunnelMode
      screenTunnel: ScreenTunnelReport | null
    }
    serviceId: string
    launchId: string
    address: string
    connectionMethod: string
    reason: string | null
  }
) {
  const { device } = input
  const gateway = screenGatewayFromEnv()
  if (
    !gateway ||
    !sshCertificatesConfigured() ||
    !device.screenTunnel ||
    !screenTunnelReady(device)
  ) {
    if (!screenIsLocalOnly(device)) return null
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "This screen only opens through SSH, which isn't ready on this device.",
    })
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
  if (!row) throw new Error("The session could not be recorded")

  const name = gatewayConnectionName({
    deviceId: device.id,
    serviceId: input.serviceId,
    launchId: input.launchId,
  })
  /** Takes everything back when the session can't start after all. */
  const undo = async () => {
    await gateway.close(name).catch(() => undefined)
    await ctx.db.delete(remoteSessions).where(eq(remoteSessions.id, row.id))
  }
  try {
    const opened = await gateway.open({
      name,
      remoteSessionId: row.id,
      address: input.address,
      hostKeys: device.screenTunnel.hostKeys,
    })
    await writeAuditEvent(ctx, {
      eventType: "ssh_certificate_issued",
      organizationId: device.organizationId,
      siteId: device.siteId,
      deviceId: device.id,
      eventData: {
        remoteSessionId: row.id,
        serviceType: "vnc",
        serial: opened.serial,
        keyFingerprint: opened.fingerprint,
        expiresAt: opened.expiresAt.toISOString(),
      },
    })
    return {
      remoteSessionId: row.id,
      hostname: opened.host,
      port: opened.port,
      undo,
    }
  } catch (error) {
    await undo()
    console.error("[screen-tunnel] could not open", {
      reason:
        error instanceof ScreenTunnelError
          ? error.reason
          : error instanceof Error
            ? error.name
            : "unknown",
    })
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        error instanceof ScreenTunnelError
          ? failureMessages[error.reason]
          : "We couldn't open the screen through SSH. Try again in a minute.",
    })
  }
}

/** Chooses how a screen is reached; the agent acts at its next check-in. */
export async function setDeviceScreenTunnel(
  ctx: ApiContext,
  device: {
    id: string
    organizationId: string
    siteId: string | null
    osFamily: string | null
    agentVersion: string | null
    sshCertificatesEnabled: boolean
    sshCertificateStatus: string | null
    screenTunnelMode: ScreenTunnelMode
  },
  mode: ScreenTunnelMode,
  now = new Date()
) {
  const refuse = (message: string): never => {
    throw new TRPCError({ code: "BAD_REQUEST", message })
  }
  if (mode !== "off") {
    if (!screenTunnelsConfigured()) {
      refuse("Opening screens through SSH is not set up.")
    }
    if (!deviceSupportsScreenTunnel(device)) {
      refuse("This needs a newer agent on a Linux device.")
    }
    if (
      !device.sshCertificatesEnabled ||
      device.sshCertificateStatus !== "ready"
    ) {
      refuse("Certificate logins have to work on this device first.")
    }
  }
  if (device.screenTunnelMode !== mode) {
    await ctx.db
      .update(devices)
      .set({ screenTunnelMode: mode, updatedAt: now })
      .where(eq(devices.id, device.id))
    await writeAuditEvent(ctx, {
      eventType: "device_screen_tunnel_changed",
      organizationId: device.organizationId,
      siteId: device.siteId,
      deviceId: device.id,
      eventData: { mode, previousMode: device.screenTunnelMode },
    })
  }
  return { id: device.id, mode }
}
