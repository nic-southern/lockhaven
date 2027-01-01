import { createHash, timingSafeEqual } from "node:crypto"
import { createServer, type IncomingMessage } from "node:http"

/** Small JSON services that only other Hub containers talk to. */

const MAX_BODY_BYTES = 8 * 1024

export type PrivateReply = { status: number; body: unknown }

const digest = (value: string) => createHash("sha256").update(value).digest()

export function requiredEnv(name: string) {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is required`)
  return value
}

async function readBody(request: IncomingMessage) {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length
    if (size > MAX_BODY_BYTES) return null
    chunks.push(chunk)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown
  } catch {
    return null
  }
}

/** Answers `/health` to anyone and everything else to holders of the token. */
export function createPrivateApi(options: {
  name: string
  token: string
  handle: (request: {
    method: string
    path: string
    body: () => Promise<unknown>
  }) => Promise<PrivateReply>
}) {
  const token = digest(`Bearer ${options.token}`)

  async function answer(request: IncomingMessage): Promise<PrivateReply> {
    if (request.url === "/health") return { status: 200, body: { ok: true } }
    if (!timingSafeEqual(digest(request.headers.authorization ?? ""), token)) {
      return { status: 401, body: { error: "unauthorized" } }
    }
    return options.handle({
      method: request.method ?? "GET",
      path: request.url ?? "/",
      body: () => readBody(request),
    })
  }

  const server = createServer((request, response) => {
    answer(request)
      .catch((error: unknown) => {
        console.error("[private-api] failed", {
          service: options.name,
          reason: error instanceof Error ? error.name : "unknown",
        })
        return { status: 500, body: { error: "failed" } }
      })
      .then(({ status, body }) => {
        response.writeHead(status, {
          "content-type": "application/json",
          "cache-control": "no-store",
        })
        response.end(JSON.stringify(body))
      })
  })
  server.requestTimeout = 10_000
  return server
}
