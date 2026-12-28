import assert from "node:assert/strict"
import test from "node:test"

import {
  createJoinCode,
  formatJoinCode,
  joinCoversEnrollment,
  normalizeJoinCode,
} from "./device-join"

test("codes survive being typed by hand", () => {
  const code = createJoinCode((max) => max - 1)
  assert.equal(formatJoinCode(code), "ZZZZ-ZZZZ")
  assert.equal(normalizeJoinCode(" bcdf ghjk "), "BCDFGHJK")
  assert.equal(normalizeJoinCode("bcdf-ghjk"), "BCDFGHJK")
  assert.equal(normalizeJoinCode("BCDF-GHJ"), null)
  assert.equal(normalizeJoinCode("BCDF-GHJA"), null)
})

test("an approval only covers the device that was approved", () => {
  const join = {
    status: "approved",
    hostname: "cabinet-1",
    serialNumber: "SN-1",
    osFamily: "linux",
    replacesDeviceId: null,
  }
  const same = {
    hostname: "cabinet-1",
    serialNumber: "SN-1",
    osFamily: "linux",
    deviceId: null,
  }
  assert.equal(joinCoversEnrollment(join, same), true)
  assert.equal(joinCoversEnrollment(undefined, same), false)
  assert.equal(
    joinCoversEnrollment({ ...join, status: "pending" }, same),
    false
  )
  for (const change of [
    { hostname: "cabinet-2" },
    { serialNumber: "SN-2" },
    { osFamily: "windows" },
    { deviceId: "another-device" },
  ]) {
    assert.equal(joinCoversEnrollment(join, { ...same, ...change }), false)
  }
})
