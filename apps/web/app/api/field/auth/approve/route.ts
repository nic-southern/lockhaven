import { auth } from "@/auth"
import { securitySetupComplete } from "@nms/api-contract"
import { resolveAdminPrincipalByEmail } from "@nms/auth/server"

import { isAllowedFieldRedirectUri, issueFieldHandoff } from "@/lib/field-auth"
import { consoleOrigins, verifyRequestOrigin } from "@/lib/request-origin"

/** Answers the "Sign in to the app?" page with the address to return to. */
export async function POST(request: Request) {
  const origin = verifyRequestOrigin({
    method: request.method,
    headers: request.headers,
    trustedOrigins: consoleOrigins(),
  })
  if (!origin.ok) {
    return Response.json({ error: "Not allowed." }, { status: 403 })
  }

  const body = (await request.json().catch(() => null)) as {
    redirectUri?: unknown
    state?: unknown
  } | null
  const redirectUri =
    typeof body?.redirectUri === "string" ? body.redirectUri.trim() : ""
  const state =
    typeof body?.state === "string" && body.state ? body.state : null
  if (!isAllowedFieldRedirectUri(redirectUri)) {
    return Response.json(
      { error: "Start the sign-in again from the app." },
      { status: 400 }
    )
  }

  const session = await auth.api.getSession({ headers: request.headers })
  const actor = session?.user?.email
    ? await resolveAdminPrincipalByEmail(session.user.email)
    : null
  if (!session || !actor) {
    return Response.json({ error: "Sign in to continue." }, { status: 401 })
  }
  if (!securitySetupComplete(actor)) {
    return Response.json(
      { error: "Finish setting up your account security to continue." },
      { status: 403 }
    )
  }

  const { code } = await issueFieldHandoff({
    userId: session.user.id,
    redirectUri,
    state,
  })
  const target = new URL(redirectUri)
  target.searchParams.set("code", code)
  if (state) target.searchParams.set("state", state)

  return Response.json(
    { url: target.toString() },
    { headers: { "Cache-Control": "no-store" } }
  )
}
