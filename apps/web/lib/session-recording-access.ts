import { eq } from "drizzle-orm"

import { canViewRecording } from "@nms/api-contract"
import type { ActorPrincipal } from "@nms/auth"
import { devices, managementServices, remoteSessions } from "@nms/db"
import { db } from "@nms/db/client"

/** Loads a session for playback or download, or the response that refuses it. */
export async function loadRecordedSession(
  actor: ActorPrincipal,
  sessionId: string
) {
  const [row] = await db
    .select({
      session: remoteSessions,
      serviceType: managementServices.serviceType,
      organizationId: devices.organizationId,
      siteId: devices.siteId,
    })
    .from(remoteSessions)
    .innerJoin(devices, eq(devices.id, remoteSessions.deviceId))
    .leftJoin(
      managementServices,
      eq(managementServices.id, remoteSessions.managementServiceId)
    )
    .where(eq(remoteSessions.id, sessionId))

  if (!row) {
    return {
      ok: false as const,
      response: Response.json({ error: "Not found." }, { status: 404 }),
    }
  }

  if (
    !canViewRecording(actor, {
      adminUserId: row.session.adminUserId,
      serviceType: row.serviceType,
      organizationId: row.organizationId,
      siteId: row.siteId,
    })
  ) {
    return {
      ok: false as const,
      response: Response.json(
        { error: "You don't have access." },
        { status: 403 }
      ),
    }
  }

  return { ok: true as const, session: row.session }
}
