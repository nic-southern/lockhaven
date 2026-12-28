import { and, eq, isNull, or, sql } from "drizzle-orm"

import { devices, vpnIdentities } from "@nms/db"
import {
  normalizeHostname,
  normalizeSerial,
  type AttachCandidate,
  type AttachIdentity,
} from "@nms/shared"

import type { ApiContext } from "./context"

function candidateWhere(
  organizationId: string,
  identity: AttachIdentity,
  siteId: string | null
) {
  const identityClauses = [
    sql`upper(replace(coalesce(${devices.serialNumber}, ''), '-', '')) = ${normalizeSerial(identity.serialNumber) ?? ""}`,
    sql`regexp_replace(lower(coalesce(${devices.hostname}, '')), '\\.+$', '') = ${normalizeHostname(identity.hostname) ?? ""}`,
  ]
  if (identity.deviceId) {
    identityClauses.push(eq(devices.id, identity.deviceId))
  }
  if (identity.wireguardPublicKey) {
    identityClauses.push(
      eq(vpnIdentities.wireguardPublicKey, identity.wireguardPublicKey)
    )
  }

  const filters = [
    eq(devices.organizationId, organizationId),
    or(...identityClauses),
  ]
  if (siteId) {
    filters.push(or(eq(devices.siteId, siteId), isNull(devices.siteId)))
  }
  return and(...filters)
}

export async function loadAttachCandidates(
  db: Pick<ApiContext["db"], "select">,
  organizationId: string,
  identity: AttachIdentity,
  siteId: string | null
): Promise<Array<AttachCandidate & { vpnIpv4: string | null }>> {
  const rows = await db
    .select({
      id: devices.id,
      organizationId: devices.organizationId,
      siteId: devices.siteId,
      hostname: devices.hostname,
      serialNumber: devices.serialNumber,
      status: devices.status,
      wireguardPublicKey: vpnIdentities.wireguardPublicKey,
      revokedAt: vpnIdentities.revokedAt,
      vpnIpv4: vpnIdentities.vpnIpv4,
    })
    .from(devices)
    .leftJoin(vpnIdentities, eq(vpnIdentities.deviceId, devices.id))
    .where(candidateWhere(organizationId, identity, siteId))

  return rows
}
