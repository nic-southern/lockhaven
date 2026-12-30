import { createHash, randomBytes } from "node:crypto"

import { TRPCError } from "@trpc/server"
import { and, asc, eq, gt, inArray, ne, or } from "drizzle-orm"

import { hasPermission, type ActorPrincipal } from "@nms/auth"
import { resolveAdminPrincipalById } from "@nms/auth/server"
import {
  accessRequests,
  approvalListeners,
  devices,
  managementServices,
  sessionApprovals,
  sites,
  user,
} from "@nms/db"
import {
  APPROVAL_LISTENER_IDLE_MS,
  SESSION_APPROVAL_MAX_PENDING,
  SESSION_APPROVAL_TTL_MS,
  describeWaitingRequest,
  effectiveSessionApprovalStatus,
  oneLine,
  sameSessionApprovalAsk,
  type SessionApprovalAsk,
  type WaitingRequest,
} from "@nms/shared"

import {
  actorOrganizationIds,
  actorSiteIds,
  canApproveAccess,
  isPlatformOwner,
  requireActor,
} from "./access"
import { announceApprovalChange } from "./access-changes"
import { writeAuditEvent } from "./audit"
import type { ApiContext } from "./context"

/** Whether sessions that connected apps ask for wait for this person. */
export async function appSessionsNeedApproval(ctx: ApiContext) {
  const [row] = await ctx.db
    .select({ on: user.approveAppSessions })
    .from(user)
    .where(eq(user.id, requireActor(ctx.actor).id))
  return row?.on ?? false
}

export async function setAppSessionsNeedApproval(ctx: ApiContext, on: boolean) {
  const actor = requireActor(ctx.actor)
  const changed = await ctx.db
    .update(user)
    .set({ approveAppSessions: on, updatedAt: new Date() })
    .where(and(eq(user.id, actor.id), eq(user.approveAppSessions, !on)))
    .returning({ id: user.id })
  if (changed.length > 0) {
    await writeAuditEvent(ctx, {
      eventType: "app_session_approval_changed",
      eventData: { required: on },
    })
  }
  return { required: on }
}

/**
 * Puts a connected app's request in front of the person. Asking for the same
 * thing again while it waits returns the request that is already there.
 */
export async function requestSessionApproval(
  ctx: ApiContext,
  input: SessionApprovalAsk & {
    organizationId: string
    /** Never wait past this, such as the end of the session to extend. */
    notAfter?: Date
  },
  now = new Date()
) {
  const actor = requireActor(ctx.actor)
  const { organizationId, notAfter, ...ask } = input
  const waiting = await ctx.db
    .select()
    .from(sessionApprovals)
    .where(
      and(
        eq(sessionApprovals.userId, actor.id),
        eq(sessionApprovals.status, "pending"),
        gt(sessionApprovals.expiresAt, now)
      )
    )
  const same = waiting.find((row) => sameSessionApprovalAsk(row, ask))
  if (same) return { requestId: same.id, expiresAt: same.expiresAt }
  if (waiting.length >= SESSION_APPROVAL_MAX_PENDING) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "Several requests are already waiting for approval. Wait for an answer to those first.",
    })
  }

  const named = await ctx.db
    .select({ id: devices.id, name: devices.displayName })
    .from(devices)
    .where(inArray(devices.id, ask.deviceIds))
    .orderBy(asc(devices.displayName))
  const expiresAt = new Date(
    Math.min(
      now.getTime() + SESSION_APPROVAL_TTL_MS,
      notAfter?.getTime() ?? Number.POSITIVE_INFINITY
    )
  )
  const requestId = await ctx.db.transaction(async (tx) => {
    const [created] = await tx
      .insert(sessionApprovals)
      .values({
        ...ask,
        userId: actor.id,
        deviceNames: named.map((device) => device.name),
        expiresAt,
        createdAt: now,
      })
      .returning({ id: sessionApprovals.id })
    await writeAuditEvent(
      { db: tx, actor: ctx.actor, request: ctx.request },
      {
        eventType: "app_session_requested",
        organizationId,
        deviceId: ask.deviceIds.length === 1 ? ask.deviceIds[0] : null,
        eventData: {
          requestId: created!.id,
          kind: ask.kind,
          serviceType: ask.serviceType,
          deviceIds: ask.deviceIds,
          minutes: ask.minutes,
          reason: ask.reason,
          groupId: ask.groupId,
        },
      }
    )
    return created!.id
  })
  await announceApprovalChange(actor.id)
  return { requestId, expiresAt }
}

/** One of the person's own requests, with where it stands now. */
export async function ownSessionApproval(
  ctx: ApiContext,
  id: string,
  now = new Date()
) {
  const [row] = await ctx.db
    .select()
    .from(sessionApprovals)
    .where(
      and(
        eq(sessionApprovals.id, id),
        eq(sessionApprovals.userId, requireActor(ctx.actor).id)
      )
    )
  if (!row) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Request not found." })
  }
  return { ...row, status: effectiveSessionApprovalStatus(row, now) }
}

/** Waits a while for an answer, then returns the request either way. */
export async function waitForSessionApproval(
  ctx: ApiContext,
  id: string,
  waitMs: number
) {
  const until = Date.now() + waitMs
  for (;;) {
    const row = await ownSessionApproval(ctx, id)
    const open = row.status === "pending" || row.status === "approved"
    if (!open || Date.now() >= until) return row
    await new Promise((resolve) => setTimeout(resolve, 1500))
  }
}

/** Requests at sites that approve each session, which the person can answer. */
async function siteRequests(ctx: ApiContext, now: Date) {
  const actor = requireActor(ctx.actor)
  if (
    !hasPermission(actor.permissions, "organization:admin") &&
    !hasPermission(actor.permissions, "site:admin")
  ) {
    return []
  }
  const organizationIds = actorOrganizationIds(actor)
  const siteIds = actorSiteIds(actor) ?? []
  const rows = await ctx.db
    .select({
      request: accessRequests,
      deviceName: devices.displayName,
      siteName: sites.name,
      serviceType: managementServices.serviceType,
      requesterName: user.name,
      requesterEmail: user.email,
    })
    .from(accessRequests)
    .innerJoin(devices, eq(devices.id, accessRequests.deviceId))
    .innerJoin(sites, eq(sites.id, accessRequests.siteId))
    .innerJoin(user, eq(user.id, accessRequests.requestedByUserId))
    .leftJoin(
      managementServices,
      eq(managementServices.id, accessRequests.managementServiceId)
    )
    .where(
      and(
        eq(accessRequests.status, "pending"),
        gt(accessRequests.expiresAt, now),
        // Only the platform owner answers their own.
        isPlatformOwner(actor)
          ? undefined
          : ne(accessRequests.requestedByUserId, actor.id),
        organizationIds === null
          ? undefined
          : or(
              inArray(accessRequests.organizationId, organizationIds),
              inArray(accessRequests.siteId, siteIds)
            )
      )
    )
    .orderBy(asc(accessRequests.createdAt))
    .limit(50)
  return rows.filter(({ request }) =>
    canApproveAccess(actor, request.organizationId, request.siteId)
  )
}

/** Everything that waits for this person's answer, oldest first. */
export async function waitingRequests(
  ctx: ApiContext,
  now = new Date()
): Promise<WaitingRequest[]> {
  const actor = requireActor(ctx.actor)
  const [own, others] = await Promise.all([
    ctx.db
      .select()
      .from(sessionApprovals)
      .where(
        and(
          eq(sessionApprovals.userId, actor.id),
          eq(sessionApprovals.status, "pending"),
          gt(sessionApprovals.expiresAt, now)
        )
      )
      .orderBy(asc(sessionApprovals.createdAt)),
    siteRequests(ctx, now),
  ])
  const waiting = [
    ...own.map((row) => ({
      id: row.id,
      type: "session" as const,
      kind: row.kind,
      serviceType: row.serviceType,
      deviceNames: row.deviceNames,
      minutes: row.minutes,
      reason: row.reason ? oneLine(row.reason) : null,
      requestedBy: null,
      siteName: null,
      createdAt: row.createdAt,
      expiresAt: row.expiresAt,
    })),
    ...others.map((row) => ({
      id: row.request.id,
      type: "site" as const,
      kind: "start" as const,
      serviceType: row.serviceType,
      deviceNames: [row.deviceName],
      minutes: null,
      reason: row.request.reason ? oneLine(row.request.reason) : null,
      requestedBy: row.requesterName || row.requesterEmail,
      siteName: row.siteName,
      createdAt: row.request.createdAt,
      expiresAt: row.request.expiresAt,
    })),
  ]
  return waiting.map((request) => ({
    ...request,
    ...describeWaitingRequest(request),
  }))
}

const LISTENER_PREFIX = "lhl_"
const LISTENER_SEEN_MS = 60 * 60 * 1000

const listenerHash = (token: string) =>
  createHash("sha256").update(token).digest("hex")

/**
 * A token for a phone that waits for requests. It outlives the sign-in and
 * can only read what is waiting.
 */
export async function addApprovalListener(ctx: ApiContext, label: string) {
  const token = `${LISTENER_PREFIX}${randomBytes(32).toString("base64url")}`
  const [added] = await ctx.db
    .insert(approvalListeners)
    .values({
      userId: requireActor(ctx.actor).id,
      tokenHash: listenerHash(token),
      label,
    })
    .returning({ id: approvalListeners.id })
  await writeAuditEvent(ctx, {
    eventType: "approval_notifications_added",
    eventData: { label },
  })
  return { id: added!.id, token }
}

export async function listApprovalListeners(ctx: ApiContext) {
  return ctx.db
    .select({
      id: approvalListeners.id,
      label: approvalListeners.label,
      lastSeenAt: approvalListeners.lastSeenAt,
      createdAt: approvalListeners.createdAt,
    })
    .from(approvalListeners)
    .where(eq(approvalListeners.userId, requireActor(ctx.actor).id))
    .orderBy(asc(approvalListeners.createdAt))
}

/** Removes one of the person's phones. */
export async function removeApprovalListener(ctx: ApiContext, id: string) {
  const actor = requireActor(ctx.actor)
  const removed = await ctx.db
    .delete(approvalListeners)
    .where(
      and(eq(approvalListeners.userId, actor.id), eq(approvalListeners.id, id))
    )
    .returning({ label: approvalListeners.label })
  for (const { label } of removed) {
    await writeAuditEvent(ctx, {
      eventType: "approval_notifications_removed",
      eventData: { label },
    })
  }
  await announceApprovalChange(actor.id)
  return { removed: removed.length > 0 }
}

/** Who a phone's token stands for, or null once it was removed or forgotten. */
export async function resolveApprovalListener(
  db: ApiContext["db"],
  token: string,
  now = new Date()
): Promise<ActorPrincipal | null> {
  if (!token.startsWith(LISTENER_PREFIX)) return null
  const [row] = await db
    .select()
    .from(approvalListeners)
    .where(eq(approvalListeners.tokenHash, listenerHash(token)))
  if (!row) return null
  const idle = now.getTime() - row.lastSeenAt.getTime()
  if (idle > APPROVAL_LISTENER_IDLE_MS) return null
  if (idle > LISTENER_SEEN_MS) {
    await db
      .update(approvalListeners)
      .set({ lastSeenAt: now })
      .where(eq(approvalListeners.id, row.id))
  }
  return resolveAdminPrincipalById(row.userId)
}
