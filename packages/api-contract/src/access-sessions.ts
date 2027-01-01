import { randomUUID } from "node:crypto"

import { TRPCError } from "@trpc/server"
import { and, asc, eq, gt, inArray, isNull, sql } from "drizzle-orm"

import { authorize, hasPlatformWideAccess } from "@nms/auth"
import { resolveAdminPrincipalById } from "@nms/auth/server"
import {
  accessRequests,
  accessSessions,
  adminVpnProfiles,
  devices,
  managementServiceCredentials,
  managementServices,
  sites,
  vpnIdentities,
} from "@nms/db"
import {
  ACCESS_SESSION_MAX_DEVICES,
  ACCESS_SESSION_MAX_MINUTES,
  ADMIN_TUNNEL_FRESH_MS,
  accessSessionLimits,
  chooseAccessSessionTunnel,
  extendedAccessSessionExpiry,
  resolveAccessSessionMinutes,
  SCREEN_NEEDS_SSH_MESSAGE,
  SCREEN_TUNNEL_SSH_PORT,
  isScreenTunnelSession,
  screenIsLocalOnly,
  screenTunnelReady,
  serviceDefaults,
  validateAccessReason,
  type AccessSessionServiceType,
  type AccessSessionSource,
} from "@nms/shared"
import { decryptSecret } from "@nms/remote-access"
import { normalizeVpnIpv4 } from "@nms/vpn"

import { canRevealCredentials, requireActor } from "./access"
import { announceAccessChange } from "./access-changes"
import { writeAuditEvents } from "./audit"
import type { ApiContext } from "./context"
import { permissionForServiceType } from "./helpers"
import { combineConditions, deviceScopeCondition } from "./scope"
import { resolveSessionAccessGate } from "./session-access-gate"
import { sshCertificatesConfigured } from "./ssh-certificates"
import {
  appSessionsNeedApproval,
  requestSessionApproval,
} from "./session-approvals"

/** Which devices a session covers. Site, tag and list are SSH only. */
export type AccessSessionTarget =
  | { kind: "devices"; deviceIds: string[] }
  | { kind: "site"; siteId: string }
  | { kind: "tag"; tag: string }

export type StartAccessSessionInput = {
  serviceType: AccessSessionServiceType
  target: AccessSessionTarget
  adminProfileId?: string
  minutes?: number
  reason: string
  source: AccessSessionSource
  /** The caller can open a screen through SSH. */
  screenTunnel?: boolean
  /** The person said yes to this very request. Never set it from input. */
  approved?: boolean
}

type SkippedDevice = { deviceId: string; deviceName: string; message: string }

function badRequest(message: string): never {
  throw new TRPCError({ code: "BAD_REQUEST", message })
}

function mayStart(
  ctx: ApiContext,
  serviceType: AccessSessionServiceType,
  device: { id: string; organizationId: string; siteId: string | null },
  serviceId = ""
) {
  return authorize(
    requireActor(ctx.actor),
    permissionForServiceType(serviceType),
    {
      kind: "service",
      organizationId: device.organizationId,
      siteId: device.siteId,
      deviceId: device.id,
      serviceId,
      serviceType,
    }
  ).allowed
}

/** The actor's own tunnels that can carry a session. */
export async function ownActiveTunnels(ctx: ApiContext) {
  const actor = requireActor(ctx.actor)
  return ctx.db
    .select({
      id: adminVpnProfiles.id,
      organizationId: adminVpnProfiles.organizationId,
      label: adminVpnProfiles.label,
      vpnIpv4: adminVpnProfiles.vpnIpv4,
      lastHandshakeAt: adminVpnProfiles.lastHandshakeAt,
      requireSessions: adminVpnProfiles.requireSessions,
    })
    .from(adminVpnProfiles)
    .where(
      and(
        eq(adminVpnProfiles.userId, actor.id),
        eq(adminVpnProfiles.serverPeerEnabled, true),
        isNull(adminVpnProfiles.revokedAt)
      )
    )
    .orderBy(asc(adminVpnProfiles.createdAt))
}

async function loadTargetDevices(ctx: ApiContext, target: AccessSessionTarget) {
  const scope = deviceScopeCondition(ctx.actor)
  if (scope.kind === "none") return []
  return ctx.db
    .select({
      id: devices.id,
      name: devices.displayName,
      organizationId: devices.organizationId,
      siteId: devices.siteId,
      infrastructure: devices.infrastructure,
      requireApproval: sites.requireApproval,
      sshCertificatesEnabled: devices.sshCertificatesEnabled,
      sshCertificateStatus: devices.sshCertificateStatus,
      screenTunnelMode: devices.screenTunnelMode,
      screenTunnel: devices.screenTunnel,
      vpnIpv4: vpnIdentities.vpnIpv4,
      peerEnabled: vpnIdentities.serverPeerEnabled,
      peerRevokedAt: vpnIdentities.revokedAt,
    })
    .from(devices)
    .leftJoin(vpnIdentities, eq(vpnIdentities.deviceId, devices.id))
    .leftJoin(sites, eq(sites.id, devices.siteId))
    .where(
      and(
        ...combineConditions([
          scope.kind === "where" ? scope.condition : undefined,
          target.kind === "devices"
            ? inArray(devices.id, target.deviceIds)
            : isNull(devices.archivedAt),
          target.kind === "site"
            ? eq(devices.siteId, target.siteId)
            : undefined,
          target.kind === "tag"
            ? sql`${target.tag} = any(${devices.tags})`
            : undefined,
        ])
      )
    )
    .orderBy(asc(devices.displayName))
    .limit(ACCESS_SESSION_MAX_DEVICES + 1)
}

type TargetDevice = Awaited<ReturnType<typeof loadTargetDevices>>[number]
type Tunnel = Awaited<ReturnType<typeof ownActiveTunnels>>[number]

/** Opening a screen through SSH needs a certificate, so a signer too. */
function screenUsesSsh(device: TargetDevice) {
  return sshCertificatesConfigured() && screenTunnelReady(device)
}

type PlannedSession = {
  device: TargetDevice
  tunnel: Tunnel
  port: number
}

/** Inserts one session per device and tunnel, with an audit event for each. */
async function insertSessions(
  ctx: ApiContext,
  input: {
    planned: PlannedSession[]
    serviceType: AccessSessionServiceType
    reason: string | null
    source: AccessSessionSource
    expiresAt: Date
    maxExpiresAt: Date
    accessRequestId?: string | null
    now: Date
  }
) {
  const actor = requireActor(ctx.actor)
  const groupId = randomUUID()
  const rows = await ctx.db.transaction(async (tx) => {
    if (input.accessRequestId) {
      const used = await tx
        .update(accessRequests)
        .set({ status: "consumed", updatedAt: input.now })
        .where(
          and(
            eq(accessRequests.id, input.accessRequestId),
            eq(accessRequests.status, "approved")
          )
        )
        .returning({ id: accessRequests.id })
      if (used.length === 0) {
        badRequest("This approval has already been used.")
      }
    }

    const inserted = await tx
      .insert(accessSessions)
      .values(
        input.planned.map(({ device, tunnel, port }) => ({
          groupId,
          organizationId: device.organizationId,
          adminProfileId: tunnel.id,
          userId: actor.id,
          deviceId: device.id,
          serviceType: input.serviceType,
          port,
          reason: input.reason,
          source: input.source,
          expiresAt: input.expiresAt,
          maxExpiresAt: input.maxExpiresAt,
          createdAt: input.now,
          updatedAt: input.now,
        }))
      )
      .returning({ id: accessSessions.id })

    await writeAuditEvents(
      { db: tx, actor: ctx.actor, request: ctx.request },
      input.planned.map(({ device, tunnel, port }, index) => ({
        eventType: "access_session_started" as const,
        organizationId: device.organizationId,
        siteId: device.siteId,
        deviceId: device.id,
        eventData: {
          accessSessionId: inserted[index]?.id ?? null,
          groupId,
          deviceCount: input.planned.length,
          adminProfileId: tunnel.id,
          serviceType: input.serviceType,
          port,
          reason: input.reason,
          source: input.source,
          expiresAt: input.expiresAt.toISOString(),
          accessRequestId: input.accessRequestId ?? null,
        },
      }))
    )
    return inserted
  })
  await announceAccessChange()
  return { groupId, ids: rows.map((row) => row.id) }
}

/**
 * Opens a timed session from one of the actor's tunnels. A single device that
 * cannot be opened is an error; in a group it is skipped and reported.
 */
export async function startAccessSession(
  ctx: ApiContext,
  input: StartAccessSessionInput,
  now = new Date()
) {
  const actor = requireActor(ctx.actor)

  const reason = validateAccessReason(true, input.reason)
  if (!reason.ok) badRequest(reason.message)

  const single =
    input.target.kind === "devices" &&
    new Set(input.target.deviceIds).size === 1
  if (!single && input.serviceType !== "ssh") {
    badRequest("Only SSH sessions can cover several devices.")
  }

  const candidates = await loadTargetDevices(ctx, input.target)
  if (candidates.length === 0) {
    throw new TRPCError({ code: "NOT_FOUND", message: "No devices found." })
  }
  if (candidates.length > ACCESS_SESSION_MAX_DEVICES) {
    badRequest(
      `One session can cover up to ${ACCESS_SESSION_MAX_DEVICES} devices.`
    )
  }

  const tunnels = await ownActiveTunnels(ctx)
  const organizationIds = new Set(
    candidates.map((device) => device.organizationId)
  )
  let tunnel: Tunnel
  if (input.adminProfileId) {
    const named = tunnels.find((entry) => entry.id === input.adminProfileId)
    if (!named) badRequest("Choose one of your own active tunnels.")
    tunnel = named
  } else {
    const choice = chooseAccessSessionTunnel(
      tunnels.filter((entry) => organizationIds.has(entry.organizationId)),
      now
    )
    if (!choice.ok) badRequest(choice.message)
    tunnel = choice.tunnel
  }

  const serviceRows = await ctx.db
    .select({
      id: managementServices.id,
      deviceId: managementServices.deviceId,
      port: managementServices.port,
      enabled: managementServices.enabled,
    })
    .from(managementServices)
    .where(
      and(
        inArray(
          managementServices.deviceId,
          candidates.map((device) => device.id)
        ),
        eq(managementServices.serviceType, input.serviceType)
      )
    )
  const services = new Map<string, (typeof serviceRows)[number]>()
  for (const row of serviceRows) {
    const existing = services.get(row.deviceId)
    if (!existing || (!existing.enabled && row.enabled)) {
      services.set(row.deviceId, row)
    }
  }

  const throughSsh = (device: TargetDevice) =>
    input.serviceType === "vnc" &&
    (input.screenTunnel === true || input.source === "claude") &&
    screenUsesSsh(device)

  const refusal = (device: TargetDevice): string | null => {
    const service = services.get(device.id)
    if (!mayStart(ctx, input.serviceType, device, service?.id)) {
      return "You don't have access to start this session type."
    }
    if (device.infrastructure && !hasPlatformWideAccess(actor)) {
      return "Only a platform administrator can connect to this device."
    }
    if (device.organizationId !== tunnel.organizationId) {
      return "This tunnel belongs to another organization."
    }
    if (!device.vpnIpv4 || !device.peerEnabled || device.peerRevokedAt) {
      return "This device has no active tunnel."
    }
    if (service && !service.enabled) {
      return "This service is turned off for the device."
    }
    if (
      input.serviceType === "vnc" &&
      screenIsLocalOnly(device) &&
      !throughSsh(device)
    ) {
      return SCREEN_NEEDS_SSH_MESSAGE
    }
    if (!single && device.requireApproval && !device.infrastructure) {
      return "This site approves each session. Start one for this device alone."
    }
    return null
  }

  const included: TargetDevice[] = []
  const skipped: SkippedDevice[] = []
  for (const device of candidates) {
    const message = refusal(device)
    if (!message) included.push(device)
    else {
      skipped.push({ deviceId: device.id, deviceName: device.name, message })
    }
  }
  if (included.length === 0) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: single
        ? skipped[0]!.message
        : `None of these devices can be opened. ${skipped[0]!.message}`,
    })
  }

  const limits = accessSessionLimits({
    deviceCount: included.length,
    infrastructure: included.some((device) => device.infrastructure),
  })
  const duration = resolveAccessSessionMinutes(input.minutes, limits)
  if (!duration.ok) badRequest(duration.message)

  let accessRequestId: string | null = null
  const [first] = included
  if (single && first && first.requireApproval && !first.infrastructure) {
    const service = services.get(first.id)
    if (!service) {
      badRequest("Add this service to the device before requesting access.")
    }
    const gate = await resolveSessionAccessGate(ctx, {
      deviceId: first.id,
      organizationId: first.organizationId,
      siteId: first.siteId,
      serviceId: service.id,
      serviceType: input.serviceType,
      connectionMethod: "native",
      reason: reason.reason ?? undefined,
      deviceName: first.name,
    })
    if (gate.kind === "pending") {
      return {
        status: "pending_approval" as const,
        requestId: gate.request.id,
      }
    }
    accessRequestId = gate.accessRequestId
  }

  if (
    input.source === "claude" &&
    !input.approved &&
    (await appSessionsNeedApproval(ctx))
  ) {
    const waiting = await requestSessionApproval(
      ctx,
      {
        kind: "start",
        serviceType: input.serviceType,
        deviceIds: included.map((device) => device.id),
        adminProfileId: tunnel.id,
        minutes: duration.minutes,
        reason: reason.reason,
        groupId: null,
        organizationId: tunnel.organizationId,
      },
      now
    )
    return { status: "needs_approval" as const, ...waiting }
  }

  const planned = included.map((device) => ({
    device,
    tunnel,
    port: throughSsh(device)
      ? SCREEN_TUNNEL_SSH_PORT
      : (services.get(device.id)?.port ??
        serviceDefaults[input.serviceType].port),
  }))
  const expiresAt = new Date(now.getTime() + duration.minutes * 60_000)
  const { groupId } = await insertSessions(ctx, {
    planned,
    serviceType: input.serviceType,
    reason: reason.reason,
    source: input.source,
    expiresAt,
    maxExpiresAt: new Date(now.getTime() + limits.maxMinutes * 60_000),
    accessRequestId,
    now,
  })

  return {
    status: "active" as const,
    groupId,
    serviceType: input.serviceType,
    expiresAt,
    tunnel: { id: tunnel.id, label: tunnel.label },
    devices: planned.map(({ device, port }) => ({
      deviceId: device.id,
      deviceName: device.name,
      address: normalizeVpnIpv4(String(device.vpnIpv4)),
      port,
      screenTunnel: isScreenTunnelSession({
        serviceType: input.serviceType,
        port,
      }),
    })),
    skipped,
  }
}

/**
 * Opens access for an app launched from the Console. The browser cannot tell
 * which tunnel its computer uses, so with several connected each one is
 * covered. Returns null when no tunnel is connected; the caller decides
 * nothing from that, because the app could not reach the device anyway.
 */
export async function startLaunchAccessSession(
  ctx: ApiContext,
  input: {
    deviceId: string
    serviceType: AccessSessionServiceType
    port: number
    reason: string | null
    /** Never outlast this, such as the end of infrastructure access. */
    notAfter?: Date | null
  },
  now = new Date()
) {
  const [device] = await loadTargetDevices(ctx, {
    kind: "devices",
    deviceIds: [input.deviceId],
  })
  if (!device) return null

  const tunnels = (await ownActiveTunnels(ctx)).filter(
    (tunnel) => tunnel.organizationId === device.organizationId
  )
  const choice = chooseAccessSessionTunnel(tunnels, now)
  const chosen = choice.ok
    ? [choice.tunnel]
    : tunnels.filter(
        (tunnel) =>
          tunnel.lastHandshakeAt &&
          now.getTime() - tunnel.lastHandshakeAt.getTime() <
            ADMIN_TUNNEL_FRESH_MS
      )
  if (chosen.length === 0) return null

  const limits = accessSessionLimits({
    deviceCount: 1,
    infrastructure: device.infrastructure,
  })
  const capped = (minutes: number) =>
    new Date(
      Math.min(
        now.getTime() + minutes * 60_000,
        input.notAfter?.getTime() ?? Number.POSITIVE_INFINITY
      )
    )
  const { groupId } = await insertSessions(ctx, {
    planned: chosen.map((tunnel) => ({ device, tunnel, port: input.port })),
    serviceType: input.serviceType,
    reason: input.reason,
    source: "console",
    expiresAt: capped(limits.defaultMinutes),
    maxExpiresAt: capped(limits.maxMinutes),
    now,
  })
  return groupId
}

async function loadLiveGroup(ctx: ApiContext, groupId: string, now: Date) {
  return ctx.db
    .select({
      session: accessSessions,
      siteId: devices.siteId,
      organizationId: devices.organizationId,
      infrastructure: devices.infrastructure,
    })
    .from(accessSessions)
    .innerJoin(devices, eq(devices.id, accessSessions.deviceId))
    .where(
      and(
        eq(accessSessions.groupId, groupId),
        eq(accessSessions.status, "active"),
        gt(accessSessions.expiresAt, now)
      )
    )
}

type LiveSessionRow = Awaited<ReturnType<typeof loadLiveGroup>>[number]

function rowDevice(row: LiveSessionRow) {
  return {
    id: row.session.deviceId,
    organizationId: row.organizationId,
    siteId: row.siteId,
  }
}

/** Moves the end of a live session to `minutes` from now, within its limit. */
export async function extendAccessSession(
  ctx: ApiContext,
  input: {
    groupId: string
    minutes: number
    source: AccessSessionSource
    /** The person said yes to this very request. Never set it from input. */
    approved?: boolean
  },
  now = new Date()
) {
  const actor = requireActor(ctx.actor)
  const rows = await loadLiveGroup(ctx, input.groupId, now)
  const [first] = rows
  if (!first || first.session.userId !== actor.id) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "This session has ended. Start a new one.",
    })
  }
  if (
    !Number.isInteger(input.minutes) ||
    input.minutes < 1 ||
    input.minutes > ACCESS_SESSION_MAX_MINUTES
  ) {
    badRequest("Choose a valid duration.")
  }
  if (
    rows.some(
      (row) =>
        !mayStart(ctx, row.session.serviceType, rowDevice(row)) ||
        (row.infrastructure && !hasPlatformWideAccess(actor))
    )
  ) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "You no longer have access to every device in this session.",
    })
  }

  const expiresAt = extendedAccessSessionExpiry({
    now,
    minutes: input.minutes,
    expiresAt: first.session.expiresAt,
    maxExpiresAt: first.session.maxExpiresAt,
  })
  if (!expiresAt) {
    badRequest(
      first.session.expiresAt >= first.session.maxExpiresAt
        ? "This session is already as long as it can be. Start a new one when it ends."
        : "The session already runs longer than that."
    )
  }

  if (
    input.source === "claude" &&
    !input.approved &&
    (await appSessionsNeedApproval(ctx))
  ) {
    const waiting = await requestSessionApproval(
      ctx,
      {
        kind: "extend",
        serviceType: first.session.serviceType,
        deviceIds: [...new Set(rows.map((row) => row.session.deviceId))],
        adminProfileId: first.session.adminProfileId,
        minutes: input.minutes,
        reason: first.session.reason,
        groupId: input.groupId,
        organizationId: first.organizationId,
        notAfter: first.session.expiresAt,
      },
      now
    )
    return { status: "needs_approval" as const, ...waiting }
  }

  await ctx.db.transaction(async (tx) => {
    const updated = await tx
      .update(accessSessions)
      .set({ expiresAt, updatedAt: now })
      .where(
        and(
          eq(accessSessions.groupId, input.groupId),
          eq(accessSessions.status, "active"),
          gt(accessSessions.expiresAt, now)
        )
      )
      .returning({ id: accessSessions.id })
    const extended = new Set(updated.map((row) => row.id))
    await writeAuditEvents(
      { db: tx, actor: ctx.actor, request: ctx.request },
      rows
        .filter((row) => extended.has(row.session.id))
        .map((row) => ({
          eventType: "access_session_extended" as const,
          organizationId: row.organizationId,
          siteId: row.siteId,
          deviceId: row.session.deviceId,
          eventData: {
            accessSessionId: row.session.id,
            groupId: input.groupId,
            previousExpiresAt: row.session.expiresAt.toISOString(),
            expiresAt: expiresAt.toISOString(),
          },
        }))
    )
  })
  await announceAccessChange()
  return { status: "active" as const, groupId: input.groupId, expiresAt }
}

/**
 * The saved VNC password of a device in one of the actor's own live VNC
 * sessions, or null when none is saved. Each release is audited.
 */
export async function revealSessionScreenPassword(
  ctx: ApiContext,
  input: { groupId: string; deviceId: string },
  now = new Date()
) {
  const actor = requireActor(ctx.actor)
  const row = (await loadLiveGroup(ctx, input.groupId, now)).find(
    ({ session }) =>
      session.deviceId === input.deviceId &&
      session.userId === actor.id &&
      session.serviceType === "vnc"
  )
  if (!row) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "This VNC session has ended. Start a new one.",
    })
  }
  // Access may have been taken away since the session started.
  if (
    !mayStart(ctx, "vnc", rowDevice(row)) ||
    (row.infrastructure && !hasPlatformWideAccess(actor))
  ) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "You no longer have access to this device.",
    })
  }

  // Opening the screen doesn't include reading its password. Without that
  // permission the app asks the person to type it.
  if (!canRevealCredentials(actor, rowDevice(row))) return { password: null }

  const [saved] = await ctx.db
    .select({
      serviceId: managementServices.id,
      ciphertext: managementServiceCredentials.passwordCiphertext,
      iv: managementServiceCredentials.passwordIv,
      authTag: managementServiceCredentials.passwordAuthTag,
    })
    .from(managementServices)
    .innerJoin(
      managementServiceCredentials,
      eq(
        managementServiceCredentials.managementServiceId,
        managementServices.id
      )
    )
    .where(
      and(
        eq(managementServices.deviceId, input.deviceId),
        eq(managementServices.serviceType, "vnc"),
        isScreenTunnelSession(row.session)
          ? undefined
          : eq(managementServices.port, row.session.port),
        eq(managementServices.enabled, true)
      )
    )
    .orderBy(asc(managementServices.createdAt))
    .limit(1)
  if (!saved) return { password: null }

  const key = process.env.REMOTE_CREDENTIALS_KEY
  if (!key) {
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "Missing remote credential secret",
    })
  }
  const password = decryptSecret(saved, key)
  await writeAuditEvents(ctx, [
    {
      eventType: "credential_revealed",
      organizationId: row.organizationId,
      siteId: row.siteId,
      deviceId: input.deviceId,
      eventData: {
        accessSessionId: row.session.id,
        groupId: input.groupId,
        serviceId: saved.serviceId,
        serviceType: "vnc",
        secretKind: "vnc_password",
        via: "access_session",
      },
    },
  ])
  return { password }
}

async function endRows(
  ctx: ApiContext,
  rows: LiveSessionRow[],
  endReason: string,
  now: Date
) {
  if (rows.length === 0) return 0
  const actor = requireActor(ctx.actor)
  const ended = await ctx.db.transaction(async (tx) => {
    const updated = await tx
      .update(accessSessions)
      .set({
        status: "ended",
        endedAt: now,
        endedByUserId: actor.id,
        updatedAt: now,
      })
      .where(
        and(
          inArray(
            accessSessions.id,
            rows.map((row) => row.session.id)
          ),
          eq(accessSessions.status, "active")
        )
      )
      .returning({ id: accessSessions.id })
    const ids = new Set(updated.map((row) => row.id))
    await writeAuditEvents(
      { db: tx, actor: ctx.actor, request: ctx.request },
      rows
        .filter((row) => ids.has(row.session.id))
        .map((row) => ({
          eventType: "access_session_ended" as const,
          organizationId: row.organizationId,
          siteId: row.siteId,
          deviceId: row.session.deviceId,
          eventData: {
            accessSessionId: row.session.id,
            groupId: row.session.groupId,
            serviceType: row.session.serviceType,
            port: row.session.port,
            startedBy: row.session.userId,
            reason: endReason,
          },
        }))
    )
    return updated.length
  })
  await announceAccessChange()
  return ended
}

/**
 * Ends a session now, closing anything still connected through it. People end
 * their own; anyone who could start the same session can end it for others.
 */
export async function endAccessSession(
  ctx: ApiContext,
  input: { groupId: string },
  now = new Date()
) {
  const actor = requireActor(ctx.actor)
  const rows = await loadLiveGroup(ctx, input.groupId, now)
  const allowed = rows.filter(
    (row) =>
      row.session.userId === actor.id ||
      mayStart(ctx, row.session.serviceType, rowDevice(row))
  )
  if (rows.length > 0 && allowed.length === 0) {
    throw new TRPCError({ code: "NOT_FOUND" })
  }
  return { ended: await endRows(ctx, allowed, "ended", now) }
}

/** Ends live sessions on a device, from a tunnel, or of a person. */
export async function endAccessSessionsFor(
  ctx: ApiContext,
  target:
    | { deviceId: string; userId?: string }
    | { adminProfileId: string }
    | { userId: string },
  reason: string,
  now = new Date(),
  keep?: (row: LiveSessionRow) => boolean
) {
  const rows = await ctx.db
    .select({
      session: accessSessions,
      siteId: devices.siteId,
      organizationId: devices.organizationId,
      infrastructure: devices.infrastructure,
    })
    .from(accessSessions)
    .innerJoin(devices, eq(devices.id, accessSessions.deviceId))
    .where(
      and(
        "deviceId" in target
          ? eq(accessSessions.deviceId, target.deviceId)
          : undefined,
        "adminProfileId" in target
          ? eq(accessSessions.adminProfileId, target.adminProfileId)
          : undefined,
        "userId" in target && target.userId
          ? eq(accessSessions.userId, target.userId)
          : undefined,
        eq(accessSessions.status, "active")
      )
    )
  return endRows(
    ctx,
    keep ? rows.filter((row) => !keep(row)) : rows,
    reason,
    now
  )
}

/**
 * Ends the sessions a person could no longer start, after their roles change
 * or their account is suspended, and has the hub recheck their tunnels.
 */
export async function endLostAccess(
  ctx: ApiContext,
  userId: string,
  reason: string
) {
  const person = await resolveAdminPrincipalById(userId)
  await endAccessSessionsFor(
    ctx,
    { userId },
    reason,
    new Date(),
    (row) =>
      person !== null &&
      authorize(person, "vpn:admin_profile", {
        kind: "organization",
        organizationId: row.organizationId,
      }).allowed &&
      authorize(person, permissionForServiceType(row.session.serviceType), {
        kind: "device",
        organizationId: row.organizationId,
        siteId: row.siteId,
      }).allowed
  )
  await announceAccessChange()
}
