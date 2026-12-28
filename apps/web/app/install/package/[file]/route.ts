import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"
import path from "node:path"

import {
  agentHubUrl,
  fillAgentPackage,
  parseAgentPackageName,
} from "@/lib/agent-package"
import { findShippedInstallDir } from "@/lib/shipped-agent-releases"

const cache = new Map<string, Buffer>()

async function loadPackage(template: string) {
  const cached = cache.get(template)
  if (cached) return cached
  const dir = findShippedInstallDir()
  const hubUrl = agentHubUrl(
    process.env.APP_BASE_URL ?? process.env.BETTER_AUTH_URL,
    process.env.NODE_ENV === "production"
  )
  if (!dir || !hubUrl) return null
  const raw = await readFile(path.join(dir, template)).catch(() => null)
  const filled = raw && fillAgentPackage(raw, hubUrl)
  if (filled) cache.set(template, filled)
  return filled
}

/** The device installer, set up to join this Hub. It carries no secret. */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ file: string }> }
) {
  const { file } = await params
  const name = parseAgentPackageName(file)
  const body = name && (await loadPackage(name.template))
  if (!name || !body) return new Response("Not found", { status: 404 })

  if (name.checksum) {
    const digest = createHash("sha256").update(body).digest("hex")
    return new Response(`${digest}  ${file.replace(/\.sha256$/, "")}\n`, {
      headers: { "content-type": "text/plain; charset=utf-8" },
    })
  }
  return new Response(new Uint8Array(body), {
    headers: {
      "content-type": "application/vnd.debian.binary-package",
      "content-disposition": `attachment; filename="${file}"`,
      "content-length": String(body.length),
      "cache-control": "no-cache",
    },
  })
}
