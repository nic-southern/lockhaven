import assert from "node:assert/strict"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import test from "node:test"

import {
  OutboundAddressError,
  allowedInternalHosts,
  isInternalAddress,
  postOutbound,
} from "./outbound"

test("knows which addresses are not public", () => {
  for (const address of [
    "127.0.0.1",
    "10.80.30.4",
    "100.100.1.1",
    "172.17.0.2",
    "192.168.0.3",
    "169.254.169.254",
    "0.0.0.0",
    "::1",
    "::",
    "fd00:ec2::254",
    "fe80::1",
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "::ffff:a9fe:a9fe",
    "64:ff9b::a00:1",
    "not-an-address",
  ]) {
    assert.equal(isInternalAddress(address), true, address)
  }
  for (const address of [
    "1.1.1.1",
    "172.32.0.1",
    "100.128.0.1",
    "2606:4700:4700::1111",
    "::ffff:1.1.1.1",
  ]) {
    assert.equal(isInternalAddress(address), false, address)
  }
})

test("trusts only the hosts the operator listed", () => {
  assert.deepEqual(
    [
      ...allowedInternalHosts({
        NODE_ENV: "test",
        OUTBOUND_ALLOWED_HOSTS: " Hooks.internal, ,10.0.0.5",
        TICKETING_INGEST_URL: "http://tickets:8080/ingest",
      }),
    ],
    ["hooks.internal", "10.0.0.5", "tickets"]
  )
})

test("refuses internal receivers and doesn't follow redirects", async () => {
  let hits = 0
  const server = createServer((request, response) => {
    hits += 1
    if (request.url === "/moved") {
      response.writeHead(302, { location: "/elsewhere" }).end()
      return
    }
    request.resume()
    request.on("end", () => response.writeHead(200).end("x".repeat(200_000)))
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const { port } = server.address() as AddressInfo
  const post = (url: string) =>
    postOutbound({ url, headers: { "X-Test": "1" }, body: "{}" })

  const previous = process.env.OUTBOUND_ALLOWED_HOSTS
  try {
    delete process.env.OUTBOUND_ALLOWED_HOSTS
    for (const host of ["127.0.0.1", "localhost", "2130706433", "[::1]"]) {
      await assert.rejects(
        post(`http://${host}:${port}/`),
        OutboundAddressError
      )
    }
    await assert.rejects(post("file:///etc/hosts"), /http or https/)
    assert.equal(hits, 0)

    process.env.OUTBOUND_ALLOWED_HOSTS = "127.0.0.1"
    const accepted = await post(`http://127.0.0.1:${port}/`)
    assert.equal(accepted.status, 200)
    assert.equal(accepted.text.length, 64 * 1024)

    const moved = await post(`http://127.0.0.1:${port}/moved`)
    assert.deepEqual([moved.ok, moved.status], [false, 302])
    assert.equal(hits, 2)
  } finally {
    if (previous === undefined) delete process.env.OUTBOUND_ALLOWED_HOSTS
    else process.env.OUTBOUND_ALLOWED_HOSTS = previous
    server.close()
  }
})
