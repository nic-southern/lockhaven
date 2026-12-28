"use client"

import * as React from "react"
import Link from "next/link"
import { useSearchParams } from "next/navigation"

import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { CodeBlock } from "@/components/dashboard/code-block"
import { FormField } from "@/components/dashboard/form-field"
import { PageHeader } from "@/components/dashboard/page-header"
import {
  JoinProgress,
  JoinReview,
} from "@/components/devices/device-join-review"
import { agentInstallCommand } from "@/lib/agent-package"
import { useVpnBaseUrl } from "@/lib/use-vpn-base-url"
import { formatJoinCode, normalizeJoinCode } from "@nms/shared"

function AddDevice() {
  const linked = normalizeJoinCode(useSearchParams().get("code") ?? "")
  const [entry, setEntry] = React.useState(linked ? formatJoinCode(linked) : "")
  const [code, setCode] = React.useState(linked)
  const [approvedId, setApprovedId] = React.useState<string | null>(null)
  const baseUrl = useVpnBaseUrl()
  const typed = normalizeJoinCode(entry)

  function startOver() {
    setApprovedId(null)
    setCode(null)
    setEntry("")
  }

  if (approvedId) {
    return <JoinProgress id={approvedId} onAddAnother={startOver} />
  }
  if (code) {
    return (
      <JoinReview code={code} onApproved={setApprovedId} onBack={startOver} />
    )
  }
  return (
    <div className="grid items-start gap-6 lg:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle>1. Install the agent</CardTitle>
          <CardDescription>
            Send this link to whoever is at the computer. They download one file
            and open it. The link holds no secret.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <CodeBlock label="Link to send" value={`${baseUrl}/get-agent`} />
          <CodeBlock
            label="Or run this on it, with or without a desktop"
            value={agentInstallCommand(baseUrl)}
          />
          <p className="text-sm text-muted-foreground">
            For Debian. Other systems, images, and gateways use{" "}
            <Link
              className="underline underline-offset-4"
              href="/enrollment-tokens"
            >
              enrollment tokens
            </Link>
            .
          </p>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>2. Enter its code</CardTitle>
          <CardDescription>
            The computer shows a code when the installer finishes. A code lasts
            one hour, then the computer shows a new one.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form
            className="flex flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault()
              if (typed) setCode(typed)
            }}
          >
            <FormField label="Code" htmlFor="join-code">
              <Input
                id="join-code"
                className="font-mono tracking-widest uppercase"
                placeholder="XXXX-XXXX"
                autoComplete="off"
                autoFocus
                value={entry}
                onChange={(event) => setEntry(event.target.value)}
              />
            </FormField>
            <Button type="submit" className="w-full sm:w-fit" disabled={!typed}>
              Continue
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  )
}

export default function AddDevicePage() {
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        badge="Devices"
        title="Add device"
        description="Install the agent on a computer, then approve it here. SSH is set up for you, and so is screen sharing if the computer has an X11 desktop."
      />
      <React.Suspense fallback={<Skeleton className="h-64 w-full" />}>
        <AddDevice />
      </React.Suspense>
    </div>
  )
}
