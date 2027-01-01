import assert from "node:assert/strict"
import test from "node:test"

import {
  connectAppResumePath,
  connectedAppHostAllowed,
  requestedAppScopes,
  describeAppDestination,
} from "./connected-apps"

test("sign-in carries on with the app's request", () => {
  const path = connectAppResumePath(
    "?response_type=code&client_id=https%3A%2F%2Fapp.example%2Fid&redirect_uri=https%3A%2F%2Fapp.example%2Fcb&state=s%26x&exp=1&ba_iat=2&ba_param=state&ba_param=exp&sig=abc"
  )
  assert.ok(path)
  const url = new URL(path, "https://hub.example")
  assert.equal(url.pathname, "/api/auth/oauth2/authorize")
  assert.equal(url.searchParams.get("state"), "s&x")
  assert.equal(url.searchParams.get("client_id"), "https://app.example/id")
  for (const name of ["sig", "exp", "ba_iat", "ba_param"]) {
    assert.equal(url.searchParams.has(name), false)
  }
})

test("an ordinary sign-in has nothing to carry on with", () => {
  assert.equal(connectAppResumePath(""), null)
  assert.equal(connectAppResumePath("?next=%2Fdevices"), null)
  assert.equal(connectAppResumePath("?client_id=a&redirect_uri=b"), null)
})

test("destinations on this computer are marked", () => {
  assert.deepEqual(describeAppDestination("https://app.example/cb"), {
    host: "app.example",
    local: false,
  })
  assert.equal(
    describeAppDestination("http://localhost:3118/callback")?.local,
    true
  )
  assert.equal(describeAppDestination("nonsense"), null)
})

test("apps are only accepted from allowed hosts", () => {
  const hosts = ["app.example"]
  assert.equal(connectedAppHostAllowed("https://app.example/id", hosts), true)
  assert.equal(connectedAppHostAllowed("http://app.example/id", hosts), false)
  assert.equal(
    connectedAppHostAllowed("https://app.example.evil.test/id", hosts),
    false
  )
  assert.equal(connectedAppHostAllowed("https://x@evil.test/id", hosts), false)
})

test("only exact scope names count as asked for", () => {
  assert.deepEqual(requestedAppScopes("remote_sessions offline_access"), {
    sessions: true,
    inventory: false,
    risks: false,
  })
  assert.deepEqual(requestedAppScopes("remote_sessions inventory"), {
    sessions: true,
    inventory: true,
    risks: false,
  })
  assert.equal(requestedAppScopes("remote_sessions risks").risks, true)
  assert.deepEqual(requestedAppScopes("inventory_read"), {
    sessions: false,
    inventory: false,
    risks: false,
  })
  assert.deepEqual(requestedAppScopes(null), {
    sessions: false,
    inventory: false,
    risks: false,
  })
})
