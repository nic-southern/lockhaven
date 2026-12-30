import { and, eq } from "drizzle-orm"

import {
  permissionsForOrganizationRole,
  permissionsForRole,
  type OrganizationRole,
  type PlatformRole,
} from "@nms/auth"
import { adminVpnProfiles, organizationMemberships, user } from "@nms/db"
import type { db as dbClient } from "@nms/db/client"

/** Whether a person may hold a tunnel in an organization right now. */
export function mayHoldTunnel(input: {
  userStatus: string
  userDisabledAt: Date | null
  platformRole: PlatformRole
  /** Their active role in the tunnel's organization, if any. */
  organizationRole: OrganizationRole | null
}) {
  if (input.userStatus !== "active" || input.userDisabledAt) return false
  return (
    permissionsForRole(input.platformRole).includes("vpn:admin_profile") ||
    (input.organizationRole !== null &&
      permissionsForOrganizationRole(input.organizationRole).includes(
        "vpn:admin_profile"
      ))
  )
}

/**
 * Every admin tunnel, with whether it may be up. A tunnel works only while
 * its person is active and still has a role that allows one.
 */
export async function loadAdminTunnels(db: typeof dbClient) {
  const rows = await db
    .select({
      profile: adminVpnProfiles,
      userStatus: user.status,
      userDisabledAt: user.disabledAt,
      platformRole: user.role,
      organizationRole: organizationMemberships.role,
    })
    .from(adminVpnProfiles)
    .innerJoin(user, eq(user.id, adminVpnProfiles.userId))
    .leftJoin(
      organizationMemberships,
      and(
        eq(organizationMemberships.userId, adminVpnProfiles.userId),
        eq(
          organizationMemberships.organizationId,
          adminVpnProfiles.organizationId
        ),
        eq(organizationMemberships.status, "active")
      )
    )
  return rows.map(({ profile, ...holder }) => ({
    ...profile,
    enabled:
      profile.serverPeerEnabled && !profile.revokedAt && mayHoldTunnel(holder),
  }))
}
