import { NextResponse, type NextRequest } from "next/server"

import { securitySetupComplete } from "@nms/api-contract"
import { resolveAdminPrincipalByEmail } from "@nms/auth/server"
import { gatewayIdentityForUser } from "@nms/remote-access"

import { auth } from "@/auth"

const GUACAMOLE_LAUNCH_COOKIE = "guacamole_launch"

function getAppBaseUrl() {
  return (
    process.env.APP_BASE_URL ??
    process.env.BETTER_AUTH_URL ??
    "http://localhost:3000"
  )
}

/**
 * Tells the session gateway who is asking. The identity belongs to one Console
 * user and can only open connections that user launched, so this never grants
 * more than the launch itself did.
 */
async function handleAuth(request: NextRequest) {
  const session = await auth.api.getSession({
    headers: request.headers,
  })

  const actor = session?.user?.email
    ? await resolveAdminPrincipalByEmail(session.user.email)
    : null

  if (!actor) {
    return NextResponse.redirect(new URL("/sign-in", getAppBaseUrl()), {
      status: 302,
    })
  }

  if (!securitySetupComplete(actor)) {
    return NextResponse.redirect(new URL("/setup-security", getAppBaseUrl()), {
      status: 302,
    })
  }

  if (!request.cookies.get(GUACAMOLE_LAUNCH_COOKIE)) {
    return NextResponse.redirect(new URL("/", getAppBaseUrl()), { status: 302 })
  }

  return new NextResponse(null, {
    status: 200,
    headers: {
      "Cache-Control": "no-store",
      "X-Authenticated-User": gatewayIdentityForUser(actor.id),
    },
  })
}

export const GET = handleAuth
export const POST = handleAuth
export const HEAD = handleAuth
