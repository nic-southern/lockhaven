"use client"

import * as React from "react"
import { PlusIcon } from "lucide-react"
import { toast } from "sonner"
import { ACCESS_SESSION_MAX_MINUTES } from "@nms/shared"

import { CopyableText } from "@/components/dashboard/copyable-text"
import { SectionCard } from "@/components/dashboard/section-card"
import { SshCertificateDialog } from "@/components/sessions/ssh-certificate-dialog"
import { StartSessionDialog } from "@/components/sessions/start-session-dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { formatDate } from "@/lib/dashboard"
import { serviceTypeLabel } from "@/lib/devices"
import { trpc } from "@/lib/trpc"
import type { RouterOutputs } from "@/lib/trpc"
import { usePermissions } from "@/lib/use-permissions"

type TimedSession = RouterOutputs["accessSessions"]["active"][number]

const EXTEND_MINUTES = 60
/** Longer groups are summarized until someone asks for the full list. */
const COLLAPSED_DEVICES = 3

function timeLeft(expiresAt: Date | string, now: number) {
  const minutes = Math.round((new Date(expiresAt).getTime() - now) / 60_000)
  if (minutes < 1) return "Less than a minute left"
  if (minutes === 1) return "1 minute left"
  if (minutes < 60) return `${minutes} minutes left`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest === 0 ? `${hours} h left` : `${hours} h ${rest} min left`
}

export function TimedSessionsCard({
  device,
}: {
  device?: { id: string; name: string; infrastructure: boolean }
}) {
  const { can, isPlatformAdmin } = usePermissions()
  const [startOpen, setStartOpen] = React.useState(false)
  const [now, setNow] = React.useState(() => Date.now())
  const sessionsQuery = trpc.accessSessions.active.useQuery(
    device ? { deviceId: device.id } : undefined,
    { refetchInterval: 15_000 }
  )

  React.useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 15_000)
    return () => window.clearInterval(id)
  }, [])

  const mayConnect =
    can("device:start_ssh") ||
    can("device:start_vnc") ||
    can("device:start_rdp")
  const canStart = mayConnect && (!device?.infrastructure || isPlatformAdmin)
  const sessions = sessionsQuery.data ?? []

  return (
    <SectionCard
      title="Timed sessions"
      description={
        device
          ? "Who can reach this device from their own computer right now."
          : "Devices opened to someone's own computer. Each session closes on its own."
      }
      actions={
        canStart ? (
          <Button size="sm" onClick={() => setStartOpen(true)}>
            <PlusIcon />
            Start session
          </Button>
        ) : null
      }
    >
      {sessionsQuery.isLoading ? (
        <Skeleton className="h-16 w-full" />
      ) : sessionsQuery.isError ? (
        <p className="text-sm text-muted-foreground">
          We couldn&apos;t load timed sessions.
        </p>
      ) : sessions.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No timed sessions are open.
        </p>
      ) : (
        <ul className="flex flex-col divide-y">
          {sessions.map((session) => (
            <TimedSessionRow
              key={session.groupId}
              session={session}
              now={now}
              showDevices={!device}
            />
          ))}
        </ul>
      )}
      <StartSessionDialog
        open={startOpen}
        onOpenChange={setStartOpen}
        device={device}
      />
    </SectionCard>
  )
}

function TimedSessionRow({
  session,
  now,
  showDevices,
}: {
  session: TimedSession
  now: number
  showDevices: boolean
}) {
  const utils = trpc.useUtils()
  const [expanded, setExpanded] = React.useState(false)
  const [certificateOpen, setCertificateOpen] = React.useState(false)
  const extend = trpc.accessSessions.extend.useMutation({
    async onSuccess(result) {
      await utils.accessSessions.active.invalidate()
      toast.success(`Session runs until ${formatDate(result.expiresAt)}`)
    },
    onError(error) {
      toast.error(error.message || "We couldn't extend the session.")
    },
  })
  const end = trpc.accessSessions.end.useMutation({
    async onSuccess() {
      await utils.accessSessions.active.invalidate()
      toast.success("Session ended")
    },
    onError() {
      toast.error("We couldn't end that session.")
    },
  })
  const pending = extend.isPending || end.isPending
  const visible = expanded
    ? session.devices
    : session.devices.slice(0, COLLAPSED_DEVICES)
  const hidden = session.devices.length - visible.length

  return (
    <li className="flex flex-wrap items-start justify-between gap-3 py-3 first:pt-0 last:pb-0">
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="outline">
            {serviceTypeLabel[session.serviceType] ?? session.serviceType}
          </Badge>
          <span className="text-sm font-medium">
            {timeLeft(session.expiresAt, now)}
          </span>
          {session.source === "claude" ? (
            <Badge variant="secondary">Started from Claude</Badge>
          ) : null}
        </div>
        <p className="text-sm text-muted-foreground">
          {session.startedBy} from {session.tunnels.join(", ")}
          {session.reason ? `: ${session.reason}` : ""}
        </p>
        <ul className="flex flex-col gap-0.5 text-sm">
          {visible.map((entry) => (
            <li
              key={entry.deviceId}
              className="flex flex-wrap items-center gap-x-3"
            >
              {showDevices ? <span>{entry.deviceName}</span> : null}
              <CopyableText value={entry.address} className="text-xs" />
              <span className="font-mono text-xs text-muted-foreground">
                port {entry.port}
              </span>
            </li>
          ))}
        </ul>
        {hidden > 0 || expanded ? (
          <Button
            variant="link"
            size="sm"
            className="h-auto w-fit p-0"
            onClick={() => setExpanded((current) => !current)}
          >
            {expanded ? "Show fewer" : `Show ${hidden} more`}
          </Button>
        ) : null}
      </div>
      <div className="flex gap-2">
        {session.canGetCertificate ? (
          <Button
            variant="outline"
            size="sm"
            onClick={() => setCertificateOpen(true)}
          >
            Get certificate
          </Button>
        ) : null}
        {session.canExtend ? (
          <Button
            variant="outline"
            size="sm"
            disabled={pending}
            onClick={() =>
              extend.mutate({
                groupId: session.groupId,
                minutes: Math.min(
                  Math.ceil(
                    (new Date(session.expiresAt).getTime() - Date.now()) /
                      60_000
                  ) + EXTEND_MINUTES,
                  ACCESS_SESSION_MAX_MINUTES
                ),
              })
            }
          >
            Add an hour
          </Button>
        ) : null}
        {session.canEnd ? (
          <Button
            variant="outline"
            size="sm"
            disabled={pending}
            onClick={() => end.mutate({ groupId: session.groupId })}
          >
            End
          </Button>
        ) : null}
      </div>
      {session.canGetCertificate ? (
        <SshCertificateDialog
          groupId={session.groupId}
          address={session.devices[0]?.address}
          open={certificateOpen}
          onOpenChange={setCertificateOpen}
        />
      ) : null}
    </li>
  )
}
