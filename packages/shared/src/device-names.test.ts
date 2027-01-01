import assert from "node:assert/strict"
import test from "node:test"

import {
  deviceNamesInputSchema,
  planDeviceNames,
  type NameableDevice,
} from "./device-names"

function device(
  id: string,
  hostname: string | null,
  displayName: string,
  canRename = true
): NameableDevice {
  return { id, hostname, displayName, canRename }
}

const statuses = (results: ReturnType<typeof planDeviceNames>) =>
  results.map((result) => result.status)

test("renames by hostname, whatever its case or separators", () => {
  const results = planDeviceNames(
    [
      { hostname: "AA:BB:CC:00:11:22", name: "Cabinet 1" },
      { hostname: "Kiosk-2", name: "Cabinet 2" },
      { deviceId: "c", name: "Cabinet 3" },
    ],
    [
      device("a", "aabbcc001122", "aabbcc001122"),
      device("b", "kiosk-2", "Cabinet 2"),
      device("c", null, "Old"),
    ]
  )
  assert.deepEqual(statuses(results), ["renamed", "unchanged", "renamed"])
  assert.equal(results[0]!.deviceId, "a")
  assert.equal(results[0]!.previousName, "aabbcc001122")
})

test("a machine name or a blank never replaces a chosen name", () => {
  const devices = [device("a", "aabbcc001122", "Front desk")]
  assert.deepEqual(
    statuses(
      planDeviceNames(
        [
          { hostname: "aabbcc001122", name: "AABBCC001122" },
          { hostname: "aabbcc001122", name: "" },
          { hostname: "aabbcc001122", name: null },
          { deviceId: "a", name: "aabbcc001122" },
        ],
        devices
      )
    ),
    ["no_name", "no_name", "no_name", "no_name"]
  )
})

test("unclear matches change nothing", () => {
  assert.deepEqual(
    statuses(
      planDeviceNames(
        [
          { hostname: "twin", name: "One" },
          { hostname: "missing", name: "Two" },
          { hostname: "solo", name: "Three" },
          { hostname: "solo", name: "Four" },
          { hostname: "locked", name: "Five" },
        ],
        [
          device("a", "twin", "A"),
          device("b", "TWIN", "B"),
          device("c", "solo", "C"),
          device("d", "locked", "D", false),
        ]
      )
    ),
    ["ambiguous", "not_found", "conflict", "conflict", "no_access"]
  )
})

test("an old record without a name doesn't block the current one", () => {
  assert.deepEqual(
    statuses(
      planDeviceNames(
        [
          { hostname: "solo", name: "Office" },
          { hostname: "solo", name: "solo" },
          { hostname: "solo", name: "Office" },
        ],
        [device("a", "solo", "solo")]
      )
    ),
    ["renamed", "no_name", "unchanged"]
  )
})

test("each entry names its device in exactly one way", () => {
  const parse = (entry: unknown) =>
    deviceNamesInputSchema.safeParse({ devices: [entry] }).success
  const deviceId = "11111111-1111-4111-8111-111111111111"
  assert.equal(parse({ hostname: "a", name: "A" }), true)
  assert.equal(parse({ deviceId, name: null }), true)
  assert.equal(parse({ deviceId, hostname: "a", name: "A" }), false)
  assert.equal(parse({ name: "A" }), false)
  assert.equal(parse({ hostname: "a", name: "x".repeat(121) }), false)
})
