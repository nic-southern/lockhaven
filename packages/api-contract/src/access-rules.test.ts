import assert from "node:assert/strict"
import test from "node:test"

import type { ActorPrincipal } from "@nms/auth"
import type { OrganizationRole, PlatformRole } from "@nms/shared"

import {
  canChangeDevicePlacement,
  canDecideRequestFrom,
  canRevealCredentials,
} from "./access"
import { canViewRecording } from "./session-recordings"

const device = { organizationId: "org-1", siteId: "site-1" }

function person(
  role: OrganizationRole | null,
  platformRole: PlatformRole = "member",
  patch: Partial<ActorPrincipal> = {}
): ActorPrincipal {
  return {
    id: "me",
    email: "me@example.com",
    name: null,
    platformRole,
    platformPermissions: [],
    permissions: [],
    organizationMemberships: role
      ? [{ id: "m", organizationId: "org-1", role, status: "active" }]
      : [],
    siteMemberships: [],
    ...patch,
  }
}

const session = (adminUserId: string, serviceType = "vnc") => ({
  adminUserId,
  serviceType,
  ...device,
})

test("administrators watch any recording, others only their own", () => {
  assert.equal(canViewRecording(person("admin"), session("else")), true)
  assert.equal(canViewRecording(person(null, "owner"), session("else")), true)
  for (const role of ["operator", "technician"] as const) {
    assert.equal(canViewRecording(person(role), session("else")), false)
    assert.equal(canViewRecording(person(role), session("me")), true)
  }
  // Someone moved down to viewer loses their old recordings too.
  assert.equal(canViewRecording(person("viewer"), session("me")), false)
  assert.equal(canViewRecording(person(null), session("me")), false)
})

test("recordings wait until account security is set up", () => {
  const security = {
    twoFactorEnabled: false,
    mustChangePassword: false,
    passkeyCount: 0,
    lastLoginAt: null,
    ssoMfaTrusted: false,
  }
  const actor = person(null, "owner", { security })
  assert.equal(canViewRecording(actor, session("me")), false)
})

test("saved passwords need the reveal permission", () => {
  assert.equal(canRevealCredentials(person("operator"), device), true)
  assert.equal(canRevealCredentials(person("technician"), device), false)
})

test("only administrators change a device's site or route policy", () => {
  assert.equal(canChangeDevicePlacement(person("admin"), device), true)
  assert.equal(canChangeDevicePlacement(person("operator"), device), false)
  assert.equal(canChangeDevicePlacement(person("technician"), device), false)
  assert.equal(canChangeDevicePlacement(null, device), false)
})

test("people can't approve their own request, except the owner", () => {
  assert.equal(canDecideRequestFrom(person("admin"), "me", "approved"), false)
  assert.equal(canDecideRequestFrom(person("admin"), "me", "denied"), true)
  assert.equal(canDecideRequestFrom(person("admin"), "else", "approved"), true)
  const owner = person(null, "owner")
  assert.equal(canDecideRequestFrom(owner, "me", "approved"), true)
})
