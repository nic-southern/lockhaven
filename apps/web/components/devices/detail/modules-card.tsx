"use client"

import * as React from "react"
import Link from "next/link"
import { toast } from "sonner"

import { agentCollectorTypeLabels } from "@nms/shared"

import { EmptyState } from "@/components/dashboard/empty-state"
import { SectionCard } from "@/components/dashboard/section-card"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { Switch } from "@/components/ui/switch"
import { trpc } from "@/lib/trpc"
import { usePermissions } from "@/lib/use-permissions"

import type { DeviceDetail } from "./shared"

/**
 * Every module in the device's organization, with a switch for the device's
 * own assignment. Modules that reach the device through its site or the
 * organization are shown as on and are changed on the Modules page.
 */
export function ModulesCard({ device }: { device: DeviceDetail }) {
  const { can } = usePermissions()
  const canManage = can("organization:admin")
  const utils = trpc.useUtils()
  const query = trpc.agentModules.forDevice.useQuery({ deviceId: device.id })

  async function refresh() {
    await Promise.all([
      utils.agentModules.forDevice.invalidate({ deviceId: device.id }),
      utils.agentModules.list.invalidate(),
    ])
  }

  const assign = trpc.agentModules.assign.useMutation({
    async onSuccess() {
      await refresh()
      toast.success("Module assigned. It reports on the next check-in.")
    },
    onError(error) {
      toast.error(error.message || "We couldn't assign that module.")
    },
  })
  const unassign = trpc.agentModules.unassign.useMutation({
    async onSuccess() {
      await refresh()
      toast.success("Module removed from this device")
    },
    onError() {
      toast.error("We couldn't remove that module.")
    },
  })
  const busy = assign.isPending || unassign.isPending
  const modules = query.data?.modules ?? []

  return (
    <SectionCard
      title="Modules"
      description="Facts this device is asked to report, such as a running process or a file's contents."
      actions={
        <Button asChild variant="ghost" size="sm">
          <Link href="/modules">All modules</Link>
        </Button>
      }
    >
      {query.isLoading ? (
        <Skeleton className="h-20 rounded-lg" />
      ) : modules.length === 0 ? (
        <EmptyState
          title="No modules yet"
          description={
            canManage
              ? "Create a module on the Modules page, then turn it on here."
              : "No modules have been set up yet."
          }
        />
      ) : (
        <ul className="flex flex-col divide-y">
          {modules.map((item) => {
            const inherited = item.viaSite || item.viaOrganization
            const direct = item.deviceAssignmentId !== null
            const source = item.viaOrganization
              ? "On for the whole organization"
              : item.viaSite
                ? `On for ${query.data?.siteName ?? "this site"}`
                : direct
                  ? "On for this device"
                  : "Off"
            return (
              <li
                key={item.id}
                className="flex items-center justify-between gap-4 py-3 first:pt-0 last:pb-0"
              >
                <div className="flex min-w-0 flex-col gap-1.5">
                  <span className="text-sm font-medium">{item.name}</span>
                  <span className="flex flex-wrap items-center gap-1">
                    {item.collectors.map((collector) => (
                      <Badge key={collector.id} variant="outline">
                        {agentCollectorTypeLabels[collector.type]}
                      </Badge>
                    ))}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-3">
                  <span className="text-xs text-muted-foreground">
                    {source}
                  </span>
                  {canManage ? (
                    <Switch
                      aria-label={`${item.name} on this device`}
                      checked={item.applies}
                      disabled={busy || inherited}
                      title={
                        inherited
                          ? "Change this on the Modules page"
                          : undefined
                      }
                      onCheckedChange={(checked) => {
                        if (checked) {
                          assign.mutate({
                            moduleId: item.id,
                            deviceId: device.id,
                          })
                        } else if (item.deviceAssignmentId) {
                          unassign.mutate({ id: item.deviceAssignmentId })
                        }
                      }}
                    />
                  ) : null}
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </SectionCard>
  )
}
