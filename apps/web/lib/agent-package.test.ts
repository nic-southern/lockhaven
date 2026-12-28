import assert from "node:assert/strict"
import test from "node:test"

import {
  agentHubUrl,
  fillAgentPackage,
  HUB_URL_SLOT,
  parseAgentPackageName,
} from "./agent-package"

test("only the packages this Hub ships can be requested", () => {
  assert.deepEqual(parseAgentPackageName("lockhaven-agent_amd64.deb"), {
    template: "lockhaven-agent-amd64.deb.in",
    checksum: false,
  })
  assert.equal(
    parseAgentPackageName("lockhaven-agent_arm64.deb.sha256")?.checksum,
    true
  )
  assert.equal(parseAgentPackageName("../lockhaven-agent_amd64.deb"), null)
  assert.equal(parseAgentPackageName("lockhaven-agent_mips.deb"), null)
})

test("agents are only pointed at a plain HTTPS address", () => {
  assert.equal(
    agentHubUrl("https://hub.example.com/", true),
    "https://hub.example.com"
  )
  assert.equal(agentHubUrl("http://hub.example.com", true), null)
  assert.equal(
    agentHubUrl("http://127.0.0.1:3000", false),
    "http://127.0.0.1:3000"
  )
  assert.equal(agentHubUrl("https://a'$(id).example.com", true), null)
  assert.equal(agentHubUrl(undefined, true), null)
})

test("filling in the address keeps the package the same size", () => {
  const template = Buffer.from(`before '${HUB_URL_SLOT}' after`)
  const filled = fillAgentPackage(template, "https://hub.example.com")
  assert.ok(filled)
  assert.equal(filled.length, template.length)
  assert.match(
    filled.toString(),
    /^before 'https:\/\/hub\.example\.com +' after$/
  )
  assert.equal(fillAgentPackage(Buffer.from("no slot"), "https://a.b"), null)
  assert.equal(
    fillAgentPackage(Buffer.concat([template, template]), "https://a.b"),
    null
  )
})
