"use client"

import * as React from "react"
import { toast } from "sonner"
import {
  deviceSupportsSshCertificates,
  SSH_CERTIFICATE_MIN_AGENT_VERSION,
} from "@nms/shared"

import { ConfirmDialog } from "@/components/dashboard/confirm-dialog"
import { SectionCard } from "@/components/dashboard/section-card"
import {
  StatusIndicator,
  type StatusTone,
} from "@/components/dashboard/status-indicator"
import { Switch } from "@/components/ui/switch"
import { formatDate, formatRelativeTime } from "@/lib/dashboard"
import { trpc } from "@/lib/trpc"

import { type DeviceDetail, useInvalidateDevice } from "./shared"

function statusOf(device: DeviceDetail): { tone: StatusTone; label: string } {
  const status = device.sshCertificateStatus
  if (device.sshCertificatesEnabled) {
    if (status === "ready") return { tone: "online", label: "Working" }
    if (status === "failed") return { tone: "danger", label: "Not working" }
    if (status === "unsupported") {
      return { tone: "warning", label: "Not possible here" }
    }
    return { tone: "neutral", label: "Waiting for the device" }
  }
  if (!status || status === "off") return { tone: "neutral", label: "Off" }
  return status === "failed"
    ? { tone: "danger", label: "Still on" }
    : { tone: "neutral", label: "Turning off" }
}

export function SshCertificatesCard({
  device,
  canUpdate,
}: {
  device: DeviceDetail
  canUpdate: boolean
}) {
  const invalidateDevice = useInvalidateDevice(device.id)
  const [confirm, setConfirm] = React.useState<"on" | "off" | null>(null)
  const setEnabled = trpc.devices.setSshCertificates.useMutation({
    async onSuccess() {
      setConfirm(null)
      await invalidateDevice()
      toast.success("Saved. The device applies it on its next check-in.")
    },
    onError(error) {
      toast.error(error.message || "We couldn't change certificate logins.")
    },
  })

  if (
    !device.sshCertificatesAvailable ||
    (device.osFamily ?? "").toLowerCase() !== "linux"
  ) {
    return null
  }

  const enabled = device.sshCertificatesEnabled
  const supported = deviceSupportsSshCertificates(device)
  const status = statusOf(device)

  return (
    <SectionCard
      title="Certificate logins"
      description="Lets the device accept SSH with a certificate made for one session. Saved keys keep working."
    >
      <div className="flex items-center justify-between gap-4">
        <div className="flex flex-col gap-1">
          <StatusIndicator tone={status.tone} label={status.label} />
          {device.sshCertificateDetail ? (
            <p className="text-sm text-muted-foreground">
              {device.sshCertificateDetail}
            </p>
          ) : null}
          {device.sshCertificateCheckedAt ? (
            <p
              className="text-xs text-muted-foreground"
              title={formatDate(device.sshCertificateCheckedAt)}
            >
              Reported {formatRelativeTime(device.sshCertificateCheckedAt)}
            </p>
          ) : null}
          {!supported ? (
            <p className="text-xs text-muted-foreground">
              Needs agent {SSH_CERTIFICATE_MIN_AGENT_VERSION} or newer.
            </p>
          ) : null}
        </div>
        {canUpdate ? (
          <Switch
            checked={enabled}
            disabled={setEnabled.isPending || (!supported && !enabled)}
            aria-label="Certificate logins"
            onCheckedChange={(checked) => setConfirm(checked ? "on" : "off")}
          />
        ) : null}
      </div>
      <ConfirmDialog
        open={confirm !== null}
        onOpenChange={(open) => {
          if (!open) setConfirm(null)
        }}
        title={
          confirm === "off"
            ? "Turn off certificate logins?"
            : "Turn on certificate logins?"
        }
        description={
          confirm === "off"
            ? "The device goes back to its saved keys. It keeps certificates on if they are the only way to log in."
            : "The agent adds the setting, reloads the SSH server and tries a login. If that doesn't work, it puts the old settings back. Open connections stay open."
        }
        confirmLabel={confirm === "off" ? "Turn off" : "Turn on"}
        pending={setEnabled.isPending}
        onConfirm={() =>
          setEnabled.mutate({ id: device.id, enabled: confirm === "on" })
        }
      />
    </SectionCard>
  )
}
