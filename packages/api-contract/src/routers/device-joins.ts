import { TRPCError } from "@trpc/server"
import { and, eq, gt } from "drizzle-orm"
import { z } from "zod"

import {
  deviceJoinRequests,
  devices,
  enrollmentTokens,
  routePolicies,
  sites,
} from "@nms/db"
import {
  enrollmentIntentFromMatch,
  JOIN_APPROVAL_MINUTES,
  matchExistingDevice,
  normalizeJoinCode,
  type AttachRefusalReason,
} from "@nms/shared"

import { assertAuthorized, requireActor } from "../access"
import { loadAttachCandidates } from "../attach-candidates"
import { writeAuditEvent } from "../audit"
import type { ApiContext } from "../context"
import { joinState } from "../device-join"
import { siteBelongsToOrganization } from "../helpers"
import { sshCertificatesConfigured } from "../ssh-certificates"
import { createTRPCRouter, permissionProcedure } from "../trpc"

const codeSchema = z
  .string()
  .max(40)
  .transform((value, ctx) => {
    const code = normalizeJoinCode(value)
    if (!code) {
      ctx.addIssue({ code: "custom", message: "Enter the 8-letter code." })
      return z.NEVER
    }
    return code
  })

const targetSchema = z.object({
  code: codeSchema,
  organizationId: z.string().uuid(),
  siteId: z.string().uuid().nullable(),
})

type Join = typeof deviceJoinRequests.$inferSelect

const refusalCopy: Record<Exclude<AttachRefusalReason, "not_found">, string> = {
  ambiguous:
    "More than one listed device matches this one. Archive or rename the extra listing first.",
  hostname_conflict:
    "Another device already uses this hostname. Rename one of them first.",
  revoked:
    "This device was revoked. Delete its old listing before it can join again.",
  out_of_scope: "This device is already listed at a different site.",
}

async function loadPending(ctx: ApiContext, code: string): Promise<Join> {
  const [join] = await ctx.db
    .select()
    .from(deviceJoinRequests)
    .where(eq(deviceJoinRequests.code, code))
  if (!join || joinState(join) !== "pending") {
    throw new TRPCError({
      code: "NOT_FOUND",
      message:
        "No waiting device has that code. Check it, or get a new one from the device.",
    })
  }
  return join
}

/** The listing an enrollment of this device would replace, if any. */
async function resolveReplacement(
  ctx: ApiContext,
  join: Join,
  scope: { organizationId: string; siteId: string | null }
) {
  const identity = {
    hostname: join.hostname,
    serialNumber: join.serialNumber,
  }
  // The whole organization, so a device listed at another site isn't added twice.
  const everywhere = { organizationId: scope.organizationId, siteId: null }
  const intent = enrollmentIntentFromMatch(
    matchExistingDevice(
      await loadAttachCandidates(
        ctx.db,
        everywhere.organizationId,
        identity,
        everywhere.siteId
      ),
      identity,
      everywhere
    )
  )
  if (intent.action === "reject") {
    return { blocked: refusalCopy[intent.reason], replaces: null }
  }
  if (intent.action === "create") return { blocked: null, replaces: null }
  const [device] = await ctx.db
    .select({
      id: devices.id,
      name: devices.displayName,
      siteId: devices.siteId,
      siteName: sites.name,
    })
    .from(devices)
    .leftJoin(sites, eq(sites.id, devices.siteId))
    .where(eq(devices.id, intent.deviceId))
  if (scope.siteId && device?.siteId && device.siteId !== scope.siteId) {
    return {
      blocked: `This device is already listed at ${device.siteName}. Choose that site.`,
      replaces: null,
    }
  }
  return {
    blocked: null,
    replaces: device ? { id: device.id, name: device.name } : null,
  }
}

export const deviceJoinsRouter = createTRPCRouter({
  /** What a waiting device says about itself. */
  lookup: permissionProcedure("device:enroll")
    .input(z.object({ code: codeSchema }))
    .query(async ({ ctx, input }) => {
      const join = await loadPending(ctx, input.code)
      return {
        code: join.code,
        hostname: join.hostname,
        osVersion: join.osVersion,
        manufacturer: join.manufacturer,
        model: join.model,
        serialNumber: join.serialNumber,
        requestIp: join.requestIp,
        serviceTypes: join.serviceTypes,
        createdAt: join.createdAt,
        expiresAt: join.expiresAt,
        sshReady: sshCertificatesConfigured(),
      }
    }),
  /** Whether the device is already listed where it would be added. */
  check: permissionProcedure("device:enroll")
    .input(targetSchema)
    .query(async ({ ctx, input }) => {
      assertAuthorized(ctx.actor, "device:enroll", {
        kind: "enrollmentToken",
        organizationId: input.organizationId,
        siteId: input.siteId,
      })
      const join = await loadPending(ctx, input.code)
      return resolveReplacement(ctx, join, input)
    }),
  approve: permissionProcedure("device:enroll")
    .input(
      targetSchema.extend({
        displayName: z.string().trim().min(1).max(120),
        routePolicyId: z.string().uuid().nullable(),
        /** The listing the approver was told this replaces. */
        replacesDeviceId: z.string().uuid().nullable(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const actor = requireActor(ctx.actor)
      assertAuthorized(actor, "device:enroll", {
        kind: "enrollmentToken",
        organizationId: input.organizationId,
        siteId: input.siteId,
      })

      if (input.siteId) {
        const [site] = await ctx.db
          .select()
          .from(sites)
          .where(eq(sites.id, input.siteId))
        if (
          !site ||
          !siteBelongsToOrganization(site.organizationId, input.organizationId)
        ) {
          throw new TRPCError({ code: "BAD_REQUEST" })
        }
      }
      if (input.routePolicyId) {
        const [policy] = await ctx.db
          .select()
          .from(routePolicies)
          .where(eq(routePolicies.id, input.routePolicyId))
        if (
          !policy ||
          (policy.organizationId &&
            policy.organizationId !== input.organizationId)
        ) {
          throw new TRPCError({ code: "BAD_REQUEST" })
        }
      }

      const join = await loadPending(ctx, input.code)
      const { blocked, replaces } = await resolveReplacement(ctx, join, input)
      if (blocked) throw new TRPCError({ code: "CONFLICT", message: blocked })
      if ((replaces?.id ?? null) !== input.replacesDeviceId) {
        throw new TRPCError({
          code: "CONFLICT",
          message: "The device list changed. Check the details and try again.",
        })
      }

      const now = new Date()
      const expiresAt = new Date(now.getTime() + JOIN_APPROVAL_MINUTES * 60_000)
      await ctx.db.transaction(async (tx) => {
        const [approved] = await tx
          .update(deviceJoinRequests)
          .set({
            status: "approved",
            displayName: input.displayName,
            replacesDeviceId: input.replacesDeviceId,
            decidedByUserId: actor.id,
            decidedAt: now,
            expiresAt,
          })
          .where(
            and(
              eq(deviceJoinRequests.id, join.id),
              eq(deviceJoinRequests.status, "pending"),
              gt(deviceJoinRequests.expiresAt, now)
            )
          )
          .returning({ id: deviceJoinRequests.id })
        if (!approved) {
          throw new TRPCError({
            code: "CONFLICT",
            message: "This device was already answered.",
          })
        }
        await tx.insert(enrollmentTokens).values({
          organizationId: input.organizationId,
          siteId: input.siteId,
          routePolicyId: input.routePolicyId,
          tokenHash: join.secretHash,
          maxUses: 1,
          expiresAt,
          joinRequestId: join.id,
          createdByUserId: actor.id,
        })
      })

      await writeAuditEvent(ctx, {
        organizationId: input.organizationId,
        siteId: input.siteId,
        eventType: "device_join_approved",
        eventData: {
          joinRequestId: join.id,
          hostname: join.hostname,
          serialNumber: join.serialNumber,
          requestIp: join.requestIp,
          replacesDeviceId: input.replacesDeviceId,
        },
      })
      return { id: join.id }
    }),
  decline: permissionProcedure("device:enroll")
    .input(z.object({ code: codeSchema }))
    .mutation(async ({ ctx, input }) => {
      const actor = requireActor(ctx.actor)
      const join = await loadPending(ctx, input.code)
      await ctx.db
        .update(deviceJoinRequests)
        .set({
          status: "declined",
          decidedByUserId: actor.id,
          decidedAt: new Date(),
        })
        .where(
          and(
            eq(deviceJoinRequests.id, join.id),
            eq(deviceJoinRequests.status, "pending")
          )
        )
      await writeAuditEvent(ctx, {
        eventType: "device_join_declined",
        eventData: { joinRequestId: join.id, hostname: join.hostname },
      })
      return { id: join.id }
    }),
  /** Follows an approved device until it is connected. */
  progress: permissionProcedure("device:enroll")
    .input(z.object({ id: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const [row] = await ctx.db
        .select({ join: deviceJoinRequests, token: enrollmentTokens })
        .from(deviceJoinRequests)
        .innerJoin(
          enrollmentTokens,
          eq(enrollmentTokens.joinRequestId, deviceJoinRequests.id)
        )
        .where(eq(deviceJoinRequests.id, input.id))
      if (!row) throw new TRPCError({ code: "NOT_FOUND" })
      assertAuthorized(ctx.actor, "device:enroll", {
        kind: "enrollmentToken",
        organizationId: row.token.organizationId,
        siteId: row.token.siteId,
      })
      const [device] = row.join.deviceId
        ? await ctx.db
            .select({
              id: devices.id,
              name: devices.displayName,
              checkedInAt: devices.agentLastCheckInAt,
              sshStatus: devices.sshCertificateStatus,
              sshDetail: devices.sshCertificateDetail,
            })
            .from(devices)
            .where(eq(devices.id, row.join.deviceId))
        : []
      return {
        expired: joinState(row.join) === "expired",
        sshReady: sshCertificatesConfigured(),
        device: device
          ? {
              ...device,
              checkedIn: Boolean(
                device.checkedInAt &&
                row.join.decidedAt &&
                device.checkedInAt > row.join.decidedAt
              ),
            }
          : null,
      }
    }),
})
