import type { PoolConfig } from "pg"
import { parseIntoClientConfig } from "pg-connection-string"

/** How long a fetched password is reused before it is read again. */
const PASSWORD_TTL_MS = 60_000

type PasswordSourceOptions = {
  fetchPassword: () => Promise<string>
  /** Used only until the first successful fetch. */
  fallback?: string
  ttlMs?: number
  now?: () => number
}

/**
 * Returns a function that supplies the current database password.
 *
 * The password is rotated on a schedule outside this process, so it is read
 * again once the cached copy is older than the TTL. When the read fails, the
 * last password that worked is used: a brief secret-store outage must not
 * stop connections that would otherwise succeed.
 */
export function createPasswordSource({
  fetchPassword,
  fallback,
  ttlMs = PASSWORD_TTL_MS,
  now = Date.now,
}: PasswordSourceOptions) {
  let cached = fallback
  let fetchedAt: number | null = null
  let pending: Promise<string> | null = null

  async function refresh() {
    try {
      cached = await fetchPassword()
      fetchedAt = now()
      return cached
    } catch (error) {
      if (!cached) throw error
      console.warn("database password refresh failed; using the last one", {
        reason: error instanceof Error ? error.name : "unknown",
      })
      return cached
    } finally {
      pending = null
    }
  }

  return async function currentPassword() {
    if (cached && fetchedAt !== null && now() - fetchedAt < ttlMs) {
      return cached
    }
    pending ??= refresh()
    return pending
  }
}

async function secretsManagerFetcher(secretArn: string) {
  // Loaded on demand: only hosts with a managed database need it.
  const { GetSecretValueCommand, SecretsManagerClient } =
    await import("@aws-sdk/client-secrets-manager")
  const client = new SecretsManagerClient({
    region: secretArn.split(":")[3],
    requestHandler: { connectionTimeout: 3_000, requestTimeout: 5_000 },
  })

  return async () => {
    const { SecretString } = await client.send(
      new GetSecretValueCommand({ SecretId: secretArn })
    )
    const password: unknown = JSON.parse(SecretString ?? "{}").password
    if (typeof password !== "string" || password === "") {
      throw new Error("The database secret has no password")
    }
    return password
  }
}

/**
 * Pool settings for DATABASE_URL.
 *
 * With DATABASE_PASSWORD_SECRET_ARN set, the password in the URL is only a
 * fallback and every new connection asks Secrets Manager for the current one,
 * so a rotated password needs no restart and no change on the host.
 */
export function databasePoolConfig(
  env: Record<string, string | undefined> = process.env
): PoolConfig {
  const url = env.DATABASE_URL
  if (!url) return {}

  const secretArn = env.DATABASE_PASSWORD_SECRET_ARN
  if (!secretArn) return { connectionString: url }

  const { password: fallback, ...config } = parseIntoClientConfig(url)
  let fetcher: ReturnType<typeof secretsManagerFetcher> | undefined

  return {
    ...config,
    password: createPasswordSource({
      fallback: typeof fallback === "string" ? fallback : undefined,
      fetchPassword: async () => {
        fetcher ??= secretsManagerFetcher(secretArn)
        return (await fetcher)()
      },
    }),
  }
}
