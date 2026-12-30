import { and, desc, eq } from "drizzle-orm"

import {
  approvalListeners,
  oauthAccessToken,
  oauthClient,
  oauthConsent,
  oauthRefreshToken,
} from "@nms/db"
import { db } from "@nms/db/client"
import { CONNECTED_APP_PATH } from "@nms/shared"

const LOOPBACK_HOSTS = ["localhost", "127.0.0.1", "[::1]"]
const DEFAULT_APP_HOSTS = ["claude.ai", "claude.com"]

/**
 * Address apps connect to, or null where connecting is not possible because
 * the Console is served without TLS.
 */
export function connectedAppResource(baseUrl: string): string | null {
  try {
    const url = new URL(baseUrl)
    if (url.protocol !== "https:" && !LOOPBACK_HOSTS.includes(url.hostname)) {
      return null
    }
    return `${url.origin}${CONNECTED_APP_PATH}`
  } catch {
    return null
  }
}

/** Hosts whose apps may ask to connect. */
export function connectedAppHosts(
  value: string | undefined = process.env.CONNECTED_APP_HOSTS
) {
  const hosts = (value ?? "")
    .split(",")
    .map((host) => host.trim().toLowerCase())
    .filter(Boolean)
  return hosts.length > 0 ? hosts : DEFAULT_APP_HOSTS
}

export async function listConnectedApps(userId: string) {
  return db
    .select({
      clientId: oauthConsent.clientId,
      name: oauthClient.name,
      connectedAt: oauthConsent.createdAt,
    })
    .from(oauthConsent)
    .innerJoin(oauthClient, eq(oauthClient.clientId, oauthConsent.clientId))
    .where(eq(oauthConsent.userId, userId))
    .orderBy(desc(oauthConsent.createdAt))
}

/**
 * Whether a token still stands for a live connection. Tokens are checked by
 * signature alone otherwise, so this is what makes disconnecting immediate,
 * and keeps tokens from before a disconnect dead after connecting again.
 */
export async function appConnectionIsLive(input: {
  userId: string
  clientId: string
  issuedAt: number
  scope: string
}) {
  const rows = await db
    .select({
      createdAt: oauthConsent.createdAt,
      scopes: oauthConsent.scopes,
      disabled: oauthClient.disabled,
    })
    .from(oauthConsent)
    .innerJoin(oauthClient, eq(oauthClient.clientId, oauthConsent.clientId))
    .where(
      and(
        eq(oauthConsent.userId, input.userId),
        eq(oauthConsent.clientId, input.clientId)
      )
    )
  return rows.some(
    (row) =>
      !row.disabled &&
      row.scopes.includes(input.scope) &&
      input.issuedAt >= Math.floor(row.createdAt.getTime() / 1000)
  )
}

/**
 * Cuts off one app, or every app a person connected. The latter also ends
 * approval notifications on their phones, which outlive a sign-in too.
 */
export async function disconnectApps(userId: string, clientId?: string) {
  return db.transaction(async (tx) => {
    if (!clientId) {
      await tx
        .delete(approvalListeners)
        .where(eq(approvalListeners.userId, userId))
    }
    await tx
      .delete(oauthAccessToken)
      .where(
        and(
          eq(oauthAccessToken.userId, userId),
          clientId ? eq(oauthAccessToken.clientId, clientId) : undefined
        )
      )
    await tx
      .delete(oauthRefreshToken)
      .where(
        and(
          eq(oauthRefreshToken.userId, userId),
          clientId ? eq(oauthRefreshToken.clientId, clientId) : undefined
        )
      )
    const removed = await tx
      .delete(oauthConsent)
      .where(
        and(
          eq(oauthConsent.userId, userId),
          clientId ? eq(oauthConsent.clientId, clientId) : undefined
        )
      )
      .returning({ clientId: oauthConsent.clientId })
    return removed.map((row) => row.clientId)
  })
}
