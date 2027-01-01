import { and, eq, gt, inArray, isNull, ne } from "drizzle-orm"

import {
  accessSessions,
  devices,
  managementServices,
  remoteSessions,
  user,
} from "@nms/db"
import {
  parseSshAuthorityPublicKey,
  signSshUserCertificate,
  SSH_CERTIFICATE_MAX_PRINCIPALS,
  type SshCertificateAuthority,
} from "@nms/remote-access"
import {
  isScreenTunnelSession,
  SSH_BROWSER_CERTIFICATE_MINUTES,
  SSH_SCREEN_CERTIFICATE_MINUTES,
  SSH_TEST_CERTIFICATE_MINUTES,
  sshDevicePrincipal,
  sshScreenPrincipal,
  type SshSignRequest,
  type SshSignResponse,
  type SshTrust,
} from "@nms/shared"

import type { ApiContext } from "./context"

/**
 * Decides what may be signed. This runs in the signer service, apart from the
 * Console, and reads the session itself instead of trusting its caller about
 * devices or times.
 */

/** A browser session asks for its certificate while it is being created. */
const BROWSER_REQUEST_WINDOW_MS = 2 * 60_000
/** Covers a device whose clock runs a little behind. */
const CLOCK_ALLOWANCE_MS = 5 * 60_000

export type SshSignerSettings = {
  authority: SshCertificateAuthority
  /** Address devices see for Hub tunnels, such as `10.80.0.1/32`. */
  sourceAddresses: string[]
  loginUsers: string[]
  /** Extra authority devices trust, kept offline. */
  recoveryPublicKey?: string | null
}

/** A request that no live session or enabled device supports. */
export class SshSignRefusal extends Error {}

type Grant = {
  deviceIds: string[]
  keyId: string
  validBefore: Date
  sourceAddresses: string[]
  forceCommand?: string
  /** Only opens the screen. The device holds such a login to that. */
  screen?: boolean
}

export function sshTrust(settings: SshSignerSettings): SshTrust {
  const trustedKeys = [settings.authority.publicKey, settings.recoveryPublicKey]
    .filter((key): key is string => Boolean(key))
    .map((key) => {
      const parsed = parseSshAuthorityPublicKey(key)
      if (!parsed) throw new Error("Unsupported trusted key")
      return parsed.publicKey
    })
  return { trustedKeys, loginUsers: settings.loginUsers }
}

/** Only characters that are safe in a login log. */
function keyId(kind: string, id: string, person: string) {
  return `lockhaven ${kind} ${id} ${person.replace(/[^A-Za-z0-9@._+-]/g, "_")}`
}

async function accessGrant(
  db: ApiContext["db"],
  request: Extract<SshSignRequest, { kind: "access" }>,
  now: Date
): Promise<Grant> {
  const live = await db
    .select({
      deviceId: accessSessions.deviceId,
      expiresAt: accessSessions.expiresAt,
      serviceType: accessSessions.serviceType,
      port: accessSessions.port,
      screenTunnelMode: devices.screenTunnelMode,
      email: user.email,
    })
    .from(accessSessions)
    .innerJoin(devices, eq(devices.id, accessSessions.deviceId))
    .innerJoin(user, eq(user.id, accessSessions.userId))
    .where(
      and(
        eq(accessSessions.groupId, request.groupId),
        eq(accessSessions.userId, request.userId),
        inArray(accessSessions.serviceType, ["ssh", "vnc"]),
        eq(accessSessions.status, "active"),
        gt(accessSessions.expiresAt, now),
        eq(devices.sshCertificatesEnabled, true),
        eq(user.status, "active"),
        isNull(user.disabledAt)
      )
    )
  const rows = live.filter(
    (row) =>
      row.serviceType === "ssh" ||
      (isScreenTunnelSession(row) && row.screenTunnelMode !== "off")
  )
  const [first] = rows
  if (!first) throw new SshSignRefusal("No live session covers these devices")
  return {
    deviceIds: [...new Set(rows.map((row) => row.deviceId))].sort(),
    keyId: keyId("session", request.groupId, first.email),
    validBefore: new Date(
      Math.min(...rows.map((row) => row.expiresAt.getTime()))
    ),
    sourceAddresses: [],
    screen: rows.some((row) => row.serviceType === "vnc"),
  }
}

async function browserGrant(
  db: ApiContext["db"],
  request: Extract<SshSignRequest, { kind: "browser" | "browser_screen" }>,
  now: Date
): Promise<Grant> {
  const screen = request.kind === "browser_screen"
  const [row] = await db
    .select({ deviceId: remoteSessions.deviceId, email: user.email })
    .from(remoteSessions)
    .innerJoin(devices, eq(devices.id, remoteSessions.deviceId))
    .innerJoin(user, eq(user.id, remoteSessions.adminUserId))
    .innerJoin(
      managementServices,
      eq(managementServices.id, remoteSessions.managementServiceId)
    )
    .where(
      and(
        eq(remoteSessions.id, request.remoteSessionId),
        eq(remoteSessions.status, "starting"),
        isNull(remoteSessions.endedAt),
        gt(
          remoteSessions.startedAt,
          new Date(now.getTime() - BROWSER_REQUEST_WINDOW_MS)
        ),
        eq(managementServices.serviceType, screen ? "vnc" : "ssh"),
        screen ? ne(devices.screenTunnelMode, "off") : undefined,
        eq(managementServices.deviceId, remoteSessions.deviceId),
        eq(devices.sshCertificatesEnabled, true),
        eq(user.status, "active"),
        isNull(user.disabledAt)
      )
    )
  if (!row) throw new SshSignRefusal("No new browser session matches")
  return {
    deviceIds: [row.deviceId],
    keyId: keyId("browser", request.remoteSessionId, row.email),
    validBefore: new Date(
      now.getTime() +
        (screen
          ? SSH_SCREEN_CERTIFICATE_MINUTES
          : SSH_BROWSER_CERTIFICATE_MINUTES) *
          60_000
    ),
    sourceAddresses: [],
    screen,
  }
}

async function deviceTestGrant(
  db: ApiContext["db"],
  request: Extract<SshSignRequest, { kind: "device_test" }>,
  now: Date
): Promise<Grant> {
  const [device] = await db
    .select({ id: devices.id })
    .from(devices)
    .where(
      and(
        eq(devices.id, request.deviceId),
        eq(devices.sshCertificatesEnabled, true)
      )
    )
  if (!device) throw new SshSignRefusal("This device is not turned on")
  return {
    deviceIds: [device.id],
    keyId: keyId("check", device.id, "agent"),
    validBefore: new Date(
      now.getTime() + SSH_TEST_CERTIFICATE_MINUTES * 60_000
    ),
    // The device may only log in to itself, and only to run `true`.
    sourceAddresses: ["127.0.0.1/32"],
    forceCommand: "true",
  }
}

export async function signSshRequest(
  db: ApiContext["db"],
  settings: SshSignerSettings,
  request: SshSignRequest,
  now = new Date()
): Promise<SshSignResponse> {
  const grant =
    request.kind === "access"
      ? await accessGrant(db, request, now)
      : request.kind === "browser" || request.kind === "browser_screen"
        ? await browserGrant(db, request, now)
        : await deviceTestGrant(db, request, now)

  const certificates: SshSignResponse["certificates"] = []
  let fingerprint = ""
  for (
    let index = 0;
    index < grant.deviceIds.length;
    index += SSH_CERTIFICATE_MAX_PRINCIPALS
  ) {
    const deviceIds = grant.deviceIds.slice(
      index,
      index + SSH_CERTIFICATE_MAX_PRINCIPALS
    )
    const issued = await signSshUserCertificate(settings.authority, {
      publicKey: request.publicKey,
      keyId: grant.keyId,
      principals: deviceIds.map(
        grant.screen ? sshScreenPrincipal : sshDevicePrincipal
      ),
      validAfter: new Date(now.getTime() - CLOCK_ALLOWANCE_MS),
      validBefore: grant.validBefore,
      sourceAddresses:
        grant.sourceAddresses.length > 0
          ? grant.sourceAddresses
          : settings.sourceAddresses,
      forceCommand: grant.forceCommand,
      allow: grant.screen
        ? "forwarding"
        : grant.forceCommand
          ? "nothing"
          : "terminal",
    })
    fingerprint = issued.fingerprint
    certificates.push({
      certificate: issued.certificate,
      serial: issued.serial,
      deviceIds,
    })
  }
  return {
    certificates,
    fingerprint,
    expiresAt: grant.validBefore,
    loginUsers: settings.loginUsers,
  }
}
