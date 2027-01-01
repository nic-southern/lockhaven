import { randomUUID } from "node:crypto"

import { requireMcpAuth } from "@better-auth/mcp"
import { createMcpHandler } from "@modelcontextprotocol/server"

import { auth } from "@/auth"
import { createConnectedAppServer } from "@/lib/connected-app-tools"
import { getServerProductName } from "@/lib/product-name"
import {
  addressKey,
  enforceRateLimit,
  rateLimitPolicies,
} from "@/lib/rate-limit-server"
import { requestInfoFromHeaders } from "@nms/api-contract"
import { appConnectionIsLive, getConnectedAppResource } from "@nms/auth"
import { resolveAdminPrincipalById } from "@nms/auth/server"
import { db } from "@nms/db/client"
import {
  CONNECTED_APP_INVENTORY_SCOPE,
  CONNECTED_APP_RISKS_SCOPE,
  CONNECTED_APP_SCOPE,
  requestedAppScopes,
} from "@nms/shared"

export const dynamic = "force-dynamic"

const MAX_BODY_BYTES = 256 * 1024

const resource = getConnectedAppResource()

/** Sends the app back to sign-in when a token no longer stands for anyone. */
function connectionEnded() {
  const url = new URL(resource!)
  return Response.json(
    {
      jsonrpc: "2.0",
      error: { code: -32000, message: "This connection has ended." },
      id: null,
    },
    {
      status: 401,
      headers: {
        "WWW-Authenticate": `Bearer error="invalid_token", resource_metadata="${url.origin}/.well-known/oauth-protected-resource${url.pathname}"`,
      },
    }
  )
}

const handle = resource
  ? requireMcpAuth(
      auth,
      async (request, claims) => {
        const userId = claims.sub
        const clientId = claims.azp
        if (
          !userId ||
          typeof clientId !== "string" ||
          !(await appConnectionIsLive({
            userId,
            clientId,
            issuedAt: claims.iat ?? 0,
            scope: CONNECTED_APP_SCOPE,
          }))
        ) {
          return connectionEnded()
        }
        const actor = await resolveAdminPrincipalById(userId)
        if (!actor) return connectionEnded()

        // Connections made before these existed don't include them.
        const requested = requestedAppScopes(String(claims.scope ?? ""))
        const stillAllowed = (asked: boolean, scope: string) =>
          asked &&
          appConnectionIsLive({
            userId,
            clientId,
            issuedAt: claims.iat ?? 0,
            scope,
          })
        const [inventory, risks] = await Promise.all([
          stillAllowed(requested.inventory, CONNECTED_APP_INVENTORY_SCOPE),
          stillAllowed(requested.risks, CONNECTED_APP_RISKS_SCOPE),
        ])

        const limited = await enforceRateLimit(
          `connected-app:${userId}`,
          rateLimitPolicies.connectedAppPerUser
        )
        if (limited) return limited

        const handler = createMcpHandler(
          () =>
            createConnectedAppServer(
              {
                db,
                actor,
                requestId: randomUUID(),
                request: requestInfoFromHeaders(request.headers),
              },
              getServerProductName(),
              { inventory, risks }
            ),
          { responseMode: "json", maxRequestBodySize: MAX_BODY_BYTES }
        )
        return handler.fetch(request)
      },
      {
        resource,
        requiredScopes: [CONNECTED_APP_SCOPE],
        challengeScopes: [
          CONNECTED_APP_SCOPE,
          CONNECTED_APP_INVENTORY_SCOPE,
          CONNECTED_APP_RISKS_SCOPE,
        ],
      }
    )
  : null

async function serve(request: Request) {
  if (!handle) {
    return Response.json({ error: "Not available." }, { status: 404 })
  }
  const limited = await enforceRateLimit(
    `connected-app:ip:${addressKey(request.headers)}`,
    rateLimitPolicies.connectedAppPerAddress
  )
  return limited ?? handle(request)
}

export const GET = serve
export const POST = serve
export const DELETE = serve
