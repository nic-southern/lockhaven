/** Lets a connected app start, extend and end sessions as its owner. */
export const CONNECTED_APP_SCOPE = "remote_sessions"

/** Lets a connected app see and change devices, models and assets. */
export const CONNECTED_APP_INVENTORY_SCOPE = "inventory"

/** Lets a connected app see and change the risk register. */
export const CONNECTED_APP_RISKS_SCOPE = "risks"

/** Path that apps connect to. */
export const CONNECTED_APP_PATH = "/api/mcp"

/** Request details that belong to the sign-in page, not to the app. */
const SIGN_IN_ONLY_PARAMS = ["sig", "exp", "ba_iat", "ba_param", "ba_pl"]

/**
 * When an app sends someone to sign in first, the sign-in page receives the
 * app's request in its address. Returns where to go afterwards to carry on
 * with that request, or null for an ordinary sign-in.
 */
export function connectAppResumePath(search: string): string | null {
  const params = new URLSearchParams(search)
  if (
    !params.get("client_id") ||
    !params.get("redirect_uri") ||
    !params.get("sig")
  ) {
    return null
  }
  for (const name of SIGN_IN_ONLY_PARAMS) params.delete(name)
  return `/api/auth/oauth2/authorize?${params.toString()}`
}

/** What a connect request asks for, as the app sent it. */
export function requestedAppScopes(scope: string | null): {
  sessions: boolean
  inventory: boolean
  risks: boolean
} {
  const scopes = (scope ?? "").split(" ")
  return {
    sessions: scopes.includes(CONNECTED_APP_SCOPE),
    inventory: scopes.includes(CONNECTED_APP_INVENTORY_SCOPE),
    risks: scopes.includes(CONNECTED_APP_RISKS_SCOPE),
  }
}

/** Where an app's answer goes, in words a person can check. */
export function describeAppDestination(redirectUri: string | null): {
  host: string
  local: boolean
} | null {
  if (!redirectUri) return null
  try {
    const url = new URL(redirectUri)
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
    return { host: url.hostname, local }
  } catch {
    return null
  }
}

/** Apps may only identify themselves from one of these hosts. */
export function connectedAppHostAllowed(
  clientIdUrl: string,
  hosts: readonly string[]
) {
  try {
    const url = new URL(clientIdUrl)
    return url.protocol === "https:" && hosts.includes(url.hostname)
  } catch {
    return false
  }
}
