"use client"

import * as React from "react"
import Link from "next/link"
import { toast } from "sonner"
import {
  ClockIcon,
  DownloadIcon,
  MoreHorizontalIcon,
  PlusIcon,
  SearchIcon,
  Trash2Icon,
} from "lucide-react"

import {
  agentChannelLabels,
  agentChannels,
  agentCommandKindLabels,
  agentCommandKinds,
  agentReleasePlatformLabels,
  agentReleasePlatforms,
  type AgentChannel,
  type AgentCommandKind,
  type AgentReleasePlatform,
} from "@nms/shared"

import { AccessDenied } from "@/components/dashboard/access-denied"
import { ConfirmDialog } from "@/components/dashboard/confirm-dialog"
import { EmptyState } from "@/components/dashboard/empty-state"
import { FormField } from "@/components/dashboard/form-field"
import { PageHeader } from "@/components/dashboard/page-header"
import { SectionCard } from "@/components/dashboard/section-card"
import { SelectField } from "@/components/dashboard/select-field"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Textarea } from "@/components/ui/textarea"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { trpc, type RouterOutputs } from "@/lib/trpc"
import { cn } from "@/lib/utils"
import { usePermissions } from "@/lib/use-permissions"
import { osFamilyLabel } from "@/lib/devices"

type ReleaseForm = {
  id?: string
  platform: AgentReleasePlatform
  version: string
  channel: AgentChannel
  downloadUrl: string
  sha256: string
  signature: string
  notes: string
}

const emptyRelease = (): ReleaseForm => ({
  platform: "linux",
  version: "",
  channel: "stable",
  downloadUrl: "",
  sha256: "",
  signature: "",
  notes: "",
})

const commandHelp: Record<AgentCommandKind, string> = {
  reboot: "The device will restart. It will be unreachable for a short time.",
  restart: "The agent on this device will restart.",
  update:
    "The device will install the published agent version for its channel.",
  restart_service: "The assigned service will restart.",
}

const commandHelpMany: Record<AgentCommandKind, string> = {
  reboot: "Each device will restart and be unreachable for a short time.",
  restart: "The agent on each device will restart.",
  update:
    "Each device will install the agent version published for its channel.",
  restart_service: "The assigned service will restart.",
}

type FleetTab = "devices" | "releases" | "channels"
type StatusFilter = "all" | "behind" | "current" | "silent"
type FleetDevice = RouterOutputs["fleet"]["devices"][number]

const deviceActions = agentCommandKinds.filter(
  (kind) => kind !== "restart_service"
)

function deviceState(device: FleetDevice): Exclude<StatusFilter, "all"> | null {
  if (!device.agentVersion) return "silent"
  if (device.behind) return "behind"
  if (device.desiredVersion) return "current"
  return null
}

/** One bar for the whole fleet, with counts that also filter the table. */
function RolloutSummary({
  current,
  behind,
  notReporting,
  waiting,
  versions,
  onPick,
}: {
  current: number
  behind: number
  notReporting: number
  waiting: number
  versions: Array<{ version: string; count: number; behindCount: number }>
  onPick: (filter: StatusFilter) => void
}) {
  const total = current + behind + notReporting
  const parts: Array<{
    key: StatusFilter
    label: string
    count: number
    bar: string
    dot: string
  }> = [
    {
      key: "current",
      label: "Up to date",
      count: current,
      bar: "bg-emerald-500",
      dot: "bg-emerald-500",
    },
    {
      key: "behind",
      label: "Behind",
      count: behind,
      bar: "bg-amber-500",
      dot: "bg-amber-500",
    },
    {
      key: "silent",
      label: "No agent reporting",
      count: notReporting,
      bar: "bg-muted-foreground/30",
      dot: "bg-muted-foreground/40",
    },
  ]

  return (
    <div className="flex flex-col gap-4 rounded-xl border border-border/80 bg-card/80 p-4 sm:p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-sm">
          <span className="text-2xl font-semibold tracking-tight tabular-nums">
            {current}
          </span>{" "}
          <span className="text-muted-foreground">
            of {total} {total === 1 ? "device is" : "devices are"} up to date
          </span>
        </p>
        {waiting > 0 ? (
          <p className="text-sm text-muted-foreground">
            {waiting} {waiting === 1 ? "action is" : "actions are"} waiting for
            a check-in
          </p>
        ) : null}
      </div>
      <div
        className="flex h-2 overflow-hidden rounded-full bg-muted"
        role="img"
        aria-label={`${current} up to date, ${behind} behind, ${notReporting} not reporting`}
      >
        {total > 0
          ? parts.map((part) =>
              part.count > 0 ? (
                <div
                  key={part.key}
                  className={part.bar}
                  style={{ width: `${(part.count / total) * 100}%` }}
                />
              ) : null
            )
          : null}
      </div>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
        {parts.map((part) => (
          <button
            key={part.key}
            type="button"
            onClick={() => onPick(part.key)}
            className="inline-flex items-center gap-2 rounded-md text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            <span className={cn("size-2 rounded-full", part.dot)} />
            <span className="font-medium text-foreground tabular-nums">
              {part.count}
            </span>
            {part.label}
          </button>
        ))}
        {versions.length > 0 ? (
          <span className="flex flex-wrap items-center gap-1.5 sm:ml-auto">
            <span className="text-xs text-muted-foreground">Installed</span>
            {versions.map((row) => (
              <Badge
                key={row.version}
                variant="outline"
                className="font-mono"
                title={
                  row.behindCount > 0
                    ? `${row.behindCount} of ${row.count} can update`
                    : undefined
                }
              >
                {row.version} × {row.count}
              </Badge>
            ))}
          </span>
        ) : null}
      </div>
    </div>
  )
}

function FleetDevices({
  devices,
  canUpdate,
  statusFilter,
  onStatusFilterChange,
  onAction,
}: {
  devices: FleetDevice[]
  canUpdate: boolean
  statusFilter: StatusFilter
  onStatusFilterChange: (value: StatusFilter) => void
  onAction: (deviceIds: string[], label: string, kind: AgentCommandKind) => void
}) {
  const [search, setSearch] = React.useState("")
  const [selected, setSelected] = React.useState<Set<string>>(new Set())

  const counts = React.useMemo(() => {
    const result = { behind: 0, current: 0, silent: 0 }
    for (const device of devices) {
      const state = deviceState(device)
      if (state) result[state] += 1
    }
    return result
  }, [devices])

  const visible = React.useMemo(() => {
    const term = search.trim().toLowerCase()
    return devices.filter((device) => {
      if (statusFilter !== "all" && deviceState(device) !== statusFilter) {
        return false
      }
      if (!term) return true
      return [device.displayName, device.hostname, device.siteName]
        .filter(Boolean)
        .some((value) => value!.toLowerCase().includes(term))
    })
  }, [devices, search, statusFilter])

  const visibleIds = visible.map((device) => device.id)
  const chosen = visibleIds.filter((id) => selected.has(id))
  const allChosen = visible.length > 0 && chosen.length === visible.length
  const chosenLabel = `${chosen.length} ${chosen.length === 1 ? "device" : "devices"}`

  function toggle(id: string, checked: boolean) {
    setSelected((current) => {
      const next = new Set(current)
      if (checked) next.add(id)
      else next.delete(id)
      return next
    })
  }

  const filters: Array<{ value: StatusFilter; label: string; count?: number }> =
    [
      { value: "all", label: "All" },
      { value: "behind", label: "Behind", count: counts.behind },
      { value: "current", label: "Up to date", count: counts.current },
      { value: "silent", label: "No agent", count: counts.silent },
    ]

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative w-full sm:w-64">
          <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search device or site"
            aria-label="Search device or site"
            className="pl-8"
          />
        </div>
        <Tabs
          value={statusFilter}
          onValueChange={(value) => onStatusFilterChange(value as StatusFilter)}
        >
          <TabsList className="h-9">
            {filters.map((filter) => (
              <TabsTrigger key={filter.value} value={filter.value}>
                {filter.label}
                {filter.count ? (
                  <span className="rounded-full bg-muted px-1.5 text-[11px] text-muted-foreground tabular-nums">
                    {filter.count}
                  </span>
                ) : null}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        <Button asChild variant="ghost" size="sm" className="sm:ml-auto">
          <Link href="/devices">Open Devices</Link>
        </Button>
      </div>

      {canUpdate && chosen.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-muted/40 px-3 py-2">
          <span className="text-sm font-medium">{chosenLabel} selected</span>
          <div className="flex flex-wrap items-center gap-1.5 sm:ml-auto">
            {[...deviceActions].reverse().map((kind) => (
              <Button
                key={kind}
                size="sm"
                variant={kind === "update" ? "default" : "outline"}
                onClick={() => onAction(chosen, chosenLabel, kind)}
              >
                {agentCommandKindLabels[kind]}
              </Button>
            ))}
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setSelected(new Set())}
            >
              Clear
            </Button>
          </div>
        </div>
      ) : null}

      <div className="overflow-hidden rounded-xl border bg-card">
        {devices.length === 0 ? (
          <EmptyState
            title="No devices yet"
            description="Enrolled devices appear here with their agent version."
            bordered={false}
          />
        ) : visible.length === 0 ? (
          <EmptyState
            title="No devices match"
            description="Try a different search or filter."
            bordered={false}
            action={
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setSearch("")
                  onStatusFilterChange("all")
                }}
              >
                Show all devices
              </Button>
            }
          />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                {canUpdate ? (
                  <TableHead className="w-10">
                    <Checkbox
                      aria-label="Select all shown"
                      checked={
                        allChosen
                          ? true
                          : chosen.length > 0
                            ? "indeterminate"
                            : false
                      }
                      onCheckedChange={(value) =>
                        setSelected(
                          value === true ? new Set(visibleIds) : new Set()
                        )
                      }
                    />
                  </TableHead>
                ) : null}
                <TableHead>Device</TableHead>
                <TableHead>Installed</TableHead>
                <TableHead className="hidden md:table-cell">
                  Available
                </TableHead>
                <TableHead>Status</TableHead>
                {canUpdate ? (
                  <TableHead className="text-right">
                    <span className="sr-only">Actions</span>
                  </TableHead>
                ) : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {visible.map((device) => {
                const state = deviceState(device)
                const updateWaiting = device.waitingActions.includes("update")
                return (
                  <TableRow
                    key={device.id}
                    data-state={
                      selected.has(device.id) ? "selected" : undefined
                    }
                  >
                    {canUpdate ? (
                      <TableCell>
                        <Checkbox
                          aria-label={`Select ${device.displayName}`}
                          checked={selected.has(device.id)}
                          onCheckedChange={(value) =>
                            toggle(device.id, value === true)
                          }
                        />
                      </TableCell>
                    ) : null}
                    <TableCell>
                      <Link
                        href={`/devices/${device.id}?tab=agent`}
                        className="font-medium hover:underline"
                      >
                        {device.displayName}
                      </Link>
                      <p className="text-xs text-muted-foreground">
                        {device.siteName ?? "No site"}
                        {device.osFamily
                          ? ` · ${osFamilyLabel(device.osFamily)}`
                          : ""}
                      </p>
                    </TableCell>
                    <TableCell className="font-mono text-xs">
                      {device.agentVersion ?? "—"}
                    </TableCell>
                    <TableCell className="hidden md:table-cell">
                      <span className="font-mono text-xs">
                        {device.desiredVersion ?? "—"}
                      </span>
                      <span className="ml-2 text-xs text-muted-foreground">
                        {agentChannelLabels[device.channel]}
                      </span>
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {state === "behind" ? (
                          <Badge className="border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300">
                            Behind
                          </Badge>
                        ) : state === "current" ? (
                          <Badge variant="secondary">Up to date</Badge>
                        ) : state === "silent" ? (
                          <Badge variant="outline">No agent reporting</Badge>
                        ) : (
                          <Badge variant="outline">No release for it</Badge>
                        )}
                        {device.waitingActions.map((kind) => (
                          <Badge key={kind} variant="outline" className="gap-1">
                            <ClockIcon className="size-3" />
                            {agentCommandKindLabels[kind]} queued
                          </Badge>
                        ))}
                      </div>
                    </TableCell>
                    {canUpdate ? (
                      <TableCell>
                        <div className="flex items-center justify-end gap-1">
                          {state === "behind" && !updateWaiting ? (
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() =>
                                onAction(
                                  [device.id],
                                  device.displayName,
                                  "update"
                                )
                              }
                            >
                              Update
                            </Button>
                          ) : null}
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button
                                size="icon-sm"
                                variant="ghost"
                                aria-label={`Actions for ${device.displayName}`}
                              >
                                <MoreHorizontalIcon />
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                              {deviceActions.map((kind) => (
                                <DropdownMenuItem
                                  key={kind}
                                  disabled={device.waitingActions.includes(
                                    kind
                                  )}
                                  onSelect={() =>
                                    onAction(
                                      [device.id],
                                      device.displayName,
                                      kind
                                    )
                                  }
                                >
                                  {agentCommandKindLabels[kind]}
                                </DropdownMenuItem>
                              ))}
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </div>
                      </TableCell>
                    ) : null}
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        )}
      </div>
    </div>
  )
}

export default function FleetPage() {
  const { can, isPlatformAdmin, isLoading: accessLoading } = usePermissions()
  const canView = can("device:view")
  const canUpdate = can("device:update")
  const canManageOrg = can("organization:admin")
  const canManageSite = can("site:admin")

  const utils = trpc.useUtils()
  const overviewQuery = trpc.fleet.overview.useQuery(undefined, {
    enabled: canView,
    refetchInterval: 30_000,
  })
  const releasesQuery = trpc.fleet.releases.useQuery(undefined, {
    enabled: canView,
  })
  const devicesQuery = trpc.fleet.devices.useQuery(undefined, {
    enabled: canView,
    refetchInterval: 30_000,
  })

  const [releaseForm, setReleaseForm] = React.useState<ReleaseForm | null>(null)
  const [deleteReleaseId, setDeleteReleaseId] = React.useState<string | null>(
    null
  )
  const [pendingAction, setPendingAction] = React.useState<{
    deviceIds: string[]
    /** A device name, or a count such as "3 devices". */
    label: string
    kind: AgentCommandKind
  } | null>(null)
  const [tab, setTab] = React.useState<FleetTab>("devices")
  const [statusFilter, setStatusFilter] = React.useState<StatusFilter>("all")
  const [sending, setSending] = React.useState(false)

  const createRelease = trpc.fleet.createRelease.useMutation({
    async onSuccess() {
      await Promise.all([
        utils.fleet.releases.invalidate(),
        utils.fleet.overview.invalidate(),
        utils.fleet.devices.invalidate(),
      ])
      setReleaseForm(null)
      toast.success("Release saved")
    },
    onError(error) {
      toast.error(error.message || "We couldn't save that release.")
    },
  })
  const updateRelease = trpc.fleet.updateRelease.useMutation({
    async onSuccess() {
      await Promise.all([
        utils.fleet.releases.invalidate(),
        utils.fleet.overview.invalidate(),
        utils.fleet.devices.invalidate(),
      ])
      setReleaseForm(null)
      toast.success("Release updated")
    },
    onError(error) {
      toast.error(error.message || "We couldn't update that release.")
    },
  })
  const deleteRelease = trpc.fleet.deleteRelease.useMutation({
    async onSuccess() {
      await Promise.all([
        utils.fleet.releases.invalidate(),
        utils.fleet.overview.invalidate(),
        utils.fleet.devices.invalidate(),
      ])
      setDeleteReleaseId(null)
      toast.success("Release removed")
    },
    onError() {
      toast.error("We couldn't remove that release.")
    },
  })
  const setOrganizationChannel = trpc.fleet.setOrganizationChannel.useMutation({
    async onSuccess() {
      await Promise.all([
        utils.fleet.overview.invalidate(),
        utils.fleet.devices.invalidate(),
        utils.devices.facets.invalidate(),
      ])
      toast.success("Channel updated")
    },
    onError() {
      toast.error("We couldn't update that channel.")
    },
  })
  const setSiteChannel = trpc.fleet.setSiteChannel.useMutation({
    async onSuccess() {
      await Promise.all([
        utils.fleet.overview.invalidate(),
        utils.fleet.devices.invalidate(),
        utils.devices.facets.invalidate(),
      ])
      toast.success("Channel updated")
    },
    onError() {
      toast.error("We couldn't update that channel.")
    },
  })
  const enqueueCommand = trpc.fleet.enqueueCommand.useMutation()

  /** Queues one action on each chosen device and reports the outcome once. */
  async function sendAction(deviceIds: string[], kind: AgentCommandKind) {
    setSending(true)
    const results = await Promise.allSettled(
      deviceIds.map((deviceId) =>
        enqueueCommand.mutateAsync({ deviceId, kind })
      )
    )
    setSending(false)
    setPendingAction(null)
    await Promise.all([
      utils.fleet.overview.invalidate(),
      utils.fleet.devices.invalidate(),
    ])

    const queued = results.filter((item) => item.status === "fulfilled").length
    const failed = results.length - queued
    if (queued > 0) {
      toast.success(
        results.length === 1
          ? "Action queued. It runs at the next check-in."
          : `Queued on ${queued} ${queued === 1 ? "device" : "devices"}. Each runs at its next check-in.`
      )
    }
    if (failed > 0) {
      const first = results.find((item) => item.status === "rejected")
      const reason =
        first?.status === "rejected" && first.reason instanceof Error
          ? first.reason.message
          : ""
      toast.error(
        results.length === 1
          ? reason || "We couldn't queue that action."
          : `${failed} ${failed === 1 ? "device was" : "devices were"} skipped, usually because the same action is already waiting.`
      )
    }
  }

  if (!accessLoading && !canView) {
    return (
      <AccessDenied description="Agent updates are limited to people who can view devices." />
    )
  }

  const overview = overviewQuery.data
  const loading =
    accessLoading || overviewQuery.isLoading || devicesQuery.isLoading
  const releaseBusy = createRelease.isPending || updateRelease.isPending

  function submitRelease() {
    if (!releaseForm) return
    const input = {
      platform: releaseForm.platform,
      version: releaseForm.version.trim(),
      channel: releaseForm.channel,
      downloadUrl: releaseForm.downloadUrl.trim(),
      sha256: releaseForm.sha256.trim(),
      signature: releaseForm.signature.trim() || null,
      notes: releaseForm.notes.trim() || null,
    }
    if (releaseForm.id) {
      updateRelease.mutate({ id: releaseForm.id, ...input })
      return
    }
    createRelease.mutate(input)
  }

  const devices = devicesQuery.data ?? []
  const behindIds = devices
    .filter(
      (device) => device.behind && !device.waitingActions.includes("update")
    )
    .map((device) => device.id)
  // Counted from the same rows the table shows, so the two always agree.
  const behindCount = devices.filter(
    (device) => deviceState(device) === "behind"
  ).length
  const notReportingCount = devices.filter(
    (device) => deviceState(device) === "silent"
  ).length
  const currentCount = devices.length - behindCount - notReportingCount

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Agent updates"
        description="The agent is the small program on each device that checks in here. See which devices run an old one, update them, or restart a device."
        actions={
          canUpdate && behindIds.length > 0 ? (
            <Button
              size="sm"
              onClick={() =>
                setPendingAction({
                  deviceIds: behindIds,
                  label: `${behindIds.length} ${behindIds.length === 1 ? "device" : "devices"}`,
                  kind: "update",
                })
              }
            >
              <DownloadIcon />
              Update {behindIds.length} behind
            </Button>
          ) : null
        }
      />

      {loading ? (
        <div className="flex flex-col gap-4">
          <Skeleton className="h-28 rounded-xl" />
          <Skeleton className="h-64 rounded-xl" />
        </div>
      ) : (
        <>
          <RolloutSummary
            current={currentCount}
            behind={behindCount}
            notReporting={notReportingCount}
            waiting={overview?.pendingCommandCount ?? 0}
            versions={overview?.versions ?? []}
            onPick={(next) => {
              setTab("devices")
              setStatusFilter(next)
            }}
          />

          <Tabs
            value={tab}
            onValueChange={(value) => setTab(value as FleetTab)}
            className="gap-4"
          >
            <TabsList>
              <TabsTrigger value="devices">Devices</TabsTrigger>
              <TabsTrigger value="releases">
                Releases
                <span className="rounded-full bg-muted px-1.5 text-[11px] text-muted-foreground tabular-nums">
                  {releasesQuery.data?.length ?? 0}
                </span>
              </TabsTrigger>
              {canManageOrg || canManageSite ? (
                <TabsTrigger value="channels">Channels</TabsTrigger>
              ) : null}
            </TabsList>

            <TabsContent value="devices">
              <FleetDevices
                devices={devices}
                canUpdate={canUpdate}
                statusFilter={statusFilter}
                onStatusFilterChange={setStatusFilter}
                onAction={(deviceIds, label, kind) =>
                  setPendingAction({ deviceIds, label, kind })
                }
              />
            </TabsContent>

            <TabsContent value="releases">
              <SectionCard
                title="Releases"
                description="Agent builds that devices can install. A device is offered the newest release for its channel and system."
                actions={
                  isPlatformAdmin ? (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => setReleaseForm(emptyRelease())}
                    >
                      <PlusIcon />
                      New release
                    </Button>
                  ) : null
                }
              >
                {(releasesQuery.data?.length ?? 0) === 0 ? (
                  <EmptyState
                    title="No releases yet"
                    description={
                      isPlatformAdmin
                        ? "Publish a version to set the target for each channel."
                        : "No agent versions have been published yet."
                    }
                    bordered={false}
                  />
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Version</TableHead>
                        <TableHead>Channel</TableHead>
                        <TableHead className="hidden sm:table-cell">
                          System
                        </TableHead>
                        <TableHead className="hidden lg:table-cell">
                          Download
                        </TableHead>
                        {isPlatformAdmin ? <TableHead /> : null}
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {releasesQuery.data?.map((release) => (
                        <TableRow key={release.id}>
                          <TableCell className="font-mono text-sm">
                            {release.version}
                          </TableCell>
                          <TableCell>
                            {agentChannelLabels[release.channel]}
                          </TableCell>
                          <TableCell className="hidden sm:table-cell">
                            {agentReleasePlatformLabels[release.platform]}
                          </TableCell>
                          <TableCell className="hidden max-w-[16rem] truncate text-xs lg:table-cell">
                            {release.downloadUrl}
                          </TableCell>
                          {isPlatformAdmin ? (
                            <TableCell className="text-right">
                              <div className="flex justify-end gap-1">
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  onClick={() =>
                                    setReleaseForm({
                                      id: release.id,
                                      platform: release.platform,
                                      version: release.version,
                                      channel: release.channel,
                                      downloadUrl: release.downloadUrl,
                                      sha256: release.sha256,
                                      signature: release.signature ?? "",
                                      notes: release.notes ?? "",
                                    })
                                  }
                                >
                                  Edit
                                </Button>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  onClick={() => setDeleteReleaseId(release.id)}
                                >
                                  <Trash2Icon />
                                  <span className="sr-only">Remove</span>
                                </Button>
                              </div>
                            </TableCell>
                          ) : null}
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </SectionCard>
            </TabsContent>

            {canManageOrg || canManageSite ? (
              <TabsContent value="channels">
                <SectionCard
                  title="Channels"
                  description="Stable gets releases that have proven themselves. Beta gets them first. A site follows its organization unless you pick a channel for it."
                >
                  <div className="grid gap-6 lg:grid-cols-2">
                    {canManageOrg ? (
                      <div className="flex flex-col gap-3">
                        <p className="text-sm font-medium">Organizations</p>
                        {(overview?.channels.length ?? 0) === 0 ? (
                          <p className="text-sm text-muted-foreground">
                            No organizations yet.
                          </p>
                        ) : (
                          overview?.channels.map((row) => (
                            <FormField
                              key={row.organizationId}
                              label={row.organizationName}
                              htmlFor={`org-channel-${row.organizationId}`}
                            >
                              <SelectField
                                id={`org-channel-${row.organizationId}`}
                                value={row.channel}
                                onValueChange={(value) =>
                                  setOrganizationChannel.mutate({
                                    organizationId: row.organizationId,
                                    channel: value as AgentChannel,
                                  })
                                }
                                options={agentChannels.map((channel) => ({
                                  value: channel,
                                  label: agentChannelLabels[channel],
                                }))}
                              />
                            </FormField>
                          ))
                        )}
                      </div>
                    ) : null}
                    {canManageSite ? (
                      <div className="flex flex-col gap-3">
                        <p className="text-sm font-medium">Sites</p>
                        {(overview?.sites.length ?? 0) === 0 ? (
                          <p className="text-sm text-muted-foreground">
                            No sites yet.
                          </p>
                        ) : (
                          overview?.sites.map((row) => (
                            <FormField
                              key={row.id}
                              label={
                                (overview?.channels.length ?? 0) > 1
                                  ? `${row.name} · ${row.organizationName}`
                                  : row.name
                              }
                              htmlFor={`site-channel-${row.id}`}
                            >
                              <SelectField
                                id={`site-channel-${row.id}`}
                                value={row.channel ?? ""}
                                emptyLabel={`Same as organization (${agentChannelLabels[row.effectiveChannel]})`}
                                onValueChange={(value) =>
                                  setSiteChannel.mutate({
                                    siteId: row.id,
                                    channel: value
                                      ? (value as AgentChannel)
                                      : null,
                                  })
                                }
                                options={agentChannels.map((channel) => ({
                                  value: channel,
                                  label: agentChannelLabels[channel],
                                }))}
                              />
                            </FormField>
                          ))
                        )}
                      </div>
                    ) : null}
                  </div>
                </SectionCard>
              </TabsContent>
            ) : null}
          </Tabs>
        </>
      )}

      <Dialog
        open={Boolean(releaseForm)}
        onOpenChange={(open) => {
          if (!open) setReleaseForm(null)
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {releaseForm?.id ? "Edit release" : "New release"}
            </DialogTitle>
            <DialogDescription>
              Devices on this channel will be offered this version.
            </DialogDescription>
          </DialogHeader>
          {releaseForm ? (
            <div className="flex flex-col gap-4">
              <FormField label="Version" htmlFor="release-version">
                <Input
                  id="release-version"
                  value={releaseForm.version}
                  onChange={(event) =>
                    setReleaseForm({
                      ...releaseForm,
                      version: event.target.value,
                    })
                  }
                  placeholder="1.2.0"
                />
              </FormField>
              <div className="grid gap-4 sm:grid-cols-2">
                <FormField label="Channel" htmlFor="release-channel">
                  <SelectField
                    id="release-channel"
                    value={releaseForm.channel}
                    onValueChange={(value) =>
                      setReleaseForm({
                        ...releaseForm,
                        channel: value as AgentChannel,
                      })
                    }
                    options={agentChannels.map((channel) => ({
                      value: channel,
                      label: agentChannelLabels[channel],
                    }))}
                  />
                </FormField>
                <FormField label="Platform" htmlFor="release-platform">
                  <SelectField
                    id="release-platform"
                    value={releaseForm.platform}
                    onValueChange={(value) =>
                      setReleaseForm({
                        ...releaseForm,
                        platform: value as AgentReleasePlatform,
                      })
                    }
                    options={agentReleasePlatforms.map((platform) => ({
                      value: platform,
                      label: agentReleasePlatformLabels[platform],
                    }))}
                  />
                </FormField>
              </div>
              <FormField label="Download link" htmlFor="release-url">
                <Input
                  id="release-url"
                  value={releaseForm.downloadUrl}
                  onChange={(event) =>
                    setReleaseForm({
                      ...releaseForm,
                      downloadUrl: event.target.value,
                    })
                  }
                  placeholder="https://"
                />
              </FormField>
              <FormField
                label="Checksum"
                htmlFor="release-sha"
                description="Checksum of the download."
              >
                <Input
                  id="release-sha"
                  value={releaseForm.sha256}
                  onChange={(event) =>
                    setReleaseForm({
                      ...releaseForm,
                      sha256: event.target.value,
                    })
                  }
                  className="font-mono text-xs"
                />
              </FormField>
              <FormField
                label="Signature"
                htmlFor="release-signature"
                description="Agents built with a release key only install signed releases."
              >
                <Input
                  id="release-signature"
                  value={releaseForm.signature}
                  onChange={(event) =>
                    setReleaseForm({
                      ...releaseForm,
                      signature: event.target.value,
                    })
                  }
                  className="font-mono text-xs"
                />
              </FormField>
              <FormField label="Notes" htmlFor="release-notes">
                <Textarea
                  id="release-notes"
                  value={releaseForm.notes}
                  onChange={(event) =>
                    setReleaseForm({
                      ...releaseForm,
                      notes: event.target.value,
                    })
                  }
                  rows={3}
                />
              </FormField>
            </div>
          ) : null}
          <DialogFooter>
            <Button variant="outline" onClick={() => setReleaseForm(null)}>
              Cancel
            </Button>
            <Button onClick={submitRelease} disabled={releaseBusy}>
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={Boolean(deleteReleaseId)}
        onOpenChange={(open) => {
          if (!open) setDeleteReleaseId(null)
        }}
        title="Remove this release?"
        description="Devices will no longer be offered this version."
        confirmLabel="Remove"
        destructive
        pending={deleteRelease.isPending}
        onConfirm={() => {
          if (deleteReleaseId) deleteRelease.mutate({ id: deleteReleaseId })
        }}
      />

      <ConfirmDialog
        open={Boolean(pendingAction)}
        onOpenChange={(open) => {
          if (!open) setPendingAction(null)
        }}
        title={
          pendingAction
            ? `${agentCommandKindLabels[pendingAction.kind]} on ${pendingAction.label}?`
            : "Send this action?"
        }
        description={
          pendingAction
            ? `${
                pendingAction.deviceIds.length === 1
                  ? commandHelp[pendingAction.kind]
                  : commandHelpMany[pendingAction.kind]
              } It runs the next time the device checks in.`
            : ""
        }
        confirmLabel={
          pendingAction ? agentCommandKindLabels[pendingAction.kind] : "Send"
        }
        pending={sending}
        onConfirm={() => {
          if (!pendingAction) return
          void sendAction(pendingAction.deviceIds, pendingAction.kind)
        }}
      />
    </div>
  )
}
