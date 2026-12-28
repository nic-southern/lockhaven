import { z } from "zod"

import { serialsMatch } from "./agent-attach"
import { hostnamesMatch, serviceTypes } from "./domain"

export const JOIN_REQUEST_MINUTES = 60
/** How long an approved device has to finish before it needs a new code. */
export const JOIN_APPROVAL_MINUTES = 60
export const JOIN_POLL_SECONDS = 5

/** No vowels and no look-alikes, so a code can be read out loud. */
export const JOIN_CODE_ALPHABET = "BCDFGHJKLMNPQRSTVWXZ"
export const JOIN_CODE_LENGTH = 8

/** `randomIndex(n)` returns a uniform integer below `n`. */
export function createJoinCode(randomIndex: (max: number) => number) {
  let code = ""
  for (let i = 0; i < JOIN_CODE_LENGTH; i += 1) {
    code += JOIN_CODE_ALPHABET[randomIndex(JOIN_CODE_ALPHABET.length)]
  }
  return code
}

/** Accepts a code however it was typed; null when it can't be one. */
export function normalizeJoinCode(value: string) {
  const code = value.toUpperCase().replace(/[^A-Z0-9]/g, "")
  if (code.length !== JOIN_CODE_LENGTH) return null
  return [...code].every((char) => JOIN_CODE_ALPHABET.includes(char))
    ? code
    : null
}

export function formatJoinCode(code: string) {
  return `${code.slice(0, 4)}-${code.slice(4)}`
}

const label = (max: number) => z.string().trim().min(1).max(max)

export const deviceJoinRequestSchema = z.object({
  /** Made on the device; approval turns it into its enrollment token. */
  secret: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  hostname: label(253),
  os_family: label(40),
  os_version: label(120),
  architecture: label(40),
  serial_number: label(120),
  manufacturer: z.string().trim().max(120).optional(),
  model: z.string().trim().max(120).optional(),
  agent_version: z.string().trim().max(40).optional(),
  service_types: z.array(z.enum(serviceTypes)).max(serviceTypes.length),
})
export type DeviceJoinRequest = z.infer<typeof deviceJoinRequestSchema>

export const deviceJoinStatusSchema = deviceJoinRequestSchema.pick({
  secret: true,
})

export type DeviceJoinState = "pending" | "approved" | "declined" | "expired"

/**
 * An approval covers the device the approver saw: the same machine, replacing
 * the same listing or none.
 */
export function joinCoversEnrollment(
  join:
    | {
        status: string
        hostname: string
        serialNumber: string
        osFamily: string
        replacesDeviceId: string | null
      }
    | undefined,
  enrollment: {
    hostname: string
    serialNumber: string
    osFamily: string
    deviceId: string | null
  }
) {
  return (
    join !== undefined &&
    join.status === "approved" &&
    hostnamesMatch(join.hostname, enrollment.hostname) &&
    serialsMatch(join.serialNumber, enrollment.serialNumber) &&
    join.osFamily === enrollment.osFamily &&
    join.replacesDeviceId === enrollment.deviceId
  )
}
