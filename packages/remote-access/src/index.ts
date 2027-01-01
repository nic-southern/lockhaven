import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
  type KeyObject,
} from "node:crypto"

import { Pool, type PoolClient } from "pg"
import { z } from "zod"

import type { ServiceType } from "@nms/shared"

import type { ScreenGatewayClient } from "./screen-gateway"
import { writeSshString } from "./ssh-cert"

export * from "./screen-gateway"
export * from "./ssh-cert"

export type RemoteAccessSessionRequest = {
  deviceId: string
  serviceId: string
  serviceType: ServiceType
  adminUserId: string
  connectionMethod: "guacamole" | "custom-novnc" | "native"
  hostname: string
  port: number
  password?: string | null
  username?: string | null
  privateKey?: string | null
  /** Certificate for `privateKey`, for devices that accept them. */
  certificate?: string | null
  launchId?: string
}

export type RemoteAccessSession = {
  sessionId: string
  url: string
}

export type RemoteAccessSessionActivity = {
  sessionId: string
  /** First time a client connected, if ever. */
  connectedAt: Date | null
  /** Last disconnect; `null` while a client is still attached. */
  disconnectedAt: Date | null
  /** True when the gateway still shows an open connection. */
  active: boolean
}

export interface RemoteAccessProvider {
  /**
   * Removes stored credentials and access from connections that no longer
   * belong to an open session. `isOpen` receives connection names.
   */
  retireStaleConnections(
    isOpen: (sessionId: string) => boolean
  ): Promise<string[]>
  createSession(
    request: RemoteAccessSessionRequest
  ): Promise<RemoteAccessSession>
  closeSession(sessionId: string): Promise<void>
  /**
   * Looks up connection history for the given session ids so the control
   * plane can close its own session records once the client disconnects.
   */
  getSessionActivity(
    sessionIds: string[]
  ): Promise<Map<string, RemoteAccessSessionActivity>>
}

export const guacamoleConfigSchema = z.object({
  baseUrl: z.string().url(),
  databaseUrl: z.string().min(1),
  apiUrl: z.string().url().optional(),
  adminUser: z.string().min(1).optional(),
})

export type EncryptedSecret = {
  ciphertext: string
  iv: string
  authTag: string
}

const AES_256_GCM_AUTH_TAG_LENGTH = 16
const GUACAMOLE_DRIVE_ROOT = "/drive"
const GUACAMOLE_DRIVE_NAME = "Lockhaven"

export function deriveSecretKey(secret: string) {
  return createHash("sha256").update(secret).digest()
}

export function encryptSecret(
  plaintext: string,
  secret: string
): EncryptedSecret {
  const iv = randomBytes(12)
  const cipher = createCipheriv("aes-256-gcm", deriveSecretKey(secret), iv)
  const ciphertext = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ])

  return {
    ciphertext: ciphertext.toString("base64"),
    iv: iv.toString("base64"),
    authTag: cipher.getAuthTag().toString("base64"),
  }
}

export function decryptSecret(payload: EncryptedSecret, secret: string) {
  const decipher = createDecipheriv(
    "aes-256-gcm",
    deriveSecretKey(secret),
    Buffer.from(payload.iv, "base64"),
    { authTagLength: AES_256_GCM_AUTH_TAG_LENGTH }
  )

  decipher.setAuthTag(Buffer.from(payload.authTag, "base64"))

  return Buffer.concat([
    decipher.update(Buffer.from(payload.ciphertext, "base64")),
    decipher.final(),
  ]).toString("utf8")
}

export function exportOpenSshEd25519PublicKey(
  publicKey: KeyObject,
  comment = "lockhaven"
) {
  const der = publicKey.export({ type: "spki", format: "der" })
  const keyBytes = der.subarray(der.length - 32)
  const body = Buffer.concat([
    writeSshString("ssh-ed25519"),
    writeSshString(keyBytes),
  ])

  return `ssh-ed25519 ${body.toString("base64")} ${comment}`
}

export function deriveOpenSshPublicKeyFromPrivateKey(
  privateKeyPem: string,
  comment = "lockhaven"
) {
  const privateKey = createPrivateKey(privateKeyPem)
  const publicKey = createPublicKey(privateKey)

  if (publicKey.asymmetricKeyType !== "ed25519") {
    // Fall back to SPKI PEM for non-ed25519 keys so Guacamole hosts can still
    // be documented; OpenSSH one-liner is preferred for ed25519.
    return publicKey.export({ type: "spki", format: "pem" }).toString()
  }

  return exportOpenSshEd25519PublicKey(publicKey, comment)
}

export function generateSiteSshKeyPair(comment = "lockhaven") {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519")

  return {
    privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    publicKey: exportOpenSshEd25519PublicKey(publicKey, comment),
  }
}

export function encodeGuacamoleConnectionReference(connectionId: number) {
  return Buffer.from(`${connectionId}\0c\0postgresql`, "utf8").toString(
    "base64"
  )
}

/** Splits `DOMAIN\\user`. Other forms, such as `user@domain`, stay whole. */
export function splitWindowsUsername(value: string) {
  const [domain, ...rest] = value.split("\\")
  const username = rest.join("\\")
  return domain && username
    ? { domain, username }
    : { domain: null, username: value }
}

export function buildGuacamoleClientUrl(baseUrl: string, connectionId: number) {
  return new URL(
    `#/client/${encodeGuacamoleConnectionReference(connectionId)}`,
    baseUrl
  ).toString()
}

const GATEWAY_IDENTITY_PREFIX = "lockhaven-user-"
const MANAGED_CONNECTION_PREFIX = "nms-"
const GATEWAY_DATA_SOURCE = "postgresql"

/**
 * Gateway login that stands for one Console user. It is never an admin. The
 * gateway lowercases forwarded names, so the stored name must match that.
 */
export function gatewayIdentityForUser(userId: string) {
  return `${GATEWAY_IDENTITY_PREFIX}${userId}`.toLowerCase()
}

/** Name of the gateway connection that one launch creates. */
export function gatewayConnectionName(launch: {
  deviceId: string
  serviceId: string
  launchId: string
}) {
  return `${MANAGED_CONNECTION_PREFIX}${launch.deviceId}-${launch.serviceId}-${launch.launchId}`
}

function ensureTrailingSlash(value: string) {
  return value.endsWith("/") ? value : `${value}/`
}

function normalizeHost(hostname: string) {
  return hostname.trim().split("/")[0]
}

/** Build a native app deep link for direct overlay access (e.g. macOS Screen Sharing). */
export function buildNativeAppUrl(args: {
  serviceType: ServiceType
  hostname: string
  port: number
  password?: string | null
  username?: string | null
}) {
  const host = normalizeHost(args.hostname)

  if (args.serviceType === "vnc") {
    if (!args.password) {
      throw new Error("VNC password is required for native launch")
    }

    // macOS Screen Sharing treats host:N as display N (TCP 5900+N), not a raw
    // TCP port. It also does not reliably accept VNC passwords in the URL — the
    // caller should copy the password and let Screen Sharing prompt.
    if (args.port === 5900) {
      return `vnc://${host}`
    }

    if (args.port > 5900 && args.port < 6000) {
      return `vnc://${host}:${args.port - 5900}`
    }

    return `vnc://${host}:${args.port}`
  }

  if (args.serviceType === "ssh") {
    const user = args.username?.trim()
    if (!user) {
      throw new Error("SSH username is required for native launch")
    }

    const portSuffix = args.port === 22 ? "" : `:${args.port}`
    return `ssh://${encodeURIComponent(user)}@${host}${portSuffix}`
  }

  throw new Error(`Native launch is not supported for ${args.serviceType}`)
}

function buildGuacamoleDrivePath(connectionName: string) {
  return `${GUACAMOLE_DRIVE_ROOT}/${connectionName}`
}

type UpsertConnectionInput = {
  userId: string
  connectionName: string
  protocol: ServiceType
  hostname: string
  port: number
  password?: string | null
  username?: string | null
  privateKey?: string | null
  certificate?: string | null
  recordingRoot?: string | null
  recordingName?: string | null
}

/**
 * Creates the user's gateway login if needed and returns its entity id. The
 * password hash is random bytes, so the login only works through the
 * Console's forwarded identity.
 */
async function ensureGatewayIdentity(client: PoolClient, userId: string) {
  const name = gatewayIdentityForUser(userId)
  await client.query(
    `
      INSERT INTO guacamole_entity (name, type)
      VALUES ($1, 'USER')
      ON CONFLICT (type, name) DO NOTHING
    `,
    [name]
  )
  const result = await client.query<{ entity_id: number }>(
    "SELECT entity_id FROM guacamole_entity WHERE name = $1 AND type = 'USER'",
    [name]
  )
  const entityId = result.rows[0]?.entity_id
  if (!entityId) {
    throw new Error("Failed to create gateway identity")
  }
  await client.query(
    `
      INSERT INTO guacamole_user (entity_id, password_hash, password_salt, password_date)
      VALUES ($1, $2, $3, now())
      ON CONFLICT (entity_id) DO NOTHING
    `,
    [entityId, randomBytes(32), randomBytes(32)]
  )
  return entityId
}

async function grantConnectionRead(
  client: PoolClient,
  entityId: number,
  connectionId: number
) {
  await client.query(
    `
      INSERT INTO guacamole_connection_permission (entity_id, connection_id, permission)
      VALUES ($1, $2, 'READ')
      ON CONFLICT DO NOTHING
    `,
    [entityId, connectionId]
  )
}

/**
 * Drops everything a connection needs to be opened. History is kept. The
 * protocol is replaced because one without a hostname would fall back to the
 * gateway's own host.
 */
async function retireConnection(client: PoolClient, connectionId: number) {
  await client.query(
    "UPDATE guacamole_connection SET protocol = 'retired' WHERE connection_id = $1",
    [connectionId]
  )
  await client.query(
    "DELETE FROM guacamole_connection_permission WHERE connection_id = $1",
    [connectionId]
  )
  await client.query(
    "DELETE FROM guacamole_connection_parameter WHERE connection_id = $1",
    [connectionId]
  )
}

class GuacamoleConnectionStore {
  constructor(private readonly pool: Pool) {}

  private async transaction<T>(run: (client: PoolClient) => Promise<T>) {
    const client = await this.pool.connect()
    try {
      await client.query("BEGIN")
      const result = await run(client)
      await client.query("COMMIT")
      return result
    } catch (error) {
      await client.query("ROLLBACK")
      throw error
    } finally {
      client.release()
    }
  }

  async retire(connectionId: number) {
    await this.transaction((client) => retireConnection(client, connectionId))
  }

  /** Managed connections that still hold parameters such as credentials. */
  async liveConnections() {
    const result = await this.pool.query<{
      connection_id: number
      connection_name: string
    }>(
      `
        SELECT c.connection_id, c.connection_name
        FROM guacamole_connection c
        WHERE starts_with(c.connection_name, $1)
          AND EXISTS (
            SELECT 1 FROM guacamole_connection_parameter p
            WHERE p.connection_id = c.connection_id
          )
      `,
      [MANAGED_CONNECTION_PREFIX]
    )
    return result.rows
  }

  /**
   * Lets a user replay one finished session. The connection is retired first
   * so the grant can never be used to open it.
   */
  async grantPlayback(connectionId: number, userId: string) {
    await this.transaction(async (client) => {
      await retireConnection(client, connectionId)
      const entityId = await ensureGatewayIdentity(client, userId)
      await grantConnectionRead(client, entityId, connectionId)
      await client.query(
        `
          INSERT INTO guacamole_user_permission (entity_id, affected_user_id, permission)
          SELECT DISTINCT $1::integer, h.user_id, 'READ'::guacamole_object_permission_type
          FROM guacamole_connection_history h
          WHERE h.connection_id = $2 AND h.user_id IS NOT NULL
          ON CONFLICT DO NOTHING
        `,
        [entityId, connectionId]
      )
    })
  }

  async upsertConnection(input: UpsertConnectionInput) {
    const client = await this.pool.connect()

    try {
      await client.query("BEGIN")

      const existing = await client.query<{ connection_id: number }>(
        `
          SELECT connection_id
          FROM guacamole_connection
          WHERE connection_name = $1 AND parent_id IS NULL
          LIMIT 1
        `,
        [input.connectionName]
      )

      let connectionId = existing.rows[0]?.connection_id

      if (!connectionId) {
        const inserted = await client.query<{ connection_id: number }>(
          `
            INSERT INTO guacamole_connection (connection_name, protocol, parent_id)
            VALUES ($1, $2, NULL)
            RETURNING connection_id
          `,
          [input.connectionName, input.protocol]
        )

        connectionId = inserted.rows[0]?.connection_id
      } else {
        await client.query(
          `
            UPDATE guacamole_connection
            SET protocol = $2
            WHERE connection_id = $1
          `,
          [connectionId, input.protocol]
        )
      }

      if (!connectionId) {
        throw new Error("Failed to create Guacamole connection")
      }

      await client.query(
        "DELETE FROM guacamole_connection_parameter WHERE connection_id = $1",
        [connectionId]
      )

      await client.query(
        `
          INSERT INTO guacamole_connection_parameter (connection_id, parameter_name, parameter_value)
          VALUES
            ($1, 'hostname', $2),
            ($1, 'port', $3)
        `,
        [connectionId, input.hostname, String(input.port)]
      )

      if (input.protocol === "vnc") {
        await client.query(
          `
            INSERT INTO guacamole_connection_parameter (connection_id, parameter_name, parameter_value)
            VALUES
            ($1, 'color-depth', '24'),
            ($1, 'disable-display-resize', 'true'),
            ($1, 'cursor', 'remote'),
            ($1, 'encodings', 'tight zrle hextile raw')
          `,
          [connectionId]
        )
      }

      if (input.password && input.password.length > 0) {
        await client.query(
          `
            INSERT INTO guacamole_connection_parameter (connection_id, parameter_name, parameter_value)
            VALUES ($1, 'password', $2)
          `,
          [connectionId, input.password]
        )
      }

      if (
        input.protocol === "ssh" &&
        input.username &&
        input.username.length > 0
      ) {
        await client.query(
          `
            INSERT INTO guacamole_connection_parameter (connection_id, parameter_name, parameter_value)
            VALUES ($1, 'username', $2)
          `,
          [connectionId, input.username]
        )
      }

      if (
        input.protocol === "ssh" &&
        input.privateKey &&
        input.privateKey.length > 0
      ) {
        await client.query(
          `
            INSERT INTO guacamole_connection_parameter (connection_id, parameter_name, parameter_value)
            VALUES ($1, 'private-key', $2)
          `,
          [connectionId, input.privateKey]
        )
        if (input.certificate) {
          await client.query(
            `
              INSERT INTO guacamole_connection_parameter (connection_id, parameter_name, parameter_value)
              VALUES ($1, 'public-key', $2)
            `,
            [connectionId, input.certificate]
          )
        }
      }

      if (input.protocol === "ssh") {
        await client.query(
          `
            INSERT INTO guacamole_connection_parameter (connection_id, parameter_name, parameter_value)
            VALUES
              ($1, 'server-alive-interval', '60'),
              ($1, 'enable-sftp', 'true')
          `,
          [connectionId]
        )
      }

      if (input.protocol === "rdp") {
        await client.query(
          `
            INSERT INTO guacamole_connection_parameter (connection_id, parameter_name, parameter_value)
            VALUES
              ($1, 'enable-drive', 'true'),
              ($1, 'drive-name', $2),
              ($1, 'drive-path', $3),
              ($1, 'create-drive-path', 'true')
          `,
          [
            connectionId,
            GUACAMOLE_DRIVE_NAME,
            buildGuacamoleDrivePath(input.connectionName),
          ]
        )
        // Windows makes its own certificate, which nothing can vouch for. The
        // device is already identified by its tunnel key, and this address
        // only leads to that device.
        await client.query(
          `
            INSERT INTO guacamole_connection_parameter (connection_id, parameter_name, parameter_value)
            VALUES ($1, 'ignore-cert', 'true')
          `,
          [connectionId]
        )
        if (input.username) {
          const { domain, username } = splitWindowsUsername(input.username)
          await client.query(
            `
              INSERT INTO guacamole_connection_parameter (connection_id, parameter_name, parameter_value)
              VALUES ($1, 'username', $2)
            `,
            [connectionId, username]
          )
          if (domain) {
            await client.query(
              `
                INSERT INTO guacamole_connection_parameter (connection_id, parameter_name, parameter_value)
                VALUES ($1, 'domain', $2)
              `,
              [connectionId, domain]
            )
          }
        }
      }

      const recordingRoot = input.recordingRoot?.trim()
      if (recordingRoot) {
        const recordingName =
          input.recordingName?.trim() || input.connectionName
        await client.query(
          // pragma: allowlist secret
          `
            INSERT INTO guacamole_connection_parameter (connection_id, parameter_name, parameter_value) -- pragma: allowlist secret
            VALUES
              ($1, 'recording-path', $2),
              ($1, 'recording-name', $3),
              ($1, 'create-recording-path', 'true')
          `,
          [connectionId, recordingRoot, recordingName]
        )
      }

      const entityId = await ensureGatewayIdentity(client, input.userId)
      await grantConnectionRead(client, entityId, connectionId)

      await client.query("COMMIT")

      return connectionId
    } catch (error) {
      await client.query("ROLLBACK")
      throw error
    } finally {
      client.release()
    }
  }

  async connectionActivity(connectionNames: string[]) {
    const activity = new Map<string, RemoteAccessSessionActivity>()
    if (connectionNames.length === 0) {
      return activity
    }

    const result = await this.pool.query<{
      connection_name: string
      first_start: Date | null
      last_end: Date | null
      open_count: string
    }>(
      `
        SELECT
          c.connection_name,
          MIN(h.start_date) AS first_start,
          MAX(h.end_date) AS last_end,
          COUNT(*) FILTER (WHERE h.end_date IS NULL) AS open_count
        FROM guacamole_connection c
        LEFT JOIN guacamole_connection_history h ON h.connection_id = c.connection_id
        WHERE c.connection_name = ANY($1::text[])
        GROUP BY c.connection_name
      `,
      [connectionNames]
    )

    for (const row of result.rows) {
      const active = Number(row.open_count) > 0
      activity.set(row.connection_name, {
        sessionId: row.connection_name,
        connectedAt: row.first_start,
        disconnectedAt: active ? null : row.last_end,
        active,
      })
    }

    return activity
  }

  async connectionIdByName(connectionName: string) {
    const result = await this.pool.query<{ connection_id: number }>(
      `
        SELECT connection_id
        FROM guacamole_connection
        WHERE connection_name = $1
        LIMIT 1
      `,
      [connectionName]
    )
    return result.rows[0]?.connection_id ?? null
  }

  async connectionHistory(connectionName: string) {
    const result = await this.pool.query<{
      history_id: number
      start_date: Date | null
      end_date: Date | null
    }>(
      `
        SELECT
          h.history_id,
          h.start_date,
          h.end_date
        FROM guacamole_connection_history h -- pragma: allowlist secret
        JOIN guacamole_connection c ON c.connection_id = h.connection_id -- pragma: allowlist secret
        WHERE c.connection_name = $1
        ORDER BY h.start_date DESC
        LIMIT 1
      `,
      [connectionName]
    )
    const row = result.rows[0]
    if (!row) return null
    return {
      historyId: String(row.history_id),
      startedAt: row.start_date,
      endedAt: row.end_date,
    }
  }
}

export class GuacamoleRemoteAccessProvider implements RemoteAccessProvider {
  private readonly store: GuacamoleConnectionStore

  constructor(
    private readonly config: z.infer<typeof guacamoleConfigSchema>,
    pool?: Pool,
    private readonly fetchImpl: typeof fetch = globalThis.fetch.bind(
      globalThis
    ),
    private readonly screens: ScreenGatewayClient | null = null
  ) {
    this.store = new GuacamoleConnectionStore(
      pool ?? new Pool({ connectionString: config.databaseUrl })
    )
  }

  async createSession(
    request: RemoteAccessSessionRequest
  ): Promise<RemoteAccessSession> {
    if (request.connectionMethod !== "guacamole") {
      throw new Error("Unsupported remote access provider")
    }

    if (
      request.serviceType !== "vnc" &&
      request.serviceType !== "rdp" &&
      request.serviceType !== "ssh"
    ) {
      throw new Error(
        "Guacamole launch is only supported for VNC, RDP, and SSH services"
      )
    }

    const connectionName = gatewayConnectionName({
      deviceId: request.deviceId,
      serviceId: request.serviceId,
      launchId: request.launchId ?? randomUUID(),
    })
    const recordingRoot = sessionRecordingRootFromEnv() // pragma: allowlist secret
    const connectionId = await this.store.upsertConnection({
      userId: request.adminUserId,
      connectionName,
      protocol: request.serviceType,
      hostname: request.hostname,
      port: request.port,
      password: request.password,
      username: request.username,
      privateKey: request.privateKey,
      certificate: request.certificate,
      recordingRoot,
      recordingName: connectionName,
    })

    return {
      sessionId: connectionName,
      url: buildGuacamoleClientUrl(this.config.baseUrl, connectionId),
    }
  }

  async closeSession(sessionId: string): Promise<void> {
    // Closing the way to the screen ends the session by itself, so it is tried
    // whatever happens to the rest.
    const results = await Promise.allSettled([
      this.screens?.close(sessionId),
      this.closeConnection(sessionId),
    ])
    for (const result of results) {
      if (result.status === "rejected") throw result.reason
    }
  }

  private async closeConnection(sessionId: string): Promise<void> {
    const connectionId = await this.store.connectionIdByName(sessionId)
    if (connectionId == null) {
      return
    }

    // Close the door first so the session cannot be reopened while it ends.
    await this.store.retire(connectionId)

    const apiBase = this.config.apiUrl ?? this.config.baseUrl
    const adminUser = this.config.adminUser ?? "guacadmin"
    const tokensUrl = new URL("api/tokens", ensureTrailingSlash(apiBase))

    const tokenResponse = await this.fetchImpl(tokensUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "X-Authenticated-User": adminUser,
      },
      body: new URLSearchParams({ username: adminUser }),
    })

    if (!tokenResponse.ok) {
      throw new Error("Could not open a session-gateway admin session")
    }

    const tokenPayload = (await tokenResponse.json()) as {
      authToken?: string
    }
    const authToken = tokenPayload.authToken
    // The token response names the provider that signed the caller in, which
    // is not where connections live.
    const dataSource = GATEWAY_DATA_SOURCE

    if (!authToken) {
      throw new Error("Session gateway did not return an admin token")
    }

    const activeUrl = new URL(
      `api/session/data/${encodeURIComponent(dataSource)}/activeConnections`,
      ensureTrailingSlash(apiBase)
    )
    activeUrl.searchParams.set("token", authToken)

    try {
      const activeResponse = await this.fetchImpl(activeUrl)
      if (!activeResponse.ok) {
        throw new Error("Could not list active remote sessions")
      }

      const active = (await activeResponse.json()) as Record<
        string,
        { identifier?: string; connectionIdentifier?: string }
      >

      for (const [identifier, entry] of Object.entries(active ?? {})) {
        if (String(entry.connectionIdentifier) !== String(connectionId)) {
          continue
        }
        const killUrl = new URL(
          `api/session/data/${encodeURIComponent(dataSource)}/activeConnections/${encodeURIComponent(identifier)}`,
          ensureTrailingSlash(apiBase)
        )
        killUrl.searchParams.set("token", authToken)
        const killed = await this.fetchImpl(killUrl, { method: "DELETE" })
        if (!killed.ok && killed.status !== 404) {
          throw new Error("Could not end the remote session")
        }
      }
    } finally {
      const logoutUrl = new URL(
        `api/tokens/${encodeURIComponent(authToken)}`,
        ensureTrailingSlash(apiBase)
      )
      await this.fetchImpl(logoutUrl, { method: "DELETE" }).catch(
        () => undefined
      )
    }
  }

  /**
   * Launching writes the gateway connection moments before the session
   * record, so a connection is only retired once it has looked stale on two
   * passes in a row.
   */
  private staleCandidates = new Set<number>()
  private staleScreens = new Set<string>()

  async retireStaleConnections(isOpen: (sessionId: string) => boolean) {
    const stale = (await this.store.liveConnections()).filter(
      (row) => !isOpen(row.connection_name)
    )
    const retired: string[] = []
    const next = new Set<number>()
    for (const row of stale) {
      if (!this.staleCandidates.has(row.connection_id)) {
        next.add(row.connection_id)
        continue
      }
      await this.store.retire(row.connection_id)
      retired.push(row.connection_name)
    }
    this.staleCandidates = next
    await this.closeStaleScreens(isOpen)
    return retired
  }

  private async closeStaleScreens(isOpen: (sessionId: string) => boolean) {
    if (!this.screens) return
    const next = new Set<string>()
    for (const name of await this.screens.list()) {
      if (isOpen(name)) continue
      if (this.staleScreens.has(name)) await this.screens.close(name)
      else next.add(name)
    }
    this.staleScreens = next
  }

  /** Allows one user to replay a finished session. */
  async grantPlayback(connectionName: string, userId: string) {
    const connectionId = await this.store.connectionIdByName(connectionName)
    if (connectionId == null) {
      return
    }
    await this.store.grantPlayback(connectionId, userId)
  }

  async getSessionActivity(sessionIds: string[]) {
    return this.store.connectionActivity(sessionIds)
  }

  async getSessionHistory(connectionName: string) {
    return this.store.connectionHistory(connectionName)
  }
}

function sessionRecordingRootFromEnv() {
  // pragma: allowlist secret
  const value = process.env.SESSION_RECORDING_ROOT?.trim()
  if (value === "") return null
  return value ?? "/var/lib/guacamole/recordings" // pragma: allowlist secret
}
