import { z } from "zod"

import { normalizeHostname } from "./domain"

/** Most names one request may carry. */
export const DEVICE_NAMES_MAX = 500

export const deviceNameEntrySchema = z
  .object({
    deviceId: z.string().uuid().optional(),
    /** Name the machine reports for itself, such as `7855360a3444`. */
    hostname: z.string().trim().min(1).max(253).optional(),
    name: z.string().trim().max(120).nullable(),
  })
  .refine((entry) => Boolean(entry.deviceId) !== Boolean(entry.hostname), {
    message: "Give either deviceId or hostname.",
  })

export const deviceNamesInputSchema = z.object({
  devices: z.array(deviceNameEntrySchema).min(1).max(DEVICE_NAMES_MAX),
  /** Report what would change without changing it. */
  dryRun: z.boolean().default(false),
})

export type DeviceNameEntry = z.infer<typeof deviceNameEntrySchema>

export type NameableDevice = {
  id: string
  hostname: string | null
  displayName: string
  /** Whether the caller may rename this device. */
  canRename: boolean
}

export const deviceNameStatuses = [
  "renamed",
  "unchanged",
  "no_name",
  "not_found",
  "ambiguous",
  "conflict",
  "no_access",
] as const
export type DeviceNameStatus = (typeof deviceNameStatuses)[number]

export type DeviceNameResult = {
  deviceId: string | null
  hostname: string | null
  name: string | null
  previousName: string | null
  status: DeviceNameStatus
}

/** Compares hostnames without case, and addresses without separators. */
export function hostnameKey(value: string) {
  const host = normalizeHostname(value) ?? ""
  return /^[0-9a-f]{2}([:-][0-9a-f]{2}){5}$/.test(host)
    ? host.replace(/[:-]/g, "")
    : host
}

/**
 * Decides what each requested name does. Another system that has no friendly
 * name for a machine usually sends the machine's own name or nothing, and that
 * must not replace a name someone chose here.
 */
export function planDeviceNames(
  entries: DeviceNameEntry[],
  devices: NameableDevice[]
): DeviceNameResult[] {
  const byId = new Map(devices.map((device) => [device.id, device]))
  const byHostname = new Map<string, NameableDevice[]>()
  for (const device of devices) {
    if (!device.hostname) continue
    const key = hostnameKey(device.hostname)
    byHostname.set(key, [...(byHostname.get(key) ?? []), device])
  }

  const resolved = entries.map((entry) => {
    const matches = entry.deviceId
      ? [byId.get(entry.deviceId)].filter((device) => device !== undefined)
      : (byHostname.get(hostnameKey(entry.hostname!)) ?? [])
    const device = matches.length === 1 ? matches[0]! : null
    const hostname = entry.hostname ?? device?.hostname ?? null
    const friendly =
      entry.name &&
      !(hostname && hostnameKey(entry.name) === hostnameKey(hostname))
        ? entry.name
        : null
    return { hostname, device, matches: matches.length, friendly }
  })

  const wanted = new Map<string, Set<string>>()
  for (const { device, friendly } of resolved) {
    if (!device || !friendly) continue
    wanted.set(device.id, (wanted.get(device.id) ?? new Set()).add(friendly))
  }

  const planned = new Set<string>()
  return resolved.map(({ hostname, device, matches, friendly }) => {
    const result = (status: DeviceNameStatus): DeviceNameResult => ({
      deviceId: device?.id ?? null,
      hostname,
      name: friendly,
      previousName: device?.displayName ?? null,
      status,
    })
    if (matches > 1) return result("ambiguous")
    if (!device) return result("not_found")
    if (!friendly) return result("no_name")
    if (!device.canRename) return result("no_access")
    if (wanted.get(device.id)!.size > 1) return result("conflict")
    if (device.displayName === friendly || planned.has(device.id)) {
      return result("unchanged")
    }
    planned.add(device.id)
    return result("renamed")
  })
}
