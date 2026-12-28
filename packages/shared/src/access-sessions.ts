import { z } from "zod"

import type { ServiceType } from "./domain"

/**
 * A timed session opens one port on one device to one of a person's own
 * tunnels until `expiresAt`. Callers must treat `expiresAt` as the source of
 * truth even if a stored status has not been updated yet.
 */

export const ACCESS_SESSION_DEFAULT_MINUTES = 60
export const ACCESS_SESSION_MAX_MINUTES = 4 * 60

/** Limits for one session that covers several devices, or infrastructure. */
export const ACCESS_SESSION_SHORT_DEFAULT_MINUTES = 30
export const ACCESS_SESSION_SHORT_MAX_MINUTES = 2 * 60

export const ACCESS_SESSION_MAX_DEVICES = 500

export const accessSessionStatuses = ["active", "expired", "ended"] as const
export type AccessSessionStatus = (typeof accessSessionStatuses)[number]

export const accessSessionSources = ["console", "claude"] as const
export type AccessSessionSource = (typeof accessSessionSources)[number]
export const accessSessionSourceSchema = z.enum(accessSessionSources)

export type AccessSessionView = {
  status: string
  expiresAt: Date
  endedAt: Date | null
}

export function accessSessionIsLive(session: AccessSessionView, now: Date) {
  if (session.status !== "active" || session.endedAt) return false
  return session.expiresAt.getTime() > now.getTime()
}

/** Several devices, or any infrastructure device, get the shorter limits. */
export function accessSessionLimits(input: {
  deviceCount: number
  infrastructure: boolean
}) {
  return input.deviceCount > 1 || input.infrastructure
    ? {
        defaultMinutes: ACCESS_SESSION_SHORT_DEFAULT_MINUTES,
        maxMinutes: ACCESS_SESSION_SHORT_MAX_MINUTES,
      }
    : {
        defaultMinutes: ACCESS_SESSION_DEFAULT_MINUTES,
        maxMinutes: ACCESS_SESSION_MAX_MINUTES,
      }
}

export function resolveAccessSessionMinutes(
  minutes: number | null | undefined,
  limits: { defaultMinutes: number; maxMinutes: number }
): { ok: true; minutes: number } | { ok: false; message: string } {
  if (minutes == null) return { ok: true, minutes: limits.defaultMinutes }
  if (
    !Number.isInteger(minutes) ||
    minutes < 1 ||
    minutes > limits.maxMinutes
  ) {
    return {
      ok: false,
      message: `Choose a duration up to ${limits.maxMinutes / 60} hours.`,
    }
  }
  return { ok: true, minutes }
}

/**
 * New end time for an extension, or `null` when the session is already as
 * long as it may be. An extension never shortens a session.
 */
export function extendedAccessSessionExpiry(input: {
  now: Date
  minutes: number
  expiresAt: Date
  maxExpiresAt: Date
}) {
  const next = Math.min(
    input.now.getTime() + input.minutes * 60_000,
    input.maxExpiresAt.getTime()
  )
  return next > input.expiresAt.getTime() ? new Date(next) : null
}

/** A tunnel with a handshake inside this window counts as connected. */
export const ADMIN_TUNNEL_FRESH_MS = 3 * 60 * 1000

export type AccessSessionTunnel = {
  id: string
  organizationId: string
  lastHandshakeAt: Date | null
}

/**
 * The tunnel a session applies to when the person did not name one: the only
 * one they have, or the only one connected right now.
 */
export function chooseAccessSessionTunnel<T extends AccessSessionTunnel>(
  tunnels: readonly T[],
  now: Date
): { ok: true; tunnel: T } | { ok: false; message: string } {
  if (tunnels.length === 0) {
    return {
      ok: false,
      message: "Create an admin VPN profile before starting a session.",
    }
  }
  if (tunnels.length === 1) return { ok: true, tunnel: tunnels[0] }
  const connected = tunnels.filter(
    (tunnel) =>
      tunnel.lastHandshakeAt &&
      now.getTime() - tunnel.lastHandshakeAt.getTime() < ADMIN_TUNNEL_FRESH_MS
  )
  if (connected.length === 1) return { ok: true, tunnel: connected[0] }
  return { ok: false, message: "Choose which of your tunnels to connect from." }
}

export type TunnelSessionRow = AccessSessionView & {
  adminProfileId: string
  organizationId: string
  vpnIpv4: string
  port: number
  reachable: boolean
}

/** Live sessions for one tunnel, as the ports to open on each device. */
export function liveTunnelSessions(input: {
  sessions: readonly TunnelSessionRow[]
  adminProfileId: string
  organizationId: string
  now: Date
}) {
  return input.sessions
    .filter(
      (session) =>
        session.adminProfileId === input.adminProfileId &&
        session.organizationId === input.organizationId &&
        session.reachable &&
        accessSessionIsLive(session, input.now)
    )
    .map((session) => ({
      destinationIp: session.vpnIpv4,
      port: session.port,
      expiresAt: session.expiresAt,
    }))
}

/** Service types a timed session can open from a person's own tunnel. */
export const accessSessionServiceTypes = [
  "ssh",
  "vnc",
  "rdp",
] as const satisfies readonly ServiceType[]
export type AccessSessionServiceType =
  (typeof accessSessionServiceTypes)[number]
export const accessSessionServiceTypeSchema = z.enum(accessSessionServiceTypes)

/** Published when a session starts, changes or ends so ports follow at once. */
export const ACCESS_CHANGED_CHANNEL = "lockhaven:access-changed"
