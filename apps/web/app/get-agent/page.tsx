import type { Metadata } from "next"

import { AuthShell } from "@/components/auth/auth-shell"
import { Button } from "@/components/ui/button"

export const metadata: Metadata = { title: "Set up a computer" }

const steps = [
  "Download the installer and open it. Your computer asks for its password.",
  "When it finishes, open Lockhaven setup from your apps to see a code.",
  "Read the code to the person who asked you to install this. They do the rest.",
]

export default function GetAgentPage() {
  return (
    <AuthShell
      title="Set up this computer"
      description="This lets your support team connect to this computer. Only install it if you know who asked you to."
    >
      <Button asChild size="lg">
        <a href="/install/package/lockhaven-agent_amd64.deb" download>
          Download for Debian
        </a>
      </Button>
      <p className="text-sm text-muted-foreground">
        On an ARM computer,{" "}
        <a
          className="underline underline-offset-4"
          href="/install/package/lockhaven-agent_arm64.deb"
          download
        >
          use this download
        </a>
        .
      </p>
      <ol className="flex list-decimal flex-col gap-2 pl-5 text-sm">
        {steps.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
      <div className="flex flex-col gap-2 text-sm">
        <p className="text-muted-foreground">
          If the file doesn&apos;t open, run this in a terminal. It shows the
          code when it&apos;s done.
        </p>
        <code className="overflow-x-auto rounded-lg border bg-muted/30 p-3 font-mono text-xs">
          sudo apt install ~/Downloads/lockhaven-agent_amd64.deb && sudo
          lockhaven-agent status
        </code>
      </div>
    </AuthShell>
  )
}
