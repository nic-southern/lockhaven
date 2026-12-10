import { TRPCError } from "@trpc/server"
import { desc, eq } from "drizzle-orm"
import { z } from "zod"

import { logExportConnectors, type LogExportConnector } from "@nms/db"
import {
  otlpConnectorConfigSchema,
  otlpHeadersSchema,
  resolveOtlpLogsUrl,
  type OtlpHeaders,
} from "@nms/notifications"
import { auditSeveritySchema, logExportStreamSchema } from "@nms/shared"

import { assertAuthorized } from "../access"
import { writeAuditEvent } from "../audit"
import type { ApiContext } from "../context"
import {
  decryptLogExportHeaders,
  encryptLogExportHeaders,
  sendLogExportTest,
} from "../log-export"
import { adminProcedure, createTRPCRouter } from "../trpc"

const DEFAULT_SERVICE_NAME = "lockhaven-hub"

function assertCanManage(ctx: ApiContext, organizationId: string) {
  assertAuthorized(ctx.actor, "organization:admin", {
    kind: "organization",
    organizationId,
  })
}

/** Hub-wide events span every organization, so only platform admins may
 * forward them. */
function assertCanExportHubEvents(ctx: ApiContext) {
  assertAuthorized(ctx.actor, "organization:admin", { kind: "platform" })
}

const endpointSchema = z
  .string()
  .trim()
  .url()
  .max(2048)
  .refine((value) => {
    try {
      resolveOtlpLogsUrl(value)
      return true
    } catch {
      return false
    }
  }, "Use an http or https URL.")

/**
 * Header rows from the form. On update, a row with an empty value keeps the
 * stored value for that name, so tokens never have to round-trip to the
 * browser.
 */
const headerRowsSchema = z
  .array(
    z.object({
      name: z.string().trim().min(1).max(128),
      value: z.string().max(4096),
    })
  )
  .max(20)

const baseInput = {
  name: z.string().trim().min(1).max(80),
  enabled: z.boolean().optional(),
  endpoint: endpointSchema,
  serviceName: z.string().trim().min(1).max(120).optional(),
  streams: z.array(logExportStreamSchema).min(1).max(4),
  minSeverity: auditSeveritySchema.default("info"),
  includeHubEvents: z.boolean().default(false),
  headers: headerRowsSchema.default([]),
}

const createInput = z.object({
  organizationId: z.string().uuid(),
  type: z.literal("otlp").default("otlp"),
  ...baseInput,
})

const updateInput = z.object({
  id: z.string().uuid(),
  name: baseInput.name.optional(),
  enabled: z.boolean().optional(),
  endpoint: endpointSchema.optional(),
  serviceName: baseInput.serviceName,
  streams: baseInput.streams.optional(),
  minSeverity: auditSeveritySchema.optional(),
  includeHubEvents: z.boolean().optional(),
  headers: headerRowsSchema.optional(),
})

function mergeHeaders(
  rows: Array<{ name: string; value: string }>,
  existing: OtlpHeaders
): OtlpHeaders {
  const existingByLower = new Map(
    Object.entries(existing).map(([name, value]) => [name.toLowerCase(), value])
  )
  const headers: OtlpHeaders = {}
  for (const row of rows) {
    const value =
      row.value.length > 0
        ? row.value
        : existingByLower.get(row.name.toLowerCase())
    if (value === undefined) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: `Enter a value for the ${row.name} header.`,
      })
    }
    headers[row.name] = value
  }
  const parsed = otlpHeadersSchema.safeParse(headers)
  if (!parsed.success) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: parsed.error.issues[0]?.message ?? "Check the headers.",
    })
  }
  return parsed.data
}

function buildConfig(input: {
  endpoint: string
  serviceName: string
  headers: OtlpHeaders
}) {
  return otlpConnectorConfigSchema.parse({
    endpoint: input.endpoint,
    serviceName: input.serviceName,
    headers: encryptLogExportHeaders(input.headers),
    headerNames: Object.keys(input.headers),
  })
}

function publicConnector(connector: LogExportConnector) {
  const config = otlpConnectorConfigSchema.safeParse(connector.config)
  return {
    id: connector.id,
    organizationId: connector.organizationId,
    name: connector.name,
    type: connector.type,
    enabled: connector.enabled,
    endpoint: config.success ? config.data.endpoint : null,
    logsUrl: config.success ? resolveOtlpLogsUrl(config.data.endpoint) : null,
    serviceName: config.success
      ? config.data.serviceName
      : DEFAULT_SERVICE_NAME,
    headerNames: config.success ? config.data.headerNames : [],
    streams: connector.streams,
    minSeverity: connector.minSeverity,
    includeHubEvents: connector.includeHubEvents,
    lastExportedAt: connector.lastExportedAt,
    lastError: connector.consecutiveFailures > 0 ? connector.lastError : null,
    lastErrorAt: connector.lastErrorAt,
    consecutiveFailures: connector.consecutiveFailures,
    nextAttemptAt: connector.nextAttemptAt,
    exportedRecords: connector.exportedRecords,
    createdAt: connector.createdAt,
    updatedAt: connector.updatedAt,
  }
}

async function loadConnector(ctx: ApiContext, id: string) {
  const [connector] = await ctx.db
    .select()
    .from(logExportConnectors)
    .where(eq(logExportConnectors.id, id))
  if (!connector) {
    throw new TRPCError({ code: "NOT_FOUND" })
  }
  assertCanManage(ctx, connector.organizationId)
  return connector
}

export const logExportRouter = createTRPCRouter({
  connectors: adminProcedure
    .input(z.object({ organizationId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      assertCanManage(ctx, input.organizationId)
      const rows = await ctx.db
        .select()
        .from(logExportConnectors)
        .where(eq(logExportConnectors.organizationId, input.organizationId))
        .orderBy(desc(logExportConnectors.createdAt))
      return rows.map(publicConnector)
    }),

  createConnector: adminProcedure
    .input(createInput)
    .mutation(async ({ ctx, input }) => {
      assertCanManage(ctx, input.organizationId)
      if (input.includeHubEvents) assertCanExportHubEvents(ctx)

      const headers = mergeHeaders(input.headers, {})
      const now = new Date()
      const [connector] = await ctx.db
        .insert(logExportConnectors)
        .values({
          organizationId: input.organizationId,
          name: input.name,
          type: input.type,
          enabled: input.enabled ?? true,
          config: buildConfig({
            endpoint: input.endpoint,
            serviceName: input.serviceName ?? DEFAULT_SERVICE_NAME,
            headers,
          }),
          streams: [...new Set(input.streams)],
          minSeverity: input.minSeverity,
          includeHubEvents: input.includeHubEvents,
          nextAttemptAt: now,
          createdAt: now,
          updatedAt: now,
        })
        .returning()

      await writeAuditEvent(ctx, {
        eventType: "log_export_created",
        organizationId: input.organizationId,
        eventData: {
          connectorId: connector.id,
          name: connector.name,
          type: connector.type,
          streams: connector.streams,
        },
      })

      return publicConnector(connector)
    }),

  updateConnector: adminProcedure
    .input(updateInput)
    .mutation(async ({ ctx, input }) => {
      const connector = await loadConnector(ctx, input.id)
      if (input.includeHubEvents && !connector.includeHubEvents) {
        assertCanExportHubEvents(ctx)
      }

      const current = otlpConnectorConfigSchema.parse(connector.config)
      const headers =
        input.headers === undefined
          ? decryptLogExportHeaders(connector.config)
          : mergeHeaders(
              input.headers,
              decryptLogExportHeaders(connector.config)
            )
      const config = buildConfig({
        endpoint: input.endpoint ?? current.endpoint,
        serviceName: input.serviceName ?? current.serviceName,
        headers,
      })

      const now = new Date()
      const reenabled = input.enabled === true && !connector.enabled
      const [updated] = await ctx.db
        .update(logExportConnectors)
        .set({
          name: input.name ?? connector.name,
          enabled: input.enabled ?? connector.enabled,
          config,
          streams: input.streams
            ? [...new Set(input.streams)]
            : connector.streams,
          minSeverity: input.minSeverity ?? connector.minSeverity,
          includeHubEvents:
            input.includeHubEvents ?? connector.includeHubEvents,
          // A config change is the usual fix for a failing connector, so
          // try again on the next pass instead of waiting out the backoff.
          nextAttemptAt: now,
          ...(reenabled ? { consecutiveFailures: 0 } : {}),
          updatedAt: now,
        })
        .where(eq(logExportConnectors.id, connector.id))
        .returning()

      await writeAuditEvent(ctx, {
        eventType: "log_export_updated",
        organizationId: connector.organizationId,
        eventData: {
          connectorId: connector.id,
          name: updated.name,
          enabled: updated.enabled,
          streams: updated.streams,
          headersChanged: input.headers !== undefined,
        },
      })

      return publicConnector(updated)
    }),

  deleteConnector: adminProcedure
    .input(z.object({ id: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const connector = await loadConnector(ctx, input.id)
      await ctx.db
        .delete(logExportConnectors)
        .where(eq(logExportConnectors.id, connector.id))
      await writeAuditEvent(ctx, {
        eventType: "log_export_deleted",
        organizationId: connector.organizationId,
        eventData: { connectorId: connector.id, name: connector.name },
      })
      return { ok: true as const }
    }),

  sendTest: adminProcedure
    .input(z.object({ id: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const connector = await loadConnector(ctx, input.id)
      let response: string
      try {
        response = await sendLogExportTest(connector)
      } catch (error) {
        const message =
          error instanceof Error ? error.message.slice(0, 500) : String(error)
        await writeAuditEvent(ctx, {
          eventType: "log_export_test_sent",
          organizationId: connector.organizationId,
          eventData: { connectorId: connector.id, status: "failed" },
        })
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `The destination didn't accept the test record (${message}).`,
        })
      }
      await writeAuditEvent(ctx, {
        eventType: "log_export_test_sent",
        organizationId: connector.organizationId,
        eventData: { connectorId: connector.id, status: "sent", response },
      })
      return { ok: true as const, response }
    }),
})
