"use client"

import { SmartphoneIcon } from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { formatRelativeTime } from "@/lib/dashboard"
import { trpc } from "@/lib/trpc"

/** Whether connected apps have to wait, and which phones hear about it. */
export function AppSessionApproval() {
  const utils = trpc.useUtils()
  const settings = trpc.sessionApprovals.settings.useQuery()
  const refresh = () => utils.sessionApprovals.settings.invalidate()
  const setRequired = trpc.sessionApprovals.setRequired.useMutation({
    onSuccess: (result) => {
      toast.success(
        result.required
          ? "Apps now wait for your approval"
          : "Apps can start sessions without asking you"
      )
    },
    onError: () => toast.error("We couldn't change that setting."),
    onSettled: refresh,
  })
  const removePhone = trpc.sessionApprovals.removePhone.useMutation({
    onSuccess: () => toast.success("Phone removed"),
    onError: () => toast.error("We couldn't remove that phone."),
    onSettled: refresh,
  })
  const phones = settings.data?.phones ?? []

  return (
    <div className="flex flex-col gap-3 rounded-lg border border-border/80 px-3 py-3">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <Label htmlFor="approve-app-sessions">Approve each session</Label>
          <p className="mt-1 text-xs text-muted-foreground">
            Sessions an app asks for, and extra time for them, wait until you
            approve them in the app or here. A request ends after 5 minutes
            without an answer.
          </p>
        </div>
        <Switch
          id="approve-app-sessions"
          checked={
            setRequired.isPending
              ? setRequired.variables.required
              : (settings.data?.required ?? false)
          }
          disabled={!settings.data || setRequired.isPending}
          onCheckedChange={(required) => setRequired.mutate({ required })}
        />
      </div>
      {phones.length > 0 ? (
        <ul className="flex flex-col divide-y divide-border/70 border-t border-border/70 pt-1">
          {phones.map((phone) => (
            <li
              key={phone.id}
              className="flex items-center justify-between gap-3 py-2"
            >
              <div className="flex min-w-0 items-center gap-3">
                <SmartphoneIcon className="size-4 shrink-0 text-muted-foreground" />
                <div className="min-w-0">
                  <p className="truncate text-sm">{phone.label}</p>
                  <p className="truncate text-xs text-muted-foreground">
                    Gets notifications, added{" "}
                    {formatRelativeTime(phone.createdAt)}
                  </p>
                </div>
              </div>
              <Button
                variant="ghost"
                size="sm"
                disabled={removePhone.isPending}
                onClick={() => removePhone.mutate({ id: phone.id })}
              >
                Remove
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}
