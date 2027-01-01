import { and, eq, inArray, isNull, or, sql } from "drizzle-orm"

import { authorize } from "@nms/auth"
import { devices } from "@nms/db"
import {
  hostnameKey,
  planDeviceNames,
  type DeviceNameEntry,
  type DeviceNameResult,
} from "@nms/shared"

import { requireActor } from "./access"
import { writeAuditEvents } from "./audit"
import type { ApiContext } from "./context"
import { combineConditions, deviceScopeCondition } from "./scope"

/** Where a batch of names came from, kept in the activity log. */
export type DeviceNameSource = "api" | "claude" | "console"

/**
 * Applies names kept in another system to the devices they belong to. Only
 * devices the actor can see are considered, archived ones are left alone, and
 * all changes land together.
 */
export async function applyDeviceNames(
  ctx: ApiContext,
  input: { devices: DeviceNameEntry[]; dryRun: boolean },
  source: DeviceNameSource
): Promise<{ renamed: number; dryRun: boolean; results: DeviceNameResult[] }> {
  const actor = requireActor(ctx.actor)
  const scope = deviceScopeCondition(actor)
  const ids = input.devices.flatMap((entry) => entry.deviceId ?? [])
  const hostnames = [
    ...new Set(
      input.devices.flatMap((entry) =>
        entry.hostname ? [hostnameKey(entry.hostname)] : []
      )
    ),
  ]

  return ctx.db.transaction(async (tx) => {
    const rows =
      scope.kind === "none"
        ? []
        : await tx
            .select({
              id: devices.id,
              organizationId: devices.organizationId,
              siteId: devices.siteId,
              hostname: devices.hostname,
              displayName: devices.displayName,
            })
            .from(devices)
            .where(
              and(
                ...combineConditions([
                  scope.kind === "where" ? scope.condition : undefined,
                  isNull(devices.archivedAt),
                  or(
                    ids.length > 0 ? inArray(devices.id, ids) : undefined,
                    // Hostnames that are network addresses may be stored with
                    // separators, so both forms are looked up.
                    hostnames.length > 0
                      ? or(
                          inArray(
                            sql`rtrim(lower(${devices.hostname}), '.')`,
                            hostnames
                          ),
                          inArray(
                            sql`translate(lower(${devices.hostname}), ':-', '')`,
                            hostnames
                          )
                        )
                      : undefined
                  ),
                ])
              )
            )
            .orderBy(devices.id)
            .for("update")

    const results = planDeviceNames(
      input.devices,
      rows.map((row) => ({
        ...row,
        canRename: authorize(actor, "device:update", {
          kind: "device",
          organizationId: row.organizationId,
          siteId: row.siteId,
        }).allowed,
      }))
    )
    const renames = results.filter((result) => result.status === "renamed")

    if (!input.dryRun && renames.length > 0) {
      const now = new Date()
      for (const rename of renames) {
        await tx
          .update(devices)
          .set({ displayName: rename.name!, updatedAt: now })
          .where(eq(devices.id, rename.deviceId!))
      }
      const byId = new Map(rows.map((row) => [row.id, row]))
      await writeAuditEvents(
        { ...ctx, db: tx },
        renames.map((rename) => {
          const row = byId.get(rename.deviceId!)!
          return {
            eventType: "device_updated" as const,
            organizationId: row.organizationId,
            siteId: row.siteId,
            deviceId: row.id,
            eventData: {
              deviceId: row.id,
              displayName: rename.name,
              previousDisplayName: rename.previousName,
              source,
              ...(actor.apiKeyId ? { apiKeyId: actor.apiKeyId } : {}),
            },
          }
        })
      )
    }

    return { renamed: renames.length, dryRun: input.dryRun, results }
  })
}
