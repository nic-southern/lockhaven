import assert from "node:assert/strict"
import test from "node:test"

import { createPasswordSource, databasePoolConfig } from "./connection"

test("password is reused until the TTL passes, then read again", async () => {
  let clock = 0
  const stored = ["first", "rotated"]
  let reads = 0
  const password = createPasswordSource({
    fetchPassword: async () => stored[reads++]!,
    fallback: "from-url",
    ttlMs: 1000,
    now: () => clock,
  })

  assert.equal(await password(), "first")
  clock = 999
  assert.equal(await password(), "first")
  clock = 1000
  assert.equal(await password(), "rotated")
  assert.equal(reads, 2)
})

test("connections opened together share one read", async () => {
  let reads = 0
  const password = createPasswordSource({
    fetchPassword: async () => {
      reads += 1
      return "current"
    },
  })

  assert.deepEqual(await Promise.all([password(), password(), password()]), [
    "current",
    "current",
    "current",
  ])
  assert.equal(reads, 1)
})

test("a failed read uses the last password and tries again next time", async () => {
  let clock = 0
  let failing = true
  const password = createPasswordSource({
    fetchPassword: async () => {
      if (failing) throw new Error("unavailable")
      return "current"
    },
    fallback: "from-url",
    ttlMs: 1000,
    now: () => clock,
  })

  assert.equal(await password(), "from-url")
  failing = false
  assert.equal(await password(), "current")
  failing = true
  clock = 5000
  assert.equal(await password(), "current")
})

test("a failed read without any known password is an error", async () => {
  const password = createPasswordSource({
    fetchPassword: async () => {
      throw new Error("unavailable")
    },
  })
  await assert.rejects(password(), /unavailable/)
})

test("without a managed secret the URL is used unchanged", () => {
  const url = "postgresql://postgres:local@127.0.0.1:5432/nms_vpn"
  assert.deepEqual(databasePoolConfig({ DATABASE_URL: url }), {
    connectionString: url,
  })
  assert.deepEqual(
    databasePoolConfig({ DATABASE_URL: url, DATABASE_PASSWORD_SECRET_ARN: "" }),
    { connectionString: url }
  )
  assert.deepEqual(databasePoolConfig({}), {})
})

test("with a managed secret the rest of the URL still applies", () => {
  const config = databasePoolConfig({
    DATABASE_URL:
      "postgresql://postgres:old@db.example.com:5432/nms_vpn?sslmode=require",
    DATABASE_PASSWORD_SECRET_ARN:
      "arn:aws:secretsmanager:us-east-1:000000000000:secret:example",
  })
  assert.equal(config.connectionString, undefined)
  assert.equal(config.host, "db.example.com")
  assert.equal(config.port, 5432)
  assert.equal(config.user, "postgres")
  assert.equal(config.database, "nms_vpn")
  // An object, not false: the connection is encrypted and verified.
  assert.equal(typeof config.ssl, "object")
  assert.equal(typeof config.password, "function")
})
