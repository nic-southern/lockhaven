import { z } from "zod"

/** What Hub asks the screen gateway for. */
export const openScreenTunnelSchema = z.object({
  /** The session gateway's connection name, used to close the tunnel again. */
  name: z.string().regex(/^[A-Za-z0-9-]{1,160}$/),
  remoteSessionId: z.string().uuid(),
  address: z.string().regex(/^\d{1,3}(\.\d{1,3}){3}$/),
  hostKeys: z
    .array(z.string().regex(/^[a-z0-9@.-]+ [A-Za-z0-9+/]+={0,2}$/))
    .min(1)
    .max(8),
})
export type OpenScreenTunnel = z.infer<typeof openScreenTunnelSchema>

export const openedScreenTunnelSchema = z.object({
  host: z.string().min(1),
  port: z.number().int().positive(),
  serial: z.string(),
  fingerprint: z.string(),
  expiresAt: z.coerce.date(),
})
export type OpenedScreenTunnel = z.infer<typeof openedScreenTunnelSchema>

export const screenTunnelFailures = [
  /** The device didn't accept the certificate. */
  "login",
  /** The device's SSH server is not the one it reported. */
  "host_key",
  "no_answer",
  /** SSH works, but nothing shares the screen. */
  "no_screen",
  "signer",
] as const
export type ScreenTunnelFailure = (typeof screenTunnelFailures)[number]

export class ScreenTunnelError extends Error {
  constructor(readonly reason: ScreenTunnelFailure) {
    super(`Screen tunnel failed: ${reason}`)
  }
}

/** Opening takes an SSH login, on up to a few accounts. */
const OPEN_TIMEOUT_MS = 40_000
const CALL_TIMEOUT_MS = 5_000

const failureSchema = z.object({ error: z.enum(screenTunnelFailures) })

/** Talks to the service that reaches screens through SSH. */
export class ScreenGatewayClient {
  constructor(
    private readonly url: string,
    private readonly token: string,
    private readonly fetchImpl: typeof fetch = globalThis.fetch.bind(globalThis)
  ) {}

  private call(path: string, method: string, body?: unknown) {
    return this.fetchImpl(new URL(path, this.url), {
      method,
      headers: {
        authorization: `Bearer ${this.token}`,
        ...(body ? { "content-type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(body ? OPEN_TIMEOUT_MS : CALL_TIMEOUT_MS),
      redirect: "error",
    })
  }

  async open(input: OpenScreenTunnel): Promise<OpenedScreenTunnel> {
    const response = await this.call("/tunnels", "POST", input)
    if (response.status === 502) {
      const failure = failureSchema.safeParse(await response.json())
      if (failure.success) throw new ScreenTunnelError(failure.data.error)
    }
    if (!response.ok) {
      throw new Error(`Screen gateway returned ${response.status}`)
    }
    return openedScreenTunnelSchema.parse(await response.json())
  }

  async close(name: string) {
    const response = await this.call(
      `/tunnels/${encodeURIComponent(name)}`,
      "DELETE"
    )
    if (!response.ok && response.status !== 404) {
      throw new Error(`Screen gateway returned ${response.status}`)
    }
  }

  async list() {
    const response = await this.call("/tunnels", "GET")
    if (!response.ok) {
      throw new Error(`Screen gateway returned ${response.status}`)
    }
    return z.object({ names: z.array(z.string()) }).parse(await response.json())
      .names
  }
}

/** Null until the gateway is set up; screens are then reached directly. */
export function screenGatewayFromEnv() {
  const url = process.env.SCREEN_GATEWAY_URL
  const token = process.env.SCREEN_GATEWAY_TOKEN
  return url && token ? new ScreenGatewayClient(url, token) : null
}
