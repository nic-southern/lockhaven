import { and, count, desc, eq, gt, max, sql } from "drizzle-orm"
import { z } from "zod"

import { authorize } from "@nms/auth"
import {
  accessSessions,
  adminVpnProfiles,
  connectionEvents,
  devices,
  user,
  vpnIdentities,
} from "@nms/db"
import {
  ACCESS_SESSION_MAX_DEVICES,
  accessSessionServiceTypeSchema,
  isScreenTunnelSession,
} from "@nms/shared"
import { normalizeVpnIpv4 } from "@nms/vpn"

import { requireActor } from "../access"
import {
  endAccessSession,
  extendAccessSession,
  ownActiveTunnels,
  revealSessionScreenPassword,
  startAccessSession,
} from "../access-sessions"
import { permissionForServiceType } from "../helpers"
import { combineConditions, deviceScopeCondition } from "../scope"
import {
  issueSessionSshCertificates,
  sshCertificatesConfigured,
} from "../ssh-certificates"
import { createTRPCRouter, permissionProcedure } from "../trpc"

const targetSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("devices"),
    deviceIds: z
      .array(z.string().uuid())
      .min(1)
      .max(ACCESS_SESSION_MAX_DEVICES),
  }),
  z.object({ kind: z.literal("site"), siteId: z.string().uuid() }),
  z.object({ kind: z.literal("tag"), tag: z.string().trim().min(1).max(60) }),
])

const groupInput = z.object({ groupId: z.string().uuid() })

export const accessSessionsRouter = createTRPCRouter({
  tunnels: permissionProcedure("device:view").query(async ({ ctx }) => {
    const tunnels = await ownActiveTunnels(ctx)
    return tunnels.map((tunnel) => ({
      ...tunnel,
      vpnIpv4: normalizeVpnIpv4(String(tunnel.vpnIpv4)),
    }))
  }),
  /** Live sessions on devices the actor can see, newest first. */
  active: permissionProcedure("device:view")
    .input(z.object({ deviceId: z.string().uuid().optional() }).optional())
    .query(async ({ ctx, input }) => {
      const actor = requireActor(ctx.actor)
      const scope = deviceScopeCondition(ctx.actor)
      if (scope.kind === "none") return []
      const rows = await ctx.db
        .select({
          session: accessSessions,
          deviceName: devices.displayName,
          siteId: devices.siteId,
          organizationId: devices.organizationId,
          vpnIpv4: vpnIdentities.vpnIpv4,
          sshCertificatesEnabled: devices.sshCertificatesEnabled,
          tunnelLabel: adminVpnProfiles.label,
          userName: user.name,
          userEmail: user.email,
        })
        .from(accessSessions)
        .innerJoin(devices, eq(devices.id, accessSessions.deviceId))
        .innerJoin(vpnIdentities, eq(vpnIdentities.deviceId, devices.id))
        .innerJoin(
          adminVpnProfiles,
          eq(adminVpnProfiles.id, accessSessions.adminProfileId)
        )
        .innerJoin(user, eq(user.id, accessSessions.userId))
        .where(
          and(
            ...combineConditions([
              scope.kind === "where" ? scope.condition : undefined,
              eq(accessSessions.status, "active"),
              gt(accessSessions.expiresAt, new Date()),
              input?.deviceId
                ? eq(accessSessions.deviceId, input.deviceId)
                : undefined,
            ])
          )
        )
        .orderBy(desc(accessSessions.createdAt), devices.displayName)

      const certificatesConfigured = sshCertificatesConfigured()
      const groups = new Map<
        string,
        {
          groupId: string
          serviceType: (typeof rows)[number]["session"]["serviceType"]
          reason: string | null
          source: (typeof rows)[number]["session"]["source"]
          startedAt: Date
          expiresAt: Date
          startedBy: string
          tunnels: string[]
          isOwn: boolean
          canEnd: boolean
          canExtend: boolean
          canGetCertificate: boolean
          devices: Array<{
            deviceId: string
            deviceName: string
            address: string
            port: number
            /** The port is for SSH, which leads on to the screen. */
            screenTunnel: boolean
          }>
        }
      >()
      for (const row of rows) {
        const { session } = row
        const isOwn = session.userId === actor.id
        const mayEnd =
          isOwn ||
          authorize(actor, permissionForServiceType(session.serviceType), {
            kind: "service",
            organizationId: row.organizationId,
            siteId: row.siteId,
            deviceId: session.deviceId,
            serviceId: "",
            serviceType: session.serviceType,
          }).allowed
        let group = groups.get(session.groupId)
        if (!group) {
          group = {
            groupId: session.groupId,
            serviceType: session.serviceType,
            reason: session.reason,
            source: session.source,
            startedAt: session.createdAt,
            expiresAt: session.expiresAt,
            startedBy: row.userName || row.userEmail,
            tunnels: [],
            isOwn,
            canEnd: mayEnd,
            canExtend: isOwn && session.expiresAt < session.maxExpiresAt,
            canGetCertificate: false,
            devices: [],
          }
          groups.set(session.groupId, group)
        }
        if (
          isOwn &&
          (session.serviceType === "ssh" || isScreenTunnelSession(session)) &&
          row.sshCertificatesEnabled &&
          certificatesConfigured
        ) {
          group.canGetCertificate = true
        }
        const tunnel = row.tunnelLabel || "Unnamed tunnel"
        if (!group.tunnels.includes(tunnel)) group.tunnels.push(tunnel)
        if (!group.devices.some((d) => d.deviceId === session.deviceId)) {
          group.devices.push({
            deviceId: session.deviceId,
            deviceName: row.deviceName,
            address: normalizeVpnIpv4(String(row.vpnIpv4)),
            port: session.port,
            screenTunnel: isScreenTunnelSession(session),
          })
        }
      }
      return [...groups.values()]
    }),
  start: permissionProcedure("device:view")
    .input(
      z.object({
        serviceType: accessSessionServiceTypeSchema,
        target: targetSchema,
        adminProfileId: z.string().uuid().optional(),
        minutes: z.number().int().positive().optional(),
        reason: z.string().max(500),
        screenTunnel: z.boolean().optional(),
      })
    )
    .mutation(({ ctx, input }) =>
      startAccessSession(ctx, { ...input, source: "console" })
    ),
  extend: permissionProcedure("device:view")
    .input(groupInput.extend({ minutes: z.number().int().positive() }))
    .mutation(({ ctx, input }) =>
      extendAccessSession(ctx, { ...input, source: "console" })
    ),
  end: permissionProcedure("device:view")
    .input(groupInput)
    .mutation(({ ctx, input }) => endAccessSession(ctx, input)),
  /** Whether this Hub can sign login certificates at all. */
  certificateStatus: permissionProcedure("device:view").query(() => ({
    available: sshCertificatesConfigured(),
  })),
  /** Login certificates for the actor's own SSH session and public key. */
  sshCertificate: permissionProcedure("device:view")
    .input(groupInput.extend({ publicKey: z.string().max(1000) }))
    .mutation(({ ctx, input }) => issueSessionSshCertificates(ctx, input)),
  /** The saved VNC password for a device in the actor's own VNC session. */
  screenPassword: permissionProcedure("device:start_vnc")
    .input(groupInput.extend({ deviceId: z.string().uuid() }))
    .mutation(({ ctx, input }) => revealSessionScreenPassword(ctx, input)),
  /**
   * Recent admin connections that no session covered, which stop working once
   * the tunnel requires sessions.
   */
  unprovisioned: permissionProcedure("device:view")
    .input(
      z.object({ days: z.number().int().min(1).max(30).default(7) }).optional()
    )
    .query(async ({ ctx, input }) => {
      const scope = deviceScopeCondition(ctx.actor)
      if (scope.kind === "none") return { total: 0, items: [] }
      const since = new Date(
        Date.now() - (input?.days ?? 7) * 24 * 60 * 60 * 1000
      )
      const where = and(
        ...combineConditions([
          scope.kind === "where" ? scope.condition : undefined,
          eq(connectionEvents.provisioned, false),
          gt(connectionEvents.occurredAt, since),
        ])
      )
      const sameAddress = sql`host(${vpnIdentities.vpnIpv4}) = host(${connectionEvents.dstIp})`
      const lastAt = max(connectionEvents.occurredAt)
      const [[totals], items] = await Promise.all([
        ctx.db
          .select({ total: count() })
          .from(connectionEvents)
          .innerJoin(vpnIdentities, sameAddress)
          .innerJoin(devices, eq(devices.id, vpnIdentities.deviceId))
          .where(where),
        ctx.db
          .select({
            deviceId: devices.id,
            deviceName: devices.displayName,
            adminProfileId: connectionEvents.adminProfileId,
            tunnelLabel: adminVpnProfiles.label,
            startedBy: sql<
              string | null
            >`coalesce(nullif(${user.name}, ''), ${user.email})`,
            protocol: connectionEvents.protocol,
            port: connectionEvents.dstPort,
            connections: count(),
            lastAt,
          })
          .from(connectionEvents)
          .innerJoin(vpnIdentities, sameAddress)
          .innerJoin(devices, eq(devices.id, vpnIdentities.deviceId))
          .leftJoin(
            adminVpnProfiles,
            eq(adminVpnProfiles.id, connectionEvents.adminProfileId)
          )
          .leftJoin(user, eq(user.id, adminVpnProfiles.userId))
          .where(where)
          .groupBy(
            devices.id,
            devices.displayName,
            connectionEvents.adminProfileId,
            adminVpnProfiles.label,
            user.name,
            user.email,
            connectionEvents.protocol,
            connectionEvents.dstPort
          )
          .orderBy(desc(lastAt))
          .limit(50),
      ])
      return { total: Number(totals?.total ?? 0), items }
    }),
})
