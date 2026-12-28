import { randomInt } from "node:crypto"

import { eq, lt } from "drizzle-orm"

import { deviceJoinRequests } from "@nms/db"
import {
  createJoinCode,
  JOIN_REQUEST_MINUTES,
  type DeviceJoinRequest,
  type DeviceJoinState,
} from "@nms/shared"

import type { ApiContext } from "./context"

type Db = ApiContext["db"]
type JoinRow = typeof deviceJoinRequests.$inferSelect

const KEEP_EXPIRED_MS = 24 * 60 * 60_000

export function joinState(row: JoinRow | undefined): DeviceJoinState {
  if (!row || row.expiresAt.getTime() <= Date.now()) return "expired"
  return row.status
}

/** Returns the open request for this secret, or records a new one. */
export async function requestDeviceJoin(
  db: Db,
  args: {
    request: DeviceJoinRequest
    secretHash: string
    ipAddress: string | null
  }
): Promise<JoinRow | null> {
  await db
    .delete(deviceJoinRequests)
    .where(
      lt(deviceJoinRequests.expiresAt, new Date(Date.now() - KEEP_EXPIRED_MS))
    )

  const { request } = args
  // A second round only happens when two devices draw the same code.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const [created] = await db
      .insert(deviceJoinRequests)
      .values({
        code: createJoinCode((max) => randomInt(max)),
        secretHash: args.secretHash,
        hostname: request.hostname,
        osFamily: request.os_family,
        osVersion: request.os_version,
        architecture: request.architecture,
        serialNumber: request.serial_number,
        manufacturer: request.manufacturer || null,
        model: request.model || null,
        agentVersion: request.agent_version || null,
        serviceTypes: [...new Set(request.service_types)],
        requestIp: args.ipAddress,
        expiresAt: new Date(Date.now() + JOIN_REQUEST_MINUTES * 60_000),
      })
      .onConflictDoNothing()
      .returning()
    if (created) return created

    const existing = await findJoinBySecret(db, args.secretHash)
    if (existing) return existing
  }
  return null
}

async function findJoinBySecret(db: Db, secretHash: string) {
  const [row] = await db
    .select()
    .from(deviceJoinRequests)
    .where(eq(deviceJoinRequests.secretHash, secretHash))
  return row
}

export async function checkDeviceJoin(db: Db, secretHash: string) {
  return joinState(await findJoinBySecret(db, secretHash))
}
