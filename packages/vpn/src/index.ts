import { generateKeyPairSync } from "node:crypto"

import { z } from "zod"

import type { DeviceStatus, ServiceType } from "@nms/shared"

export const vpnConfigSchema = z.object({
  serverPublicKey: z.string().min(1),
  endpoint: z.string().min(1),
  allowedIps: z.array(z.string().min(1)),
  persistentKeepalive: z.number().int().positive().default(25),
})

export const ADMIN_VPN_OVERLAY_CIDR = "10.80.0.0/16"
export const ADMIN_VPN_POOL_CIDR = "10.80.100.0/24"

export function normalizeDeviceFamily(osFamily: string) {
  const family = osFamily.toLowerCase()

  if (family.includes("windows")) {
    return "windows"
  }

  if (family.includes("android")) {
    return "android"
  }

  if (family.includes("mac")) {
    return "macos"
  }

  if (family.includes("linux")) {
    return "linux"
  }

  return "general"
}

const allocationPools = {
  general: { subnet: "10.80.10", start: 11, end: 254 },
  windows: { subnet: "10.80.20", start: 11, end: 254 },
  linux: { subnet: "10.80.30", start: 11, end: 254 },
  macos: { subnet: "10.80.40", start: 11, end: 254 },
  lab: { subnet: "10.80.50", start: 11, end: 254 },
  android: { subnet: "10.80.60", start: 11, end: 254 },
  admin: { subnet: "10.80.100", start: 11, end: 254 },
  updates: { subnet: "10.80.200", start: 11, end: 254 },
} as const

export type AllocationPool = keyof typeof allocationPools

export function pickVpnAllocationPool(osFamily: string): AllocationPool {
  const family = normalizeDeviceFamily(osFamily)
  if (family in allocationPools) {
    return family as AllocationPool
  }
  return "general"
}

export function normalizeVpnIpv4(value: string) {
  return value.trim().split("/")[0]
}

function normalizeIpList(values: string[]) {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))]
}

function ensureHostRoute(value: string) {
  const ip = normalizeVpnIpv4(value)
  return value.includes("/") ? value.trim() : `${ip}/32`
}

function ensureInterfaceAddress(value: string) {
  const trimmed = value.trim()
  if (trimmed.includes("/")) {
    return trimmed
  }
  return trimmed.includes(":") ? `${trimmed}/128` : `${trimmed}/32`
}

export function allocateVpnIpv4(
  existingIps: string[],
  osFamilyOrOptions: string | { pool: AllocationPool }
) {
  const poolName =
    typeof osFamilyOrOptions === "string"
      ? pickVpnAllocationPool(osFamilyOrOptions)
      : osFamilyOrOptions.pool
  const pool = allocationPools[poolName]
  const occupiedIps = new Set(existingIps.map(normalizeVpnIpv4))

  for (let lastOctet = pool.start; lastOctet <= pool.end; lastOctet += 1) {
    const candidate = `${pool.subnet}.${lastOctet}/32`
    if (!occupiedIps.has(normalizeVpnIpv4(candidate))) {
      return candidate
    }
  }

  throw new Error(`No available VPN IPs in pool ${pool.subnet}`)
}

export function generateWireGuardKeyPair() {
  const { privateKey, publicKey } = generateKeyPairSync("x25519")
  const privateKeyDer = privateKey.export({ type: "pkcs8", format: "der" })
  const publicKeyDer = publicKey.export({ type: "spki", format: "der" })

  return {
    privateKey: Buffer.from(privateKeyDer).subarray(-32).toString("base64"),
    publicKey: Buffer.from(publicKeyDer).subarray(-32).toString("base64"),
  }
}

export function buildClientAllowedIps(args: {
  serverIp: string
  routePolicyRoutes?: string[]
  includeUpdates?: boolean
}) {
  const allowedIps = [
    `${normalizeVpnIpv4(args.serverIp)}/32`,
    ...(args.routePolicyRoutes ?? []),
  ]

  if (args.includeUpdates) {
    allowedIps.push("10.80.200.0/24")
  }

  return normalizeIpList(allowedIps)
}

export function buildAdminClientAllowedIps() {
  return [ADMIN_VPN_OVERLAY_CIDR]
}

export function buildServerPeerAllowedIps(args: {
  vpnIp: string
  routePolicyRoutes?: string[]
}) {
  return normalizeIpList([args.vpnIp, ...(args.routePolicyRoutes ?? [])])
}

export function buildClientConfig({
  privateKey,
  vpnIp,
  serverIp,
  serverPublicKey,
  endpoint,
  includeUpdates = false,
  allowedIps,
  dns,
}: {
  privateKey: string
  vpnIp: string
  serverIp: string
  serverPublicKey: string
  endpoint: string
  includeUpdates?: boolean
  allowedIps?: string[]
  /** UniFi VPN Client import requires a single Interface DNS IP. */
  dns?: string
}) {
  const peerAllowedIps =
    allowedIps ??
    buildClientAllowedIps({
      serverIp,
      includeUpdates,
    })

  const interfaceDns = dns?.trim() ?? ""

  // Phone WireGuard import accepts only Interface and Peer, and only the
  // keys below. wg-quick script keys (PostUp, PostDown, PreUp, PreDown,
  // SaveConfig, Table) and extra sections are rejected.
  return [
    "[Interface]",
    `Address = ${ensureInterfaceAddress(vpnIp)}`,
    `PrivateKey = ${privateKey.trim()}`,
    ...(interfaceDns ? [`DNS = ${interfaceDns}`] : []),
    "",
    "[Peer]",
    `PublicKey = ${serverPublicKey.trim()}`,
    `Endpoint = ${endpoint.trim()}`,
    `AllowedIPs = ${peerAllowedIps.join(", ")}`,
    "PersistentKeepalive = 25",
    "",
  ].join("\n")
}

export function buildAdminClientConfig(args: {
  privateKey: string
  vpnIp: string
  serverPublicKey: string
  endpoint: string
}) {
  return buildClientConfig({
    privateKey: args.privateKey,
    vpnIp: args.vpnIp,
    serverIp: "10.80.0.1",
    serverPublicKey: args.serverPublicKey,
    endpoint: args.endpoint,
    allowedIps: buildAdminClientAllowedIps(),
  })
}

export function buildAddPeerCommand(args: {
  publicKey: string
  allowedIps: string[]
}) {
  return [
    "add-peer",
    "--public-key",
    args.publicKey,
    "--allowed-ips",
    args.allowedIps.join(", "),
  ]
}

export function buildRemovePeerCommand(args: { publicKey: string }) {
  return ["remove-peer", "--public-key", args.publicKey]
}

export type AdminForwardRule = {
  sourceIp: string
  destinationIps: string[]
}

export type AdminVpnPeerAccessProfile = {
  id: string
  userId: string
  organizationId: string
  vpnIpv4: string
  serverPeerEnabled: boolean
  revokedAt: Date | string | null
  allowSameUserAccess: boolean
}

function isActiveAdminVpnProfile(profile: AdminVpnPeerAccessProfile) {
  return profile.serverPeerEnabled && !profile.revokedAt
}

/**
 * Destinations on other admin VPN profiles owned by the same user that opted
 * into same-user access. Used so desktop/laptop tunnels can reach each other.
 */
export function sameUserPeerDestinationIps(
  source: AdminVpnPeerAccessProfile,
  profiles: AdminVpnPeerAccessProfile[]
) {
  if (!isActiveAdminVpnProfile(source)) {
    return [] as string[]
  }

  const destinations: string[] = []
  for (const profile of profiles) {
    if (profile.id === source.id) {
      continue
    }
    if (!isActiveAdminVpnProfile(profile)) {
      continue
    }
    if (profile.userId !== source.userId) {
      continue
    }
    if (profile.organizationId !== source.organizationId) {
      continue
    }
    if (!profile.allowSameUserAccess) {
      continue
    }
    destinations.push(normalizeVpnIpv4(String(profile.vpnIpv4)))
  }

  return destinations
}

/** One port on one device, open to one tunnel until `expiresAt`. */
export type FirewallSession = {
  sourceIp: string
  destinationIp: string
  port: number
  expiresAt: Date
}

/** The firewall holds each opening once, so overlapping sessions merge. */
function sessionArguments(sessions: FirewallSession[]) {
  const expiries = new Map<string, number>()
  for (const session of sessions) {
    const key = `${normalizeVpnIpv4(session.sourceIp)}=${normalizeVpnIpv4(session.destinationIp)}:${session.port}`
    const expiry = Math.floor(session.expiresAt.getTime() / 1000)
    expiries.set(key, Math.max(expiry, expiries.get(key) ?? 0))
  }
  return [...expiries]
    .sort(([left], [right]) => left.localeCompare(right))
    .flatMap(([key, expiry]) => ["--session", `${key}@${expiry}`])
}

/**
 * `adminForwards` open every port on a device without a session, and each new
 * connection through one is logged as unprovisioned. `peerForwards` connect a
 * person's own tunnels to each other. `sessions` carry absolute end times, so
 * applying the same command again never lengthens one.
 */
export function buildSyncFirewallCommand(args: {
  allowedRoutes: string[]
  adminForwards?: AdminForwardRule[]
  peerForwards?: AdminForwardRule[]
  sessions?: FirewallSession[]
  snatTo?: string
  /** Keep containers other than the worker and session gateway off the tunnel. */
  restrictContainers?: boolean
}) {
  const command = [
    "sync-firewall",
    "--allowed-routes",
    args.allowedRoutes.join(", "),
  ]

  for (const [flag, forwards] of [
    ["--admin-forward", args.adminForwards ?? []],
    ["--peer-forward", args.peerForwards ?? []],
  ] as const) {
    for (const forward of forwards) {
      const destinations = normalizeIpList(
        forward.destinationIps.map(ensureHostRoute)
      )
      if (destinations.length === 0) {
        continue
      }

      command.push(
        flag,
        `${normalizeVpnIpv4(forward.sourceIp)}=${destinations.join(",")}`
      )
    }
  }

  command.push(...sessionArguments(args.sessions ?? []))

  if (args.snatTo) {
    command.push("--snat-to", normalizeVpnIpv4(args.snatTo))
  }

  if (args.restrictContainers) {
    command.push("--restrict-containers")
  }

  return command
}

export type WgPeerStats = {
  publicKey: string
  presharedKey: string
  endpoint: string
  allowedIps: string[]
  latestHandshakeAt: Date | null
  rxBytes: number
  txBytes: number
  persistentKeepalive: number
}

export function parseWgDump(dump: string) {
  const lines = dump.trim().split("\n").filter(Boolean)
  const peers: WgPeerStats[] = []

  for (const line of lines.slice(1)) {
    const [
      publicKey,
      presharedKey,
      endpoint,
      allowedIps,
      latestHandshake,
      rxBytes,
      txBytes,
      persistentKeepalive,
    ] = line.split("\t")

    peers.push({
      publicKey,
      presharedKey,
      endpoint,
      allowedIps: allowedIps ? allowedIps.split(",") : [],
      latestHandshakeAt:
        latestHandshake && latestHandshake !== "0"
          ? new Date(Number(latestHandshake) * 1000)
          : null,
      rxBytes: Number(rxBytes ?? 0),
      txBytes: Number(txBytes ?? 0),
      persistentKeepalive: Number(persistentKeepalive ?? 0),
    })
  }

  return peers
}

export function deriveDeviceStatus(args: {
  handshakeAt: Date | null
  serviceReachable: boolean
  revoked: boolean
}): DeviceStatus {
  if (args.revoked) {
    return "revoked"
  }

  if (!args.handshakeAt) {
    return "offline"
  }

  const recentEnough = Date.now() - args.handshakeAt.getTime() < 3 * 60 * 1000
  if (!recentEnough) {
    return "offline"
  }

  return args.serviceReachable ? "service_online" : "vpn_online"
}

export function serviceTypeToPort(serviceType: ServiceType) {
  switch (serviceType) {
    case "vnc":
      return 5900
    case "rdp":
      return 3389
    case "ssh":
      return 22
    case "winrm_https":
      return 5986
    default:
      return 5900
  }
}

export * from "./transitions"

export * from "./flows"
