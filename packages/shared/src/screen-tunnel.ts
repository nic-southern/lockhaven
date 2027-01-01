import { z } from "zod"

import { compareSemver } from "./fleet"

/** First agent that can share its screen through SSH. */
export const SCREEN_TUNNEL_MIN_AGENT_VERSION = "0.7.0"

/**
 * How a device's screen is reached. `tunnel` goes through SSH and leaves the
 * VNC port as it is. `local` also keeps VNC off the network, so SSH is the
 * only way in and the screen needs no password of its own.
 */
export const screenTunnelModes = ["off", "tunnel", "local"] as const
export type ScreenTunnelMode = (typeof screenTunnelModes)[number]
export const screenTunnelModeSchema = z.enum(screenTunnelModes)

/** The only port Hub's firewall opens for screens that go through SSH. */
export const SCREEN_TUNNEL_SSH_PORT = 22
/** Where a screen certificate may connect to on the device itself. */
export const SCREEN_TUNNEL_TARGET = "127.0.0.1:5900"

const hostKeySchema = z
  .string()
  .max(1200)
  .regex(/^[a-z0-9@.-]+ [A-Za-z0-9+/]+={0,2}$/)

export const checkInScreenTunnelSchema = z.object({
  port: z.number().int().min(1).max(65535),
  host_keys: z.array(hostKeySchema).min(1).max(8),
  local_only: z.boolean(),
  no_password: z.boolean(),
})

/** What the agent last said about reaching its screen through SSH. */
export type ScreenTunnelReport = {
  port: number
  hostKeys: string[]
  localOnly: boolean
  noPassword: boolean
}

export function screenTunnelReport(
  input: z.infer<typeof checkInScreenTunnelSchema> | undefined
): ScreenTunnelReport | null {
  return input
    ? {
        port: input.port,
        hostKeys: input.host_keys,
        localOnly: input.local_only,
        noPassword: input.no_password,
      }
    : null
}

/** The name a device answers to in a certificate that only opens its screen. */
export function sshScreenPrincipal(deviceId: string) {
  return `lockhaven-screen:${deviceId.toLowerCase()}`
}

export function deviceSupportsScreenTunnel(device: {
  osFamily: string | null | undefined
  agentVersion: string | null | undefined
}) {
  return (
    (device.osFamily ?? "").toLowerCase() === "linux" &&
    Boolean(device.agentVersion) &&
    compareSemver(device.agentVersion, SCREEN_TUNNEL_MIN_AGENT_VERSION) >= 0
  )
}

type ScreenTunnelDevice = {
  sshCertificatesEnabled: boolean
  sshCertificateStatus: string | null
  screenTunnelMode: ScreenTunnelMode
  screenTunnel: ScreenTunnelReport | null
}

/** Whether a device's screen can be opened through SSH right now. */
export function screenTunnelReady(device: ScreenTunnelDevice) {
  return (
    device.screenTunnelMode !== "off" &&
    device.sshCertificatesEnabled &&
    device.sshCertificateStatus === "ready" &&
    device.screenTunnel?.port === SCREEN_TUNNEL_SSH_PORT
  )
}

/** Whether VNC answers only on the device, so nothing else can connect. */
export function screenIsLocalOnly(device: {
  screenTunnel: ScreenTunnelReport | null
}) {
  return device.screenTunnel?.localOnly === true
}

export const SCREEN_NEEDS_SSH_MESSAGE =
  "This screen only opens through SSH. Use the browser or the app."

/** A VNC session whose open port is the SSH server's. */
export function isScreenTunnelSession(session: {
  serviceType: string
  port: number
}) {
  return (
    session.serviceType === "vnc" && session.port === SCREEN_TUNNEL_SSH_PORT
  )
}
