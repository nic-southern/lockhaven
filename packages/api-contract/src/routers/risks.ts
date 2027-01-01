import { TRPCError } from "@trpc/server"
import { and, asc, eq, max } from "drizzle-orm"
import { z } from "zod"

import { assets, deviceModels, risks, sites } from "@nms/db"
import {
  assetsInRiskScope,
  calculateRisk,
  formatRiskCsv,
  mergeRiskChanges,
  riskCreateSchema,
  riskReference,
  riskUpdateSchema,
  summarizeRisks,
  unknownRiskFields,
} from "@nms/shared"

import { assertAuthorized } from "../access"
import { writeAuditEvent } from "../audit"
import type { ApiContext } from "../context"
import { createTRPCRouter, permissionProcedure } from "../trpc"

/**
 * The register names weaknesses, so only organization administrators see it.
 * Audit events carry the reference, never the text.
 */
function assertCanManage(ctx: ApiContext, organizationId: string) {
  assertAuthorized(ctx.actor, "organization:admin", {
    kind: "organization",
    organizationId,
  })
}

async function assertScope(
  ctx: ApiContext,
  organizationId: string,
  scope: { siteId: string | null; deviceModelId: string | null }
) {
  if (scope.siteId) {
    const [site] = await ctx.db
      .select({ id: sites.id })
      .from(sites)
      .where(
        and(
          eq(sites.id, scope.siteId),
          eq(sites.organizationId, organizationId)
        )
      )
    if (!site) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "That site is not in this organization.",
      })
    }
  }
  if (scope.deviceModelId) {
    const [model] = await ctx.db
      .select({ id: deviceModels.id })
      .from(deviceModels)
      .where(
        and(
          eq(deviceModels.id, scope.deviceModelId),
          eq(deviceModels.organizationId, organizationId)
        )
      )
    if (!model) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "That device model is not in this organization.",
      })
    }
  }
}

/** Scope only applies to asset-based values; drop it for hand-entered ones. */
function riskValues<
  T extends {
    valueBasis: string
    siteId: string | null
    deviceModelId: string | null
  },
>(input: T) {
  const fromAssets = input.valueBasis === "assets"
  const siteId = fromAssets ? input.siteId : null
  const deviceModelId = fromAssets ? input.deviceModelId : null
  return {
    ...input,
    siteId,
    limitedToSite: siteId !== null,
    deviceModelId,
    limitedToModel: deviceModelId !== null,
  }
}

async function loadRisks(ctx: ApiContext, organizationId: string) {
  const [rows, assetRows] = await Promise.all([
    ctx.db
      .select({
        risk: risks,
        siteName: sites.name,
        deviceModelName: deviceModels.name,
      })
      .from(risks)
      .leftJoin(sites, eq(sites.id, risks.siteId))
      .leftJoin(deviceModels, eq(deviceModels.id, risks.deviceModelId))
      .where(eq(risks.organizationId, organizationId))
      .orderBy(asc(risks.number)),
    ctx.db
      .select({
        id: assets.id,
        parentAssetId: assets.parentAssetId,
        status: assets.status,
        organizationId: assets.organizationId,
        siteId: assets.siteId,
        deviceModelId: assets.deviceModelId,
        assetPurchaseCost: assets.purchaseCost,
        modelReplacementCost: deviceModels.replacementCost,
        modelPurchaseCost: deviceModels.purchaseCost,
      })
      .from(assets)
      .leftJoin(deviceModels, eq(deviceModels.id, assets.deviceModelId))
      .where(
        and(
          eq(assets.organizationId, organizationId),
          eq(assets.status, "in_service")
        )
      ),
  ])
  return rows.map(({ risk, siteName, deviceModelName }) => ({
    ...risk,
    reference: riskReference(risk.number),
    siteName,
    deviceModelName,
    figures: calculateRisk(
      {
        ...risk,
        scopeMissing:
          (risk.limitedToSite && !risk.siteId) ||
          (risk.limitedToModel && !risk.deviceModelId),
      },
      assetsInRiskScope(assetRows, risk)
    ),
  }))
}

async function loadRisk(ctx: ApiContext, id: string) {
  const [record] = await ctx.db.select().from(risks).where(eq(risks.id, id))
  if (!record) throw new TRPCError({ code: "NOT_FOUND" })
  assertCanManage(ctx, record.organizationId)
  return record
}

const organizationInput = z.object({ organizationId: z.string().uuid() })

export const risksRouter = createTRPCRouter({
  /** The register with worked-out AV, SLE, ARO and ALE for each risk. */
  list: permissionProcedure("organization:admin")
    .input(organizationInput)
    .query(async ({ ctx, input }) => {
      assertCanManage(ctx, input.organizationId)
      const items = await loadRisks(ctx, input.organizationId)
      return { items, totals: summarizeRisks(items) }
    }),
  /** One risk with its worked-out figures. */
  byId: permissionProcedure("organization:admin")
    .input(z.object({ id: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const { organizationId } = await loadRisk(ctx, input.id)
      const items = await loadRisks(ctx, organizationId)
      return items.find((item) => item.id === input.id) ?? null
    }),
  export: permissionProcedure("organization:admin")
    .input(organizationInput)
    .query(async ({ ctx, input }) => {
      assertCanManage(ctx, input.organizationId)
      const items = await loadRisks(ctx, input.organizationId)
      return {
        filename: `risk-register-${new Date().toISOString().slice(0, 10)}.csv`,
        csv: formatRiskCsv(items),
      }
    }),
  create: permissionProcedure("organization:admin")
    .input(riskCreateSchema)
    .mutation(async ({ ctx, input }) => {
      assertCanManage(ctx, input.organizationId)
      await assertScope(ctx, input.organizationId, input)
      const [last] = await ctx.db
        .select({ number: max(risks.number) })
        .from(risks)
        .where(eq(risks.organizationId, input.organizationId))
      // The unique index rejects a duplicate if two people add at once.
      const [record] = await ctx.db
        .insert(risks)
        .values({
          ...riskValues(input),
          number: (last?.number ?? 0) + 1,
          createdByUserId: ctx.actor?.id ?? null,
        })
        .onConflictDoNothing()
        .returning()
      if (!record) {
        throw new TRPCError({
          code: "CONFLICT",
          message: "Someone else just added a risk. Save again.",
        })
      }
      await writeAuditEvent(ctx, {
        eventType: "risk_created",
        organizationId: record.organizationId,
        eventData: { id: record.id, reference: riskReference(record.number) },
      })
      return record
    }),
  update: permissionProcedure("organization:admin")
    .input(riskUpdateSchema)
    .mutation(async ({ ctx, input }) => {
      const { id, ...fields } = input
      const existing = await loadRisk(ctx, id)
      await assertScope(ctx, existing.organizationId, fields)
      const [record] = await ctx.db
        .update(risks)
        .set({ ...riskValues(fields), updatedAt: new Date() })
        .where(eq(risks.id, id))
        .returning()
      await writeAuditEvent(ctx, {
        eventType: "risk_updated",
        organizationId: existing.organizationId,
        eventData: { id, reference: riskReference(existing.number) },
      })
      return record
    }),
  /** Changes only the fields given; `update` replaces the whole record. */
  patch: permissionProcedure("organization:admin")
    .input(
      z.object({
        id: z.string().uuid(),
        changes: z.record(z.string(), z.unknown()),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { id, changes } = input
      const badRequest = (message: string) =>
        new TRPCError({ code: "BAD_REQUEST", message })
      const unknown = unknownRiskFields(changes)
      if (unknown.length > 0) {
        throw badRequest(`A risk has no field called ${unknown[0]}.`)
      }
      if (Object.values(changes).every((value) => value === undefined)) {
        throw badRequest("Choose at least one field to change.")
      }
      return ctx.db.transaction(async (tx) => {
        const txCtx = { ...ctx, db: tx as unknown as ApiContext["db"] }
        const [existing] = await tx
          .select()
          .from(risks)
          .where(eq(risks.id, id))
          .for("update")
        if (!existing) throw new TRPCError({ code: "NOT_FOUND" })
        assertCanManage(ctx, existing.organizationId)

        const merged = mergeRiskChanges(existing, changes)
        if (!merged.ok) throw badRequest(merged.message)
        const parsed = riskUpdateSchema.safeParse({ ...merged.fields, id })
        if (!parsed.success) {
          const [issue] = parsed.error.issues
          const field = issue?.path.join(".")
          throw badRequest(
            [field, issue?.message ?? "Not valid."].filter(Boolean).join(": ")
          )
        }
        const { id: _id, ...fields } = parsed.data
        await assertScope(txCtx, existing.organizationId, fields)
        const values = riskValues(fields)
        // A scope whose site or model was removed stays limited until someone
        // chooses a new one.
        if (fields.valueBasis === "assets") {
          if (changes.siteId === undefined) {
            values.limitedToSite = existing.limitedToSite
          }
          if (changes.deviceModelId === undefined) {
            values.limitedToModel = existing.limitedToModel
          }
        }
        const [record] = await tx
          .update(risks)
          .set({ ...values, updatedAt: new Date() })
          .where(eq(risks.id, id))
          .returning()
        await writeAuditEvent(txCtx, {
          eventType: "risk_updated",
          organizationId: existing.organizationId,
          eventData: { id, reference: riskReference(existing.number) },
        })
        return record
      })
    }),
  delete: permissionProcedure("organization:admin")
    .input(z.object({ id: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const existing = await loadRisk(ctx, input.id)
      await ctx.db.delete(risks).where(eq(risks.id, existing.id))
      await writeAuditEvent(ctx, {
        eventType: "risk_deleted",
        organizationId: existing.organizationId,
        eventData: {
          id: existing.id,
          reference: riskReference(existing.number),
        },
      })
      return { id: existing.id }
    }),
})
