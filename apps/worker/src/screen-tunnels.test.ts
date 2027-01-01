import assert from "node:assert/strict"
import { execFileSync, spawn, type ChildProcess } from "node:child_process"
import { generateKeyPairSync } from "node:crypto"
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { rm } from "node:fs/promises"
import { connect, createServer, type Server } from "node:net"
import { tmpdir, userInfo } from "node:os"
import path from "node:path"
import { after, before, test } from "node:test"

import {
  localSshCertificateAuthority,
  ScreenTunnelError,
  signSshUserCertificate,
} from "@nms/remote-access"
import { sshScreenPrincipal } from "@nms/shared"

import { ScreenTunnels } from "./screen-tunnels"

const SSHD = "/usr/sbin/sshd"
const DEVICE_ID = "11111111-1111-4111-8111-111111111111"
const REMOTE_SESSION_ID = "22222222-2222-4222-8222-222222222222"
const user = userInfo().username
const skip = existsSync(SSHD) ? false : "needs an SSH server"

const authority = localSshCertificateAuthority(
  generateKeyPairSync("ec", { namedCurve: "P-384" })
    .privateKey.export({ type: "pkcs8", format: "pem" })
    .toString()
)

let folder = ""
let sshd: ChildProcess
let sshPort = 0
let screen: Server
let screenPort = 0
let quiet: Server
let quietPort = 0
let hostKeys: string[] = []

async function listen(server: Server) {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const address = server.address()
  assert(address && typeof address === "object")
  return address.port
}

function read(port: number) {
  return new Promise<string>((resolve) => {
    const socket = connect(port, "127.0.0.1")
    let text = ""
    socket.on("data", (data) => {
      text += data.toString()
      socket.end()
    })
    socket.on("error", () => resolve(text))
    socket.on("close", () => resolve(text))
  })
}

before(async () => {
  if (skip) return
  folder = mkdtempSync(path.join(tmpdir(), "screen-test-"))
  screen = createServer((socket) => {
    socket.on("error", () => undefined)
    socket.write("RFB 003.008\n")
  })
  screenPort = await listen(screen)
  // Accepts connections and never says anything.
  quiet = createServer((socket) => socket.on("error", () => undefined))
  quietPort = await listen(quiet)
  const probe = createServer()
  sshPort = await listen(probe)
  await new Promise((resolve) => probe.close(resolve))

  const file = (name: string) => path.join(folder, name)
  execFileSync("ssh-keygen", [
    "-q",
    "-t",
    "ed25519",
    "-N",
    "",
    "-f",
    file("host"),
  ])
  hostKeys = [
    readFileSync(file("host.pub"), "utf8").split(" ").slice(0, 2).join(" "),
  ]
  writeFileSync(file("ca.pub"), `${authority.publicKey}\n`)
  const limits = `restrict,port-forwarding,permitopen="127.0.0.1:${screenPort}",permitopen="127.0.0.1:${quietPort}",permitlisten="127.0.0.1:1",command="/usr/sbin/nologin"`
  writeFileSync(
    file("principals"),
    `${limits} ${sshScreenPrincipal(DEVICE_ID)}\n`
  )
  writeFileSync(
    file("sshd_config"),
    [
      `Port ${sshPort}`,
      "ListenAddress 127.0.0.1",
      `HostKey ${file("host")}`,
      "PidFile none",
      "StrictModes no",
      "UsePAM no",
      "PermitRootLogin yes",
      "AuthorizedKeysFile none",
      `TrustedUserCAKeys ${file("ca.pub")}`,
      `AuthorizedPrincipalsFile ${file("principals")}`,
      "",
    ].join("\n")
  )
  if (process.getuid?.() === 0) {
    execFileSync("mkdir", ["-p", "/run/sshd"])
  }
  sshd = spawn(SSHD, ["-D", "-e", "-f", file("sshd_config")], {
    stdio: "ignore",
  })
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if ((await read(sshPort)).startsWith("SSH-")) return
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error("The SSH server did not start")
})

after(async () => {
  if (skip) return
  sshd.kill()
  screen.close()
  quiet.close()
  await rm(folder, { recursive: true, force: true })
})

function tunnels(options: { target?: number; principal?: string } = {}) {
  return new ScreenTunnels({
    listenOn: "127.0.0.1",
    sshPort,
    target: `127.0.0.1:${options.target ?? screenPort}`,
    async sign({ remoteSessionId, publicKey }) {
      assert.equal(remoteSessionId, REMOTE_SESSION_ID)
      const expiresAt = new Date(Date.now() + 60_000)
      const issued = await signSshUserCertificate(authority, {
        publicKey,
        keyId: "test",
        principals: [options.principal ?? sshScreenPrincipal(DEVICE_ID)],
        validAfter: new Date(Date.now() - 60_000),
        validBefore: expiresAt,
        sourceAddresses: ["127.0.0.1/32"],
        allow: "forwarding",
      })
      return {
        certificates: [{ ...issued, deviceIds: [DEVICE_ID] }],
        fingerprint: issued.fingerprint,
        expiresAt,
        // The first account doesn't exist, as on many devices.
        loginUsers: ["no-such-user", user],
      }
    },
  })
}

const request = (name: string) => ({
  name,
  remoteSessionId: REMOTE_SESSION_ID,
  address: "127.0.0.1",
  hostKeys,
})

const fails = (reason: string) => (error: unknown) =>
  error instanceof ScreenTunnelError && error.reason === reason

test("a screen opens through SSH until it is closed", { skip }, async () => {
  const gateway = tunnels()
  const opened = await gateway.start(request("nms-one"))
  assert.equal(await read(opened.port), "RFB 003.008\n")
  assert.equal(await read(opened.port), "RFB 003.008\n")
  assert.deepEqual(gateway.names(), ["nms-one"])

  assert.equal(gateway.stop("nms-one"), true)
  await new Promise((resolve) => setTimeout(resolve, 300))
  assert.equal(await read(opened.port), "")
  assert.deepEqual(gateway.names(), [])
  assert.equal(gateway.stop("nms-one"), false)
})

test("another device's SSH server is refused", { skip }, async () => {
  const other = generateKeyPairSync("ed25519")
    .publicKey.export({ type: "spki", format: "der" })
    .subarray(-32)
  const blob = Buffer.concat([
    Buffer.from("\0\0\0\x0bssh-ed25519\0\0\0\x20", "latin1"),
    other,
  ])
  await assert.rejects(
    tunnels().start({
      ...request("nms-two"),
      hostKeys: [`ssh-ed25519 ${blob.toString("base64")}`],
    }),
    fails("host_key")
  )
})

test("a certificate for something else does not get in", { skip }, async () => {
  await assert.rejects(
    tunnels({ principal: "lockhaven-device:other" }).start(
      request("nms-three")
    ),
    fails("login")
  )
})

test("the certificate reaches no other port", { skip }, async () => {
  // The SSH server itself answers there, but the device doesn't allow it.
  await assert.rejects(
    tunnels({ target: sshPort }).start(request("nms-four")),
    fails("no_screen")
  )
})

test("a device that shares no screen is reported", { skip }, async () => {
  const gateway = tunnels({ target: quietPort })
  await assert.rejects(gateway.start(request("nms-five")), fails("no_screen"))
  assert.deepEqual(gateway.names(), [])
})

test("closing during the login leaves nothing open", { skip }, async () => {
  const gateway = tunnels()
  const started = gateway.start(request("nms-six"))
  gateway.stop("nms-six")
  await started.catch(() => undefined)
  assert.deepEqual(gateway.names(), [])
})
