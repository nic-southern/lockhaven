import { createReadStream } from "node:fs"
import { Readable } from "node:stream"
import { stat } from "node:fs/promises"

import { type NextRequest, NextResponse } from "next/server"

import { auth } from "@/auth"
import { resolveAdminPrincipalByEmail } from "@nms/auth/server"
import {
  resolveRecordingFilePath,
  sessionRecordingRoot,
} from "@nms/shared/session-recording"

import { loadRecordedSession } from "@/lib/session-recording-access"

async function authorizedSession(request: NextRequest, sessionId: string) {
  const session = await auth.api.getSession({
    headers: request.headers,
  })
  const email = session?.user?.email
  if (!email) {
    return {
      error: NextResponse.json(
        { error: "Sign in to continue." },
        { status: 401 }
      ),
    }
  }
  const actor = await resolveAdminPrincipalByEmail(email)
  if (!actor) {
    return {
      error: NextResponse.json(
        { error: "Sign in to continue." },
        { status: 401 }
      ),
    }
  }

  const loaded = await loadRecordedSession(actor, sessionId)
  if (!loaded.ok) return { error: loaded.response }

  return { session: loaded.session }
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params
  const result = await authorizedSession(request, id)
  if (result.error) return result.error

  const filePath = resolveRecordingFilePath(
    sessionRecordingRoot(),
    result.session.recordingPath
  )
  if (!filePath) {
    return NextResponse.json(
      { error: "No recording is available." },
      { status: 404 }
    )
  }

  try {
    const info = await stat(filePath)
    if (!info.isFile()) {
      return NextResponse.json(
        { error: "No recording is available." },
        { status: 404 }
      )
    }
    const stream = createReadStream(filePath)
    return new NextResponse(Readable.toWeb(stream) as ReadableStream, {
      status: 200,
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Disposition": `attachment; filename="session-${id}.guac"`,
        "Content-Length": String(info.size),
        "Cache-Control": "private, no-store",
      },
    })
  } catch {
    return NextResponse.json(
      { error: "No recording is available." },
      { status: 404 }
    )
  }
}
