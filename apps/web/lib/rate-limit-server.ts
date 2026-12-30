import Redis from "ioredis"

import { requestInfoFromHeaders } from "@nms/api-contract"

import {
  createRedisRateLimiter,
  passthroughRateLimiter,
  rateLimitHeaders,
  type RateLimiter,
  type TokenBucketOptions,
} from "./rate-limit"

/**
 * Bucket sizes per caller. Agents check in roughly twice a minute, so the
 * per-device bucket tolerates a restart burst while stopping a runaway loop.
 * Enrollment and sign-in are keyed by address to blunt token or password
 * guessing without affecting other sites behind a different NAT.
 */
export const rateLimitPolicies = {
  enrollPerAddress: { capacity: 10, refillPerSecond: 10 / 60 },
  joinPerAddress: { capacity: 20, refillPerSecond: 10 / 60 },
  joinStatusPerAddress: { capacity: 120, refillPerSecond: 2 },
  checkInPerDevice: { capacity: 12, refillPerSecond: 6 / 60 },
  checkInPerAddress: { capacity: 240, refillPerSecond: 120 / 60 },
  failureRecordPerAddress: { capacity: 10, refillPerSecond: 1 / 60 },
  signInPerAddress: { capacity: 10, refillPerSecond: 5 / 60 },
  twoFactorPerAddress: { capacity: 8, refillPerSecond: 4 / 60 },
  apiKeyAuthPerAddress: { capacity: 30, refillPerSecond: 15 / 60 },
  connectedAppPerAddress: { capacity: 240, refillPerSecond: 4 },
  connectedAppPerUser: { capacity: 60, refillPerSecond: 1 },
  approvalStreamPerAddress: { capacity: 60, refillPerSecond: 0.5 },
  apiKeyPerKey: { capacity: 120, refillPerSecond: 2 },
} satisfies Record<string, TokenBucketOptions>

let limiter: RateLimiter | null = null

export function getRateLimiter(): RateLimiter {
  if (limiter) return limiter
  const url = process.env.REDIS_URL
  if (!url || process.env.RATE_LIMIT_DISABLED === "1") {
    limiter = passthroughRateLimiter
    return limiter
  }
  const client = new Redis(url, {
    lazyConnect: true,
    maxRetriesPerRequest: 1,
    connectTimeout: 2_000,
  })
  client.on("error", () => {
    // Surfaced through the limiter's own throttled logger instead.
  })
  limiter = createRedisRateLimiter(client, {
    prefix: "lockhaven:rl",
    onError: (error) => {
      console.warn("[rate-limit] store unavailable, allowing request", error)
    },
  })
  return limiter
}

/** Address key for a request, falling back to a shared bucket when unknown. */
export function addressKey(headers: Headers) {
  return requestInfoFromHeaders(headers).ipAddress ?? "unknown"
}

/**
 * Refused requests from the open internet go in the activity log, but anyone
 * can send them. A burst from one address is recorded, then one a minute, so
 * the log can't be flooded. `subject` keeps known devices behind one address
 * apart.
 */
export async function shouldRecordFailure(
  scope: string,
  headers: Headers,
  subject = "unknown"
) {
  const decision = await getRateLimiter().take(
    `failure:${scope}:${addressKey(headers)}:${subject}`,
    rateLimitPolicies.failureRecordPerAddress
  )
  return decision.allowed
}

/**
 * Applies a bucket and returns a ready 429 response when exhausted, or null
 * when the request may proceed.
 */
export async function enforceRateLimit(
  key: string,
  options: TokenBucketOptions,
  message = "Too many requests. Try again shortly."
) {
  const decision = await getRateLimiter().take(key, options)
  if (decision.allowed) return null
  return Response.json(
    { error: message },
    { status: 429, headers: rateLimitHeaders(decision) }
  )
}
