"use client"
/* eslint-disable react-hooks/set-state-in-effect */

import * as React from "react"
import { toast } from "sonner"
import { PlusIcon, SendIcon, Trash2Icon, XIcon } from "lucide-react"

import { Badge } from "@/components/ui/badge"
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
import { Switch } from "@/components/ui/switch"
import { ConfirmDialog } from "@/components/dashboard/confirm-dialog"
import { EmptyState } from "@/components/dashboard/empty-state"
import { FormField } from "@/components/dashboard/form-field"
import { PageHeader } from "@/components/dashboard/page-header"
import { SectionCard } from "@/components/dashboard/section-card"
import { SelectField } from "@/components/dashboard/select-field"
import { Skeleton } from "@/components/ui/skeleton"
import { formatRelativeTime } from "@/lib/dashboard"
import { trpc } from "@/lib/trpc"
import {
  auditSeverities,
  logExportStreamLabels,
  logExportStreams,
  type AuditSeverity,
  type LogExportStream,
} from "@nms/shared"

type ConnectorRow = {
  id: string
  name: string
  enabled: boolean
  endpoint: string | null
  logsUrl: string | null
  serviceName: string
  headerNames: string[]
  streams: LogExportStream[]
  minSeverity: AuditSeverity
  includeHubEvents: boolean
  lastExportedAt: Date | string | null
  lastError: string | null
  lastErrorAt: Date | string | null
  consecutiveFailures: number
  exportedRecords: number
}

type HeaderRow = { name: string; value: string; stored: boolean }

const severityLabels: Record<AuditSeverity, string> = {
  info: "Everything",
  notice: "Notice and above",
  warning: "Warning and above",
  critical: "Critical only",
}

const streamDescriptions: Record<LogExportStream, string> = {
  alerts: "Alerts opening, escalating, being acknowledged and resolving.",
  vpn: "Tunnel connects and disconnects, endpoint changes, firewall syncs, admin VPN profiles and route policy changes.",
  audit:
    "Everything else in the activity log: sign-ins, user and device changes, settings.",
  flows: "One record per connection seen at the hub, allowed or blocked.",
}

function ConnectorFormDialog({
  open,
  onOpenChange,
  organizationId,
  connector,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  organizationId: string
  connector: ConnectorRow | null
}) {
  const utils = trpc.useUtils()
  const createConnector = trpc.logExport.createConnector.useMutation()
  const updateConnector = trpc.logExport.updateConnector.useMutation()
  const editing = Boolean(connector)

  const [name, setName] = React.useState("")
  const [endpoint, setEndpoint] = React.useState("")
  const [serviceName, setServiceName] = React.useState("")
  const [headers, setHeaders] = React.useState<HeaderRow[]>([])
  const [streams, setStreams] = React.useState<LogExportStream[]>([])
  const [minSeverity, setMinSeverity] = React.useState<AuditSeverity>("info")
  const [includeHubEvents, setIncludeHubEvents] = React.useState(false)
  const [enabled, setEnabled] = React.useState(true)

  React.useEffect(() => {
    if (!open) return
    setName(connector?.name ?? "")
    setEndpoint(connector?.endpoint ?? "")
    setServiceName(connector?.serviceName ?? "lockhaven-hub")
    setHeaders(
      connector
        ? connector.headerNames.map((headerName) => ({
            name: headerName,
            value: "",
            stored: true,
          }))
        : [{ name: "Authorization", value: "", stored: false }]
    )
    setStreams(connector?.streams ?? ["alerts", "vpn", "audit"])
    setMinSeverity(connector?.minSeverity ?? "info")
    setIncludeHubEvents(connector?.includeHubEvents ?? false)
    setEnabled(connector?.enabled ?? true)
  }, [open, connector])

  const pending = createConnector.isPending || updateConnector.isPending
  const headerRows = headers
    .map((row) => ({ ...row, name: row.name.trim() }))
    .filter((row) => row.name.length > 0)
  const headersComplete = headerRows.every(
    (row) => row.stored || row.value.length > 0
  )
  const canSubmit =
    name.trim().length > 0 &&
    endpoint.trim().length > 0 &&
    streams.length > 0 &&
    headersComplete

  function updateHeader(index: number, patch: Partial<HeaderRow>) {
    setHeaders((current) =>
      current.map((row, rowIndex) =>
        rowIndex === index ? { ...row, ...patch } : row
      )
    )
  }

  function toggleStream(stream: LogExportStream, next: boolean) {
    setStreams((current) =>
      next ? [...current, stream] : current.filter((item) => item !== stream)
    )
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    const payloadHeaders = headerRows.map((row) => ({
      name: row.name,
      value: row.value,
    }))
    try {
      if (editing && connector) {
        await updateConnector.mutateAsync({
          id: connector.id,
          name: name.trim(),
          enabled,
          endpoint: endpoint.trim(),
          serviceName: serviceName.trim() || undefined,
          headers: payloadHeaders,
          streams,
          minSeverity,
          includeHubEvents,
        })
        toast.success("Log export updated")
      } else {
        await createConnector.mutateAsync({
          organizationId,
          type: "otlp",
          name: name.trim(),
          enabled,
          endpoint: endpoint.trim(),
          serviceName: serviceName.trim() || undefined,
          headers: payloadHeaders,
          streams,
          minSeverity,
          includeHubEvents,
        })
        toast.success("Log export added")
      }
      await utils.logExport.connectors.invalidate()
      onOpenChange(false)
    } catch (error) {
      toast.error(
        error instanceof Error && error.message
          ? error.message
          : "We couldn't save this log export."
      )
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        <form className="flex flex-col gap-5" onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>
              {editing ? "Edit log export" : "Add log export"}
            </DialogTitle>
            <DialogDescription>
              Forward activity to any log platform or SIEM that accepts
              OpenTelemetry (OTLP over HTTP).
            </DialogDescription>
          </DialogHeader>

          <FormField label="Name" htmlFor="export-name">
            <Input
              id="export-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="Security logs"
              required
            />
          </FormField>

          <FormField
            label="Endpoint"
            htmlFor="export-endpoint"
            description="The collector's base URL. Records go to /v1/logs under it, unless the URL already ends in /logs."
          >
            <Input
              id="export-endpoint"
              type="url"
              value={endpoint}
              onChange={(event) => setEndpoint(event.target.value)}
              placeholder="https://collector.example.com"
              required
            />
          </FormField>

          <div className="flex flex-col gap-3 rounded-lg border border-border/80 p-3">
            <div>
              <p className="text-sm font-medium">Headers</p>
              <p className="text-xs text-muted-foreground">
                Sent with every request, for example an API token and a dataset
                name. Values are stored encrypted and never shown again; leave a
                saved value blank to keep it.
              </p>
            </div>
            <ul className="flex flex-col gap-2">
              {headers.map((row, index) => (
                <li key={index} className="flex items-center gap-2">
                  <Input
                    aria-label="Header name"
                    value={row.name}
                    onChange={(event) =>
                      updateHeader(index, {
                        name: event.target.value,
                        stored: false,
                      })
                    }
                    placeholder="X-Dataset"
                    className="w-2/5"
                  />
                  <Input
                    aria-label="Header value"
                    type="password"
                    autoComplete="off"
                    value={row.value}
                    onChange={(event) =>
                      updateHeader(index, { value: event.target.value })
                    }
                    placeholder={row.stored ? "Saved" : "Value"}
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label="Remove header"
                    onClick={() =>
                      setHeaders((current) =>
                        current.filter((_, rowIndex) => rowIndex !== index)
                      )
                    }
                  >
                    <XIcon />
                  </Button>
                </li>
              ))}
            </ul>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="self-start"
              onClick={() =>
                setHeaders((current) => [
                  ...current,
                  { name: "", value: "", stored: false },
                ])
              }
              disabled={headers.length >= 20}
            >
              <PlusIcon />
              Add header
            </Button>
          </div>

          <div className="flex flex-col gap-3 rounded-lg border border-border/80 p-3">
            <div>
              <p className="text-sm font-medium">What to send</p>
              <p className="text-xs text-muted-foreground">
                Only activity from after this export is added is sent.
              </p>
            </div>
            <ul className="flex flex-col gap-3">
              {logExportStreams.map((stream) => (
                <li key={stream}>
                  <label className="flex items-start gap-2 text-sm">
                    <Checkbox
                      className="mt-0.5"
                      checked={streams.includes(stream)}
                      onCheckedChange={(next) =>
                        toggleStream(stream, Boolean(next))
                      }
                    />
                    <span>
                      <span className="font-medium">
                        {logExportStreamLabels[stream]}
                      </span>
                      <span className="block text-xs text-muted-foreground">
                        {streamDescriptions[stream]}
                      </span>
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          </div>

          <FormField label="Minimum severity" htmlFor="export-severity">
            <SelectField
              id="export-severity"
              value={minSeverity}
              onValueChange={(value) => setMinSeverity(value as AuditSeverity)}
              options={auditSeverities.map((severity) => ({
                value: severity,
                label: severityLabels[severity],
              }))}
            />
          </FormField>

          <FormField
            label="Service name"
            htmlFor="export-service"
            description="Reported as service.name so you can tell this source apart."
          >
            <Input
              id="export-service"
              value={serviceName}
              onChange={(event) => setServiceName(event.target.value)}
              placeholder="lockhaven-hub"
            />
          </FormField>

          <label className="flex items-start justify-between gap-3 text-sm">
            <span>
              Include hub-wide events
              <span className="block text-xs text-muted-foreground">
                Events that belong to no organization, such as firewall sync
                failures. Platform admins only.
              </span>
            </span>
            <Switch
              checked={includeHubEvents}
              onCheckedChange={setIncludeHubEvents}
              aria-label="Include hub-wide events"
            />
          </label>

          <label className="flex items-center justify-between gap-3 text-sm">
            <span>Export is on</span>
            <Switch
              checked={enabled}
              onCheckedChange={setEnabled}
              aria-label="Export is on"
            />
          </label>

          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              onClick={() => onOpenChange(false)}
              disabled={pending}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={!canSubmit || pending}>
              {pending ? "Saving…" : editing ? "Save changes" : "Add export"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function ConnectorStatus({ connector }: { connector: ConnectorRow }) {
  if (!connector.enabled) {
    return <Badge variant="secondary">Off</Badge>
  }
  if (connector.consecutiveFailures > 0) {
    return <Badge variant="destructive">Failing</Badge>
  }
  return <Badge variant="outline">Active</Badge>
}

export default function LogExportSettingsPage() {
  const utils = trpc.useUtils()
  const organizationsQuery = trpc.organizations.list.useQuery()
  const organizations = organizationsQuery.data ?? []
  const [organizationId, setOrganizationId] = React.useState("")
  const selectedOrganizationId = organizationId || organizations[0]?.id || ""

  const connectorsQuery = trpc.logExport.connectors.useQuery(
    { organizationId: selectedOrganizationId },
    { enabled: Boolean(selectedOrganizationId), refetchInterval: 30_000 }
  )
  const sendTest = trpc.logExport.sendTest.useMutation()
  const deleteConnector = trpc.logExport.deleteConnector.useMutation()

  const [formOpen, setFormOpen] = React.useState(false)
  const [editing, setEditing] = React.useState<ConnectorRow | null>(null)
  const [deleteId, setDeleteId] = React.useState<string | null>(null)

  const connectors = (connectorsQuery.data ?? []) as ConnectorRow[]

  async function handleSendTest(id: string) {
    try {
      const result = await sendTest.mutateAsync({ id })
      toast.success(`Test record sent (${result.response})`)
    } catch (error) {
      toast.error(
        error instanceof Error && error.message
          ? error.message
          : "We couldn't send the test record."
      )
    }
  }

  async function handleDelete() {
    if (!deleteId) return
    try {
      await deleteConnector.mutateAsync({ id: deleteId })
      toast.success("Log export removed")
      setDeleteId(null)
      await utils.logExport.connectors.invalidate()
    } catch {
      toast.error("We couldn't remove that log export.")
    }
  }

  if (organizationsQuery.isLoading) {
    return (
      <div className="flex flex-col gap-6">
        <Skeleton className="h-8 w-56" />
        <Skeleton className="h-40 w-full rounded-xl" />
      </div>
    )
  }

  const header = (
    <PageHeader
      badge="Settings"
      title="Log export"
      description="Stream alerts, VPN activity, the audit log and connection flows to your log platform or SIEM over OpenTelemetry."
      actions={
        organizations.length > 0 ? (
          <Button
            className="w-full sm:w-auto"
            onClick={() => {
              setEditing(null)
              setFormOpen(true)
            }}
            disabled={!selectedOrganizationId}
          >
            <PlusIcon />
            Add export
          </Button>
        ) : null
      }
    />
  )

  if (organizations.length === 0) {
    return (
      <div className="flex flex-col gap-6">
        {header}
        <EmptyState
          title="No organization yet"
          description="Create an organization before adding a log export."
        />
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-6">
      {header}

      {organizations.length > 1 ? (
        <FormField label="Organization" htmlFor="log-export-org">
          <SelectField
            id="log-export-org"
            value={selectedOrganizationId}
            onValueChange={setOrganizationId}
            options={organizations.map((organization) => ({
              value: organization.id,
              label: organization.name,
            }))}
          />
        </FormField>
      ) : null}

      <SectionCard
        title="Destinations"
        description="New activity is sent every 15 seconds. If a destination is unreachable, sending pauses and catches up once it's back."
        collapsibleOnMobile
        defaultOpenOnMobile
      >
        {connectorsQuery.isLoading ? (
          <Skeleton className="h-20 w-full" />
        ) : connectors.length === 0 ? (
          <EmptyState
            title="No log exports yet"
            description="Add a destination with its endpoint and API token to start forwarding activity."
            bordered={false}
          />
        ) : (
          <ul className="flex flex-col divide-y divide-border/70">
            {connectors.map((connector) => (
              <li
                key={connector.id}
                className="flex flex-col gap-3 py-4 first:pt-0 last:pb-0 sm:flex-row sm:items-start sm:justify-between"
              >
                <div className="flex min-w-0 flex-col gap-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="font-medium">{connector.name}</p>
                    <Badge variant="outline">OTLP</Badge>
                    <ConnectorStatus connector={connector} />
                  </div>
                  <p className="truncate text-sm text-muted-foreground">
                    {connector.logsUrl ?? connector.endpoint}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {connector.streams
                      .map((stream) => logExportStreamLabels[stream])
                      .join(", ")}
                    {` · ${severityLabels[connector.minSeverity]}`}
                    {connector.headerNames.length > 0
                      ? ` · Headers: ${connector.headerNames.join(", ")}`
                      : ""}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {connector.lastExportedAt
                      ? `Last sent ${formatRelativeTime(connector.lastExportedAt)}`
                      : "Nothing sent yet"}
                    {` · ${connector.exportedRecords.toLocaleString()} records sent`}
                  </p>
                  {connector.lastError ? (
                    <p className="max-w-xl text-xs break-words text-destructive">
                      {connector.lastError}
                    </p>
                  ) : null}
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => handleSendTest(connector.id)}
                    disabled={sendTest.isPending}
                  >
                    <SendIcon />
                    Send test
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setEditing(connector)
                      setFormOpen(true)
                    }}
                  >
                    Edit
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setDeleteId(connector.id)}
                  >
                    <Trash2Icon />
                    Remove
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </SectionCard>

      <ConnectorFormDialog
        open={formOpen}
        onOpenChange={setFormOpen}
        organizationId={selectedOrganizationId}
        connector={editing}
      />

      <ConfirmDialog
        open={Boolean(deleteId)}
        onOpenChange={(open) => {
          if (!open) setDeleteId(null)
        }}
        title="Remove this log export?"
        description="Activity stops being sent to this destination. This cannot be undone."
        confirmLabel="Remove"
        destructive
        pending={deleteConnector.isPending}
        onConfirm={handleDelete}
      />
    </div>
  )
}
