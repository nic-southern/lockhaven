import assert from "node:assert/strict"
import test from "node:test"

import {
  canChangeOrganizationRole,
  canManageAccount,
} from "./account-management"

const manager = (role: "owner" | "admin", organizationId = "a") => ({
  organizationId,
  role,
})

test("an account needs a manager with a higher role", () => {
  const manage = (
    managerRole: "owner" | "admin",
    role: "owner" | "admin" | "technician"
  ) =>
    canManageAccount({
      managerRoles: [manager(managerRole)],
      targetRoles: [{ organizationId: "a", role }],
      targetSiteOrganizationIds: [],
    })
  assert.equal(manage("admin", "technician"), true)
  assert.equal(manage("admin", "admin"), false)
  assert.equal(manage("admin", "owner"), false)
  assert.equal(manage("owner", "admin"), true)
  assert.equal(manage("owner", "owner"), false)
})

test("an account shared with another organization is out of reach", () => {
  const viewer = { organizationId: "a", role: "viewer" as const }
  assert.equal(
    canManageAccount({
      managerRoles: [manager("owner")],
      targetRoles: [viewer, { organizationId: "b", role: "viewer" }],
      targetSiteOrganizationIds: [],
    }),
    false
  )
  assert.equal(
    canManageAccount({
      managerRoles: [manager("owner")],
      targetRoles: [viewer],
      targetSiteOrganizationIds: ["b"],
    }),
    false
  )
  assert.equal(
    canManageAccount({
      managerRoles: [manager("owner"), manager("admin", "b")],
      targetRoles: [viewer, { organizationId: "b", role: "viewer" }],
      targetSiteOrganizationIds: ["b"],
    }),
    true
  )
})

test("an account with no roles belongs to platform administrators", () => {
  assert.equal(
    canManageAccount({
      managerRoles: [manager("owner")],
      targetRoles: [],
      targetSiteOrganizationIds: [],
    }),
    false
  )
})

test("only owners and platform administrators touch the owner role", () => {
  const change = (
    actorRole: "owner" | "admin",
    currentRole: "owner" | "viewer" | null,
    nextRole: "owner" | "admin" | null,
    platformWide = false
  ) =>
    canChangeOrganizationRole({
      platformWide,
      actorRole,
      currentRole,
      nextRole,
    })
  assert.equal(change("admin", "viewer", "owner"), false)
  assert.equal(change("admin", "owner", "admin"), false)
  assert.equal(change("admin", "owner", null), false)
  assert.equal(change("admin", "viewer", "admin"), true)
  assert.equal(change("owner", "owner", null), true)
  assert.equal(change("admin", "owner", null, true), true)
})
