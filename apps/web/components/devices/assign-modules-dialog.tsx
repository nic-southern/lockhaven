"use client"

import * as React from "react"
import Link from "next/link"
import { toast } from "sonner"

import { agentCollectorTypeLabels } from "@nms/shared"

import { EmptyState } from "@/components/dashboard/empty-state"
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
import { Skeleton } from "@/components/ui/skeleton"
import { trpc } from "@/lib/trpc"

/**
 * Picks one or more modules and attaches them to the chosen devices. Used by
 * the Devices table for a single row and for a selection.
 */
export function AssignModulesDialog({
  open,
  deviceIds,
  deviceName,
  onClose,
  onAssigned,
}: {
  open: boolean
  deviceIds: string[]
  /** Shown in the title when exactly one device is chosen. */
  deviceName?: string
  onClose: () => void
  onAssigned?: () => void
}) {
  const utils = trpc.useUtils()
  const modulesQuery = trpc.agentModules.list.useQuery(undefined, {
    enabled: open,
  })
  const organizationsQuery = trpc.organizations.list.useQuery(undefined, {
    enabled: open,
  })
  const assignDevices = trpc.agentModules.assignDevices.useMutation()
  const [chosen, setChosen] = React.useState<string[]>([])
  const [pending, setPending] = React.useState(false)

  const modules = modulesQuery.data ?? []
  const organizations = organizationsQuery.data ?? []
  const showOrganization = organizations.length > 1
  const count = deviceIds.length
  const target =
    count === 1 && deviceName
      ? deviceName
      : `${count} ${count === 1 ? "device" : "devices"}`

  function close() {
    setChosen([])
    onClose()
  }

  function toggle(id: string, checked: boolean) {
    setChosen((current) =>
      checked ? [...current, id] : current.filter((item) => item !== id)
    )
  }

  async function submit() {
    setPending(true)
    let assigned = 0
    let skipped = 0
    const failures: string[] = []
    for (const moduleId of chosen) {
      try {
        const result = await assignDevices.mutateAsync({ moduleId, deviceIds })
        assigned += result.assigned
        skipped += result.skipped
      } catch (error) {
        const name = modules.find((item) => item.id === moduleId)?.name
        const reason = error instanceof Error ? error.message : ""
        failures.push(reason ? `${name}: ${reason}` : (name ?? "Module"))
      }
    }
    setPending(false)
    await Promise.all([
      utils.agentModules.list.invalidate(),
      utils.agentModules.forDevice.invalidate(),
    ])

    if (failures.length > 0) {
      toast.error(`We couldn't assign ${failures.join("; ")}`)
      if (assigned === 0) return
    }
    if (assigned > 0) {
      toast.success(
        skipped > 0
          ? `Modules assigned. ${skipped} already in place.`
          : "Modules assigned. Devices report on their next check-in."
      )
    } else if (failures.length === 0) {
      toast.info("Those devices already had the modules you picked.")
    }
    onAssigned?.()
    close()
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !next && close()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Assign modules to {target}</DialogTitle>
          <DialogDescription>
            A module is a set of facts the agent reads on a device, such as
            whether a process is running. Assigning one installs nothing on the
            device.
          </DialogDescription>
        </DialogHeader>
        {modulesQuery.isLoading ? (
          <Skeleton className="h-32 rounded-lg" />
        ) : modules.length === 0 ? (
          <EmptyState
            title="No modules yet"
            description="Create a module first, then come back to assign it."
            action={
              <Button asChild size="sm" variant="outline">
                <Link href="/modules">Go to Modules</Link>
              </Button>
            }
          />
        ) : (
          <ul className="flex max-h-[50vh] flex-col gap-2 overflow-y-auto">
            {modules.map((item) => {
              const id = `assign-module-${item.id}`
              const organization = organizations.find(
                (entry) => entry.id === item.organizationId
              )
              return (
                <li key={item.id}>
                  <label
                    htmlFor={id}
                    className="flex cursor-pointer items-start gap-3 rounded-lg border p-3 transition-colors hover:bg-muted/50 has-[[data-state=checked]]:border-primary/50 has-[[data-state=checked]]:bg-primary/5"
                  >
                    <Checkbox
                      id={id}
                      className="mt-0.5"
                      checked={chosen.includes(item.id)}
                      onCheckedChange={(value) =>
                        toggle(item.id, value === true)
                      }
                    />
                    <span className="flex min-w-0 flex-col gap-1.5">
                      <span className="text-sm font-medium">
                        {item.name}
                        {showOrganization && organization ? (
                          <span className="font-normal text-muted-foreground">
                            {" "}
                            · {organization.name}
                          </span>
                        ) : null}
                      </span>
                      <span className="flex flex-wrap gap-1">
                        {item.collectors.map((collector) => (
                          <Badge key={collector.id} variant="outline">
                            {agentCollectorTypeLabels[collector.type]}
                          </Badge>
                        ))}
                      </span>
                    </span>
                  </label>
                </li>
              )
            })}
          </ul>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={close}>
            Cancel
          </Button>
          <Button
            onClick={() => void submit()}
            disabled={pending || chosen.length === 0}
          >
            {chosen.length > 1 ? `Assign ${chosen.length} modules` : "Assign"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
