"use client"

import * as React from "react"
import { toast } from "sonner"

import { SectionCard } from "@/components/dashboard/section-card"
import { Button } from "@/components/ui/button"
import { trpc } from "@/lib/trpc"
import type { RouterOutputs } from "@/lib/trpc"

type Waiting = RouterOutputs["sessionApprovals"]["waiting"][number]

function timeLeft(expiresAt: Date | string, now: number) {
  const seconds = Math.max(
    0,
    Math.round((new Date(expiresAt).getTime() - now) / 1000)
  )
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`
}

/** Sessions that a connected app asked for. Nothing shows while none wait. */
export function SessionApprovalsCard() {
  const waiting = trpc.sessionApprovals.waiting.useQuery(undefined, {
    refetchInterval: 5_000,
    select: (rows) => rows.filter((row) => row.type === "session"),
  })
  const requests = waiting.data ?? []
  if (requests.length === 0) return null
  return (
    <SectionCard
      title="Waiting for you"
      description="Decline anything you didn't ask Claude to do."
    >
      <ul className="flex flex-col divide-y">
        {requests.map((request) => (
          <WaitingRow key={request.id} request={request} />
        ))}
      </ul>
    </SectionCard>
  )
}

function WaitingRow({ request }: { request: Waiting }) {
  const utils = trpc.useUtils()
  const [now, setNow] = React.useState(() => Date.now())
  React.useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [])
  const decide = trpc.sessionApprovals.decide.useMutation({
    onSuccess(result) {
      toast.success(
        result.status === "denied"
          ? "Request declined"
          : request.kind === "extend"
            ? "Time added"
            : "Session started"
      )
    },
    onError(error) {
      toast.error(error.message || "We couldn't answer that request.")
    },
    async onSettled() {
      await Promise.all([
        utils.sessionApprovals.waiting.invalidate(),
        utils.accessSessions.active.invalidate(),
      ])
    },
  })
  const answer = (decision: "approved" | "denied") =>
    decide.mutate({ id: request.id, decision })

  return (
    <li className="flex flex-wrap items-start justify-between gap-3 py-3 first:pt-0 last:pb-0">
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <p className="text-sm font-medium break-words">{request.title}</p>
        <p className="text-sm">{request.detail}</p>
        {request.reason ? (
          <p className="text-sm break-words text-muted-foreground">
            {request.reason}
          </p>
        ) : null}
        <p className="text-xs text-muted-foreground tabular-nums">
          Expires in {timeLeft(request.expiresAt, now)}
        </p>
      </div>
      <div className="flex gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={decide.isPending}
          onClick={() => answer("denied")}
        >
          Decline
        </Button>
        <Button
          size="sm"
          disabled={decide.isPending}
          onClick={() => answer("approved")}
        >
          Approve
        </Button>
      </div>
    </li>
  )
}
