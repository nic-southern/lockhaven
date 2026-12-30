import { randomUUID } from "node:crypto"

import {
  addressKey,
  enforceRateLimit,
  rateLimitPolicies,
} from "@/lib/rate-limit-server"
import {
  onApprovalChange,
  resolveApprovalListener,
  securitySetupComplete,
  waitingRequests,
} from "@nms/api-contract"
import { parseBearerToken } from "@nms/auth"
import { resolveSessionPrincipal } from "@nms/auth/server"
import { db } from "@nms/db/client"

export const dynamic = "force-dynamic"

/**
 * How often the list is sent when nothing changed. It keeps the connection
 * open, and is how a removed phone or a suspended person gets cut off.
 */
const REPEAT_MS = 55_000
const MAX_STREAMS_PER_PERSON = 10

const streams = new Map<string, number>()

/** A phone's own token, or the app's sign-in while it is on screen. */
async function resolve(token: string) {
  const actor =
    (await resolveApprovalListener(db, token)) ??
    (await resolveSessionPrincipal(token))
  return actor && securitySetupComplete(actor) ? actor : null
}

/** Sends what waits for a person's answer, now and whenever it changes. */
export async function GET(request: Request) {
  const limited = await enforceRateLimit(
    `approval-stream:${addressKey(request.headers)}`,
    rateLimitPolicies.approvalStreamPerAddress
  )
  if (limited) return limited
  const token = parseBearerToken(request.headers.get("authorization"))
  const actor = token ? await resolve(token) : null
  if (!token || !actor) {
    return Response.json({ error: "Sign in to continue." }, { status: 401 })
  }
  const open = streams.get(actor.id) ?? 0
  if (open >= MAX_STREAMS_PER_PERSON) {
    return Response.json({ error: "Too many connections." }, { status: 429 })
  }
  streams.set(actor.id, open + 1)

  let stop = () => {}
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder()
      let stopped = false
      let sending = false
      let again = false

      stop = () => {
        if (stopped) return
        stopped = true
        clearInterval(timer)
        unfollow()
        const left = (streams.get(actor.id) ?? 1) - 1
        if (left > 0) streams.set(actor.id, left)
        else streams.delete(actor.id)
        try {
          controller.close()
        } catch {
          // The other side already closed it.
        }
      }

      async function send() {
        if (sending) {
          again = true
          return
        }
        sending = true
        try {
          do {
            again = false
            const current = await resolve(token!)
            if (!current) return stop()
            const requests = await waitingRequests({
              db,
              actor: current,
              requestId: randomUUID(),
            })
            if (stopped) return
            controller.enqueue(
              encoder.encode(`data: ${JSON.stringify({ requests })}\n\n`)
            )
          } while (again)
        } catch (error) {
          console.error("[approvals] stream failed", error)
          stop()
        } finally {
          sending = false
        }
      }

      const timer = setInterval(() => void send(), REPEAT_MS)
      const unfollow = onApprovalChange(actor.id, () => void send())
      if (request.signal.aborted) return stop()
      request.signal.addEventListener("abort", stop)
      void send()
    },
    cancel() {
      stop()
    },
  })
  return new Response(body, {
    headers: {
      "Content-Type": "text/event-stream",
      // no-transform: compressing would hold messages back.
      "Cache-Control": "no-store, no-transform",
      "X-Accel-Buffering": "no",
    },
  })
}
