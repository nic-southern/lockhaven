import { lookup as dnsLookup, type LookupAddress } from "node:dns"
import { request as httpRequest } from "node:http"
import { request as httpsRequest } from "node:https"
import { BlockList, isIP, type LookupFunction } from "node:net"

/** Enough for any acknowledgement; the rest of a response is dropped. */
const MAX_RESPONSE_BYTES = 64 * 1024

const internal = new BlockList()
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const) {
  internal.addSubnet(network, prefix, "ipv4")
}
for (const [network, prefix] of [
  ["::", 96],
  ["64:ff9b::", 96],
  ["64:ff9b:1::", 48],
  ["2002::", 16],
  ["fc00::", 7],
  ["fe80::", 10],
  ["fec0::", 10],
  ["ff00::", 8],
] as const) {
  internal.addSubnet(network, prefix, "ipv6")
}

/** Loopback, private, link-local, tunnel and other non-public addresses. */
export function isInternalAddress(address: string) {
  const family = isIP(address)
  if (family === 0) return true
  return internal.check(address, family === 6 ? "ipv6" : "ipv4")
}

function hostOf(url: URL) {
  return url.hostname.replace(/^\[|\]$/g, "").toLowerCase()
}

/**
 * Hosts the operator of this installation vouches for: the ones listed in
 * OUTBOUND_ALLOWED_HOSTS and the tickets receiver from the environment.
 */
export function allowedInternalHosts(env: NodeJS.ProcessEnv = process.env) {
  const hosts = new Set(
    (env.OUTBOUND_ALLOWED_HOSTS ?? "")
      .split(",")
      .map((host) => host.trim().toLowerCase())
      .filter(Boolean)
  )
  try {
    const ticketing = env.TICKETING_INGEST_URL?.trim()
    if (ticketing) hosts.add(hostOf(new URL(ticketing)))
  } catch {
    // An unusable address is reported where it is used.
  }
  return hosts
}

export class OutboundAddressError extends Error {
  constructor(host: string) {
    super(`${host} is not a public address, so nothing was sent to it.`)
    this.name = "OutboundAddressError"
  }
}

/**
 * Checks the addresses at the moment of connecting, so a name can't resolve
 * to one address for the check and another for the request.
 */
const publicLookup: LookupFunction = (hostname, options, callback) => {
  dnsLookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) {
      callback(error, "", 0)
      return
    }
    const found = addresses as LookupAddress[]
    if (
      found.length === 0 ||
      found.some(({ address }) => isInternalAddress(address))
    ) {
      callback(new OutboundAddressError(hostname), "", 0)
      return
    }
    if (options.all) {
      callback(null, found)
      return
    }
    callback(null, found[0].address, found[0].family)
  })
}

/**
 * POSTs to an address somebody typed into the Console. The hub sits next to
 * the devices and its own services, so only public addresses are reachable
 * this way, and redirects are not followed.
 */
export async function postOutbound(input: {
  url: string
  headers: Record<string, string>
  body: string
  timeoutMs?: number
}): Promise<{ ok: boolean; status: number; text: string }> {
  const url = new URL(input.url)
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error("Use an http or https URL.")
  }
  const host = hostOf(url)
  const trusted = allowedInternalHosts().has(host)
  if (!trusted && isIP(host) !== 0 && isInternalAddress(host)) {
    throw new OutboundAddressError(host)
  }

  const send = url.protocol === "https:" ? httpsRequest : httpRequest
  return new Promise((resolve, reject) => {
    const request = send(
      url,
      {
        method: "POST",
        headers: {
          ...input.headers,
          "Content-Length": String(Buffer.byteLength(input.body)),
        },
        // A pooled connection could have been opened under other rules.
        agent: false,
        signal: AbortSignal.timeout(input.timeoutMs ?? 15_000),
        ...(trusted ? {} : { lookup: publicLookup }),
      },
      (response) => {
        const chunks: Buffer[] = []
        let size = 0
        const finish = () => {
          const status = response.statusCode ?? 0
          resolve({
            ok: status >= 200 && status < 300,
            status,
            text: Buffer.concat(chunks)
              .subarray(0, MAX_RESPONSE_BYTES)
              .toString("utf8"),
          })
        }
        response.on("data", (chunk: Buffer) => {
          chunks.push(chunk)
          size += chunk.length
          if (size >= MAX_RESPONSE_BYTES) {
            finish()
            response.destroy()
          }
        })
        response.on("end", finish)
        response.on("error", reject)
      }
    )
    request.on("error", reject)
    request.end(input.body)
  })
}
