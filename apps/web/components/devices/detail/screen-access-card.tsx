"use client"

import * as React from "react"
import { toast } from "sonner"
import {
  deviceSupportsScreenTunnel,
  SCREEN_TUNNEL_MIN_AGENT_VERSION,
  SCREEN_TUNNEL_SSH_PORT,
  screenIsLocalOnly,
  screenTunnelReady,
  type ScreenTunnelMode,
} from "@nms/shared"

import { ConfirmDialog } from "@/components/dashboard/confirm-dialog"
import { SectionCard } from "@/components/dashboard/section-card"
import { SelectField } from "@/components/dashboard/select-field"
import {
  StatusIndicator,
  type StatusTone,
} from "@/components/dashboard/status-indicator"
import { trpc } from "@/lib/trpc"

import { type DeviceDetail, useInvalidateDevice } from "./shared"

const options: Array<{ value: ScreenTunnelMode; label: string }> = [
  { value: "off", label: "Direct" },
  { value: "tunnel", label: "Through SSH" },
  { value: "local", label: "Only through SSH" },
]

const confirmations: Record<
  ScreenTunnelMode,
  { title: string; description: string }
> = {
  off: {
    title: "Open the screen directly again?",
    description:
      "VNC goes back to the private network and asks for its password. If the saved one was deleted, the device still has it; the SSH certificates guide says where.",
  },
  tunnel: {
    title: "Open the screen through SSH?",
    description:
      "New browser and app sessions sign in with a certificate that only opens the screen. The VNC port stays open, so you can try this first.",
  },
  local: {
    title: "Open the screen only through SSH?",
    description:
      "VNC leaves the network. If the agent runs it, the screen no longer needs a password and the saved one is deleted. Open the screen once with Through SSH before you choose this.",
  },
}

function statusOf(device: DeviceDetail): { tone: StatusTone; label: string } {
  const mode = device.screenTunnelMode
  if (mode === "off") {
    return screenIsLocalOnly(device)
      ? { tone: "neutral", label: "Changing back" }
      : { tone: "neutral", label: "Direct" }
  }
  if (
    device.screenTunnel &&
    device.screenTunnel.port !== SCREEN_TUNNEL_SSH_PORT
  ) {
    return { tone: "warning", label: "Needs SSH on port 22" }
  }
  if (!screenTunnelReady(device)) {
    return { tone: "neutral", label: "Waiting for the device" }
  }
  if (mode === "tunnel") return { tone: "online", label: "Ready" }
  return screenIsLocalOnly(device)
    ? { tone: "online", label: "Off the network" }
    : { tone: "warning", label: "VNC is still on the network" }
}

export function ScreenAccessCard({
  device,
  canUpdate,
}: {
  device: DeviceDetail
  canUpdate: boolean
}) {
  const invalidateDevice = useInvalidateDevice(device.id)
  const [choice, setChoice] = React.useState<ScreenTunnelMode | null>(null)
  const setMode = trpc.devices.setScreenTunnel.useMutation({
    async onSuccess() {
      setChoice(null)
      await invalidateDevice()
      toast.success("Saved. The device applies it on its next check-in.")
    },
    onError(error) {
      toast.error(error.message || "We couldn't change how the screen opens.")
    },
  })

  const mode = device.screenTunnelMode
  const offered =
    device.screenTunnelsAvailable &&
    (device.osFamily ?? "").toLowerCase() === "linux" &&
    device.services.some((service) => service.serviceType === "vnc")
  if (!offered && mode === "off") return null

  const supported = deviceSupportsScreenTunnel(device)
  const certificatesWork =
    device.sshCertificatesEnabled && device.sshCertificateStatus === "ready"
  const status = statusOf(device)
  const needs = !supported
    ? `Needs agent ${SCREEN_TUNNEL_MIN_AGENT_VERSION} or newer.`
    : !certificatesWork
      ? "Needs working certificate logins."
      : null
  const shown = choice ?? mode

  return (
    <SectionCard
      title="Screen access"
      description="How VNC sessions reach this device's screen."
    >
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-col gap-1">
          <StatusIndicator tone={status.tone} label={status.label} />
          {needs ? (
            <p className="text-xs text-muted-foreground">{needs}</p>
          ) : null}
        </div>
        {canUpdate ? (
          <SelectField
            aria-label="Screen access"
            size="sm"
            value={mode}
            disabled={setMode.isPending || (needs !== null && mode === "off")}
            onValueChange={(value) => {
              if (value !== mode) setChoice(value as ScreenTunnelMode)
            }}
            options={options}
          />
        ) : null}
      </div>
      <ConfirmDialog
        open={choice !== null}
        onOpenChange={(open) => {
          if (!open) setChoice(null)
        }}
        title={confirmations[shown].title}
        description={confirmations[shown].description}
        confirmLabel="Save"
        pending={setMode.isPending}
        onConfirm={() => {
          if (choice) setMode.mutate({ id: device.id, mode: choice })
        }}
      />
    </SectionCard>
  )
}
