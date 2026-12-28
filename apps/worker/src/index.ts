import "dotenv/config"

import { execFile } from "node:child_process"
import { promisify } from "node:util"
import net from "node:net"

import { type Job, Queue, Worker } from "bullmq"
import Redis from "ioredis"
import { inArray, isNotNull, lt, lte } from "drizzle-orm"

import {
  evaluateAfterHoursSites,
  evaluatePlaybooks,
  runLogExport,
  tryLinkDevicesToAssets,
} from "@nms/api-contract"
import {
  accessRequests,
  adminVpnProfiles,
  devices,
  eq,
  infrastructureAccessGrants,
  isNull,
  and,
  managementServices,
  remoteSessions,
  routePolicies,
  sql,
  vpnIdentities,
  vpnPeerSamples,
  deviceMetricsSamples,
} from "@nms/db"
import { db } from "@nms/db/client"
import {
  archivedDeviceIsPresent,
  archivedDeviceReturnSignal,
  adminForwardDeviceIps,
  PEER_FLAP_THRESHOLD,
  PEER_FLAP_WINDOW_MS,
  PEER_SAMPLE_INTERVAL_MS,
  DEVICE_METRICS_SAMPLE_RETENTION_DAYS,
  PEER_SAMPLE_RETENTION_DAYS,
  sessionRecordingRetentionDays,
} from "@nms/shared"
import {
  pruneSessionRecordingFiles,
  sessionRecordingRoot,
} from "@nms/shared/session-recording"
import {
  buildAddPeerCommand,
  buildRemovePeerCommand,
  buildServerPeerAllowedIps,
  buildSyncFirewallCommand,
  deriveDeviceStatus,
  endpointHost,
  evaluatePeer,
  isFlapping,
  normalizeEndpoint,
  parseWgDump,
  normalizeVpnIpv4,
  sameUserPeerDestinationIps,
  type AdminForwardRule,
  type PeerTransition,
  type WgPeerStats,
} from "@nms/vpn"

import {
  alertKeys,
  raiseAlert,
  resolveAlert,
  returnArchivedDeviceToService,
  syncArchivedDeviceAlerts,
} from "./alerts"
import { recordEvent } from "./audit"
import { runEscalateAlerts } from "./escalate"
import {
  FlowCursorStore,
  flowLogPath,
  ingestFlows,
  pruneConnectionHistory,
  rollupConnections,
} from "./flows"
import { JobHeartbeatStore } from "./heartbeats"
import { offlineAlertHours } from "./lifecycle"
import { processNotificationDeliveries } from "./notify"
import { PeerStateStore, type StoredPeerState } from "./peer-state"
import { sendReportSchedules } from "./report-schedules"
import { evaluateAgentVersions } from "./fleet"
import { evaluateVenueHealth } from "./venue-health"
import { evaluateWarranties } from "./warranties"
import { refreshRemoteSessions } from "./sessions"
import { SiteOpenStateRedisStore } from "./site-hours-state"
import { pruneUptimeHistory, rollupUptime } from "./uptime"

const execFileAsync = promisify(execFile)

const redisUrl = process.env.REDIS_URL ?? "redis://127.0.0.1:6379/0"
const vpnctlPath = process.env.VPNCTL_PATH ?? "/usr/local/sbin/vpnctl"
const vpnServerIp = process.env.VPN_SERVER_IP ?? "10.80.0.1"

const connection = new Redis(redisUrl, {
  maxRetriesPerRequest: null,
})

const peerStateStore = new PeerStateStore(connection)
const flowCursorStore = new FlowCursorStore(connection)
const heartbeatStore = new JobHeartbeatStore(connection)
const siteOpenStateStore = new SiteOpenStateRedisStore(connection)

type VpnctlResult =
  | { ok: true }
  | { ok: false; unavailable: boolean; message: string }

let warnedVpnctlMissing = false

async function readWireGuardDump() {
  try {
    const { stdout } = await execFileAsync(vpnctlPath, ["show-status"], {
      env: process.env,
    })
    return parseWgDump(stdout)
  } catch {
    return []
  }
}

async function invokeVpnctl(args: string[]): Promise<VpnctlResult> {
  try {
    await execFileAsync(vpnctlPath, args, {
      env: process.env,
    })
    return { ok: true }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code
    const unavailable = code === "ENOENT" || code === "EACCES"
    if (unavailable) {
      if (!warnedVpnctlMissing) {
        console.warn("vpnctl is not available on this host; skipping", {
          path: vpnctlPath,
        })
        warnedVpnctlMissing = true
      }
    } else {
      console.error("vpnctl failed", { args, error })
    }
    return {
      ok: false,
      unavailable,
      message: error instanceof Error ? error.message : String(error),
    }
  }
}

async function tcpReachable(host: string, port: number) {
  return await new Promise<boolean>((resolve) => {
    const socket = net.createConnection({ host, port })
    socket.once("connect", () => {
      socket.end()
      resolve(true)
    })
    socket.once("error", () => resolve(false))
    socket.setTimeout(2000, () => {
      socket.destroy()
      resolve(false)
    })
  })
}

const transitionEventType = {
  up: "vpn_peer_up",
  down: "vpn_peer_down",
  endpoint_changed: "vpn_endpoint_changed",
} as const

const transitionSampleReason = {
  up: "up",
  down: "down",
  endpoint_changed: "endpoint",
} as const

type TrackedIdentity = {
  id: string
  deviceId: string
  organizationId: string
  siteId: string | null
  displayName: string
  vpnIpv4: string
  archivedAt: Date | null
}

async function writePeerSample(args: {
  deviceId: string
  now: Date
  online: boolean
  endpoint: string | null
  lastHandshakeAt: Date | null
  rxBytes: number
  txBytes: number
  reason: string
}) {
  await db.insert(vpnPeerSamples).values({
    deviceId: args.deviceId,
    sampledAt: args.now,
    online: args.online,
    endpoint: args.endpoint,
    lastHandshakeAt: args.lastHandshakeAt,
    rxBytes: args.rxBytes,
    txBytes: args.txBytes,
    reason: args.reason,
  })
}

async function recordTransition(
  identity: TrackedIdentity,
  transition: PeerTransition,
  now: Date
) {
  await recordEvent({
    eventType: transitionEventType[transition.kind],
    organizationId: identity.organizationId,
    siteId: identity.siteId,
    deviceId: identity.deviceId,
    eventData: {
      vpnIpv4: identity.vpnIpv4,
      endpoint: transition.endpoint,
      endpointHost: endpointHost(transition.endpoint),
      previousEndpoint: transition.previousEndpoint,
      previousEndpointHost: endpointHost(transition.previousEndpoint),
      lastHandshakeAt: transition.lastHandshakeAt?.toISOString() ?? null,
      rxBytes: transition.rxBytes,
      txBytes: transition.txBytes,
    },
  })

  await writePeerSample({
    deviceId: identity.deviceId,
    now,
    online: transition.kind !== "down",
    endpoint: transition.endpoint,
    lastHandshakeAt: transition.lastHandshakeAt,
    rxBytes: transition.rxBytes,
    txBytes: transition.txBytes,
    reason: transitionSampleReason[transition.kind],
  })
}

/**
 * Compares this run's reading with the stored state, emits transition
 * events and samples, and keeps device alerts in step with what we saw.
 */
async function observePeer(args: {
  identity: TrackedIdentity
  peer: WgPeerStats | null
  previous: StoredPeerState | null
  now: Date
}): Promise<StoredPeerState> {
  const { identity, peer, previous, now } = args
  const evaluation = evaluatePeer({
    previous,
    peer,
    now,
    sampleIntervalMs: PEER_SAMPLE_INTERVAL_MS,
  })

  const recentTransitions = (previous?.recentTransitions ?? []).filter(
    (item) => now.getTime() - new Date(item).getTime() < PEER_FLAP_WINDOW_MS
  )

  for (const transition of evaluation.transitions) {
    await recordTransition(identity, transition, now)

    if (transition.kind === "up" || transition.kind === "down") {
      recentTransitions.push(now.toISOString())
    }

    if (transition.kind === "up") {
      if (!identity.archivedAt) {
        await resolveAlert(alertKeys.deviceOffline(identity.deviceId), {
          resolvedReason: "peer_up",
          endpoint: transition.endpoint,
        })
      }
    }

    if (transition.kind === "endpoint_changed" && !identity.archivedAt) {
      await raiseAlert({
        kind: "new_endpoint",
        dedupeKey: alertKeys.newEndpoint(identity.deviceId),
        organizationId: identity.organizationId,
        siteId: identity.siteId,
        deviceId: identity.deviceId,
        title: `${identity.displayName} is connecting from a new address`,
        detail: {
          device: identity.displayName,
          previousEndpoint: transition.previousEndpoint,
          previousEndpointHost: endpointHost(transition.previousEndpoint),
          endpoint: transition.endpoint,
          endpointHost: endpointHost(transition.endpoint),
        },
      })
    }
  }

  if (evaluation.transitions.length === 0 && evaluation.intervalSampleDue) {
    await writePeerSample({
      deviceId: identity.deviceId,
      now,
      online: evaluation.next.online,
      endpoint: evaluation.next.endpoint,
      lastHandshakeAt: peer?.latestHandshakeAt ?? null,
      rxBytes: evaluation.next.rxBytes,
      txBytes: evaluation.next.txBytes,
      reason: "interval",
    })
  }

  const flapping = isFlapping(
    recentTransitions.map((item) => new Date(item)),
    now,
    PEER_FLAP_THRESHOLD,
    PEER_FLAP_WINDOW_MS
  )
  if (flapping && !identity.archivedAt) {
    await raiseAlert({
      kind: "peer_flapping",
      mode: "condition",
      dedupeKey: alertKeys.peerFlapping(identity.deviceId),
      organizationId: identity.organizationId,
      siteId: identity.siteId,
      deviceId: identity.deviceId,
      title: `${identity.displayName} tunnel is flapping`,
      detail: {
        device: identity.displayName,
        transitions: recentTransitions.length,
        windowMinutes: PEER_FLAP_WINDOW_MS / 60_000,
      },
    })
  } else if (
    !identity.archivedAt &&
    recentTransitions.length === 0 &&
    previous?.recentTransitions.length
  ) {
    await resolveAlert(alertKeys.peerFlapping(identity.deviceId), {
      resolvedReason: "stable",
    })
  }

  const lastOnlineAt = evaluation.next.lastOnlineAt
    ? new Date(evaluation.next.lastOnlineAt)
    : null
  const offlineHours = await offlineAlertHours(
    identity.organizationId,
    identity.siteId
  )
  if (
    !identity.archivedAt &&
    !evaluation.next.online &&
    lastOnlineAt &&
    now.getTime() - lastOnlineAt.getTime() >= offlineHours * 60 * 60 * 1000
  ) {
    await raiseAlert({
      kind: "device_offline",
      mode: "condition",
      dedupeKey: alertKeys.deviceOffline(identity.deviceId),
      organizationId: identity.organizationId,
      siteId: identity.siteId,
      deviceId: identity.deviceId,
      title: `${identity.displayName} has been offline for more than ${offlineHours} hours`,
      detail: {
        device: identity.displayName,
        lastOnlineAt: lastOnlineAt.toISOString(),
        lastEndpoint: evaluation.next.endpoint,
      },
    })
  }

  return { ...evaluation.next, recentTransitions }
}

async function syncFirewall(command: string[]) {
  const previous = await peerStateStore.loadFirewall()
  const result = await invokeVpnctl(command)
  const now = new Date()

  if (result.ok) {
    if (previous && !previous.ok) {
      await recordEvent({
        eventType: "firewall_synced",
        eventData: { recoveredAfter: previous.changedAt },
      })
      await resolveAlert(alertKeys.firewallSync(), {
        resolvedReason: "sync_succeeded",
      })
    }
    if (!previous || !previous.ok) {
      await peerStateStore.saveFirewall({
        ok: true,
        lastError: null,
        changedAt: now.toISOString(),
      })
    }
    return
  }

  if (result.unavailable) {
    // Not a VPN host; nothing to enforce here.
    return
  }

  if (!previous || previous.ok) {
    await recordEvent({
      eventType: "firewall_sync_failed",
      eventData: { message: result.message },
    })
    await peerStateStore.saveFirewall({
      ok: false,
      lastError: result.message,
      changedAt: now.toISOString(),
    })
  }

  await raiseAlert({
    kind: "firewall_sync_failed",
    mode: "condition",
    dedupeKey: alertKeys.firewallSync(),
    detail: { message: result.message, lastAttemptAt: now.toISOString() },
  })
}

async function reconcileVpnPeers() {
  const now = new Date()
  const peers = await readWireGuardDump()
  const identities = await db
    .select({
      id: vpnIdentities.id,
      deviceId: vpnIdentities.deviceId,
      wireguardPublicKey: vpnIdentities.wireguardPublicKey,
      vpnIpv4: vpnIdentities.vpnIpv4,
      serverPeerEnabled: vpnIdentities.serverPeerEnabled,
      revokedAt: vpnIdentities.revokedAt,
      lastHandshakeAt: vpnIdentities.lastHandshakeAt,
      latestEndpoint: vpnIdentities.latestEndpoint,
      rxBytes: vpnIdentities.rxBytes,
      txBytes: vpnIdentities.txBytes,
      routePolicyRoutes: routePolicies.routes,
      organizationId: devices.organizationId,
      siteId: devices.siteId,
      displayName: devices.displayName,
      hostname: devices.hostname,
      serialNumber: devices.serialNumber,
      assetId: devices.assetId,
      archivedAt: devices.archivedAt,
    })
    .from(vpnIdentities)
    .innerJoin(devices, eq(devices.id, vpnIdentities.deviceId))
    .leftJoin(routePolicies, eq(routePolicies.id, vpnIdentities.routePolicyId))

  const adminProfiles = await db.select().from(adminVpnProfiles)

  const peerByPublicKey = new Map(peers.map((peer) => [peer.publicKey, peer]))
  const routeSet = new Set<string>()
  const knownPublicKeys = new Set<string>()

  const previousStates = await peerStateStore.loadAll()
  const nextStates = new Map<string, StoredPeerState>()
  const retiredStateKeys: string[] = []

  const pendingAssetLinks: Array<{
    id: string
    organizationId: string
    siteId: string | null
    assetId: string | null
    serialNumber: string | null
    hostname: string | null
  }> = []

  for (const identity of identities) {
    knownPublicKeys.add(identity.wireguardPublicKey)
    const peer = peerByPublicKey.get(identity.wireguardPublicKey)
    const previous = previousStates.get(identity.id) ?? null
    const allowedIps = buildServerPeerAllowedIps({
      vpnIp: identity.vpnIpv4,
      routePolicyRoutes: identity.routePolicyRoutes ?? [],
    })
    const tracked: TrackedIdentity = {
      id: identity.id,
      deviceId: identity.deviceId,
      organizationId: identity.organizationId,
      siteId: identity.siteId,
      displayName: identity.displayName || identity.hostname || "Device",
      vpnIpv4: String(identity.vpnIpv4),
      archivedAt: identity.archivedAt,
    }

    if (!identity.serverPeerEnabled || identity.revokedAt) {
      await invokeVpnctl(
        buildRemovePeerCommand({ publicKey: identity.wireguardPublicKey })
      )
      await db
        .update(vpnIdentities)
        .set({
          lastHandshakeAt: peer?.latestHandshakeAt ?? identity.lastHandshakeAt,
          rxBytes: peer?.rxBytes ?? identity.rxBytes,
          txBytes: peer?.txBytes ?? identity.txBytes,
        })
        .where(eq(vpnIdentities.id, identity.id))

      if (previous) {
        retiredStateKeys.push(identity.id)
        if (previous.online) {
          await recordTransition(
            tracked,
            {
              kind: "down",
              previousEndpoint: previous.endpoint,
              endpoint: previous.endpoint,
              lastHandshakeAt:
                peer?.latestHandshakeAt ?? identity.lastHandshakeAt,
              rxBytes: peer?.rxBytes ?? previous.rxBytes,
              txBytes: peer?.txBytes ?? previous.txBytes,
            },
            now
          )
        }
        for (const key of [
          alertKeys.deviceOffline(identity.deviceId),
          alertKeys.peerFlapping(identity.deviceId),
          alertKeys.newEndpoint(identity.deviceId),
        ]) {
          await resolveAlert(key, { resolvedReason: "peer_revoked" })
        }
      }
      continue
    }

    for (const route of identity.routePolicyRoutes ?? []) {
      routeSet.add(route)
    }

    await invokeVpnctl(
      buildAddPeerCommand({
        publicKey: identity.wireguardPublicKey,
        allowedIps,
      })
    )

    if (!previous) {
      await recordEvent({
        eventType: "vpn_peer_added",
        organizationId: identity.organizationId,
        siteId: identity.siteId,
        deviceId: identity.deviceId,
        eventData: { vpnIpv4: identity.vpnIpv4 },
      })
    }

    nextStates.set(
      identity.id,
      await observePeer({
        identity: tracked,
        peer: peer ?? null,
        previous,
        now,
      })
    )

    if (peer) {
      const latestEndpoint =
        normalizeEndpoint(peer.endpoint) ?? identity.latestEndpoint
      // An idle or offline peer reports the same counters on every pass;
      // rewriting its row each time is pure churn.
      const unchanged =
        (peer.latestHandshakeAt?.getTime() ?? null) ===
          (identity.lastHandshakeAt?.getTime() ?? null) &&
        latestEndpoint === identity.latestEndpoint &&
        String(peer.rxBytes) === String(identity.rxBytes) &&
        String(peer.txBytes) === String(identity.txBytes)
      if (!unchanged) {
        await db
          .update(vpnIdentities)
          .set({
            lastHandshakeAt: peer.latestHandshakeAt,
            latestEndpoint,
            rxBytes: peer.rxBytes,
            txBytes: peer.txBytes,
          })
          .where(eq(vpnIdentities.id, identity.id))
      }
      if (!identity.assetId) {
        pendingAssetLinks.push({
          id: identity.deviceId,
          organizationId: identity.organizationId,
          siteId: identity.siteId,
          assetId: identity.assetId,
          serialNumber: identity.serialNumber,
          hostname: identity.hostname,
        })
      }
    }
  }

  if (pendingAssetLinks.length > 0) {
    await tryLinkDevicesToAssets(db, pendingAssetLinks)
  }

  for (const key of previousStates.keys()) {
    if (!nextStates.has(key) && !retiredStateKeys.includes(key)) {
      retiredStateKeys.push(key)
    }
  }

  await peerStateStore.saveAll(nextStates, retiredStateKeys)

  await expireInfrastructureGrants(now)

  const deviceRows = await db
    .select({
      organizationId: devices.organizationId,
      vpnIpv4: vpnIdentities.vpnIpv4,
      infrastructure: devices.infrastructure,
      revokedAt: vpnIdentities.revokedAt,
      serverPeerEnabled: vpnIdentities.serverPeerEnabled,
    })
    .from(devices)
    .innerJoin(vpnIdentities, eq(vpnIdentities.deviceId, devices.id))

  const grantRows = await db
    .select({
      organizationId: infrastructureAccessGrants.organizationId,
      vpnIpv4: vpnIdentities.vpnIpv4,
      requestedByUserId: infrastructureAccessGrants.requestedByUserId,
      status: infrastructureAccessGrants.status,
      expiresAt: infrastructureAccessGrants.expiresAt,
      revokedAt: infrastructureAccessGrants.revokedAt,
    })
    .from(infrastructureAccessGrants)
    .innerJoin(devices, eq(devices.id, infrastructureAccessGrants.deviceId))
    .innerJoin(vpnIdentities, eq(vpnIdentities.deviceId, devices.id))
    .where(eq(devices.infrastructure, true))

  const forwardDevices = deviceRows.map((row) => ({
    organizationId: row.organizationId,
    vpnIpv4: String(row.vpnIpv4),
    infrastructure: row.infrastructure,
    reachable: row.serverPeerEnabled && !row.revokedAt,
  }))
  const forwardGrants = grantRows.map((row) => ({
    organizationId: row.organizationId,
    vpnIpv4: String(row.vpnIpv4),
    requestedByUserId: row.requestedByUserId,
    status: row.status,
    expiresAt: row.expiresAt,
    revokedAt: row.revokedAt,
  }))

  const adminForwards: AdminForwardRule[] = []

  for (const profile of adminProfiles) {
    knownPublicKeys.add(profile.wireguardPublicKey)
    const peer = peerByPublicKey.get(profile.wireguardPublicKey)
    const allowedIps = buildServerPeerAllowedIps({
      vpnIp: profile.vpnIpv4,
    })

    if (!profile.serverPeerEnabled || profile.revokedAt) {
      await invokeVpnctl(
        buildRemovePeerCommand({ publicKey: profile.wireguardPublicKey })
      )
      await db
        .update(adminVpnProfiles)
        .set({
          lastHandshakeAt: peer?.latestHandshakeAt ?? profile.lastHandshakeAt,
          rxBytes: peer?.rxBytes ?? profile.rxBytes,
          txBytes: peer?.txBytes ?? profile.txBytes,
          updatedAt: new Date(),
        })
        .where(eq(adminVpnProfiles.id, profile.id))
      continue
    }

    await invokeVpnctl(
      buildAddPeerCommand({
        publicKey: profile.wireguardPublicKey,
        allowedIps,
      })
    )

    const destinations = [
      ...adminForwardDeviceIps({
        devices: forwardDevices,
        grants: forwardGrants,
        adminUserId: profile.userId,
        organizationId: profile.organizationId,
        now,
      }).map(ensureHostRoute),
      ...sameUserPeerDestinationIps(profile, adminProfiles),
    ]
    if (destinations.length > 0) {
      adminForwards.push({
        sourceIp: String(profile.vpnIpv4),
        destinationIps: destinations,
      })
    }

    if (!peer) {
      if (!previousStates.has(`admin:${profile.id}`)) {
        await recordEvent({
          eventType: "admin_vpn_peer_added",
          actorUserId: profile.userId,
          organizationId: profile.organizationId,
          eventData: { vpnIpv4: profile.vpnIpv4, profileId: profile.id },
        })
      }
      continue
    }

    await db
      .update(adminVpnProfiles)
      .set({
        lastHandshakeAt: peer.latestHandshakeAt,
        latestEndpoint:
          normalizeEndpoint(peer.endpoint) ?? profile.latestEndpoint,
        rxBytes: peer.rxBytes,
        txBytes: peer.txBytes,
        updatedAt: new Date(),
      })
      .where(eq(adminVpnProfiles.id, profile.id))
  }

  for (const peer of peers) {
    if (knownPublicKeys.has(peer.publicKey)) {
      continue
    }

    await invokeVpnctl(buildRemovePeerCommand({ publicKey: peer.publicKey }))
  }

  await syncFirewall(
    buildSyncFirewallCommand({
      allowedRoutes: [...routeSet],
      adminForwards,
      snatTo: vpnServerIp,
    })
  )

  await evaluateArchivedDevices(now)
}

async function expireInfrastructureGrants(now: Date) {
  const due = await db
    .update(infrastructureAccessGrants)
    .set({ status: "expired", updatedAt: now })
    .where(
      and(
        eq(infrastructureAccessGrants.status, "active"),
        isNull(infrastructureAccessGrants.revokedAt),
        lte(infrastructureAccessGrants.expiresAt, now)
      )
    )
    .returning({
      id: infrastructureAccessGrants.id,
      organizationId: infrastructureAccessGrants.organizationId,
      deviceId: infrastructureAccessGrants.deviceId,
      expiresAt: infrastructureAccessGrants.expiresAt,
    })

  for (const grant of due) {
    await recordEvent({
      eventType: "infrastructure_access_expired",
      organizationId: grant.organizationId,
      deviceId: grant.deviceId,
      eventData: {
        grantId: grant.id,
        expiresAt: grant.expiresAt.toISOString(),
      },
    })
  }
}

function ensureHostRoute(value: string) {
  const ip = normalizeVpnIpv4(value)
  return value.includes("/") ? value.trim() : `${ip}/32`
}

/**
 * Archived devices stay archived until a live signal arrives after the
 * archive. A VPN handshake inside the online window — the same signal that
 * marks a peer up — or an agent check-in returns the device to service and
 * raises an alert. A handshake or check-in from before the archive does not.
 */
async function evaluateArchivedDevices(now = new Date()) {
  const rows = await db
    .select({
      id: devices.id,
      organizationId: devices.organizationId,
      siteId: devices.siteId,
      displayName: devices.displayName,
      hostname: devices.hostname,
      archivedAt: devices.archivedAt,
      lastSeenAt: devices.lastSeenAt,
      agentLastCheckInAt: devices.agentLastCheckInAt,
      lastHandshakeAt: vpnIdentities.lastHandshakeAt,
      latestEndpoint: vpnIdentities.latestEndpoint,
      revokedAt: vpnIdentities.revokedAt,
    })
    .from(devices)
    .leftJoin(vpnIdentities, eq(vpnIdentities.deviceId, devices.id))
    .where(isNotNull(devices.archivedAt))

  for (const row of rows) {
    const source = archivedDeviceReturnSignal({
      archivedAt: row.archivedAt,
      lastHandshakeAt: row.lastHandshakeAt,
      agentLastCheckInAt: row.agentLastCheckInAt,
      revokedAt: row.revokedAt,
      now,
    })
    if (source) {
      await returnArchivedDeviceToService({
        deviceId: row.id,
        organizationId: row.organizationId,
        siteId: row.siteId,
        displayName: row.displayName || row.hostname || "Device",
        source,
      })
      continue
    }

    const present = archivedDeviceIsPresent({
      archivedAt: row.archivedAt,
      lastHandshakeAt: row.lastHandshakeAt,
      lastSeenAt: row.lastSeenAt,
      now,
    })
    const handshakeFresh = archivedDeviceIsPresent({
      archivedAt: row.archivedAt,
      lastHandshakeAt: row.lastHandshakeAt,
      now,
    })
    await syncArchivedDeviceAlerts({
      deviceId: row.id,
      organizationId: row.organizationId,
      siteId: row.siteId,
      displayName: row.displayName || row.hostname || "Device",
      archived: true,
      present,
      source: handshakeFresh ? "vpn_handshake" : "agent_check_in",
      endpoint: handshakeFresh ? row.latestEndpoint : null,
    })
  }
}

/** How many service probes run at once. */
const SERVICE_PROBE_CONCURRENCY = 8

/** A tunnel with no handshake in this window is treated as down. */
const TUNNEL_ONLINE_WINDOW_MS = 3 * 60 * 1000

async function mapConcurrent<T>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<void>
) {
  let next = 0
  const runners = Array.from(
    { length: Math.min(limit, items.length) },
    async () => {
      while (next < items.length) {
        const item = items[next++]
        await fn(item)
      }
    }
  )
  await Promise.all(runners)
}

/**
 * Probes each published service over the tunnel. Devices whose tunnel is
 * down are marked without a probe: every one would otherwise cost a full
 * connect timeout, which is what let this job fall minutes behind.
 */
async function refreshServiceHealth() {
  const now = new Date()
  const rows = await db
    .select({
      serviceId: managementServices.id,
      port: managementServices.port,
      deviceId: devices.id,
      vpnIpv4: vpnIdentities.vpnIpv4,
      lastHandshakeAt: vpnIdentities.lastHandshakeAt,
      revokedAt: vpnIdentities.revokedAt,
    })
    .from(managementServices)
    .innerJoin(devices, eq(devices.id, managementServices.deviceId))
    .innerJoin(vpnIdentities, eq(vpnIdentities.deviceId, devices.id))

  const results = new Map<string, boolean>()

  await mapConcurrent(rows, SERVICE_PROBE_CONCURRENCY, async (row) => {
    const tunnelUp =
      !row.revokedAt &&
      row.lastHandshakeAt !== null &&
      now.getTime() - row.lastHandshakeAt.getTime() < TUNNEL_ONLINE_WINDOW_MS
    const reachable = tunnelUp
      ? await tcpReachable(normalizeVpnIpv4(String(row.vpnIpv4)), row.port)
      : false
    results.set(row.serviceId, reachable)
  })

  const deviceStatus = new Map<
    string,
    { status: ReturnType<typeof deriveDeviceStatus>; online: boolean }
  >()

  const onlineServiceIds: string[] = []
  const offlineServiceIds: string[] = []

  for (const row of rows) {
    const reachable = results.get(row.serviceId) ?? false
    const status = deriveDeviceStatus({
      handshakeAt: row.lastHandshakeAt,
      serviceReachable: reachable,
      revoked: Boolean(row.revokedAt),
    })
    // A device with several services is online if any of them answers.
    const current = deviceStatus.get(row.deviceId)
    if (
      !current ||
      (status === "service_online" && current.status !== "service_online")
    ) {
      deviceStatus.set(row.deviceId, {
        status,
        online: status !== "offline" && status !== "revoked",
      })
    }

    ;(reachable ? onlineServiceIds : offlineServiceIds).push(row.serviceId)
  }

  // One statement per outcome instead of one per service.
  for (const [healthStatus, ids] of [
    ["online", onlineServiceIds],
    ["offline", offlineServiceIds],
  ] as const) {
    if (ids.length === 0) continue
    await db
      .update(managementServices)
      .set({ healthStatus, lastCheckedAt: now })
      .where(inArray(managementServices.id, ids))
  }

  // Devices sharing a status get the same write, so group them.
  const deviceIdsByStatus = new Map<
    ReturnType<typeof deriveDeviceStatus>,
    { online: boolean; ids: string[] }
  >()
  for (const [deviceId, entry] of deviceStatus) {
    const group = deviceIdsByStatus.get(entry.status)
    if (group) {
      group.ids.push(deviceId)
    } else {
      deviceIdsByStatus.set(entry.status, {
        online: entry.online,
        ids: [deviceId],
      })
    }
  }
  for (const [status, group] of deviceIdsByStatus) {
    await db
      .update(devices)
      .set({
        status,
        // Only contact over the tunnel counts as having seen the device.
        ...(group.online ? { lastSeenAt: now } : {}),
      })
      .where(inArray(devices.id, group.ids))
  }
}

async function pruneHistory() {
  const now = new Date()
  const cutoff = new Date(
    now.getTime() - PEER_SAMPLE_RETENTION_DAYS * 24 * 60 * 60 * 1000
  )
  await db
    .delete(vpnPeerSamples)
    .where(sql`${vpnPeerSamples.sampledAt} < ${cutoff}`)
  await pruneConnectionHistory(now)
  await pruneUptimeHistory(now)

  // Check-ins prune a device's own samples, which never happens for a device
  // that stopped checking in. Sweep those here.
  await db
    .delete(deviceMetricsSamples)
    .where(
      lt(
        deviceMetricsSamples.sampledAt,
        new Date(
          now.getTime() -
            DEVICE_METRICS_SAMPLE_RETENTION_DAYS * 24 * 60 * 60 * 1000
        )
      )
    )

  await db
    .update(accessRequests)
    .set({ status: "expired", updatedAt: now })
    .where(
      and(
        inArray(accessRequests.status, ["pending", "approved"]),
        lte(accessRequests.expiresAt, now)
      )
    )

  const recordingCutoff = new Date(
    now.getTime() - sessionRecordingRetentionDays() * 24 * 60 * 60 * 1000
  )
  await pruneSessionRecordingFiles({
    root: sessionRecordingRoot(),
    cutoff: recordingCutoff,
  })
  await db
    .update(remoteSessions)
    .set({ recordingPath: null })
    .where(
      and(
        isNotNull(remoteSessions.recordingPath),
        lte(remoteSessions.endedAt, recordingCutoff)
      )
    )
}

/**
 * Periodic jobs and how often each recurs. A job scheduler keeps exactly one
 * pending instance per job, so a slow pass delays the next one instead of
 * piling up a backlog that runs hours late.
 */
const schedules: Array<{ name: string; everyMs: number }> = [
  { name: "reconcile-vpn", everyMs: 15_000 },
  { name: "refresh-services", everyMs: 30_000 },
  { name: "refresh-sessions", everyMs: 15_000 },
  { name: "flow-ingest", everyMs: 15_000 },
  { name: "notify", everyMs: 15_000 },
  { name: "log-export", everyMs: 15_000 },
  { name: "escalate-alerts", everyMs: 60_000 },
  { name: "rollup-connections", everyMs: 10 * 60 * 1000 },
  { name: "rollup-uptime", everyMs: 60 * 60 * 1000 },
  { name: "send-report-schedules", everyMs: 60 * 60 * 1000 },
  { name: "evaluate-agent-versions", everyMs: 60_000 },
  { name: "evaluate-warranties", everyMs: 60 * 60 * 1000 },
  { name: "evaluate-venue-health", everyMs: 60_000 },
  { name: "run-playbooks", everyMs: 30_000 },
  { name: "after-hours-runs", everyMs: 60_000 },
  { name: "prune-history", everyMs: 60 * 60 * 1000 },
]

/**
 * Jobs that enforce access run on their own queue, one at a time, so slow
 * work such as deliveries can never hold back a revocation.
 */
const accessJobNames = new Set(["reconcile-vpn", "refresh-sessions"])

const everyMsByName = new Map(
  schedules.map((schedule) => [schedule.name, schedule.everyMs])
)

/**
 * Earlier releases enqueued a fresh job every tick regardless of progress and
 * kept every finished job forever. Clear whatever that left behind so the
 * schedulers start from an empty queue.
 */
async function clearLegacyBacklog(queue: Queue) {
  const waiting = await queue.getJobCountByTypes("wait", "delayed", "paused")
  if (waiting > 0) {
    await queue.drain(true)
    console.info("dropped stale queued jobs", { count: waiting })
  }
  for (const state of ["completed", "failed"] as const) {
    let removed = 0
    for (;;) {
      const ids = await queue.clean(0, 10_000, state)
      removed += ids.length
      if (ids.length < 10_000) break
    }
    if (removed > 0) {
      console.info("removed retained job records", { state, count: removed })
    }
  }
}

async function main() {
  const queueOptions = {
    connection,
    defaultJobOptions: {
      removeOnComplete: true,
      removeOnFail: { count: 200 },
    },
  }
  const queue = new Queue("management-maintenance", queueOptions)
  const accessQueue = new Queue("access-control", queueOptions)

  await clearLegacyBacklog(queue)
  await clearLegacyBacklog(accessQueue)

  for (const name of accessJobNames) {
    // Earlier releases scheduled these on the shared queue.
    await queue.removeJobScheduler(name)
  }

  for (const schedule of schedules) {
    const target = accessJobNames.has(schedule.name) ? accessQueue : queue
    await target.upsertJobScheduler(
      schedule.name,
      { every: schedule.everyMs },
      { name: schedule.name, data: {} }
    )
    await heartbeatStore.seed(schedule.name, schedule.everyMs)
  }

  const processJob = async (job: Job) => {
    const startedAt = Date.now()
    const everyMs = everyMsByName.get(job.name) ?? null
    try {
      switch (job.name) {
        case "reconcile-vpn":
          await reconcileVpnPeers()
          break
        case "refresh-services":
          await refreshServiceHealth()
          break
        case "refresh-sessions":
          await refreshRemoteSessions()
          break
        case "flow-ingest":
          await ingestFlows(flowCursorStore)
          break
        case "notify":
          await processNotificationDeliveries()
          break
        case "log-export":
          await runLogExport()
          break
        case "escalate-alerts":
          await runEscalateAlerts()
          break
        case "rollup-connections":
          await rollupConnections()
          break
        case "rollup-uptime":
          await rollupUptime()
          break
        case "send-report-schedules":
          await sendReportSchedules()
          break
        case "evaluate-agent-versions":
          await evaluateAgentVersions()
          break
        case "evaluate-warranties":
          await evaluateWarranties()
          break
        case "evaluate-venue-health":
          await evaluateVenueHealth()
          break
        case "run-playbooks":
          await evaluatePlaybooks(db)
          break
        case "after-hours-runs":
          await evaluateAfterHoursSites(db, siteOpenStateStore)
          break
        case "prune-history":
          await pruneHistory()
          break
        default:
          break
      }
      await heartbeatStore.recordCompletion({
        name: job.name,
        durationMs: Date.now() - startedAt,
        everyMs,
      })
    } catch (error) {
      await heartbeatStore.recordFailure({
        name: job.name,
        durationMs: Date.now() - startedAt,
        everyMs,
      })
      throw error
    } finally {
      // Health bookkeeping must never turn a finished job into a failure.
      try {
        await heartbeatStore.recordQueue(queue)
        if (job.name === "flow-ingest") {
          await heartbeatStore.recordFlowLog(flowLogPath)
        }
      } catch (error) {
        console.warn("worker health bookkeeping failed", job.name, error)
      }
    }
  }

  const workers = [
    new Worker(queue.name, processJob, { connection, concurrency: 4 }),
    new Worker(accessQueue.name, processJob, { connection, concurrency: 1 }),
  ]

  for (const worker of workers) {
    worker.on("completed", (job) => {
      const durationMs =
        job.finishedOn && job.processedOn ? job.finishedOn - job.processedOn : 0
      console.info("completed", job.name, `${durationMs}ms`)
    })

    worker.on("failed", (job, error) => {
      console.error("failed", job?.name, error)
    })
  }
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
