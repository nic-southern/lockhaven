import type { OrganizationRole } from "@nms/shared"

type ActiveRole = { organizationId: string; role: OrganizationRole }

const roleRank: Record<OrganizationRole, number> = {
  owner: 3,
  admin: 2,
  operator: 1,
  technician: 1,
  viewer: 1,
}

/**
 * Whether an organization owner or admin may act on someone's whole account:
 * suspend it, reset its sign-in, or see where it is signed in. An account is
 * shared by every organization the person belongs to, so the manager has to
 * run all of them, and hold a higher role in each.
 */
export function canManageAccount(input: {
  /** The manager's active owner and admin roles. */
  managerRoles: ActiveRole[]
  /** Every organization role the person holds, suspended ones included. */
  targetRoles: ActiveRole[]
  /** Organizations of the sites the person has roles on. */
  targetSiteOrganizationIds: string[]
}) {
  const managerRank = new Map(
    input.managerRoles
      .filter((entry) => entry.role === "owner" || entry.role === "admin")
      .map((entry) => [entry.organizationId, roleRank[entry.role]])
  )
  if (
    input.targetRoles.length === 0 &&
    input.targetSiteOrganizationIds.length === 0
  ) {
    return false
  }
  return (
    input.targetRoles.every(
      (entry) =>
        (managerRank.get(entry.organizationId) ?? 0) > roleRank[entry.role]
    ) && input.targetSiteOrganizationIds.every((id) => managerRank.has(id))
  )
}

/** Only an owner can hand out the owner role, or change someone who has it. */
export function canChangeOrganizationRole(input: {
  platformWide: boolean
  actorRole: OrganizationRole | null
  currentRole: OrganizationRole | null
  nextRole: OrganizationRole | null
}) {
  if (input.platformWide || input.actorRole === "owner") return true
  return input.currentRole !== "owner" && input.nextRole !== "owner"
}
