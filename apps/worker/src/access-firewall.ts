import { and, lte } from "drizzle-orm"

import { loadAdminTunnels } from "@nms/api-contract"
import {
  accessSessions,
  devices,
  eq,
  infrastructureAccessGrants,
  isNull,
  routePolicies,
  vpnIdentities,
} from "@nms/db"
import { db } from "@nms/db/client"
import { adminForwardDeviceIps, liveTunnelSessions } from "@nms/shared"
import {
  buildSyncFirewallCommand,
  sameUserPeerDestinationIps,
  type AdminForwardRule,
  type FirewallSession,
} from "@nms/vpn"

import { recordEvent } from "./audit"

async function expireInfrastructureGrants(now: Date) {
  const due = await db
    .update(infrastructureAccessGrants)
    .set({ status: "expired", updatedAt: now })
    .where(
      and(
        eq(infrastructureAccessGrants.status, "active"),
        isNull(infrastructureAccessGrants.revokedAt),
        lte(infrastructureAccessGrants.expiresAt, now)
      )
    )
    .returning({
      id: infrastructureAccessGrants.id,
      organizationId: infrastructureAccessGrants.organizationId,
      deviceId: infrastructureAccessGrants.deviceId,
      expiresAt: infrastructureAccessGrants.expiresAt,
    })

  for (const grant of due) {
    await recordEvent({
      eventType: "infrastructure_access_expired",
      organizationId: grant.organizationId,
      deviceId: grant.deviceId,
      eventData: {
        grantId: grant.id,
        expiresAt: grant.expiresAt.toISOString(),
      },
    })
  }
}

async function expireAccessSessions(now: Date) {
  const due = await db
    .update(accessSessions)
    .set({ status: "expired", endedAt: accessSessions.expiresAt })
    .where(
      and(
        eq(accessSessions.status, "active"),
        lte(accessSessions.expiresAt, now)
      )
    )
    .returning()

  for (const session of due) {
    await recordEvent({
      eventType: "access_session_expired",
      actorUserId: session.userId,
      organizationId: session.organizationId,
      deviceId: session.deviceId,
      eventData: {
        accessSessionId: session.id,
        groupId: session.groupId,
        serviceType: session.serviceType,
        port: session.port,
        expiresAt: session.expiresAt.toISOString(),
      },
    })
  }
}

/** Records timed access that has run out. The hub has already closed it. */
export async function expireTimedAccess(now: Date) {
  await expireInfrastructureGrants(now)
  await expireAccessSessions(now)
}

/**
 * Reads what each tunnel may reach right now and turns it into the firewall
 * command. A tunnel that requires sessions reaches devices only through them;
 * any other tunnel keeps its standing access, and the hub logs which of its
 * connections had no session.
 */
export async function buildAccessFirewallCommand(args: {
  now: Date
  snatTo: string
}) {
  const { now } = args
  const [deviceRows, grantRows, sessionRows, tunnels] = await Promise.all([
    db
      .select({
        organizationId: devices.organizationId,
        vpnIpv4: vpnIdentities.vpnIpv4,
        infrastructure: devices.infrastructure,
        revokedAt: vpnIdentities.revokedAt,
        serverPeerEnabled: vpnIdentities.serverPeerEnabled,
        routes: routePolicies.routes,
      })
      .from(devices)
      .innerJoin(vpnIdentities, eq(vpnIdentities.deviceId, devices.id))
      .leftJoin(
        routePolicies,
        eq(routePolicies.id, vpnIdentities.routePolicyId)
      ),
    db
      .select({
        organizationId: infrastructureAccessGrants.organizationId,
        vpnIpv4: vpnIdentities.vpnIpv4,
        requestedByUserId: infrastructureAccessGrants.requestedByUserId,
        status: infrastructureAccessGrants.status,
        expiresAt: infrastructureAccessGrants.expiresAt,
        revokedAt: infrastructureAccessGrants.revokedAt,
      })
      .from(infrastructureAccessGrants)
      .innerJoin(devices, eq(devices.id, infrastructureAccessGrants.deviceId))
      .innerJoin(vpnIdentities, eq(vpnIdentities.deviceId, devices.id))
      .where(
        and(
          eq(devices.infrastructure, true),
          eq(infrastructureAccessGrants.status, "active")
        )
      ),
    db
      .select({
        adminProfileId: accessSessions.adminProfileId,
        organizationId: devices.organizationId,
        vpnIpv4: vpnIdentities.vpnIpv4,
        port: accessSessions.port,
        status: accessSessions.status,
        expiresAt: accessSessions.expiresAt,
        endedAt: accessSessions.endedAt,
        revokedAt: vpnIdentities.revokedAt,
        serverPeerEnabled: vpnIdentities.serverPeerEnabled,
      })
      .from(accessSessions)
      .innerJoin(devices, eq(devices.id, accessSessions.deviceId))
      .innerJoin(vpnIdentities, eq(vpnIdentities.deviceId, devices.id))
      .where(eq(accessSessions.status, "active")),
    loadAdminTunnels(db),
  ])

  const reachable = (row: {
    serverPeerEnabled: boolean
    revokedAt: Date | null
  }) => row.serverPeerEnabled && !row.revokedAt

  const routes = new Set<string>()
  for (const row of deviceRows) {
    if (!reachable(row)) continue
    for (const route of row.routes ?? []) routes.add(route)
  }

  const forwardDevices = deviceRows.map((row) => ({
    organizationId: row.organizationId,
    vpnIpv4: String(row.vpnIpv4),
    infrastructure: row.infrastructure,
    reachable: reachable(row),
  }))
  const forwardGrants = grantRows.map((row) => ({
    ...row,
    vpnIpv4: String(row.vpnIpv4),
  }))
  const tunnelSessions = sessionRows.map((row) => ({
    ...row,
    vpnIpv4: String(row.vpnIpv4),
    reachable: reachable(row),
  }))

  const profiles = tunnels.filter((tunnel) => tunnel.enabled)
  const adminForwards: AdminForwardRule[] = []
  const peerForwards: AdminForwardRule[] = []
  const sessions: FirewallSession[] = []

  for (const profile of profiles) {
    const sourceIp = String(profile.vpnIpv4)

    if (!profile.requireSessions) {
      adminForwards.push({
        sourceIp,
        destinationIps: adminForwardDeviceIps({
          devices: forwardDevices,
          grants: forwardGrants,
          adminUserId: profile.userId,
          organizationId: profile.organizationId,
          now,
        }),
      })
    }
    peerForwards.push({
      sourceIp,
      destinationIps: sameUserPeerDestinationIps(profile, profiles),
    })
    for (const session of liveTunnelSessions({
      sessions: tunnelSessions,
      adminProfileId: profile.id,
      organizationId: profile.organizationId,
      now,
    })) {
      sessions.push({ sourceIp, ...session })
    }
  }

  return buildSyncFirewallCommand({
    allowedRoutes: [...routes],
    adminForwards,
    peerForwards,
    sessions,
    snatTo: args.snatTo,
    restrictContainers: process.env.VPN_RESTRICT_CONTAINERS === "1",
  })
}
