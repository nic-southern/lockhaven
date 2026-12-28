import { z } from "zod"

import {
  requestSshCertificates,
  sshCertificatesConfigured,
  SshSignerRefused,
} from "@nms/api-contract"
import { devices, eq } from "@nms/db"
import { db } from "@nms/db/client"
import { sshPublicKeyLineSchema } from "@nms/shared"

import { agentSecretMatches } from "@/lib/agent-secret"
import {
  addressKey,
  enforceRateLimit,
  rateLimitPolicies,
} from "@/lib/rate-limit-server"

const requestSchema = z.object({
  device_id: z.string().uuid(),
  check_in_secret: z.string().min(1).max(512),
  public_key: sshPublicKeyLineSchema,
})

async function readJson(request: Request) {
  try {
    return (await request.json()) as unknown
  } catch {
    return null
  }
}

/**
 * Gives an agent a two-minute certificate for logging in to its own device,
 * so it can prove the login works before relying on it.
 */
export async function POST(request: Request) {
  const addressLimited = await enforceRateLimit(
    `ssh-test:ip:${addressKey(request.headers)}`,
    rateLimitPolicies.checkInPerAddress
  )
  if (addressLimited) return addressLimited

  const parsed = requestSchema.safeParse(await readJson(request))
  if (!parsed.success) {
    return Response.json({ error: "Invalid request" }, { status: 400 })
  }
  const input = parsed.data
  const deviceLimited = await enforceRateLimit(
    `ssh-test:device:${input.device_id}`,
    rateLimitPolicies.checkInPerDevice
  )
  if (deviceLimited) return deviceLimited

  const [device] = await db
    .select({
      checkInSecretHash: devices.checkInSecretHash,
      enabled: devices.sshCertificatesEnabled,
    })
    .from(devices)
    .where(eq(devices.id, input.device_id))
  if (!agentSecretMatches(input.check_in_secret, device?.checkInSecretHash)) {
    return Response.json({ error: "Unauthorized" }, { status: 401 })
  }
  if (!device?.enabled || !sshCertificatesConfigured()) {
    return Response.json(
      { error: "Certificate logins are off" },
      { status: 403 }
    )
  }

  try {
    const issued = await requestSshCertificates({
      kind: "device_test",
      deviceId: input.device_id,
      publicKey: input.public_key,
    })
    return Response.json(
      { certificate: issued.certificates[0]!.certificate },
      { headers: { "cache-control": "no-store" } }
    )
  } catch (error) {
    if (error instanceof SshSignerRefused) {
      return Response.json(
        { error: "Certificate logins are off" },
        { status: 403 }
      )
    }
    return Response.json({ error: "Try again later" }, { status: 503 })
  }
}
