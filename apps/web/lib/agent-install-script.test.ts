import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import test from "node:test"

import { agentInstallScript } from "./agent-install-script"

const script = agentInstallScript("https://hub.example.com")

test("the terminal install is a valid script for this Hub", () => {
  const check = spawnSync("sh", ["-n"], { input: script })
  assert.equal(check.status, 0, check.stderr.toString())
  assert.match(script, /^hub='https:\/\/hub\.example\.com'$/m)
})

test("a download that stops halfway runs nothing", () => {
  const lines = script.trimEnd().split("\n")
  assert.equal(lines.at(-1), "main")
  const cut = spawnSync("sh", [], { input: lines.slice(0, -1).join("\n") })
  assert.equal(cut.stdout.toString() + cut.stderr.toString(), "")
})
