"use client"

import * as React from "react"
import { BlocksIcon } from "lucide-react"
import { toast } from "sonner"

import { ConfirmDialog } from "@/components/dashboard/confirm-dialog"
import { AppSessionApproval } from "@/components/auth/app-session-approval"
import { SectionCard } from "@/components/dashboard/section-card"
import { Button } from "@/components/ui/button"
import { formatRelativeTime } from "@/lib/dashboard"
import { trpc } from "@/lib/trpc"

export function ConnectedAppsCard() {
  const utils = trpc.useUtils()
  const query = trpc.connectedApps.list.useQuery()
  const [target, setTarget] = React.useState<{
    clientId: string
    name: string
  } | null>(null)
  const disconnect = trpc.connectedApps.disconnect.useMutation({
    onSuccess: () => {
      toast.success("App disconnected")
      setTarget(null)
      void utils.connectedApps.list.invalidate()
    },
    onError: () => toast.error("We couldn't disconnect that app."),
  })
  const address = query.data?.address
  const apps = query.data?.apps ?? []

  if (query.data && !address) return null

  async function copyAddress() {
    if (!address) return
    try {
      await navigator.clipboard.writeText(address)
      toast.success("Address copied")
    } catch {
      toast.error("We couldn't copy that. Select it and copy it yourself.")
    }
  }

  return (
    <SectionCard
      title="Connected apps"
      description="Let an assistant such as Claude start sessions and manage assets for you. Add this address as a custom connector there, then sign in when it asks."
    >
      <div className="flex flex-col gap-4">
        <div className="flex items-center gap-2 rounded-lg border border-border/80 bg-muted/40 px-3 py-2">
          <code className="min-w-0 flex-1 text-xs break-all">
            {address ?? "Loading…"}
          </code>
          <Button
            variant="outline"
            size="sm"
            disabled={!address}
            onClick={() => void copyAddress()}
          >
            Copy
          </Button>
        </div>
        <AppSessionApproval />
        {query.isError ? (
          <p className="text-sm text-destructive">
            We couldn&apos;t load your connected apps.
          </p>
        ) : apps.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {query.isLoading ? "Loading…" : "No apps are connected."}
          </p>
        ) : (
          <ul className="divide-y divide-border/70 rounded-lg border border-border/80">
            {apps.map((app) => {
              const name = app.name || "Unnamed app"
              return (
                <li
                  key={app.clientId}
                  className="flex items-center justify-between gap-3 px-3 py-2.5"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <BlocksIcon className="size-4 shrink-0 text-muted-foreground" />
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium">{name}</p>
                      <p className="truncate text-xs text-muted-foreground">
                        Connected {formatRelativeTime(app.connectedAt)}
                      </p>
                    </div>
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setTarget({ clientId: app.clientId, name })}
                  >
                    Disconnect
                  </Button>
                </li>
              )
            })}
          </ul>
        )}
      </div>
      <ConfirmDialog
        open={target !== null}
        onOpenChange={(open) => {
          if (!open) setTarget(null)
        }}
        title={`Disconnect ${target?.name ?? "this app"}?`}
        description="It loses access right away. Sessions it already started stay open until they end."
        confirmLabel="Disconnect"
        pending={disconnect.isPending}
        onConfirm={() => {
          if (target) disconnect.mutate({ clientId: target.clientId })
        }}
      />
    </SectionCard>
  )
}
