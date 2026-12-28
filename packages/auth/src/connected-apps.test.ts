import assert from "node:assert/strict"
import test from "node:test"

import { connectedAppHosts, connectedAppResource } from "./connected-apps"

test("apps connect only over TLS, or on this computer", () => {
  assert.equal(
    connectedAppResource("https://hub.example.com/"),
    "https://hub.example.com/api/mcp"
  )
  assert.equal(
    connectedAppResource("http://localhost:3000"),
    "http://localhost:3000/api/mcp"
  )
  assert.equal(connectedAppResource("http://hub.example.com"), null)
  assert.equal(connectedAppResource("not a url"), null)
})

test("allowed app hosts can be replaced", () => {
  assert.deepEqual(connectedAppHosts(""), ["claude.ai", "claude.com"])
  assert.deepEqual(connectedAppHosts(" App.example , b.example,"), [
    "app.example",
    "b.example",
  ])
})
