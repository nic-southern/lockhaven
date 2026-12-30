"use client"

import * as React from "react"

import { AuthShell } from "@/components/auth/auth-shell"
import { Button } from "@/components/ui/button"

const FAILED =
  "We couldn't finish the sign-in. Go back to the app and try again."

export function ApproveSignIn({
  email,
  redirectUri,
  state,
}: {
  email: string
  redirectUri: string
  state: string | null
}) {
  const [status, setStatus] = React.useState<"asking" | "pending" | "declined">(
    "asking"
  )
  const [error, setError] = React.useState<string | null>(null)

  async function approve() {
    setError(null)
    setStatus("pending")
    try {
      const response = await fetch("/api/field/auth/approve", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ redirectUri, state }),
      })
      const body = (await response.json().catch(() => null)) as {
        url?: string
        error?: string
      } | null
      if (!response.ok || !body?.url) {
        setError(body?.error ?? FAILED)
        setStatus("asking")
        return
      }
      window.location.assign(body.url)
    } catch {
      setError(FAILED)
      setStatus("asking")
    }
  }

  if (status === "declined") {
    return (
      <AuthShell
        title="Nothing was signed in"
        description="You can close this tab."
      >
        {null}
      </AuthShell>
    )
  }

  return (
    <AuthShell
      title="Sign in to the app?"
      description={`The app on this device will be signed in as ${email}.`}
    >
      <p className="text-sm text-muted-foreground">
        Any program on this device can open this page. Continue only if you just
        started signing in from the app.
      </p>
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
      <div className="flex gap-2">
        <Button
          className="flex-1"
          disabled={status === "pending"}
          onClick={() => void approve()}
        >
          {status === "pending" ? "Signing in…" : "Continue"}
        </Button>
        <Button
          variant="outline"
          className="flex-1"
          disabled={status === "pending"}
          onClick={() => setStatus("declined")}
        >
          Cancel
        </Button>
      </div>
    </AuthShell>
  )
}
