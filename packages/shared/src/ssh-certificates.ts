import { z } from "zod"

import { compareSemver } from "./fleet"
import {
  checkInScreenTunnelSchema,
  type ScreenTunnelMode,
} from "./screen-tunnel"

/** First agent that can set up certificate logins. */
export const SSH_CERTIFICATE_MIN_AGENT_VERSION = "0.4.0"

/** How long a browser session's login certificate is accepted. */
export const SSH_BROWSER_CERTIFICATE_MINUTES = 60
/**
 * How long Hub's screen gateway has to sign in. It keeps that one connection
 * for the whole session.
 */
export const SSH_SCREEN_CERTIFICATE_MINUTES = 2
/** How long an agent has to try its own login. */
export const SSH_TEST_CERTIFICATE_MINUTES = 2

/** What an agent reports after it tried the setup. */
export const sshCertificateStatuses = [
  "ready",
  "failed",
  "unsupported",
  "off",
] as const
export type SshCertificateStatus = (typeof sshCertificateStatuses)[number]

export const checkInSshCertificatesSchema = z.object({
  status: z.enum(sshCertificateStatuses),
  detail: z.string().trim().max(200).optional(),
  screen: checkInScreenTunnelSchema.optional(),
})

/** The name a device answers to in a certificate. */
export function sshDevicePrincipal(deviceId: string) {
  return `lockhaven-device:${deviceId.toLowerCase()}`
}

export const sshLoginUserSchema = z
  .string()
  .regex(/^[a-z_][a-z0-9_-]{0,31}$/, "Use a plain account name.")

export function deviceSupportsSshCertificates(device: {
  osFamily: string | null | undefined
  agentVersion: string | null | undefined
}) {
  return (
    (device.osFamily ?? "").toLowerCase() === "linux" &&
    Boolean(device.agentVersion) &&
    compareSemver(device.agentVersion, SSH_CERTIFICATE_MIN_AGENT_VERSION) >= 0
  )
}

/** Certificates and keys are single lines; the signer checks them fully. */
export const sshPublicKeyLineSchema = z
  .string()
  .trim()
  .min(1)
  .max(1000)
  .regex(/^ssh-ed25519 \S+( [^\r\n]*)?$/, "Use an ssh-ed25519 public key.")

/** What Hub asks the signer for. The signer looks up the rest itself. */
export const sshSignRequestSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("access"),
    groupId: z.string().uuid(),
    userId: z.string().min(1),
    publicKey: sshPublicKeyLineSchema,
  }),
  z.object({
    kind: z.literal("browser"),
    remoteSessionId: z.string().uuid(),
    publicKey: sshPublicKeyLineSchema,
  }),
  z.object({
    kind: z.literal("browser_screen"),
    remoteSessionId: z.string().uuid(),
    publicKey: sshPublicKeyLineSchema,
  }),
  z.object({
    kind: z.literal("device_test"),
    deviceId: z.string().uuid(),
    publicKey: sshPublicKeyLineSchema,
  }),
])
export type SshSignRequest = z.infer<typeof sshSignRequestSchema>

export const sshSignResponseSchema = z.object({
  certificates: z
    .array(
      z.object({
        certificate: z.string().min(1),
        serial: z.string().min(1),
        deviceIds: z.array(z.string().uuid()).min(1),
      })
    )
    .min(1),
  fingerprint: z.string().min(1),
  expiresAt: z.coerce.date(),
  loginUsers: z.array(sshLoginUserSchema).min(1),
})
export type SshSignResponse = z.infer<typeof sshSignResponseSchema>

/** Which authorities devices trust, and which accounts accept them. */
export const sshTrustSchema = z.object({
  trustedKeys: z.array(z.string().min(1)).min(1).max(4),
  loginUsers: z.array(sshLoginUserSchema).min(1).max(8),
})
export type SshTrust = z.infer<typeof sshTrustSchema>

/**
 * SSH part of a check-in response. Nothing is sent for devices that were never
 * turned on, and nothing when the signer is unreachable, so an outage never
 * changes a device.
 */
export function hubSshCertificateSettings(input: {
  enabled: boolean
  status: string | null
  trust: SshTrust | null
  screen?: ScreenTunnelMode
}) {
  if (input.enabled) {
    if (!input.trust) return undefined
    return {
      enabled: true as const,
      trusted_keys: input.trust.trustedKeys,
      login_users: input.trust.loginUsers,
      ...(input.screen && input.screen !== "off"
        ? { screen: input.screen }
        : {}),
    }
  }
  return input.status && input.status !== "off"
    ? { enabled: false as const }
    : undefined
}
export type HubSshCertificateSettings = NonNullable<
  ReturnType<typeof hubSshCertificateSettings>
>
