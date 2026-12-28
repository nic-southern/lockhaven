"use client"

import * as React from "react"
import { toast } from "sonner"
import {
  accessSessionLimits,
  accessSessionServiceTypes,
  chooseAccessSessionTunnel,
  type AccessSessionServiceType,
  type Permission,
} from "@nms/shared"

import { FormField } from "@/components/dashboard/form-field"
import { SelectField } from "@/components/dashboard/select-field"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { Textarea } from "@/components/ui/textarea"
import { serviceTypeLabel } from "@/lib/devices"
import { trpc } from "@/lib/trpc"
import { usePermissions } from "@/lib/use-permissions"

const permissionByService: Record<AccessSessionServiceType, Permission> = {
  ssh: "device:start_ssh",
  vnc: "device:start_vnc",
  rdp: "device:start_rdp",
}

const durations = [
  { value: 15, label: "15 minutes" },
  { value: 30, label: "30 minutes" },
  { value: 60, label: "1 hour" },
  { value: 120, label: "2 hours" },
  { value: 240, label: "4 hours" },
]

type Scope = "devices" | "site" | "tag"

export function StartSessionDialog({
  open,
  onOpenChange,
  device,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Fixes the session to one device, such as on its own page. */
  device?: { id: string; name: string; infrastructure: boolean }
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        {open ? (
          <StartSessionForm
            device={device}
            onClose={() => onOpenChange(false)}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  )
}

function StartSessionForm({
  device,
  onClose,
}: {
  device?: { id: string; name: string; infrastructure: boolean }
  onClose: () => void
}) {
  const { can } = usePermissions()
  const utils = trpc.useUtils()
  const services = accessSessionServiceTypes.filter((type) =>
    can(permissionByService[type])
  )

  const [serviceChoice, setServiceChoice] =
    React.useState<AccessSessionServiceType | null>(null)
  const serviceType = serviceChoice ?? services[0] ?? "ssh"
  const [scopeChoice, setScopeChoice] = React.useState<Scope>("devices")
  const scope: Scope = serviceType === "ssh" ? scopeChoice : "devices"
  const [selectedIds, setSelectedIds] = React.useState<string[]>([])
  const [search, setSearch] = React.useState("")
  const [siteId, setSiteId] = React.useState("")
  const [tag, setTag] = React.useState("")
  const [tunnelChoice, setTunnelChoice] = React.useState("")
  const [minutesChoice, setMinutesChoice] = React.useState<number | null>(null)
  const [reason, setReason] = React.useState("")

  const tunnelsQuery = trpc.accessSessions.tunnels.useQuery()
  const devicesQuery = trpc.devices.list.useQuery(undefined, {
    enabled: !device,
  })
  const sitesQuery = trpc.sites.list.useQuery(undefined, {
    enabled: !device && scope === "site",
  })
  const facetsQuery = trpc.devices.facets.useQuery(undefined, {
    enabled: !device && scope === "tag",
  })

  const tunnels = tunnelsQuery.data ?? []
  // Preselect the tunnel only when there is no doubt which one is in use.
  const [openedAt] = React.useState(() => new Date())
  const suggested = chooseAccessSessionTunnel(
    tunnels.map((tunnel) => ({
      ...tunnel,
      lastHandshakeAt: tunnel.lastHandshakeAt
        ? new Date(tunnel.lastHandshakeAt)
        : null,
    })),
    openedAt
  )
  const tunnelId = tunnelChoice || (suggested.ok ? suggested.tunnel.id : "")

  const needle = search.trim().toLowerCase()
  const options = (devicesQuery.data ?? [])
    .filter((entry) => !entry.archivedAt)
    .filter(
      (entry) =>
        !needle ||
        entry.displayName.toLowerCase().includes(needle) ||
        (entry.siteName ?? "").toLowerCase().includes(needle)
    )
    .sort((left, right) => left.displayName.localeCompare(right.displayName))
  const selected = new Set(device ? [device.id] : selectedIds)

  const limits = accessSessionLimits({
    deviceCount: scope === "devices" ? selected.size : 2,
    infrastructure:
      device?.infrastructure ??
      (devicesQuery.data ?? []).some(
        (entry) => entry.infrastructure && selected.has(entry.id)
      ),
  })
  const minutes =
    minutesChoice && minutesChoice <= limits.maxMinutes
      ? minutesChoice
      : limits.defaultMinutes

  const start = trpc.accessSessions.start.useMutation({
    async onSuccess(result) {
      await Promise.all([
        utils.accessSessions.active.invalidate(),
        utils.accessRequests.mine.invalidate(),
      ])
      if (result.status === "pending_approval") {
        toast.message("Waiting for approval")
      } else {
        const [first] = result.devices
        toast.success(
          result.devices.length === 1 && first
            ? `Session started for ${first.deviceName}`
            : `Session started for ${result.devices.length} devices`,
          result.skipped.length > 0
            ? {
                description: `Skipped ${result.skipped
                  .map((entry) => `${entry.deviceName}: ${entry.message}`)
                  .join(" ")}`,
                duration: 12_000,
              }
            : undefined
        )
      }
      onClose()
    },
    onError(error) {
      toast.error(error.message || "We couldn't start the session.")
    },
  })

  const hasTarget =
    scope === "devices"
      ? selected.size > 0
      : scope === "site"
        ? siteId !== ""
        : tag !== ""
  const ready = hasTarget && tunnelId !== "" && reason.trim().length >= 3

  function toggle(id: string, checked: boolean) {
    setSelectedIds((current) => {
      if (!checked) return current.filter((entry) => entry !== id)
      // Only SSH covers more than one device.
      return serviceType === "ssh" ? [...current, id] : [id]
    })
  }

  function submit(event: React.FormEvent) {
    event.preventDefault()
    if (!ready || start.isPending) return
    start.mutate({
      serviceType,
      target:
        scope === "devices"
          ? { kind: "devices", deviceIds: [...selected] }
          : scope === "site"
            ? { kind: "site", siteId }
            : { kind: "tag", tag },
      adminProfileId: tunnelId,
      minutes,
      reason: reason.trim(),
    })
  }

  return (
    <form onSubmit={submit} className="contents">
      <DialogHeader>
        <DialogTitle>Start a session</DialogTitle>
        <DialogDescription>
          {device
            ? `Opens ${device.name} to your tunnel until the time runs out.`
            : "Opens the devices you choose to your tunnel until the time runs out."}
        </DialogDescription>
      </DialogHeader>

      {!tunnelsQuery.isLoading && tunnels.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          Create an admin VPN profile for this computer first.
        </p>
      ) : (
        <div className="flex min-w-0 flex-col gap-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label="Service" htmlFor="session-service">
              <SelectField
                id="session-service"
                value={serviceType}
                onValueChange={(value) => {
                  setServiceChoice(value as AccessSessionServiceType)
                  if (value !== "ssh") {
                    setSelectedIds((current) => current.slice(0, 1))
                  }
                }}
                options={services.map((type) => ({
                  value: type,
                  label: serviceTypeLabel[type] ?? type,
                }))}
              />
            </FormField>
            <FormField label="Duration" htmlFor="session-duration">
              <SelectField
                id="session-duration"
                value={String(minutes)}
                onValueChange={(value) => setMinutesChoice(Number(value))}
                options={durations
                  .filter((entry) => entry.value <= limits.maxMinutes)
                  .map((entry) => ({
                    value: String(entry.value),
                    label: entry.label,
                  }))}
              />
            </FormField>
          </div>

          {!device && serviceType === "ssh" ? (
            <FormField label="Open" htmlFor="session-scope">
              <SelectField
                id="session-scope"
                value={scope}
                onValueChange={(value) => setScopeChoice(value as Scope)}
                options={[
                  { value: "devices", label: "Chosen devices" },
                  { value: "site", label: "Every device at a site" },
                  { value: "tag", label: "Every device with a tag" },
                ]}
              />
            </FormField>
          ) : null}

          {!device && scope === "site" ? (
            <FormField label="Site" htmlFor="session-site">
              <SelectField
                id="session-site"
                value={siteId}
                onValueChange={setSiteId}
                placeholder="Choose a site"
                options={(sitesQuery.data ?? []).map((site) => ({
                  value: site.id,
                  label: site.name,
                }))}
              />
            </FormField>
          ) : null}

          {!device && scope === "tag" ? (
            <FormField label="Tag" htmlFor="session-tag">
              <SelectField
                id="session-tag"
                value={tag}
                onValueChange={setTag}
                placeholder="Choose a tag"
                options={(facetsQuery.data?.tags ?? []).map((entry) => ({
                  value: entry.value,
                  label: `${entry.value} (${entry.count})`,
                }))}
              />
            </FormField>
          ) : null}

          {!device && scope === "devices" ? (
            <FormField
              label={
                selected.size > 1 ? `Devices (${selected.size})` : "Device"
              }
              htmlFor="session-device-search"
            >
              <Input
                id="session-device-search"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search device or site"
              />
              <div className="flex max-h-48 flex-col overflow-y-auto rounded-md border">
                {devicesQuery.isLoading ? (
                  <Skeleton className="m-2 h-16" />
                ) : options.length === 0 ? (
                  <p className="p-3 text-sm text-muted-foreground">
                    No devices match.
                  </p>
                ) : (
                  options.map((entry) => (
                    <label
                      key={entry.id}
                      className="flex cursor-pointer items-center gap-3 px-3 py-2 text-sm hover:bg-muted/50"
                    >
                      <Checkbox
                        checked={selected.has(entry.id)}
                        onCheckedChange={(checked) =>
                          toggle(entry.id, checked === true)
                        }
                      />
                      <span className="min-w-0 flex-1 truncate">
                        {entry.displayName}
                      </span>
                      <span className="shrink-0 text-xs text-muted-foreground">
                        {entry.siteName ?? "No site"}
                      </span>
                    </label>
                  ))
                )}
              </div>
            </FormField>
          ) : null}

          {tunnels.length > 1 ? (
            <FormField
              label="Connect from"
              htmlFor="session-tunnel"
              description="Only this computer's tunnel is let through."
            >
              <SelectField
                id="session-tunnel"
                value={tunnelId}
                onValueChange={setTunnelChoice}
                placeholder="Choose your tunnel"
                options={tunnels.map((tunnel) => ({
                  value: tunnel.id,
                  label: tunnel.label || tunnel.vpnIpv4,
                }))}
              />
            </FormField>
          ) : null}

          <FormField label="Reason" htmlFor="session-reason">
            <Textarea
              id="session-reason"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              maxLength={500}
              rows={2}
              placeholder="What are you working on?"
            />
          </FormField>
        </div>
      )}

      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" disabled={!ready || start.isPending}>
          {start.isPending ? "Starting…" : "Start session"}
        </Button>
      </DialogFooter>
    </form>
  )
}
