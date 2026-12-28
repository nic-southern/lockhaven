import assert from "node:assert/strict"
import test from "node:test"

import { TRPCError } from "@trpc/server"

import { sessionTarget, toolErrorMessage } from "./connected-app-tools"

test("a session names its devices in exactly one way", () => {
  assert.deepEqual(sessionTarget({ device_ids: ["a"] }), {
    kind: "devices",
    deviceIds: ["a"],
  })
  assert.deepEqual(sessionTarget({ site_id: "s" }), {
    kind: "site",
    siteId: "s",
  })
  assert.deepEqual(sessionTarget({ tag: "kiosk" }), {
    kind: "tag",
    tag: "kiosk",
  })
  assert.equal(sessionTarget({}), null)
  assert.equal(sessionTarget({ device_ids: [] }), null)
  assert.equal(sessionTarget({ tag: "kiosk", site_id: "s" }), null)
})

test("refusals are explained and faults stay private", () => {
  assert.equal(
    toolErrorMessage(
      new TRPCError({ code: "BAD_REQUEST", message: "Choose a tunnel." })
    ),
    "Choose a tunnel."
  )
  assert.equal(
    toolErrorMessage(new TRPCError({ code: "FORBIDDEN" })),
    "Your role doesn't allow this."
  )
  for (const error of [
    new Error("relation does not exist"),
    new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "db down" }),
  ]) {
    assert.equal(toolErrorMessage(error), "Something went wrong. Try again.")
  }
})
