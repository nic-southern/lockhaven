import { checkDeviceJoin } from "@nms/api-contract"
import { db } from "@nms/db/client"
import { deviceJoinStatusSchema } from "@nms/shared"

import { hashAgentSecret } from "@/lib/agent-secret"
import {
  addressKey,
  enforceRateLimit,
  rateLimitPolicies,
} from "@/lib/rate-limit-server"

export async function POST(request: Request) {
  const limited = await enforceRateLimit(
    `join-status:ip:${addressKey(request.headers)}`,
    rateLimitPolicies.joinStatusPerAddress
  )
  if (limited) return limited

  const parsed = deviceJoinStatusSchema.safeParse(
    await request.json().catch(() => null)
  )
  if (!parsed.success) {
    return Response.json({ error: "Invalid join request" }, { status: 400 })
  }
  return Response.json({
    status: await checkDeviceJoin(db, hashAgentSecret(parsed.data.secret)),
  })
}
