import { z } from "zod"

import type { HubSshCertificateSettings } from "./ssh-certificates"

import {
  encodeHubModules,
  hubModulesResponseSchema,
  type HubModuleDefinition,
} from "./agent-modules"
import {
  encodeAssignedServices,
  assignedAgentServicesSchema,
  type AssignedAgentService,
} from "./agent-services"

/** How long Hub keeps per-check-in metric samples. */
export const DEVICE_METRICS_SAMPLE_RETENTION_DAYS = 14

/**
 * Hub→agent commands are a closed whitelist. Expanding this list is a
 * contract change on both Hub and the client. Never a free-form shell string.
 */
export const agentCommandKinds = [
  "reboot",
  "restart",
  "update",
  "restart_service",
] as const
export type AgentCommandKind = (typeof agentCommandKinds)[number]

export const agentCommandResultStatuses = [
  "succeeded",
  "failed",
  "refused",
] as const
export type AgentCommandResultStatus =
  (typeof agentCommandResultStatuses)[number]

/**
 * Strict on purpose: extra keys such as `command`, `script`, or `args` are
 * rejected so a Hub payload can never smuggle a shell string.
 */
export const agentCommandSchema = z
  .object({
    id: z.string().uuid(),
    kind: z.enum(agentCommandKinds),
    name: z.string().trim().min(1).max(64).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.kind === "restart_service") {
      if (!value.name) {
        ctx.addIssue({
          code: "custom",
          path: ["name"],
          message: "Choose a service.",
        })
      }
      return
    }
    if (value.name !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["name"],
        message: "This command included unsupported fields.",
      })
    }
  })

export type AgentCommand = z.infer<typeof agentCommandSchema>

export const agentCommandResultSchema = z.object({
  id: z.string().uuid(),
  status: z.enum(agentCommandResultStatuses),
  detail: z.string().trim().max(500).optional(),
})

export type AgentCommandResult = z.infer<typeof agentCommandResultSchema>

export const checkInCommandResultsSchema = z
  .array(agentCommandResultSchema)
  .max(32)

/**
 * Go nil slices marshal as JSON null. Zod `.default([])` only fills missing
 * keys, so treat null the same as [] and keep check-in from failing.
 */
function jsonArray<T extends z.ZodType>(item: T, max: number) {
  return z.preprocess(
    (value) => (value == null ? [] : value),
    z.array(item).max(max)
  )
}

export const checkInDiskSchema = z.object({
  mount: z.string().trim().min(1).max(256),
  filesystem: z.string().trim().min(1).max(64).optional(),
  label: z.string().trim().min(1).max(128).optional(),
  total_bytes: z.number().int().nonnegative(),
  used_bytes: z.number().int().nonnegative(),
  available_bytes: z.number().int().nonnegative(),
})

export const checkInNetworkInterfaceSchema = z.object({
  name: z.string().trim().min(1).max(64),
  rx_bytes: z.number().int().nonnegative(),
  tx_bytes: z.number().int().nonnegative(),
  rx_packets: z.number().int().nonnegative().optional(),
  tx_packets: z.number().int().nonnegative().optional(),
})

export const checkInMetricsSchema = z.object({
  collected_at: z.coerce.date().optional(),
  uptime_seconds: z.number().int().nonnegative(),
  cpu: z.object({
    load1: z.number().nonnegative(),
    load5: z.number().nonnegative(),
    load15: z.number().nonnegative(),
    cores: z.number().int().positive().optional(),
  }),
  memory: z.object({
    total_bytes: z.number().int().nonnegative(),
    available_bytes: z.number().int().nonnegative(),
    used_bytes: z.number().int().nonnegative(),
  }),
  disks: jsonArray(checkInDiskSchema, 64),
  network: jsonArray(checkInNetworkInterfaceSchema, 64),
  wireguard: z
    .object({
      handshake_age_seconds: z.number().int().nonnegative().nullable(),
    })
    .optional(),
})

export type CheckInMetrics = z.infer<typeof checkInMetricsSchema>

export const checkInPackageSchema = z.object({
  name: z.string().trim().min(1).max(256),
  version: z.string().trim().min(1).max(128),
  source: z.string().trim().min(1).max(64).default("unknown"),
})

export const checkInPackageUpdateSchema = z.object({
  name: z.string().trim().min(1).max(256),
  current_version: z.string().trim().min(1).max(128).optional(),
  available_version: z.string().trim().min(1).max(128),
  source: z.string().trim().min(1).max(64).default("unknown"),
  /**
   * OS-native category. Only `security` and `critical` (or those Windows
   * Update category names) mean install now. Anything else is ignored.
   */
  severity: z.string().trim().max(64).optional(),
})

export const checkInPackagesSchema = z.object({
  collected_at: z.coerce.date().optional(),
  reboot_required: z.boolean().default(false),
  installed: jsonArray(checkInPackageSchema, 5000),
  available_updates: jsonArray(checkInPackageUpdateSchema, 2000),
})

export type CheckInPackages = z.infer<typeof checkInPackagesSchema>

export const checkInTitleSchema = z.object({
  key: z.string().trim().min(1).max(128).optional(),
  title: z.string().trim().min(1).max(256),
  build: z.string().trim().max(128).optional(),
  config_hash: z.string().trim().min(1).max(128).optional(),
  process_running: z.boolean().optional(),
  process_name: z.string().trim().min(1).max(256).optional(),
})

export const checkInTitlesSchema = z.object({
  collected_at: z.coerce.date().optional(),
  items: jsonArray(checkInTitleSchema, 64),
})

export type CheckInTitle = z.infer<typeof checkInTitleSchema>
export type CheckInTitles = z.infer<typeof checkInTitlesSchema>

/**
 * Hub check-in response. `commands` stays `unknown[]` so a single invalid
 * entry can be refused without dropping the rest of the payload.
 */
export const checkInResponseSchema = z.object({
  ok: z.boolean().optional(),
  desired_agent_version: z.string().trim().min(1).max(64).optional(),
  download_url: z.string().url().optional(),
  sha256: z
    .string()
    .trim()
    .regex(/^[a-fA-F0-9]{64}$/)
    .optional(),
  assigned_services: assignedAgentServicesSchema.optional(),
  commands: z.array(z.unknown()).max(32).optional(),
  modules: hubModulesResponseSchema.optional(),
})

export type CheckInResponse = z.infer<typeof checkInResponseSchema>

export type UpdateSeverity = "security" | "critical"

export type PackageRecord = {
  name: string
  version: string
  source: string
  availableVersion: string | null
  /** Set only for a pending update the OS marked security or critical. */
  updateSeverity: UpdateSeverity | null
  installImmediately: boolean
}

/**
 * Map an agent-reported category to security or critical.
 * Unknown, empty, and every other label return null. That is intentional:
 * missing severity is not treated as critical.
 */
export function canonicalUpdateSeverity(
  raw: string | null | undefined
): UpdateSeverity | null {
  if (!raw) return null
  const value = raw.trim().toLowerCase().replace(/\s+/g, " ")
  if (
    value === "security" ||
    value === "security update" ||
    value === "security updates"
  ) {
    return "security"
  }
  if (
    value === "critical" ||
    value === "critical update" ||
    value === "critical updates"
  ) {
    return "critical"
  }
  return null
}

export function isInstallNowSeverity(raw: string | null | undefined): boolean {
  return canonicalUpdateSeverity(raw) !== null
}

export type PackageDiff = {
  added: PackageRecord[]
  removed: PackageRecord[]
  updated: Array<{ previous: PackageRecord; next: PackageRecord }>
  unchanged: PackageRecord[]
}

export function packageKey(pkg: { name: string; source: string }) {
  return `${pkg.source.toLowerCase()}::${pkg.name.toLowerCase()}`
}

function packageRecord(args: {
  name: string
  version: string
  source: string
  pending?: { availableVersion: string; severity?: string }
}): PackageRecord {
  const availableVersion = args.pending?.availableVersion ?? null
  const pendingUpdate =
    Boolean(availableVersion) && availableVersion !== args.version
  const updateSeverity = pendingUpdate
    ? canonicalUpdateSeverity(args.pending?.severity)
    : null
  return {
    name: args.name,
    version: args.version,
    source: args.source,
    availableVersion,
    updateSeverity,
    installImmediately: updateSeverity !== null,
  }
}

export function inventoryFromCheckIn(
  payload: CheckInPackages
): PackageRecord[] {
  const updates = new Map<
    string,
    { availableVersion: string; severity?: string }
  >()
  for (const update of payload.available_updates) {
    updates.set(packageKey({ name: update.name, source: update.source }), {
      availableVersion: update.available_version,
      severity: update.severity,
    })
  }

  const inventory = new Map<string, PackageRecord>()

  for (const pkg of payload.installed) {
    const key = packageKey(pkg)
    inventory.set(
      key,
      packageRecord({
        name: pkg.name,
        version: pkg.version,
        source: pkg.source,
        pending: updates.get(key),
      })
    )
  }

  for (const update of payload.available_updates) {
    const key = packageKey(update)
    if (inventory.has(key)) continue
    inventory.set(
      key,
      packageRecord({
        name: update.name,
        version: update.current_version ?? "",
        source: update.source,
        pending: updates.get(key),
      })
    )
  }

  return [...inventory.values()].sort((left, right) =>
    packageKey(left).localeCompare(packageKey(right))
  )
}

export type TitleRecord = {
  key: string
  title: string
  build: string
  configHash: string | null
  processRunning: boolean | null
  processName: string | null
}

export type TitleDiff = {
  added: TitleRecord[]
  removed: TitleRecord[]
  updated: Array<{ previous: TitleRecord; next: TitleRecord }>
  unchanged: TitleRecord[]
}

export function titleKey(item: { key?: string; title: string }) {
  const raw = (item.key?.trim() || item.title).trim().toLowerCase()
  return raw.slice(0, 128)
}

export function inventoryFromTitles(payload: CheckInTitles): TitleRecord[] {
  const inventory = new Map<string, TitleRecord>()
  for (const item of payload.items) {
    const key = titleKey(item)
    if (!key) continue
    inventory.set(key, {
      key,
      title: item.title,
      build: item.build?.trim() ?? "",
      configHash: item.config_hash ?? null,
      processRunning: item.process_running ?? null,
      processName: item.process_name ?? null,
    })
  }
  return [...inventory.values()].sort((left, right) =>
    left.key.localeCompare(right.key)
  )
}

function titleChanged(previous: TitleRecord, next: TitleRecord) {
  return (
    previous.title !== next.title ||
    previous.build !== next.build ||
    previous.configHash !== next.configHash ||
    previous.processRunning !== next.processRunning ||
    previous.processName !== next.processName
  )
}

export function diffTitles(
  previous: TitleRecord[],
  next: TitleRecord[]
): TitleDiff {
  const previousByKey = new Map(
    previous.map((item) => [item.key, item] as const)
  )
  const nextByKey = new Map(next.map((item) => [item.key, item] as const))

  const added: TitleRecord[] = []
  const removed: TitleRecord[] = []
  const updated: TitleDiff["updated"] = []
  const unchanged: TitleRecord[] = []

  for (const [key, item] of nextByKey) {
    const prior = previousByKey.get(key)
    if (!prior) {
      added.push(item)
      continue
    }
    if (titleChanged(prior, item)) {
      updated.push({ previous: prior, next: item })
      continue
    }
    unchanged.push(item)
  }

  for (const [key, item] of previousByKey) {
    if (!nextByKey.has(key)) {
      removed.push(item)
    }
  }

  return { added, removed, updated, unchanged }
}

export function diffPackages(
  previous: PackageRecord[],
  next: PackageRecord[]
): PackageDiff {
  const previousByKey = new Map(
    previous.map((pkg) => [packageKey(pkg), pkg] as const)
  )
  const nextByKey = new Map(next.map((pkg) => [packageKey(pkg), pkg] as const))

  const added: PackageRecord[] = []
  const removed: PackageRecord[] = []
  const updated: PackageDiff["updated"] = []
  const unchanged: PackageRecord[] = []

  for (const [key, pkg] of nextByKey) {
    const prior = previousByKey.get(key)
    if (!prior) {
      added.push(pkg)
      continue
    }
    if (
      prior.version !== pkg.version ||
      prior.availableVersion !== pkg.availableVersion ||
      (prior.updateSeverity ?? null) !== (pkg.updateSeverity ?? null) ||
      (prior.installImmediately ?? false) !== (pkg.installImmediately ?? false)
    ) {
      updated.push({ previous: prior, next: pkg })
      continue
    }
    unchanged.push(pkg)
  }

  for (const [key, pkg] of previousByKey) {
    if (!nextByKey.has(key)) {
      removed.push(pkg)
    }
  }

  return { added, removed, updated, unchanged }
}

export type AgentCommandRefusalReason =
  | "invalid_payload"
  | "unknown_kind"
  | "unsupported_fields"
  | "missing_id"

export type ResolvedAgentCommand =
  | { ok: true; command: AgentCommand }
  | {
      ok: false
      result: AgentCommandResult
      reason: AgentCommandRefusalReason
    }

function commandIdFromUnknown(value: unknown) {
  if (!value || typeof value !== "object") return null
  const id = (value as { id?: unknown }).id
  return typeof id === "string" && id.length > 0 ? id : null
}

/**
 * Accept only `{ id, kind }` where `kind` is on the allowlist. Any extra
 * field or unknown kind is refused and must never reach a process spawn.
 */
export function resolveAgentCommand(input: unknown): ResolvedAgentCommand {
  const parsed = agentCommandSchema.safeParse(input)
  if (parsed.success) {
    return { ok: true, command: parsed.data }
  }

  const fallbackId =
    commandIdFromUnknown(input) ?? "00000000-0000-0000-0000-000000000000"
  const issues = parsed.error.issues
  const hasUnsupportedFields = issues.some(
    (issue) =>
      issue.code === "unrecognized_keys" ||
      (issue.path.includes("name") &&
        issues.some((item) => item.message.includes("unsupported")))
  )
  const kindIssue = issues.find((issue) => issue.path.includes("kind"))
  const idIssue = issues.find((issue) => issue.path.includes("id"))

  const reason: AgentCommandRefusalReason = hasUnsupportedFields
    ? "unsupported_fields"
    : kindIssue
      ? "unknown_kind"
      : idIssue
        ? "missing_id"
        : "invalid_payload"

  const detail =
    reason === "unknown_kind"
      ? "This command is not allowed."
      : reason === "unsupported_fields"
        ? "This command included unsupported fields."
        : "This command was not recognized."

  return {
    ok: false,
    reason,
    result: {
      id: fallbackId,
      status: "refused",
      detail,
    },
  }
}

const DEVICE_ID_IN_BODY = z.string().uuid()

/** Read `device_id` from a body that failed full check-in validation. */
export function requestedDeviceIdFromUnknown(value: unknown) {
  if (!value || typeof value !== "object") return null
  const id = (value as { device_id?: unknown }).device_id
  const parsed = DEVICE_ID_IN_BODY.safeParse(id)
  return parsed.success ? parsed.data : null
}

/** Field paths only — never issue values (secrets live in this payload). */
export function checkInIssuePaths(error: z.ZodError) {
  const paths: string[] = []
  for (const issue of error.issues) {
    const path = issue.path.join(".")
    if (path) paths.push(path)
    if (paths.length >= 32) break
  }
  return paths
}

export function resolveAgentCommands(inputs: unknown[] | undefined) {
  const accepted: AgentCommand[] = []
  const refused: AgentCommandResult[] = []

  for (const input of inputs ?? []) {
    const resolved = resolveAgentCommand(input)
    if (resolved.ok) {
      accepted.push(resolved.command)
    } else {
      refused.push(resolved.result)
    }
  }

  return { accepted, refused }
}

/**
 * Hub encoder: drop anything that is not `{ id, kind }` on the allowlist.
 * Never serializes a shell string, extra keys, or an unknown kind.
 */
export function encodeHubCommands(
  inputs: unknown[] | undefined
): AgentCommand[] {
  return resolveAgentCommands(inputs).accepted
}

export function hubCheckInResponse(args?: {
  desiredAgentVersion?: string
  downloadUrl?: string
  sha256?: string
  releaseSignature?: string | null
  commands?: unknown[]
  modules?: HubModuleDefinition[]
  assignedServices?: AssignedAgentService[]
  sshCertificates?: HubSshCertificateSettings
}) {
  const modules = encodeHubModules(args?.modules)
  const checksum = args?.sha256?.trim().toLowerCase()
  const checksumOk = Boolean(checksum && /^[a-f0-9]{64}$/.test(checksum))
  const assignedServices = encodeAssignedServices(args?.assignedServices ?? [])
  return {
    ok: true as const,
    ...(args?.desiredAgentVersion
      ? { desired_agent_version: args.desiredAgentVersion }
      : {}),
    ...(args?.downloadUrl ? { download_url: args.downloadUrl } : {}),
    ...(checksumOk ? { sha256: checksum } : {}),
    ...(checksumOk && args?.releaseSignature
      ? { release_signature: args.releaseSignature }
      : {}),
    commands: encodeHubCommands(args?.commands),
    ...(modules.length > 0 ? { modules } : {}),
    ...(assignedServices.length > 0
      ? { assigned_services: assignedServices }
      : {}),
    ...(args?.sshCertificates
      ? { ssh_certificates: args.sshCertificates }
      : {}),
  }
}
