import assert from "node:assert/strict"
import test from "node:test"

import { safeNextPath, signInPath } from "./sign-in-path"

const fieldAuth =
  "/field/auth?redirect_uri=http%3A%2F%2F127.0.0.1%3A43867%2Fcallback&state=abc"

test("an app's sign-in keeps its return address through the sign-in page", () => {
  const [pathname, query] = fieldAuth.split("?")
  const signIn = new URL(
    signInPath(pathname!, `?${query}`),
    "https://console.example.com"
  )
  assert.equal(signIn.pathname, "/sign-in")
  assert.deepEqual([...signIn.searchParams.keys()], ["next"])
  assert.equal(safeNextPath(signIn.searchParams.get("next")), fieldAuth)
})

test("the start page needs no return path", () => {
  assert.equal(signInPath("/"), "/sign-in")
})

test("a return path never leaves the Console", () => {
  for (const value of [
    null,
    "",
    "https://example.com/",
    "//example.com/",
    "/\\example.com/",
    "/\t/example.com/",
    "javascript:alert(1)",
  ]) {
    assert.equal(safeNextPath(value), "/", String(value))
  }
  assert.equal(safeNextPath("/devices?site=1#top"), "/devices?site=1#top")
})
