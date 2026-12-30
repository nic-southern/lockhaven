import { TRPCError } from "@trpc/server"
import { and, eq, gt } from "drizzle-orm"

import { adminVpnProfiles, sessionApprovals } from "@nms/db"

import { requireActor } from "./access"
import { announceApprovalChange } from "./access-changes"
import { extendAccessSession, startAccessSession } from "./access-sessions"
import { writeAuditEvent } from "./audit"
import type { ApiContext } from "./context"

type Approval = typeof sessionApprovals.$inferSelect

/** Does what was approved. Returns the session it belongs to. */
async function carryOut(ctx: ApiContext, approval: Approval) {
  if (approval.kind === "extend") {
    await extendAccessSession(ctx, {
      groupId: approval.groupId!,
      minutes: approval.minutes,
      source: "claude",
      approved: true,
    })
    return approval.groupId!
  }
  const started = await startAccessSession(ctx, {
    serviceType: approval.serviceType,
    // Exactly what the person saw, even if a site or tag grew since.
    target: { kind: "devices", deviceIds: approval.deviceIds },
    adminProfileId: approval.adminProfileId,
    minutes: approval.minutes,
    reason: approval.reason ?? "",
    source: "claude",
    approved: true,
  })
  if (started.status !== "active") {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "This site has to approve the session first.",
    })
  }
  return started.groupId
}

/**
 * Answers a connected app's request. Only the person it was made for can, and
 * connected apps have no way to call this. The time starts with the approval.
 */
export async function decideSessionApproval(
  ctx: ApiContext,
  input: { id: string; decision: "approved" | "denied" },
  now = new Date()
) {
  const actor = requireActor(ctx.actor)
  const [approval] = await ctx.db
    .update(sessionApprovals)
    .set({ status: input.decision, decidedAt: now })
    .where(
      and(
        eq(sessionApprovals.id, input.id),
        eq(sessionApprovals.userId, actor.id),
        eq(sessionApprovals.status, "pending"),
        gt(sessionApprovals.expiresAt, now)
      )
    )
    .returning()
  if (!approval) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "This request ran out or was already answered.",
    })
  }
  const [tunnel] = await ctx.db
    .select({ organizationId: adminVpnProfiles.organizationId })
    .from(adminVpnProfiles)
    .where(eq(adminVpnProfiles.id, approval.adminProfileId))
  await writeAuditEvent(ctx, {
    eventType:
      input.decision === "approved"
        ? "app_session_approved"
        : "app_session_declined",
    organizationId: tunnel?.organizationId,
    deviceId: approval.deviceIds.length === 1 ? approval.deviceIds[0] : null,
    eventData: {
      requestId: approval.id,
      kind: approval.kind,
      serviceType: approval.serviceType,
      deviceIds: approval.deviceIds,
      minutes: approval.minutes,
      reason: approval.reason,
    },
  })
  await announceApprovalChange(actor.id)
  if (input.decision === "denied") return { status: "denied" as const }

  try {
    const groupId = await carryOut(ctx, approval)
    await ctx.db
      .update(sessionApprovals)
      .set({ status: "done", groupId })
      .where(eq(sessionApprovals.id, approval.id))
    return { status: "done" as const, groupId }
  } catch (error) {
    const known =
      error instanceof TRPCError && error.code !== "INTERNAL_SERVER_ERROR"
    await ctx.db
      .update(sessionApprovals)
      .set({
        status: "failed",
        message: known ? error.message : "Something went wrong.",
      })
      .where(eq(sessionApprovals.id, approval.id))
    throw error
  }
}
