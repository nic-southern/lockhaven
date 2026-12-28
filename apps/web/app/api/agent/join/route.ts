import { requestDeviceJoin, requestInfoFromHeaders } from "@nms/api-contract"
import { db } from "@nms/db/client"
import {
  deviceJoinRequestSchema,
  formatJoinCode,
  JOIN_POLL_SECONDS,
} from "@nms/shared"

import { hashAgentSecret } from "@/lib/agent-secret"
import {
  addressKey,
  enforceRateLimit,
  rateLimitPolicies,
} from "@/lib/rate-limit-server"

/** A newly installed device asks to join and gets a code to show. */
export async function POST(request: Request) {
  const limited = await enforceRateLimit(
    `join:ip:${addressKey(request.headers)}`,
    rateLimitPolicies.joinPerAddress,
    "Too many devices asked to join from this address. Try again in a minute."
  )
  if (limited) return limited

  const parsed = deviceJoinRequestSchema.safeParse(
    await request.json().catch(() => null)
  )
  if (!parsed.success) {
    return Response.json({ error: "Invalid join request" }, { status: 400 })
  }

  const join = await requestDeviceJoin(db, {
    request: parsed.data,
    secretHash: hashAgentSecret(parsed.data.secret),
    ipAddress: requestInfoFromHeaders(request.headers).ipAddress,
  })
  if (!join) {
    return Response.json({ error: "Try again shortly." }, { status: 503 })
  }
  return Response.json({
    code: formatJoinCode(join.code),
    expires_at: join.expiresAt.toISOString(),
    poll_seconds: JOIN_POLL_SECONDS,
  })
}
