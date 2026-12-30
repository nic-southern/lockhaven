import { TRPCError } from "@trpc/server"

import {
  authorize,
  hasPlatformWideAccess,
  type ActorPrincipal,
  type AuthorizationResource,
} from "@nms/auth"
import type { Permission } from "@nms/shared"

export function assertAuthorized(
  actor: ActorPrincipal | null,
  permission: Permission,
  resource: AuthorizationResource
) {
  if (!actor) {
    throw new TRPCError({ code: "UNAUTHORIZED" })
  }

  const decision = authorize(actor, permission, resource)

  if (!decision.allowed) {
    throw new TRPCError({ code: "FORBIDDEN" })
  }

  return decision
}

export function requireActor(actor: ActorPrincipal | null): ActorPrincipal {
  if (!actor) {
    throw new TRPCError({ code: "UNAUTHORIZED" })
  }
  return actor
}

/**
 * Organization ids the actor may see. `null` means unrestricted (platform
 * owner/admin); an empty array means no organization access at all.
 */
export function actorOrganizationIds(actor: ActorPrincipal | null) {
  if (!actor) {
    return []
  }

  if (hasPlatformWideAccess(actor)) {
    return null
  }

  return actor.organizationMemberships
    .filter((membership) => membership.status === "active")
    .map((membership) => membership.organizationId)
}

/**
 * Site ids granted directly through site memberships. Organization-level
 * memberships implicitly cover every site in that organization and are
 * resolved by callers through `actorOrganizationIds`.
 */
export function actorSiteIds(actor: ActorPrincipal | null) {
  if (!actor) {
    return []
  }

  if (hasPlatformWideAccess(actor)) {
    return null
  }

  return [
    ...new Set(
      actor.siteMemberships
        .filter((membership) => membership.status === "active")
        .map((membership) => membership.siteId)
    ),
  ]
}

export function isPlatformOwner(actor: ActorPrincipal | null) {
  return actor?.platformRole === "owner"
}

export function isPlatformAdministrator(actor: ActorPrincipal | null) {
  return Boolean(actor && hasPlatformWideAccess(actor))
}

export function assertPlatformAdministrator(actor: ActorPrincipal | null) {
  const principal = requireActor(actor)
  if (!hasPlatformWideAccess(principal)) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "This page is limited to platform administrators.",
    })
  }
  return principal
}

/**
 * Organizations where the actor can manage users: all of them for platform
 * owners/admins (`null`), otherwise organizations where they hold an
 * owner/admin membership.
 */
export function manageableOrganizationIds(actor: ActorPrincipal | null) {
  if (!actor) {
    return []
  }

  if (hasPlatformWideAccess(actor)) {
    return null
  }

  return actor.organizationMemberships
    .filter(
      (membership) =>
        membership.status === "active" &&
        (membership.role === "owner" || membership.role === "admin")
    )
    .map((membership) => membership.organizationId)
}

export function canApproveAccess(
  actor: ActorPrincipal,
  organizationId: string,
  siteId: string
) {
  if (
    authorize(actor, "organization:admin", {
      kind: "organization",
      organizationId,
    }).allowed
  ) {
    return true
  }
  return authorize(actor, "site:admin", {
    kind: "site",
    organizationId,
    siteId,
  }).allowed
}

/** Whether the person may be handed a device's saved password. */
export function canRevealCredentials(
  actor: ActorPrincipal,
  device: { organizationId: string; siteId: string | null }
) {
  return authorize(actor, "credential:reveal", {
    kind: "device",
    organizationId: device.organizationId,
    siteId: device.siteId,
  }).allowed
}

/**
 * Site decides who can reach a device and which approval rules apply to it,
 * and the route policy decides what it can reach. Both are administrators'
 * calls, not part of everyday device upkeep.
 */
export function canChangeDevicePlacement(
  actor: ActorPrincipal | null,
  device: { organizationId: string; siteId: string | null }
) {
  if (!actor) return false
  return authorize(actor, "site:admin", {
    kind: "device",
    organizationId: device.organizationId,
    siteId: device.siteId,
  }).allowed
}

export function assertCanChangeDevicePlacement(
  actor: ActorPrincipal | null,
  device: { organizationId: string; siteId: string | null },
  message = "Only an administrator can move a device to another site."
) {
  if (!canChangeDevicePlacement(actor, device)) {
    throw new TRPCError({ code: "FORBIDDEN", message })
  }
}

/**
 * Nobody approves their own request. The platform owner is the exception, so
 * a workspace with a single administrator can still get to its devices.
 */
export function canDecideRequestFrom(
  actor: ActorPrincipal,
  requestedByUserId: string | null,
  decision: "approved" | "denied"
) {
  return (
    decision === "denied" ||
    requestedByUserId !== actor.id ||
    actor.platformRole === "owner"
  )
}

export function canApprovePlaybook(
  actor: ActorPrincipal,
  organizationId: string,
  siteId: string | null
) {
  if (
    authorize(actor, "organization:admin", {
      kind: "organization",
      organizationId,
    }).allowed
  ) {
    return true
  }
  if (!siteId) return false
  return authorize(actor, "site:admin", {
    kind: "site",
    organizationId,
    siteId,
  }).allowed
}

export function assertCanApproveAccess(
  actor: ActorPrincipal,
  organizationId: string,
  siteId: string
) {
  if (!canApproveAccess(actor, organizationId, siteId)) {
    throw new TRPCError({ code: "FORBIDDEN" })
  }
}

export function assertCanApprovePlaybook(
  actor: ActorPrincipal,
  organizationId: string,
  siteId: string | null
) {
  if (!canApprovePlaybook(actor, organizationId, siteId)) {
    throw new TRPCError({ code: "FORBIDDEN" })
  }
}
