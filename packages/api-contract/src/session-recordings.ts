import { authorize, type ActorPrincipal } from "@nms/auth"

import { securitySetupComplete } from "./trpc"

/**
 * A recording shows everything that was on screen or typed, so seeing the
 * device is not enough. People who administer the organization can watch any
 * recording there. Everyone else can watch their own sessions, for as long as
 * they may still open one on that device.
 */
export function canViewRecording(
  actor: ActorPrincipal,
  session: {
    adminUserId: string | null
    serviceType: string | null
    organizationId: string
    siteId: string | null
  }
) {
  if (!securitySetupComplete(actor)) return false

  const device = {
    kind: "device" as const,
    organizationId: session.organizationId,
    siteId: session.siteId,
  }
  if (authorize(actor, "site:admin", device).allowed) return true
  if (session.adminUserId !== actor.id) return false

  switch (session.serviceType) {
    case "vnc":
      return authorize(actor, "device:start_vnc", device).allowed
    case "rdp":
      return authorize(actor, "device:start_rdp", device).allowed
    case "ssh":
      return authorize(actor, "device:start_ssh", device).allowed
    default:
      return false
  }
}
