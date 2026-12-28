import { agentInstallScript } from "@/lib/agent-install-script"
import { configuredHubUrl } from "@/lib/agent-package"

export const dynamic = "force-dynamic"

/** The terminal install: `curl -fsSL <hub>/install/agent | sudo sh`. */
export function GET() {
  const hubUrl = configuredHubUrl()
  if (!hubUrl) return new Response("Not found", { status: 404 })
  return new Response(agentInstallScript(hubUrl), {
    headers: {
      "content-type": "text/x-shellscript; charset=utf-8",
      "cache-control": "no-cache",
    },
  })
}
