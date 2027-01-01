import { execFile, spawn, type ChildProcess } from "node:child_process"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { createServer, Socket } from "node:net"
import { tmpdir } from "node:os"
import path from "node:path"
import { promisify } from "node:util"

import {
  ScreenTunnelError,
  type OpenedScreenTunnel,
  type OpenScreenTunnel,
} from "@nms/remote-access"
import {
  SCREEN_TUNNEL_SSH_PORT,
  SCREEN_TUNNEL_TARGET,
  type SshSignResponse,
} from "@nms/shared"

const run = promisify(execFile)

const LOGIN_TIMEOUT_MS = 12_000
const BANNER_TIMEOUT_MS = 5_000
const POLL_MS = 100

type Tunnel = { process: ChildProcess; folder: string }

/** Every way a login can end other than an open tunnel. */
function failure(stderr: string) {
  if (/Permission denied/i.test(stderr)) return "login" as const
  if (/host key|HOST IDENTIFICATION/i.test(stderr)) return "host_key" as const
  return "no_answer" as const
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function freePort(host: string) {
  const server = createServer()
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, host, resolve)
  })
  const address = server.address()
  await new Promise((resolve) => server.close(resolve))
  if (!address || typeof address === "string") throw new Error("No free port")
  return address.port
}

/**
 * Connects once the login is through, which is when SSH starts to listen, and
 * waits for a VNC server to introduce itself.
 */
function greeting(host: string, port: number) {
  return new Promise<"refused" | "silent" | "screen">((resolve) => {
    const socket = new Socket()
    let connected = false
    let text = ""
    const done = (result: "refused" | "silent" | "screen") => {
      socket.destroy()
      resolve(result)
    }
    socket.setTimeout(BANNER_TIMEOUT_MS, () => done("silent"))
    socket.once("error", () => done(connected ? "silent" : "refused"))
    socket.once("close", () => done(connected ? "silent" : "refused"))
    socket.once("connect", () => (connected = true))
    socket.on("data", (data) => {
      text += data.toString("latin1")
      if (text.length >= 4) done(text.startsWith("RFB ") ? "screen" : "silent")
    })
    socket.connect(port, host)
  })
}

/**
 * Keeps one SSH connection for each open screen. The session gateway connects
 * to a local port that leads to the VNC server on the device. Keys are made
 * here for one login and deleted right after it.
 */
export class ScreenTunnels {
  private readonly open = new Map<string, Tunnel>()
  /** Closed while still signing in. */
  private readonly opening = new Map<string, AbortController>()

  constructor(
    private readonly options: {
      /** Address the session gateway reaches, and nothing else should. */
      listenOn: string
      sign: (request: {
        remoteSessionId: string
        publicKey: string
      }) => Promise<SshSignResponse>
      sshPort?: number
      target?: string
    }
  ) {}

  names() {
    return [...this.open.keys()]
  }

  async start(input: OpenScreenTunnel): Promise<OpenedScreenTunnel> {
    if (this.open.has(input.name) || this.opening.has(input.name)) {
      throw new Error("This tunnel is already open")
    }
    const stopped = new AbortController()
    this.opening.set(input.name, stopped)
    const folder = await mkdtemp(path.join(tmpdir(), "screen-"))
    let kept = false
    try {
      const key = path.join(folder, "key")
      await run("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", key])
      const publicKey = (await readFile(`${key}.pub`, "utf8")).trim()
      const signed = await this.options
        .sign({ remoteSessionId: input.remoteSessionId, publicKey })
        .catch(() => {
          throw new ScreenTunnelError("signer")
        })
      const [entry] = signed.certificates
      if (!entry) throw new ScreenTunnelError("signer")
      await writeFile(`${key}-cert.pub`, `${entry.certificate}\n`)
      await writeFile(
        path.join(folder, "known_hosts"),
        input.hostKeys.map((line) => `device ${line}\n`).join("")
      )

      let reason: ScreenTunnelError["reason"] = "login"
      for (const user of signed.loginUsers) {
        const port = await freePort(this.options.listenOn)
        const result = await this.login(
          folder,
          user,
          input.address,
          port,
          stopped.signal
        )
        if (typeof result === "string") {
          reason = result
          // Not every device has each account; anything else won't change.
          if (result === "login") continue
          break
        }
        kept = true
        this.open.set(input.name, { process: result, folder })
        result.once("exit", () => {
          if (this.open.get(input.name)?.process === result) {
            this.open.delete(input.name)
          }
        })
        return {
          host: this.options.listenOn,
          port,
          serial: entry.serial,
          fingerprint: signed.fingerprint,
          expiresAt: signed.expiresAt,
        }
      }
      throw new ScreenTunnelError(reason)
    } finally {
      this.opening.delete(input.name)
      // SSH has read them by now.
      await rm(folder, { recursive: true, force: true })
      if (kept && stopped.signal.aborted) this.stop(input.name)
    }
  }

  private async login(
    folder: string,
    user: string,
    address: string,
    port: number,
    stopped: AbortSignal
  ): Promise<ChildProcess | ScreenTunnelError["reason"]> {
    const key = path.join(folder, "key")
    const settings = [
      "BatchMode=yes",
      `CertificateFile=${key}-cert.pub`,
      "ConnectTimeout=8",
      "ExitOnForwardFailure=yes",
      "GlobalKnownHostsFile=none",
      "HostKeyAlias=device",
      "IdentitiesOnly=yes",
      "IdentityAgent=none",
      "LogLevel=ERROR",
      "PreferredAuthentications=publickey",
      "ServerAliveCountMax=3",
      "ServerAliveInterval=15",
      "StrictHostKeyChecking=yes",
      "UpdateHostKeys=no",
      `UserKnownHostsFile=${path.join(folder, "known_hosts")}`,
    ]
    const child = spawn(
      "ssh",
      [
        "-F",
        "none",
        "-N",
        "-T",
        "-i",
        key,
        ...settings.flatMap((setting) => ["-o", setting]),
        "-p",
        String(this.options.sshPort ?? SCREEN_TUNNEL_SSH_PORT),
        "-l",
        user,
        "-L",
        `${this.options.listenOn}:${port}:${this.options.target ?? SCREEN_TUNNEL_TARGET}`,
        "--",
        address,
      ],
      { stdio: ["ignore", "ignore", "pipe"] }
    )
    let stderr = ""
    let ended = false
    child.stderr.on("data", (data: Buffer) => {
      if (stderr.length < 4096) stderr += data.toString("utf8")
    })
    const exit = new Promise<void>((resolve) => {
      const finish = () => {
        ended = true
        resolve()
      }
      child.once("close", finish)
      child.once("error", finish)
    })

    const deadline = Date.now() + LOGIN_TIMEOUT_MS
    while (!ended && Date.now() < deadline && !stopped.aborted) {
      const answer = await greeting(this.options.listenOn, port)
      if (answer === "screen") return child
      if (answer === "silent" && !ended) {
        child.kill()
        await exit
        return "no_screen"
      }
      await Promise.race([exit, wait(POLL_MS)])
    }
    child.kill()
    await exit
    return failure(stderr)
  }

  /** Cuts everything that runs through the tunnel. */
  stop(name: string) {
    this.opening.get(name)?.abort()
    const tunnel = this.open.get(name)
    if (!tunnel) return this.opening.has(name)
    this.open.delete(name)
    tunnel.process.kill()
    return true
  }

  stopAll() {
    for (const name of [...this.opening.keys(), ...this.open.keys()]) {
      this.stop(name)
    }
  }
}
