import { cimd } from "@better-auth/cimd"
import { fetchClientMetadataResource } from "@better-auth/cimd/node"
import { drizzleAdapter } from "@better-auth/drizzle-adapter"
import { mcp } from "@better-auth/mcp"
import { passkey } from "@better-auth/passkey"
import { betterAuth, type BetterAuthPlugin } from "better-auth"
import {
  APIError,
  createAuthMiddleware,
  getSessionFromCtx,
} from "better-auth/api"
import {
  genericOAuth,
  haveIBeenPwned,
  jwt,
  twoFactor,
} from "better-auth/plugins"
import { sso } from "@better-auth/sso"
import { eq } from "drizzle-orm"
// Referenced so declaration emit can name the types these plugins use.
import type {} from "@simplewebauthn/server"
import type {} from "better-call"
import type {} from "zod/v4/core"

import {
  CONNECTED_APP_INVENTORY_SCOPE,
  CONNECTED_APP_RISKS_SCOPE,
  CONNECTED_APP_SCOPE,
  connectedAppHostAllowed,
  MIN_PASSWORD_LENGTH,
} from "@nms/shared"
import { db } from "@nms/db/client"
import * as schema from "@nms/db/schema"
import {
  getProductName as mailProductName,
  renderPasswordResetEmail,
  sendTransactionalMail,
} from "@nms/notifications"

import { recordAuthEvent, requestContextFromHeaders } from "./audit"
import {
  connectedAppHosts,
  connectedAppResource,
  disconnectApps,
} from "./connected-apps"
import { hashPassword, verifyPassword } from "./password"
import {
  getPlatformSsoConfig,
  localSignInBlockedForEmail,
  provisionSsoLogin,
  ssoGenericOAuthConfigs,
  ssoUserInfoFromTokens,
  trustedSsoProviderIds,
} from "./sso"
export * from "./access"
export * from "./api-keys"
export * from "./audit"
export * from "./connected-apps"
export { hashPassword, verifyPassword } from "./password"
export * from "./sso"

export const SESSION_MAX_AGE_SECONDS = 12 * 60 * 60
export const SESSION_REFRESH_AGE_SECONDS = 60 * 60

/** Auth endpoints that can complete a sign-in and issue a session. */
const LOGIN_COMPLETION_PATHS = new Set([
  "/sign-in/email",
  "/two-factor/verify-totp",
  "/two-factor/verify-backup-code",
  "/passkey/verify-authentication",
])

function isSsoCompletionPath(path: string) {
  return (
    path.startsWith("/callback") ||
    path.startsWith("/sso/callback") ||
    path.startsWith("/sso/saml2/sp/acs")
  )
}

const LOGIN_METHOD_BY_PATH: Record<string, string> = {
  "/sign-in/email": "password",
  "/two-factor/verify-totp": "password+totp",
  "/two-factor/verify-backup-code": "password+backup_code",
  "/passkey/verify-authentication": "passkey",
}

function loginMethodForPath(path: string) {
  if (LOGIN_METHOD_BY_PATH[path]) {
    return LOGIN_METHOD_BY_PATH[path]
  }
  if (isSsoCompletionPath(path)) {
    return "sso"
  }
  return "password"
}

type AuthHookContext = Parameters<Parameters<typeof createAuthMiddleware>[0]>[0]

/**
 * True when an app sent someone here. Answering the consent page runs the same
 * step again from inside that request, and must not ask a second time.
 */
function isAppRequest(request: Request | undefined) {
  return !request || new URL(request.url).pathname.endsWith("/oauth2/authorize")
}

/** True when the request carried the two-factor challenge cookie. */
function hasTwoFactorChallenge(ctx: AuthHookContext) {
  const cookie = ctx.context.createAuthCookie("two_factor")
  return Boolean(ctx.getCookie(cookie.name))
}

function isLocalhostHost(hostname: string) {
  return (
    hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1"
  )
}

function getAuthBaseUrl() {
  return (
    process.env.BETTER_AUTH_URL ??
    process.env.NEXTAUTH_URL ??
    process.env.APP_BASE_URL ??
    "http://localhost:3000"
  )
}

function getAuthBaseHostname() {
  try {
    return new URL(getAuthBaseUrl()).hostname
  } catch {
    return "localhost"
  }
}

function getAuthBaseOrigin() {
  try {
    return new URL(getAuthBaseUrl()).origin
  } catch {
    return "http://localhost:3000"
  }
}

function getCrossSubdomainCookieDomain() {
  const overrideDomain = process.env.AUTH_COOKIE_DOMAIN

  if (overrideDomain) {
    return isLocalhostHost(overrideDomain) ? undefined : overrideDomain
  }

  const rootDomain = process.env.ROOT_DOMAIN

  if (!rootDomain || isLocalhostHost(getAuthBaseHostname())) {
    return undefined
  }

  return rootDomain
}

function getPasskeyOrigins() {
  const extra = (process.env.PASSKEY_ORIGINS ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean)

  return [getAuthBaseOrigin(), ...extra]
}

const productName =
  process.env.PRODUCT_NAME ?? process.env.APP_NAME ?? "Keyonloan"

const appResource = connectedAppResource(getAuthBaseUrl())

/** Address that apps such as Claude connect to; null without TLS. */
export function getConnectedAppResource() {
  return appResource
}

/**
 * Sign-in for connected apps. Typed loosely on purpose: nothing calls these
 * endpoints from code, and their full types are too large to export.
 */
function connectedAppPlugins(): BetterAuthPlugin[] {
  if (!appResource) return []
  return [
    jwt({ disableSettingJwtHeader: true }),
    mcp({
      loginPage: "/sign-in",
      consentPage: "/connect-app",
      resource: appResource,
      scopes: [
        CONNECTED_APP_SCOPE,
        CONNECTED_APP_INVENTORY_SCOPE,
        CONNECTED_APP_RISKS_SCOPE,
        "offline_access",
      ],
      grantTypes: ["authorization_code", "refresh_token"],
      // A connection nobody uses for two weeks has to be made again.
      refreshTokenExpiresIn: 14 * 24 * 60 * 60,
      // Apps identify themselves with a document on their own site. Nothing
      // can register itself here.
      allowDynamicClientRegistration: false,
      clientPrivileges: () => false,
    }),
    cimd({
      fetchClientMetadataResource,
      metadataProfile: "mcp-2026-07-28",
      isMetadataDocumentUrlAllowed: (clientIdUrl) =>
        connectedAppHostAllowed(clientIdUrl, connectedAppHosts()),
    }),
  ]
}

function isProduction() {
  return process.env.NODE_ENV === "production"
}

function bodyEmail(body: unknown): string | null {
  if (body && typeof body === "object" && "email" in body) {
    const value = (body as { email?: unknown }).email
    return typeof value === "string" ? value.toLowerCase() : null
  }
  return null
}

export const auth = betterAuth({
  appName: productName,
  baseURL: getAuthBaseUrl(),
  // Browser sessions must not be exchanged for tokens signed with the key
  // that signs tokens for connected apps.
  disabledPaths: ["/token"],
  secret: process.env.BETTER_AUTH_SECRET ?? process.env.NEXTAUTH_SECRET,
  database: drizzleAdapter(db, {
    provider: "pg",
    schema,
  }),
  advanced: {
    ...(getCrossSubdomainCookieDomain()
      ? {
          crossSubDomainCookies: {
            enabled: true,
            domain: getCrossSubdomainCookieDomain() ?? "",
          },
        }
      : {}),
    useSecureCookies: getAuthBaseUrl().startsWith("https://"),
  },
  rateLimit: {
    enabled: true,
    storage: "database",
    modelName: "rateLimit",
    window: 60,
    max: 60,
    customRules: {
      "/sign-in/email": { window: 60, max: 8 },
      "/sign-in/passkey": { window: 60, max: 15 },
      "/sign-in/social": { window: 60, max: 15 },
      "/sign-in/sso": { window: 60, max: 15 },
      "/two-factor/verify-totp": { window: 60, max: 8 },
      "/two-factor/verify-backup-code": { window: 300, max: 5 },
      "/change-password": { window: 300, max: 5 },
      "/passkey/generate-authenticate-options": { window: 60, max: 20 },
    },
  },
  emailAndPassword: {
    enabled: true,
    disableSignUp: true,
    minPasswordLength: MIN_PASSWORD_LENGTH,
    maxPasswordLength: 256,
    revokeSessionsOnPasswordReset: true,
    resetPasswordTokenExpiresIn: 60 * 60,
    onPasswordReset: async ({ user }) => {
      await disconnectApps(user.id)
    },
    sendResetPassword: async ({ user, url }) => {
      const mail = renderPasswordResetEmail({
        resetUrl: url,
        productName: mailProductName(),
      })
      const sent = await sendTransactionalMail({
        to: user.email,
        subject: mail.subject,
        text: mail.text,
        html: mail.html,
      })
      if (!sent) {
        console.warn("password reset mail was not delivered", {
          userId: user.id,
        })
      }
    },
    password: {
      hash: hashPassword,
      verify: ({ password, hash }) => verifyPassword(password, hash),
    },
  },
  account: {
    accountLinking: {
      enabled: true,
      trustedProviders: trustedSsoProviderIds(),
      allowDifferentEmails: false,
    },
  },
  session: {
    expiresIn: SESSION_MAX_AGE_SECONDS,
    updateAge: SESSION_REFRESH_AGE_SECONDS,
    cookieCache: {
      enabled: false,
    },
  },
  user: {
    additionalFields: {
      role: {
        type: "string",
        required: false,
        defaultValue: "member",
        input: false,
      },
      status: {
        type: "string",
        required: false,
        defaultValue: "active",
        input: false,
      },
      mustChangePassword: {
        type: "boolean",
        required: false,
        defaultValue: false,
        input: false,
      },
      ssoMfaTrusted: {
        type: "boolean",
        required: false,
        defaultValue: false,
        input: false,
      },
    },
  },
  hooks: {
    before: createAuthMiddleware(async (ctx) => {
      if (ctx.path === "/sign-in/email" || ctx.path === "/sign-in/passkey") {
        const block = await localSignInBlockedForEmail(bodyEmail(ctx.body))
        if (block.blocked) {
          await recordAuthEvent({
            eventType: "sso_login_failed",
            eventData: {
              email: bodyEmail(ctx.body),
              method: "password",
              reason: block.reason,
            },
            request: requestContextFromHeaders(ctx.headers),
          })
          throw new APIError("FORBIDDEN", {
            message:
              block.reason === "idp_unavailable"
                ? "Sign-in is temporarily unavailable. Try again later."
                : "Sign in with SSO to continue.",
          })
        }
      }
      if (ctx.path === "/oauth2/authorize" && isAppRequest(ctx.request)) {
        // Always ask. Apps on someone's computer share a public identity, so
        // an earlier yes says nothing about which program is asking now.
        return { context: { query: { ...ctx.query, prompt: "consent" } } }
      }
      if (ctx.path === "/sign-out") {
        const session = await getSessionFromCtx(ctx).catch(() => null)
        if (session?.user) {
          await recordAuthEvent({
            eventType: "admin_logout",
            actorUserId: session.user.id,
            eventData: { sessionId: session.session.id },
            request: requestContextFromHeaders(ctx.headers),
          })
        }
      }
    }),
    after: createAuthMiddleware(async (ctx) => {
      const request = requestContextFromHeaders(ctx.headers)
      const returned = ctx.context.returned
      const failed = returned instanceof APIError

      if (LOGIN_COMPLETION_PATHS.has(ctx.path) && failed) {
        await recordAuthEvent({
          eventType: "admin_login_failed",
          eventData: {
            email: bodyEmail(ctx.body),
            method: loginMethodForPath(ctx.path),
            reason: returned.body?.code ?? returned.status,
          },
          request,
        })
        return
      }

      if (isSsoCompletionPath(ctx.path) && failed) {
        await recordAuthEvent({
          eventType: "sso_login_failed",
          eventData: {
            method: "sso",
            reason: returned.body?.code ?? returned.status,
          },
          request,
        })
        return
      }

      if (failed) {
        return
      }

      if (LOGIN_COMPLETION_PATHS.has(ctx.path)) {
        const newSession = ctx.context.newSession
        // For password sign-in, the two-factor plugin discards the session
        // created here and issues a challenge cookie instead (its hook runs
        // after ours), so the login is only complete for users without 2FA.
        // For the TOTP/backup-code endpoints, a session is also re-issued
        // during enrollment while already signed in; only count it as a login
        // when the request was answering a challenge.
        const completed =
          newSession &&
          (ctx.path === "/sign-in/email"
            ? !newSession.user.twoFactorEnabled
            : ctx.path.startsWith("/two-factor/")
              ? hasTwoFactorChallenge(ctx)
              : true)
        if (completed) {
          const now = new Date()
          await db
            .update(schema.user)
            .set({ lastLoginAt: now, updatedAt: now })
            .where(eq(schema.user.id, newSession.user.id))
          await recordAuthEvent({
            eventType: "admin_login",
            actorUserId: newSession.user.id,
            eventData: {
              sessionId: newSession.session.id,
              method: loginMethodForPath(ctx.path),
            },
            request,
          })
        }
        if (ctx.path !== "/two-factor/verify-totp") {
          return
        }
      }

      if (isSsoCompletionPath(ctx.path)) {
        const newSession = ctx.context.newSession
        if (newSession?.user?.id) {
          const provisioned = await provisionSsoLogin({
            userId: newSession.user.id,
            email: newSession.user.email,
          })
          if (!provisioned.ok && provisioned.reason === "domain") {
            await recordAuthEvent({
              eventType: "sso_login_failed",
              actorUserId: newSession.user.id,
              eventData: { method: "sso", reason: "domain" },
              request,
            })
            throw new APIError("FORBIDDEN", {
              message: "Sign in with SSO to continue.",
            })
          }
          const now = new Date()
          await db
            .update(schema.user)
            .set({ lastLoginAt: now, updatedAt: now })
            .where(eq(schema.user.id, newSession.user.id))
          await recordAuthEvent({
            eventType: "sso_login",
            actorUserId: newSession.user.id,
            eventData: {
              sessionId: newSession.session.id,
              method: "sso",
            },
            request,
          })
        }
        return
      }

      if (
        ctx.path === "/two-factor/verify-totp" ||
        ctx.path === "/two-factor/enable"
      ) {
        // Enrollment completes on the first successful TOTP verification.
        const session =
          ctx.context.newSession ??
          (await getSessionFromCtx(ctx).catch(() => null))
        const userId = session?.user?.id
        if (userId && ctx.path === "/two-factor/verify-totp") {
          const [row] = await db
            .select({ twoFactorEnforcedAt: schema.user.twoFactorEnforcedAt })
            .from(schema.user)
            .where(eq(schema.user.id, userId))
          if (row && !row.twoFactorEnforcedAt) {
            await db
              .update(schema.user)
              .set({ twoFactorEnforcedAt: new Date(), updatedAt: new Date() })
              .where(eq(schema.user.id, userId))
            await recordAuthEvent({
              eventType: "two_factor_enrolled",
              actorUserId: userId,
              request,
            })
          }
        }
        return
      }

      if (ctx.path === "/oauth2/consent") {
        const session = await getSessionFromCtx(ctx).catch(() => null)
        const body = ctx.body as { accept?: boolean; oauth_query?: string }
        if (session?.user && body?.accept === true) {
          await recordAuthEvent({
            eventType: "app_connected",
            actorUserId: session.user.id,
            eventData: {
              clientId: new URLSearchParams(body.oauth_query ?? "").get(
                "client_id"
              ),
            },
            request,
          })
        }
        return
      }

      if (ctx.path === "/passkey/verify-registration") {
        const session = await getSessionFromCtx(ctx).catch(() => null)
        if (session?.user) {
          await recordAuthEvent({
            eventType: "passkey_added",
            actorUserId: session.user.id,
            eventData: {
              passkeyId:
                returned && typeof returned === "object" && "id" in returned
                  ? (returned as { id?: string }).id
                  : undefined,
            },
            request,
          })
        }
        return
      }

      if (ctx.path === "/passkey/delete-passkey") {
        const session = await getSessionFromCtx(ctx).catch(() => null)
        if (session?.user) {
          await recordAuthEvent({
            eventType: "passkey_removed",
            actorUserId: session.user.id,
            eventData: {
              passkeyId:
                ctx.body && typeof ctx.body === "object" && "id" in ctx.body
                  ? (ctx.body as { id?: string }).id
                  : undefined,
            },
            request,
          })
        }
        return
      }

      if (ctx.path === "/change-password") {
        const session = await getSessionFromCtx(ctx).catch(() => null)
        if (session?.user) {
          await db
            .update(schema.user)
            .set({ mustChangePassword: false, updatedAt: new Date() })
            .where(eq(schema.user.id, session.user.id))
          await disconnectApps(session.user.id)
          await recordAuthEvent({
            eventType: "password_changed",
            actorUserId: session.user.id,
            request,
          })
        }
        return
      }

      if (
        ctx.path === "/revoke-session" ||
        ctx.path === "/revoke-other-sessions"
      ) {
        const session = await getSessionFromCtx(ctx).catch(() => null)
        if (session?.user) {
          if (ctx.path === "/revoke-other-sessions") {
            await disconnectApps(session.user.id)
          }
          await recordAuthEvent({
            eventType: "session_revoked",
            actorUserId: session.user.id,
            eventData: {
              scope: ctx.path === "/revoke-session" ? "one" : "others",
            },
            request,
          })
        }
      }
    }),
  },
  plugins: [
    twoFactor({
      issuer: productName,
      skipVerificationOnEnable: false,
      totpOptions: {
        digits: 6,
        period: 30,
      },
      backupCodeOptions: {
        amount: 10,
        length: 10,
      },
    }),
    passkey({
      rpID: getAuthBaseHostname(),
      rpName: productName,
      origin: getPasskeyOrigins(),
      authenticatorSelection: {
        residentKey: "preferred",
        userVerification: "required",
      },
    }),
    ...connectedAppPlugins(),
    ...(isProduction() && process.env.DISABLE_PWNED_PASSWORD_CHECK !== "true"
      ? [haveIBeenPwned()]
      : []),
    ...(ssoGenericOAuthConfigs().length
      ? [
          genericOAuth({
            config: ssoGenericOAuthConfigs().map((oauthConfig) => ({
              ...oauthConfig,
              getUserInfo: async (tokens) => {
                const result = await ssoUserInfoFromTokens(tokens)
                if (!result.ok) {
                  throw new APIError("FORBIDDEN", {
                    message:
                      result.reason === "inactive"
                        ? "This account is currently suspended. Contact an administrator."
                        : "Sign in with SSO to continue.",
                  })
                }
                return result.user
              },
            })),
          }),
        ]
      : []),
    sso({
      provisionUser: async ({ user: ssoUser, userInfo }) => {
        const claims =
          userInfo && typeof userInfo === "object"
            ? (userInfo as Record<string, unknown>)
            : {}
        await provisionSsoLogin({
          userId: ssoUser.id,
          email: ssoUser.email,
          claims,
        })
      },
      provisionUserOnEveryLogin: true,
      organizationProvisioning: { disabled: true },
      providersLimit: 0,
      trustEmailVerified: true,
      ...(getPlatformSsoConfig().saml.enabled
        ? {
            defaultSSO: [
              {
                domain: getPlatformSsoConfig().allowedDomains[0] ?? "*",
                providerId: getPlatformSsoConfig().saml.providerId,
                samlConfig: {
                  issuer: getPlatformSsoConfig().issuer,
                  entryPoint: getPlatformSsoConfig().saml.entryPoint,
                  cert: getPlatformSsoConfig().saml.cert,
                  audience:
                    getPlatformSsoConfig().saml.audience || getAuthBaseUrl(),
                  callbackUrl: `${getAuthBaseUrl()}/api/auth/sso/saml2/sp/acs/${getPlatformSsoConfig().saml.providerId}`,
                  idpMetadata: getPlatformSsoConfig().saml.metadataXml
                    ? { metadata: getPlatformSsoConfig().saml.metadataXml }
                    : { entityID: getPlatformSsoConfig().issuer },
                  spMetadata: {
                    entityID: getAuthBaseUrl(),
                    binding: "post",
                  },
                },
              },
            ],
          }
        : {}),
    }),
  ],
})

export type Auth = typeof auth
