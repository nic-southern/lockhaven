import "dotenv/config"

import { createSocket } from "node:dgram"
import { isIPv4 } from "node:net"

import { openScreenTunnelSchema, ScreenTunnelError } from "@nms/remote-access"
import { sshSignResponseSchema } from "@nms/shared"

import { createPrivateApi, requiredEnv } from "./private-api"
import { ScreenTunnels } from "./screen-tunnels"

/**
 * Reaches device screens through SSH for the session gateway, which can't do
 * that itself. It runs on its own network so that the host firewall can hold
 * it to the devices' SSH port.
 */

const SIGNER_TIMEOUT_MS = 5_000

/** This container's address on the network that leads out to devices. */
async function outwardAddress() {
  const socket = createSocket("udp4")
  try {
    // Nothing is sent; connecting only picks a route.
    await new Promise<void>((resolve, reject) => {
      socket.once("error", reject)
      socket.connect(9, "192.0.2.1", resolve)
    })
    return socket.address().address
  } finally {
    socket.close()
  }
}

async function main() {
  const signerUrl = requiredEnv("SSH_SIGNER_URL")
  const signerToken = requiredEnv("SSH_SIGNER_TOKEN")
  const listenOn = process.env.SCREEN_GATEWAY_LISTEN || (await outwardAddress())
  if (!isIPv4(listenOn) || listenOn === "0.0.0.0") {
    throw new Error("The screen gateway found no address to listen on")
  }

  const tunnels = new ScreenTunnels({
    listenOn,
    sign: async (request) => {
      const response = await fetch(new URL("/sign", signerUrl), {
        method: "POST",
        headers: {
          authorization: `Bearer ${signerToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ kind: "browser_screen", ...request }),
        signal: AbortSignal.timeout(SIGNER_TIMEOUT_MS),
        redirect: "error",
      })
      if (!response.ok) {
        throw new Error(`SSH signer returned ${response.status}`)
      }
      return sshSignResponseSchema.parse(await response.json())
    },
  })

  const server = createPrivateApi({
    name: "screen-gateway",
    token: requiredEnv("SCREEN_GATEWAY_TOKEN"),
    async handle({ method, path, body }) {
      if (path === "/tunnels" && method === "GET") {
        return { status: 200, body: { names: tunnels.names() } }
      }
      if (path === "/tunnels" && method === "POST") {
        const input = openScreenTunnelSchema.safeParse(await body())
        if (!input.success) return { status: 400, body: { error: "invalid" } }
        const subject = { remoteSessionId: input.data.remoteSessionId }
        try {
          const opened = await tunnels.start(input.data)
          console.log("[screen-gateway] opened", {
            ...subject,
            serial: opened.serial,
          })
          return { status: 200, body: opened }
        } catch (error) {
          if (!(error instanceof ScreenTunnelError)) throw error
          console.warn("[screen-gateway] not opened", {
            ...subject,
            reason: error.reason,
          })
          return { status: 502, body: { error: error.reason } }
        }
      }
      const name = /^\/tunnels\/([A-Za-z0-9-]{1,160})$/.exec(path)?.[1]
      if (name && method === "DELETE") {
        const stopped = tunnels.stop(name)
        return stopped
          ? { status: 200, body: { ok: true } }
          : { status: 404, body: { error: "not_found" } }
      }
      return { status: 404, body: { error: "not_found" } }
    },
  })
  const port = Number(process.env.SCREEN_GATEWAY_PORT ?? 4610)
  server.listen(port, () => console.log("[screen-gateway] ready", { port }))
  process.on("SIGTERM", () => {
    tunnels.stopAll()
    server.close(() => process.exit(0))
  })
}

main().catch((error: unknown) => {
  console.error("[screen-gateway] could not start", error)
  process.exit(1)
})
