import {
  and,
  auditEvents,
  eq,
  inArray,
  managementServiceCredentials,
  managementServices,
} from "@nms/db"
import type { db } from "@nms/db/client"
import { severityForEvent } from "@nms/shared"

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0]

/**
 * Deletes the saved VNC password of a device whose screen no longer has one.
 * The device keeps its own copy for when someone turns the setting back.
 */
export async function deleteUnusedScreenPassword(
  tx: Transaction,
  device: { id: string; organizationId: string; siteId: string | null }
) {
  const services = tx
    .select({ id: managementServices.id })
    .from(managementServices)
    .where(
      and(
        eq(managementServices.deviceId, device.id),
        eq(managementServices.serviceType, "vnc")
      )
    )
  const deleted = await tx
    .delete(managementServiceCredentials)
    .where(inArray(managementServiceCredentials.managementServiceId, services))
    .returning({ id: managementServiceCredentials.id })
  if (deleted.length === 0) return
  await tx.insert(auditEvents).values({
    organizationId: device.organizationId,
    siteId: device.siteId,
    deviceId: device.id,
    eventType: "device_screen_password_deleted",
    severity: severityForEvent("device_screen_password_deleted"),
    eventData: { reason: "screen_opens_through_ssh" },
  })
}
