"use client"

import * as React from "react"
import { useSearchParams } from "next/navigation"

import { AuthShell } from "@/components/auth/auth-shell"
import { Button } from "@/components/ui/button"
import { useSession } from "@/lib/auth-client"
import { getClientProductName } from "@/lib/product-name"
import { trpc } from "@/lib/trpc"
import { describeAppDestination, requestedAppScopes } from "@nms/shared"

const FAILED =
  "We couldn't finish connecting. Go back to the app and try again."

function ConnectApp() {
  const searchParams = useSearchParams()
  const productName = getClientProductName()
  const { data: session } = useSession()
  const clientId = searchParams.get("client_id") ?? ""
  const destination = describeAppDestination(searchParams.get("redirect_uri"))
  const scopes = requestedAppScopes(searchParams.get("scope"))
  const app = trpc.connectedApps.describe.useQuery(
    { clientId },
    { enabled: Boolean(clientId), retry: false }
  )
  const [pending, setPending] = React.useState<"allow" | "deny" | null>(null)
  const [error, setError] = React.useState<string | null>(null)

  if (!clientId || !destination || !searchParams.get("sig")) {
    return (
      <AuthShell
        title="Nothing to connect"
        description="Start from the app you want to connect."
      >
        <Button asChild>
          <a href="/account">Go to your account</a>
        </Button>
      </AuthShell>
    )
  }

  const appName = app.data?.name || "An app"

  async function answer(accept: boolean) {
    setError(null)
    setPending(accept ? "allow" : "deny")
    try {
      const response = await fetch("/api/auth/oauth2/consent", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ accept, oauth_query: searchParams.toString() }),
      })
      const body = (await response.json().catch(() => null)) as {
        url?: string
      } | null
      if (!response.ok || !body?.url) {
        setError(FAILED)
        setPending(null)
        return
      }
      window.location.assign(body.url)
    } catch {
      setError(FAILED)
      setPending(null)
    }
  }

  return (
    <AuthShell
      title={`Connect ${appName}?`}
      description={`It will act as ${session?.user.email ?? "you"} in ${productName}.`}
    >
      <div className="flex flex-col gap-3 text-sm">
        <p className="font-medium">{appName} will be able to:</p>
        <ul className="list-disc space-y-1.5 pl-5 text-muted-foreground">
          <li>See the devices and open sessions you can see</li>
          <li>
            Start, extend and end SSH, VNC and RDP sessions your role allows,
            without asking you here each time
          </li>
          {scopes.inventory ? (
            <li>
              Rename devices, and add or change assets and hardware models,
              where your role allows it
            </li>
          ) : null}
          {scopes.risks ? (
            <li>
              Read, add and change risks in the risk register, if you administer
              the organization
            </li>
          ) : null}
        </ul>
        <p className="text-muted-foreground">
          It never receives passwords or keys. Sessions have a time limit, and
          the activity log records sessions and changes.
        </p>
      </div>
      <div className="rounded-lg border border-border/80 bg-muted/40 px-3 py-2.5 text-sm">
        <p className="text-xs text-muted-foreground">Access goes to</p>
        <p className="font-medium break-all">
          {destination.local ? "This computer" : destination.host}
        </p>
        {destination.local ? (
          <p className="mt-1 text-xs text-muted-foreground">
            Any program on this computer can ask for this. Allow it only if you
            just started connecting from an app here.
          </p>
        ) : null}
      </div>
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
      <div className="flex gap-2">
        <Button
          className="flex-1"
          disabled={pending !== null || app.isLoading}
          onClick={() => void answer(true)}
        >
          {pending === "allow" ? "Connecting…" : "Allow"}
        </Button>
        <Button
          variant="outline"
          className="flex-1"
          disabled={pending !== null}
          onClick={() => void answer(false)}
        >
          Don&apos;t allow
        </Button>
      </div>
    </AuthShell>
  )
}

export default function ConnectAppPage() {
  return (
    <React.Suspense fallback={null}>
      <ConnectApp />
    </React.Suspense>
  )
}
