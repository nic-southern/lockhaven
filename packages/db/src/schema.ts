import {
  type AnyPgColumn,
  bigint,
  boolean,
  date,
  doublePrecision,
  inet,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core"
import { sql } from "drizzle-orm"
import type {
  CsfCategoryId,
  EstimateSource,
  RiskLossUnit,
  RiskResponse,
  RiskStatus,
  RiskValueBasis,
} from "@nms/shared"
import {
  deviceStatuses,
  membershipStatuses,
  organizationRoles,
  permissions,
  platformRoles,
  serviceTypes,
  siteRoles,
  type AlertKind,
  type AlertStatus,
  type AuditSeverity,
  type LogExportConnectorType,
  type LogExportStream,
  type NotificationChannelType,
  type NotificationDeliveryEvent,
  type NotificationDeliveryStatus,
  type Permission,
  type ConnectionDirection,
  type ConnectionProtocol,
  type ConnectionVerdict,
  type MaintenanceWindowRecurrence,
  type RoutePolicyColor,
  type RoutePolicyEntry,
  type SiteGrant,
  type ReportCadence,
  type ReportType,
  type SsoClaimsMap,
  type SsoProtocol,
  type AgentChannel,
  type AgentCommandKind,
  type AgentReleasePlatform,
  type ScreenTunnelMode,
  type ScreenTunnelReport,
  type SshCertificateStatus,
  type AssetStatus,
  type CustomFieldAppliesTo,
  type CustomFieldType,
  type CustomFieldValues,
  type DeviceCommandStatus,
  type AgentModuleCollector,
  type AgentModuleKind,
  type AgentModuleObservation,
  type AfterHoursCancelReason,
  type AfterHoursDeviceResult,
  type AfterHoursRunStatus,
  type PlaybookAction,
  type PlaybookRunStatus,
  type PlaybookSkipReason,
  type SiteBusinessHours,
  type SiteContact,
  type TicketPriority,
  type TicketStatus,
  type AccessSessionServiceType,
  type AccessSessionSource,
  type AccessSessionStatus,
  type SessionApprovalKind,
  type SessionApprovalStatus,
} from "@nms/shared"

export const statusEnum = pgEnum("device_status", deviceStatuses)
export const serviceTypeEnum = pgEnum("service_type", serviceTypes)
export const permissionEnum = pgEnum("permission", permissions)
export const platformRoleEnum = pgEnum("platform_role", platformRoles)
export const organizationRoleEnum = pgEnum(
  "organization_role",
  organizationRoles
)
export const siteRoleEnum = pgEnum("site_role", siteRoles)
export const membershipStatusEnum = pgEnum(
  "membership_status",
  membershipStatuses
)

export const organizations = pgTable("organizations", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  status: text("status").notNull().default("active"),
  agentChannel: text("agent_channel")
    .$type<AgentChannel>()
    .notNull()
    .default("stable"),
  /** Prefix for generated asset tracking tags (`LH-…`, `NME-…`). */
  trackingTagPrefix: text("tracking_tag_prefix").notNull().default("LH"),
  /**
   * New enrollments get certificate logins and no longer receive the shared
   * SSH key.
   */
  sshCertificateEnrollment: boolean("ssh_certificate_enrollment")
    .notNull()
    .default(false),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
})

export const organizationMemberships = pgTable(
  "organization_memberships",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    role: organizationRoleEnum("role").notNull(),
    status: membershipStatusEnum("status").notNull().default("active"),
    createdByUserId: text("created_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    organizationUserIdx: uniqueIndex(
      "organization_memberships_organization_user_idx"
    ).on(table.organizationId, table.userId),
  })
)

export const user = pgTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  role: platformRoleEnum("role").notNull().default("member"),
  status: text("status").notNull().default("active"),
  twoFactorEnabled: boolean("two_factor_enabled").notNull().default(false),
  mustChangePassword: boolean("must_change_password").notNull().default(false),
  twoFactorEnforcedAt: timestamp("two_factor_enforced_at", {
    withTimezone: true,
  }),
  lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
  disabledAt: timestamp("disabled_at", { withTimezone: true }),
  invitedBy: text("invited_by"),
  ssoMfaTrusted: boolean("sso_mfa_trusted").notNull().default(false),
  /** Sessions that connected apps ask for wait for this person's approval. */
  approveAppSessions: boolean("approve_app_sessions").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
})

export const twoFactor = pgTable(
  "two_factor",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    secret: text("secret").notNull(),
    backupCodes: text("backup_codes").notNull(),
    verified: boolean("verified").notNull().default(true),
    failedVerificationCount: integer("failed_verification_count")
      .notNull()
      .default(0),
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
  },
  (table) => [
    index("two_factor_user_id_idx").on(table.userId),
    index("two_factor_secret_idx").on(table.secret),
  ]
)

export const passkey = pgTable(
  "passkey",
  {
    id: text("id").primaryKey(),
    name: text("name"),
    publicKey: text("public_key").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    credentialID: text("credential_id").notNull(),
    counter: integer("counter").notNull(),
    deviceType: text("device_type").notNull(),
    backedUp: boolean("backed_up").notNull(),
    transports: text("transports"),
    aaguid: text("aaguid"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("passkey_user_id_idx").on(table.userId),
    uniqueIndex("passkey_credential_id_idx").on(table.credentialID),
  ]
)

export const rateLimit = pgTable(
  "rate_limit",
  {
    id: text("id").primaryKey(),
    key: text("key"),
    count: integer("count"),
    lastRequest: bigint("last_request", { mode: "number" }),
  },
  (table) => [uniqueIndex("rate_limit_key_unique_idx").on(table.key)]
)

export const userInvitations = pgTable(
  "user_invitations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    email: text("email").notNull(),
    name: text("name").notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    platformRole: platformRoleEnum("platform_role").notNull().default("member"),
    organizationId: uuid("organization_id").references(() => organizations.id, {
      onDelete: "cascade",
    }),
    organizationRole: organizationRoleEnum("organization_role"),
    siteGrants: jsonb("site_grants")
      .$type<SiteGrant[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    invitedByUserId: text("invited_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    acceptedUserId: text("accepted_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("user_invitations_email_idx").on(table.email),
    index("user_invitations_organization_id_idx").on(table.organizationId),
  ]
)

export const session = pgTable(
  "session",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    token: text("token").notNull().unique(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [index("session_user_id_idx").on(table.userId)]
)

/**
 * One-time codes that hand a browser Console session to the field desktop
 * app via loopback redirect. Codes are hashed at rest and expire quickly.
 */
export const fieldAuthHandoffs = pgTable(
  "field_auth_handoffs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    codeHash: text("code_hash").notNull().unique(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    redirectUri: text("redirect_uri").notNull(),
    state: text("state"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("field_auth_handoffs_user_id_idx").on(table.userId),
    index("field_auth_handoffs_expires_at_idx").on(table.expiresAt),
  ]
)

export const account = pgTable(
  "account",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at", {
      withTimezone: true,
    }),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at", {
      withTimezone: true,
    }),
    scope: text("scope"),
    idToken: text("id_token"),
    password: text("password"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [index("account_user_id_idx").on(table.userId)]
)

export const verification = pgTable("verification", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
})

/** Keys that sign access tokens for connected apps, encrypted at rest. */
export const jwks = pgTable("jwks", {
  id: text("id").primaryKey(),
  publicKey: text("public_key").notNull(),
  privateKey: text("private_key").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  alg: text("alg"),
  crv: text("crv"),
})

/** Apps that people can connect to their account. */
export const oauthClient = pgTable(
  "oauth_client",
  {
    id: text("id").primaryKey(),
    clientId: text("client_id").notNull().unique(),
    clientSecret: text("client_secret"),
    clientDiscoveryId: text("client_discovery_id"),
    disabled: boolean("disabled").default(false),
    skipConsent: boolean("skip_consent"),
    enableEndSession: boolean("enable_end_session"),
    subjectType: text("subject_type"),
    scopes: text("scopes").array(),
    clientCredentialsScopes: text("client_credentials_scopes").array(),
    userId: text("user_id").references(() => user.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true }),
    name: text("name"),
    uri: text("uri"),
    icon: text("icon"),
    contacts: text("contacts").array(),
    tos: text("tos"),
    policy: text("policy"),
    softwareId: text("software_id"),
    softwareVersion: text("software_version"),
    softwareStatement: text("software_statement"),
    redirectUris: text("redirect_uris").array().notNull(),
    postLogoutRedirectUris: text("post_logout_redirect_uris").array(),
    backchannelLogoutUri: text("backchannel_logout_uri"),
    backchannelLogoutSessionRequired: boolean(
      "backchannel_logout_session_required"
    ),
    tokenEndpointAuthMethod: text("token_endpoint_auth_method"),
    applicationType: text("application_type"),
    jwks: text("jwks"),
    jwksUri: text("jwks_uri"),
    grantTypes: text("grant_types").array(),
    responseTypes: text("response_types").array(),
    requirePKCE: boolean("require_pkce"),
    dpopBoundAccessTokens: boolean("dpop_bound_access_tokens"),
    referenceId: text("reference_id"),
    metadata: jsonb("metadata"),
  },
  (table) => [index("oauth_client_user_id_idx").on(table.userId)]
)

/** What a connected app can be given access to. */
export const oauthResource = pgTable("oauth_resource", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull().unique(),
  name: text("name").notNull(),
  accessTokenTtl: integer("access_token_ttl"),
  refreshTokenTtl: integer("refresh_token_ttl"),
  signingAlgorithm: text("signing_algorithm"),
  signingKeyId: text("signing_key_id"),
  allowedScopes: text("allowed_scopes").array(),
  customClaims: jsonb("custom_claims"),
  dpopBoundAccessTokensRequired: boolean("dpop_bound_access_tokens_required"),
  disabled: boolean("disabled").default(false),
  createdAt: timestamp("created_at", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }),
  policyVersion: integer("policy_version"),
  metadata: jsonb("metadata"),
})

export const oauthClientResource = pgTable(
  "oauth_client_resource",
  {
    id: text("id").primaryKey(),
    clientId: text("client_id")
      .notNull()
      .references(() => oauthClient.clientId, { onDelete: "cascade" }),
    resourceId: text("resource_id")
      .notNull()
      .references(() => oauthResource.identifier, { onDelete: "cascade" }),
    metadata: jsonb("metadata"),
    createdAt: timestamp("created_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("oauth_client_resource_client_resource_idx").on(
      table.clientId,
      table.resourceId
    ),
    index("oauth_client_resource_resource_id_idx").on(table.resourceId),
  ]
)

export const oauthRefreshToken = pgTable(
  "oauth_refresh_token",
  {
    id: text("id").primaryKey(),
    token: text("token").notNull().unique(),
    clientId: text("client_id")
      .notNull()
      .references(() => oauthClient.clientId, { onDelete: "cascade" }),
    sessionId: text("session_id").references(() => session.id, {
      onDelete: "set null",
    }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    referenceId: text("reference_id"),
    authorizationCodeId: text("authorization_code_id"),
    resources: text("resources").array(),
    requestedUserInfoClaims: text("requested_user_info_claims").array(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    revoked: timestamp("revoked", { withTimezone: true }),
    rotatedAt: timestamp("rotated_at", { withTimezone: true }),
    rotationReplayResponse: text("rotation_replay_response"),
    rotationReplayExpiresAt: timestamp("rotation_replay_expires_at", {
      withTimezone: true,
    }),
    authTime: timestamp("auth_time", { withTimezone: true }),
    confirmation: jsonb("confirmation"),
    scopes: text("scopes").array().notNull(),
  },
  (table) => [
    index("oauth_refresh_token_client_id_idx").on(table.clientId),
    index("oauth_refresh_token_session_id_idx").on(table.sessionId),
    index("oauth_refresh_token_user_id_idx").on(table.userId),
    index("oauth_refresh_token_code_id_idx").on(table.authorizationCodeId),
  ]
)

export const oauthAccessToken = pgTable(
  "oauth_access_token",
  {
    id: text("id").primaryKey(),
    token: text("token").notNull().unique(),
    clientId: text("client_id")
      .notNull()
      .references(() => oauthClient.clientId, { onDelete: "cascade" }),
    sessionId: text("session_id").references(() => session.id, {
      onDelete: "set null",
    }),
    userId: text("user_id").references(() => user.id, { onDelete: "cascade" }),
    referenceId: text("reference_id"),
    authorizationCodeId: text("authorization_code_id"),
    resources: text("resources").array(),
    requestedUserInfoClaims: text("requested_user_info_claims").array(),
    refreshId: text("refresh_id").references(() => oauthRefreshToken.id, {
      onDelete: "cascade",
    }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    revoked: timestamp("revoked", { withTimezone: true }),
    confirmation: jsonb("confirmation"),
    scopes: text("scopes").array().notNull(),
  },
  (table) => [
    index("oauth_access_token_client_id_idx").on(table.clientId),
    index("oauth_access_token_session_id_idx").on(table.sessionId),
    index("oauth_access_token_user_id_idx").on(table.userId),
    index("oauth_access_token_refresh_id_idx").on(table.refreshId),
    index("oauth_access_token_code_id_idx").on(table.authorizationCodeId),
  ]
)

/** One row per person and app: the connection itself. */
export const oauthConsent = pgTable(
  "oauth_consent",
  {
    id: text("id").primaryKey(),
    clientId: text("client_id")
      .notNull()
      .references(() => oauthClient.clientId, { onDelete: "cascade" }),
    userId: text("user_id").references(() => user.id, { onDelete: "cascade" }),
    referenceId: text("reference_id"),
    resources: text("resources").array(),
    requestedUserInfoClaims: text("requested_user_info_claims").array(),
    scopes: text("scopes").array().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    index("oauth_consent_client_id_idx").on(table.clientId),
    index("oauth_consent_user_id_idx").on(table.userId),
  ]
)

export const oauthClientAssertion = pgTable("oauth_client_assertion", {
  id: text("id").primaryKey(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
})

export const sites = pgTable("sites", {
  id: uuid("id").primaryKey().defaultRandom(),
  organizationId: uuid("organization_id")
    .notNull()
    .references(() => organizations.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  timezone: text("timezone"),
  notes: text("notes"),
  requireAccessReason: boolean("require_access_reason")
    .notNull()
    .default(false),
  requireApproval: boolean("require_approval").notNull().default(false),
  agentChannel: text("agent_channel").$type<AgentChannel>(),
  address: text("address"),
  contacts: jsonb("contacts")
    .$type<SiteContact[]>()
    .notNull()
    .default(sql`'[]'::jsonb`),
  businessHours: jsonb("business_hours").$type<SiteBusinessHours>(),
  afterHoursEnabled: boolean("after_hours_enabled").notNull().default(false),
  afterHoursSteps: jsonb("after_hours_steps")
    .$type<PlaybookAction[]>()
    .notNull()
    .default(sql`'["update","reboot"]'::jsonb`),
  afterHoursRequireApproval: boolean("after_hours_require_approval")
    .notNull()
    .default(false),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
})

export const siteMemberships = pgTable(
  "site_memberships",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    siteId: uuid("site_id")
      .notNull()
      .references(() => sites.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    role: siteRoleEnum("role").notNull(),
    status: membershipStatusEnum("status").notNull().default("active"),
    createdByUserId: text("created_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    siteUserIdx: uniqueIndex("site_memberships_site_user_idx").on(
      table.siteId,
      table.userId
    ),
  })
)

/**
 * Org catalog of known hardware models. Assets pick one of these instead of
 * typing manufacturer/model free-form on every record. Optional cost columns
 * are reserved for later pricing work.
 */
export const deviceModels = pgTable(
  "device_models",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    manufacturer: text("manufacturer"),
    model: text("model").notNull(),
    notes: text("notes"),
    purchaseCost: numeric("purchase_cost", { precision: 12, scale: 2 }),
    replacementCost: numeric("replacement_cost", { precision: 12, scale: 2 }),
    /** Bulk default purchase date for assets that inherit this model. */
    defaultPurchaseDate: date("default_purchase_date", { mode: "string" }),
    /** Retire after this many months from the effective purchase date. */
    retireAfterMonths: integer("retire_after_months"),
    /** Support, licences and similar, per asset per year. */
    annualCost: numeric("annual_cost", { precision: 12, scale: 2 }),
    /** When the maker stops supporting this model. */
    endOfSupportOn: date("end_of_support_on", { mode: "string" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    organizationNameIdx: uniqueIndex("device_models_organization_name_idx").on(
      table.organizationId,
      table.name
    ),
    organizationIdx: index("device_models_organization_idx").on(
      table.organizationId
    ),
    organizationIdentityIdx: index(
      "device_models_organization_identity_idx"
    ).on(table.organizationId, table.manufacturer, table.model),
  })
)

export const assets = pgTable(
  "assets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    siteId: uuid("site_id").references(() => sites.id, {
      onDelete: "set null",
    }),
    /** Containing folder asset. Null when standalone / in stock. */
    parentAssetId: uuid("parent_asset_id").references(
      (): AnyPgColumn => assets.id,
      { onDelete: "set null" }
    ),
    /**
     * True when this asset is a container (folder) that may hold children.
     * Differentiate containers by tag / identity — not a kind enum.
     * One level only — containers cannot nest.
     */
    isContainer: boolean("is_container").notNull().default(false),
    deviceModelId: uuid("device_model_id").references(() => deviceModels.id, {
      onDelete: "set null",
    }),
    tag: text("tag").notNull(),
    /** Denormalized from the catalog entry when `deviceModelId` is set. */
    vendor: text("vendor"),
    /** Denormalized from the catalog entry when `deviceModelId` is set. */
    model: text("model"),
    serial: text("serial"),
    hostname: text("hostname"),
    status: text("status").$type<AssetStatus>().notNull().default("stock"),
    purchaseDate: date("purchase_date", { mode: "string" }),
    purchaseCost: numeric("purchase_cost", { precision: 12, scale: 2 }),
    /** Per-asset yearly cost. Null inherits the model. */
    annualCost: numeric("annual_cost", { precision: 12, scale: 2 }),
    warrantyExpiresOn: date("warranty_expires_on", { mode: "string" }),
    /** Per-asset retire-after override (months). Null inherits the model. */
    retireAfterMonths: integer("retire_after_months"),
    /** Explicit retire-on date. When set, wins over purchase + duration. */
    retireOn: date("retire_on", { mode: "string" }),
    notes: text("notes"),
    customFields: jsonb("custom_fields")
      .$type<CustomFieldValues>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    organizationTagIdx: uniqueIndex("assets_organization_tag_idx").on(
      table.organizationId,
      table.tag
    ),
    organizationSerialIdx: uniqueIndex("assets_organization_serial_idx")
      .on(table.organizationId, table.serial)
      .where(sql`${table.serial} is not null`),
    organizationStatusIdx: index("assets_organization_status_idx").on(
      table.organizationId,
      table.status
    ),
    siteIdx: index("assets_site_idx").on(table.siteId),
    warrantyIdx: index("assets_warranty_expires_on_idx").on(
      table.warrantyExpiresOn
    ),
    retireOnIdx: index("assets_retire_on_idx").on(table.retireOn),
    deviceModelIdx: index("assets_device_model_id_idx").on(table.deviceModelId),
    organizationParentIdx: index("assets_organization_parent_asset_id_idx").on(
      table.organizationId,
      table.parentAssetId
    ),
  })
)

/** Quantitative risk register. Figures are calculated on read, never stored. */
export const risks = pgTable(
  "risks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    number: integer("number").notNull(),
    title: text("title").notNull(),
    description: text("description"),
    csfCategory: text("csf_category").$type<CsfCategoryId>(),
    status: text("status").$type<RiskStatus>().notNull().default("open"),
    owner: text("owner"),
    reviewOn: date("review_on", { mode: "string" }),
    valueBasis: text("value_basis")
      .$type<RiskValueBasis>()
      .notNull()
      .default("assets"),
    siteId: uuid("site_id").references(() => sites.id, {
      onDelete: "set null",
    }),
    /** Stays true if the site is removed, so the scope never widens silently. */
    limitedToSite: boolean("limited_to_site").notNull().default(false),
    deviceModelId: uuid("device_model_id").references(() => deviceModels.id, {
      onDelete: "set null",
    }),
    /** Stays true if the model is removed, so the scope never widens silently. */
    limitedToModel: boolean("limited_to_model").notNull().default(false),
    lossUnit: text("loss_unit")
      .$type<RiskLossUnit>()
      .notNull()
      .default("one_asset"),
    manualValue: numeric("manual_value", { precision: 12, scale: 2 }),
    manualValueNote: text("manual_value_note"),
    exposureFactorPercent: doublePrecision("exposure_factor_percent"),
    exposureFactorSource: text(
      "exposure_factor_source"
    ).$type<EstimateSource>(),
    exposureFactorNote: text("exposure_factor_note"),
    eventCount: doublePrecision("event_count"),
    eventYears: doublePrecision("event_years"),
    eventSource: text("event_source").$type<EstimateSource>(),
    eventNote: text("event_note"),
    response: text("response").$type<RiskResponse>(),
    treatmentPlan: text("treatment_plan"),
    treatmentAnnualCost: numeric("treatment_annual_cost", {
      precision: 12,
      scale: 2,
    }),
    treatedExposureFactorPercent: doublePrecision(
      "treated_exposure_factor_percent"
    ),
    treatedEventCount: doublePrecision("treated_event_count"),
    treatedEventYears: doublePrecision("treated_event_years"),
    treatedNote: text("treated_note"),
    createdByUserId: text("created_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    organizationNumberIdx: uniqueIndex("risks_organization_number_idx").on(
      table.organizationId,
      table.number
    ),
  })
)

export const customFieldDefinitions = pgTable(
  "custom_field_definitions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    label: text("label").notNull(),
    fieldType: text("field_type")
      .$type<CustomFieldType>()
      .notNull()
      .default("text"),
    appliesTo: text("applies_to")
      .$type<CustomFieldAppliesTo>()
      .notNull()
      .default("both"),
    required: boolean("required").notNull().default(false),
    options: text("options")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    organizationKeyIdx: uniqueIndex(
      "custom_field_definitions_organization_key_idx"
    ).on(table.organizationId, table.key),
  })
)

export const devices = pgTable(
  "devices",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    siteId: uuid("site_id").references(() => sites.id, {
      onDelete: "set null",
    }),
    hostname: text("hostname"),
    displayName: text("display_name").notNull(),
    osFamily: text("os_family"),
    osVersion: text("os_version"),
    architecture: text("architecture"),
    serialNumber: text("serial_number"),
    agentVersion: text("agent_version"),
    tags: text("tags")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    notes: text("notes"),
    assetId: uuid("asset_id").references(() => assets.id, {
      onDelete: "set null",
    }),
    customFields: jsonb("custom_fields")
      .$type<CustomFieldValues>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    checkInSecretHash: text("check_in_secret_hash"),
    /**
     * Set by an administrator to let the next check-in adopt a new hostname.
     * Cleared once used; check-ins reporting a different hostname are refused
     * while it is null.
     */
    hostnameChangeAllowedAt: timestamp("hostname_change_allowed_at", {
      withTimezone: true,
    }),
    status: statusEnum("status").notNull().default("pending"),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
    /**
     * Last accepted agent check-in. `lastSeenAt` also moves on tunnel
     * contact, so it cannot tell a dead agent from a live cabinet.
     */
    agentLastCheckInAt: timestamp("agent_last_check_in_at", {
      withTimezone: true,
    }),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    archivedByUserId: text("archived_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    /**
     * Highest-security hosts. Remote access stays closed until a platform
     * administrator requests a time-boxed allow.
     */
    infrastructure: boolean("infrastructure").notNull().default(false),
    /** Whether the agent should accept logins with Hub's SSH certificates. */
    sshCertificatesEnabled: boolean("ssh_certificates_enabled")
      .notNull()
      .default(false),
    /** Last result the agent reported; null until it has tried. */
    sshCertificateStatus: text(
      "ssh_certificate_status"
    ).$type<SshCertificateStatus>(),
    sshCertificateDetail: text("ssh_certificate_detail"),
    sshCertificateCheckedAt: timestamp("ssh_certificate_checked_at", {
      withTimezone: true,
    }),
    /** How the screen is reached: directly, or through SSH. */
    screenTunnelMode: text("screen_tunnel_mode")
      .$type<ScreenTunnelMode>()
      .notNull()
      .default("off"),
    /** What the agent last reported; null while SSH can't open the screen. */
    screenTunnel: jsonb("screen_tunnel").$type<ScreenTunnelReport>(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    organizationStatusIdx: index("devices_organization_status_idx").on(
      table.organizationId,
      table.status
    ),
    siteIdx: index("devices_site_idx").on(table.siteId),
    lastSeenIdx: index("devices_last_seen_idx").on(table.lastSeenAt),
    archivedAtIdx: index("devices_archived_at_idx")
      .on(table.archivedAt)
      .where(sql`${table.archivedAt} is not null`),
    tagsIdx: index("devices_tags_idx").using("gin", table.tags),
    organizationSerialIdx: index("devices_organization_serial_idx").on(
      table.organizationId,
      table.serialNumber
    ),
    organizationHostnameIdx: index("devices_organization_hostname_idx").on(
      table.organizationId,
      table.hostname
    ),
    assetIdx: uniqueIndex("devices_asset_id_idx")
      .on(table.assetId)
      .where(sql`${table.assetId} is not null`),
  })
)

export const routePolicies = pgTable(
  "route_policies",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").references(() => organizations.id, {
      onDelete: "cascade",
    }),
    name: text("name").notNull(),
    /** Canonical CIDRs published to the tunnel; derived from `entries`. */
    routes: text("routes").array().notNull(),
    /** Routes with labels/comments for the Console. */
    entries: jsonb("entries")
      .$type<RoutePolicyEntry[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    description: text("description"),
    isDefault: boolean("is_default").notNull().default(false),
    color: text("color").$type<RoutePolicyColor>(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    organizationNameIdx: uniqueIndex("route_policies_organization_name_idx").on(
      table.organizationId,
      table.name
    ),
    organizationDefaultIdx: uniqueIndex(
      "route_policies_organization_default_idx"
    )
      .on(table.organizationId)
      .where(sql`${table.isDefault} = true`),
  })
)

export const vpnIdentities = pgTable(
  "vpn_identities",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    deviceId: uuid("device_id")
      .notNull()
      .unique()
      .references(() => devices.id, { onDelete: "cascade" }),
    vpnIpv4: inet("vpn_ipv4").notNull().unique(),
    wireguardPublicKey: text("wireguard_public_key").notNull().unique(),
    wireguardPresharedKey: text("wireguard_preshared_key"),
    routePolicyId: uuid("route_policy_id").references(() => routePolicies.id, {
      onDelete: "set null",
    }),
    serverPeerEnabled: boolean("server_peer_enabled").notNull().default(true),
    lastHandshakeAt: timestamp("last_handshake_at", { withTimezone: true }),
    latestEndpoint: text("latest_endpoint"),
    rxBytes: bigint("rx_bytes", { mode: "number" }).notNull().default(0),
    txBytes: bigint("tx_bytes", { mode: "number" }).notNull().default(0),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    wireguardPublicKeyIdx: uniqueIndex(
      "vpn_identities_wireguard_public_key_idx"
    ).on(table.wireguardPublicKey),
  })
)

export const adminVpnProfiles = pgTable(
  "admin_vpn_profiles",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    vpnIpv4: inet("vpn_ipv4").notNull().unique(),
    wireguardPublicKey: text("wireguard_public_key").notNull().unique(),
    label: text("label"),
    serverPeerEnabled: boolean("server_peer_enabled").notNull().default(true),
    allowSameUserAccess: boolean("allow_same_user_access")
      .notNull()
      .default(false),
    /** Devices are reachable from this tunnel only while a session is live. */
    requireSessions: boolean("require_sessions").notNull().default(true),
    lastHandshakeAt: timestamp("last_handshake_at", { withTimezone: true }),
    latestEndpoint: text("latest_endpoint"),
    rxBytes: bigint("rx_bytes", { mode: "number" }).notNull().default(0),
    txBytes: bigint("tx_bytes", { mode: "number" }).notNull().default(0),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    organizationUserIdx: index("admin_vpn_profiles_organization_user_idx").on(
      table.organizationId,
      table.userId
    ),
    wireguardPublicKeyIdx: uniqueIndex(
      "admin_vpn_profiles_wireguard_public_key_idx"
    ).on(table.wireguardPublicKey),
  })
)

export const managementServices = pgTable("management_services", {
  id: uuid("id").primaryKey().defaultRandom(),
  deviceId: uuid("device_id")
    .notNull()
    .references(() => devices.id, { onDelete: "cascade" }),
  serviceType: serviceTypeEnum("service_type").notNull(),
  protocol: text("protocol").notNull().default("tcp"),
  port: integer("port").notNull(),
  enabled: boolean("enabled").notNull().default(true),
  healthStatus: text("health_status").notNull().default("unknown"),
  lastCheckedAt: timestamp("last_checked_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
})

export const managementServiceCredentials = pgTable(
  "management_service_credentials",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    managementServiceId: uuid("management_service_id")
      .notNull()
      .unique()
      .references(() => managementServices.id, { onDelete: "cascade" }),
    passwordCiphertext: text("password_ciphertext").notNull(),
    passwordIv: text("password_iv").notNull(),
    passwordAuthTag: text("password_auth_tag").notNull(),
    usernameCiphertext: text("username_ciphertext"),
    usernameIv: text("username_iv"),
    usernameAuthTag: text("username_auth_tag"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  }
)

export const siteSshCredentials = pgTable("site_ssh_credentials", {
  siteId: uuid("site_id")
    .primaryKey()
    .references(() => sites.id, { onDelete: "cascade" }),
  passwordCiphertext: text("password_ciphertext").notNull(),
  passwordIv: text("password_iv").notNull(),
  passwordAuthTag: text("password_auth_tag").notNull(),
  usernameCiphertext: text("username_ciphertext").notNull(),
  usernameIv: text("username_iv").notNull(),
  usernameAuthTag: text("username_auth_tag").notNull(),
  publicKey: text("public_key").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
})

export const organizationSshCredentials = pgTable(
  "organization_ssh_credentials",
  {
    organizationId: uuid("organization_id")
      .primaryKey()
      .references(() => organizations.id, { onDelete: "cascade" }),
    passwordCiphertext: text("password_ciphertext").notNull(),
    passwordIv: text("password_iv").notNull(),
    passwordAuthTag: text("password_auth_tag").notNull(),
    usernameCiphertext: text("username_ciphertext").notNull(),
    usernameIv: text("username_iv").notNull(),
    usernameAuthTag: text("username_auth_tag").notNull(),
    publicKey: text("public_key").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  }
)

/**
 * A device that was installed without a token and waits for someone to enter
 * its code. Approval turns the secret only that device holds into a one-time
 * enrollment token.
 */
export const deviceJoinRequests = pgTable(
  "device_join_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    code: text("code").notNull().unique(),
    secretHash: text("secret_hash").notNull().unique(),
    status: text("status")
      .$type<"pending" | "approved" | "declined">()
      .notNull()
      .default("pending"),
    hostname: text("hostname").notNull(),
    osFamily: text("os_family").notNull(),
    osVersion: text("os_version").notNull(),
    architecture: text("architecture").notNull(),
    serialNumber: text("serial_number").notNull(),
    manufacturer: text("manufacturer"),
    model: text("model"),
    agentVersion: text("agent_version"),
    serviceTypes: jsonb("service_types").$type<string[]>().notNull(),
    requestIp: text("request_ip"),
    displayName: text("display_name"),
    /** The listed device this one was approved to replace, if any. */
    replacesDeviceId: uuid("replaces_device_id").references(() => devices.id, {
      onDelete: "cascade",
    }),
    /** Set once the approved device has enrolled. */
    deviceId: uuid("device_id").references(() => devices.id, {
      onDelete: "set null",
    }),
    decidedByUserId: text("decided_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [index("device_join_requests_expires_idx").on(table.expiresAt)]
)

export const enrollmentTokens = pgTable("enrollment_tokens", {
  id: uuid("id").primaryKey().defaultRandom(),
  organizationId: uuid("organization_id")
    .notNull()
    .references(() => organizations.id, { onDelete: "cascade" }),
  siteId: uuid("site_id").references(() => sites.id, { onDelete: "set null" }),
  siteWide: boolean("site_wide").notNull().default(false),
  tokenHash: text("token_hash").notNull().unique(),
  tokenCiphertext: text("token_ciphertext"),
  tokenIv: text("token_iv"),
  tokenAuthTag: text("token_auth_tag"),
  routePolicyId: uuid("route_policy_id").references(() => routePolicies.id, {
    onDelete: "set null",
  }),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  maxUses: integer("max_uses").notNull().default(1),
  uses: integer("uses").notNull().default(0),
  joinRequestId: uuid("join_request_id")
    .unique()
    .references(() => deviceJoinRequests.id, { onDelete: "cascade" }),
  createdByUserId: text("created_by_user_id").references(() => user.id, {
    onDelete: "set null",
  }),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
})

export const remoteSessions = pgTable(
  "remote_sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    adminUserId: text("admin_user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    deviceId: uuid("device_id")
      .notNull()
      .references(() => devices.id, { onDelete: "cascade" }),
    managementServiceId: uuid("management_service_id")
      .notNull()
      .references(() => managementServices.id, { onDelete: "cascade" }),
    status: text("status").notNull(),
    connectionMethod: text("connection_method").notNull(),
    reason: text("reason"),
    recordingPath: text("recording_path"),
    startedAt: timestamp("started_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    auditMetadata: jsonb("audit_metadata")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
  },
  (table) => ({
    startedAtIdx: index("remote_sessions_started_at_idx").on(table.startedAt),
    deviceIdx: index("remote_sessions_device_idx").on(table.deviceId),
  })
)

export const accessRequests = pgTable(
  "access_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    siteId: uuid("site_id")
      .notNull()
      .references(() => sites.id, { onDelete: "cascade" }),
    deviceId: uuid("device_id")
      .notNull()
      .references(() => devices.id, { onDelete: "cascade" }),
    managementServiceId: uuid("management_service_id")
      .notNull()
      .references(() => managementServices.id, { onDelete: "cascade" }),
    requestedByUserId: text("requested_by_user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    connectionMethod: text("connection_method").notNull(),
    reason: text("reason"),
    status: text("status").notNull().default("pending"),
    decidedByUserId: text("decided_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    remoteSessionId: uuid("remote_session_id").references(
      () => remoteSessions.id,
      { onDelete: "set null" }
    ),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    pendingIdx: index("access_requests_pending_idx").on(
      table.status,
      table.expiresAt
    ),
    siteStatusIdx: index("access_requests_site_status_idx").on(
      table.siteId,
      table.status,
      table.createdAt
    ),
    requesterIdx: index("access_requests_requester_idx").on(
      table.requestedByUserId,
      table.status
    ),
    deviceIdx: index("access_requests_device_idx").on(
      table.deviceId,
      table.status
    ),
  })
)

/**
 * Timed access from one admin tunnel to one port on one device. Sessions
 * started together for several devices share a `groupId`.
 */
export const accessSessions = pgTable(
  "access_sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    groupId: uuid("group_id").notNull(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    adminProfileId: uuid("admin_profile_id")
      .notNull()
      .references(() => adminVpnProfiles.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    deviceId: uuid("device_id")
      .notNull()
      .references(() => devices.id, { onDelete: "cascade" }),
    serviceType: text("service_type")
      .$type<AccessSessionServiceType>()
      .notNull(),
    port: integer("port").notNull(),
    reason: text("reason"),
    source: text("source").$type<AccessSessionSource>().notNull(),
    status: text("status")
      .$type<AccessSessionStatus>()
      .notNull()
      .default("active"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    maxExpiresAt: timestamp("max_expires_at", { withTimezone: true }).notNull(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    endedByUserId: text("ended_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    statusIdx: index("access_sessions_status_idx").on(
      table.status,
      table.expiresAt
    ),
    groupIdx: index("access_sessions_group_idx").on(table.groupId),
    deviceIdx: index("access_sessions_device_idx").on(
      table.deviceId,
      table.status
    ),
  })
)

/** A session, or more time for one, that a connected app asked for. */
export const sessionApprovals = pgTable(
  "session_approvals",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    kind: text("kind").$type<SessionApprovalKind>().notNull(),
    serviceType: text("service_type")
      .$type<AccessSessionServiceType>()
      .notNull(),
    deviceIds: uuid("device_ids").array().notNull(),
    deviceNames: text("device_names").array().notNull(),
    adminProfileId: uuid("admin_profile_id")
      .notNull()
      .references(() => adminVpnProfiles.id, { onDelete: "cascade" }),
    minutes: integer("minutes").notNull(),
    reason: text("reason"),
    /** The session to extend, or the one that was started. */
    groupId: uuid("group_id"),
    status: text("status")
      .$type<SessionApprovalStatus>()
      .notNull()
      .default("pending"),
    /** Why an approved request still didn't work. */
    message: text("message"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    userIdx: index("session_approvals_user_idx").on(
      table.userId,
      table.status,
      table.expiresAt
    ),
  })
)

/** A phone that is told about requests. Its token can't approve anything. */
export const approvalListeners = pgTable(
  "approval_listeners",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull().unique(),
    label: text("label").notNull(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    userIdx: index("approval_listeners_user_idx").on(table.userId),
  })
)

export const infrastructureAccessGrants = pgTable(
  "infrastructure_access_grants",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    deviceId: uuid("device_id")
      .notNull()
      .references(() => devices.id, { onDelete: "cascade" }),
    requestedByUserId: text("requested_by_user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    reason: text("reason"),
    status: text("status").notNull().default("active"),
    durationMinutes: integer("duration_minutes").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revokedByUserId: text("revoked_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    deviceIdx: index("infrastructure_access_grants_device_idx").on(
      table.deviceId,
      table.status,
      table.expiresAt
    ),
    requesterIdx: index("infrastructure_access_grants_requester_idx").on(
      table.requestedByUserId,
      table.status
    ),
  })
)

export const auditEvents = pgTable(
  "audit_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    actorUserId: text("actor_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    organizationId: uuid("organization_id").references(() => organizations.id, {
      onDelete: "set null",
    }),
    siteId: uuid("site_id").references(() => sites.id, {
      onDelete: "set null",
    }),
    deviceId: uuid("device_id").references(() => devices.id, {
      onDelete: "set null",
    }),
    eventType: text("event_type").notNull(),
    severity: text("severity").$type<AuditSeverity>().notNull().default("info"),
    actorIp: inet("actor_ip"),
    userAgent: text("user_agent"),
    eventData: jsonb("event_data")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    createdAtIdx: index("audit_events_created_at_idx").on(table.createdAt),
    organizationCreatedIdx: index("audit_events_organization_created_idx").on(
      table.organizationId,
      table.createdAt
    ),
    deviceCreatedIdx: index("audit_events_device_created_idx").on(
      table.deviceId,
      table.createdAt
    ),
    eventTypeCreatedIdx: index("audit_events_event_type_created_idx").on(
      table.eventType,
      table.createdAt
    ),
    severityCreatedIdx: index("audit_events_severity_created_idx").on(
      table.severity,
      table.createdAt
    ),
  })
)

/**
 * Point-in-time tunnel readings per device: written on every transition
 * (up, down, endpoint change) and at least hourly while online, so the
 * Console can draw traffic and endpoint history.
 */
export const vpnPeerSamples = pgTable(
  "vpn_peer_samples",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    deviceId: uuid("device_id")
      .notNull()
      .references(() => devices.id, { onDelete: "cascade" }),
    sampledAt: timestamp("sampled_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    online: boolean("online").notNull(),
    endpoint: text("endpoint"),
    lastHandshakeAt: timestamp("last_handshake_at", { withTimezone: true }),
    rxBytes: bigint("rx_bytes", { mode: "number" }).notNull().default(0),
    txBytes: bigint("tx_bytes", { mode: "number" }).notNull().default(0),
    /** Why the sample was taken: `up`, `down`, `endpoint`, or `interval`. */
    reason: text("reason").notNull().default("interval"),
  },
  (table) => ({
    deviceSampledIdx: index("vpn_peer_samples_device_sampled_idx").on(
      table.deviceId,
      table.sampledAt
    ),
    sampledAtIdx: index("vpn_peer_samples_sampled_at_idx").on(table.sampledAt),
  })
)

export const alerts = pgTable(
  "alerts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").references(() => organizations.id, {
      onDelete: "cascade",
    }),
    siteId: uuid("site_id").references(() => sites.id, {
      onDelete: "set null",
    }),
    deviceId: uuid("device_id").references(() => devices.id, {
      onDelete: "cascade",
    }),
    assetId: uuid("asset_id").references(() => assets.id, {
      onDelete: "set null",
    }),
    kind: text("kind").$type<AlertKind>().notNull(),
    severity: text("severity").$type<AuditSeverity>().notNull(),
    status: text("status").$type<AlertStatus>().notNull().default("open"),
    title: text("title").notNull(),
    detail: jsonb("detail")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    /** Stable key so the same condition never opens twice while unresolved. */
    dedupeKey: text("dedupe_key").notNull(),
    occurrences: integer("occurrences").notNull().default(1),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    acknowledgedAt: timestamp("acknowledged_at", { withTimezone: true }),
    acknowledgedByUserId: text("acknowledged_by_user_id").references(
      () => user.id,
      { onDelete: "set null" }
    ),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    resolvedByUserId: text("resolved_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    snoozedUntil: timestamp("snoozed_until", { withTimezone: true }),
    snoozedByUserId: text("snoozed_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    escalatedAt: timestamp("escalated_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    openDedupeIdx: uniqueIndex("alerts_open_dedupe_idx")
      .on(table.dedupeKey)
      .where(sql`${table.status} <> 'resolved'`),
    statusSeverityIdx: index("alerts_status_severity_idx").on(
      table.status,
      table.severity,
      table.lastSeenAt
    ),
    organizationStatusIdx: index("alerts_organization_status_idx").on(
      table.organizationId,
      table.status
    ),
    deviceIdx: index("alerts_device_idx").on(table.deviceId),
    assetIdx: index("alerts_asset_idx").on(table.assetId),
    snoozedUntilIdx: index("alerts_snoozed_until_idx")
      .on(table.snoozedUntil)
      .where(sql`${table.snoozedUntil} is not null`),
  })
)

/**
 * Org-scoped work items for daily ops. Optional links to site, device, and
 * alert. Alert resolve moves linked open rows to Done.
 */
export const tickets = pgTable(
  "tickets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    siteId: uuid("site_id").references(() => sites.id, {
      onDelete: "set null",
    }),
    deviceId: uuid("device_id").references(() => devices.id, {
      onDelete: "set null",
    }),
    alertId: uuid("alert_id").references(() => alerts.id, {
      onDelete: "set null",
    }),
    title: text("title").notNull(),
    status: text("status").$type<TicketStatus>().notNull().default("open"),
    priority: text("priority")
      .$type<TicketPriority>()
      .notNull()
      .default("medium"),
    body: text("body"),
    createdByUserId: text("created_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    updatedByUserId: text("updated_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    openAlertIdx: uniqueIndex("tickets_open_alert_idx")
      .on(table.alertId)
      .where(sql`${table.alertId} is not null and ${table.status} <> 'done'`),
    organizationStatusIdx: index("tickets_organization_status_idx").on(
      table.organizationId,
      table.status
    ),
    organizationUpdatedIdx: index("tickets_organization_updated_idx").on(
      table.organizationId,
      table.updatedAt
    ),
    siteIdx: index("tickets_site_idx").on(table.siteId),
    deviceIdx: index("tickets_device_idx").on(table.deviceId),
    alertIdx: index("tickets_alert_idx").on(table.alertId),
  })
)

export const ticketComments = pgTable(
  "ticket_comments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ticketId: uuid("ticket_id")
      .notNull()
      .references(() => tickets.id, { onDelete: "cascade" }),
    authorUserId: text("author_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    body: text("body").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    ticketCreatedIdx: index("ticket_comments_ticket_created_idx").on(
      table.ticketId,
      table.createdAt
    ),
  })
)

/**
 * One row per new connection observed on the concentrator. Populated by the
 * worker from nftables log lines; never updated in place.
 */
export const connectionEvents = pgTable(
  "connection_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    organizationId: uuid("organization_id").references(() => organizations.id, {
      onDelete: "cascade",
    }),
    siteId: uuid("site_id").references(() => sites.id, {
      onDelete: "set null",
    }),
    deviceId: uuid("device_id").references(() => devices.id, {
      onDelete: "cascade",
    }),
    adminProfileId: uuid("admin_profile_id").references(
      () => adminVpnProfiles.id,
      { onDelete: "cascade" }
    ),
    direction: text("direction").$type<ConnectionDirection>().notNull(),
    verdict: text("verdict").$type<ConnectionVerdict>().notNull(),
    protocol: text("protocol").$type<ConnectionProtocol>().notNull(),
    srcIp: inet("src_ip").notNull(),
    dstIp: inet("dst_ip").notNull(),
    dstPort: integer("dst_port"),
    /**
     * For admin connections to devices: whether a timed session covered it.
     * Null when sessions do not apply, such as traffic to the hub.
     */
    provisioned: boolean("provisioned"),
    bytes: bigint("bytes", { mode: "number" }).notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    occurredAtIdx: index("connection_events_occurred_at_idx").on(
      table.occurredAt
    ),
    organizationCreatedIdx: index(
      "connection_events_organization_created_idx"
    ).on(table.organizationId, table.createdAt),
    deviceOccurredIdx: index("connection_events_device_occurred_idx").on(
      table.deviceId,
      table.occurredAt
    ),
    organizationOccurredIdx: index(
      "connection_events_organization_occurred_idx"
    ).on(table.organizationId, table.occurredAt),
    adminOccurredIdx: index("connection_events_admin_occurred_idx").on(
      table.adminProfileId,
      table.occurredAt
    ),
    destinationIdx: index("connection_events_destination_idx").on(
      table.dstIp,
      table.dstPort
    ),
    unprovisionedIdx: index("connection_events_unprovisioned_idx")
      .on(table.occurredAt)
      .where(sql`${table.provisioned} = false`),
  })
)

/**
 * Per-day rollup of connection events by source, destination and verdict.
 * `subject_key` identifies the source peer so the unique key has no nulls.
 */
export const connectionDaily = pgTable(
  "connection_daily",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    day: timestamp("day", { withTimezone: true }).notNull(),
    subjectKey: text("subject_key").notNull(),
    organizationId: uuid("organization_id").references(() => organizations.id, {
      onDelete: "cascade",
    }),
    siteId: uuid("site_id").references(() => sites.id, {
      onDelete: "set null",
    }),
    deviceId: uuid("device_id").references(() => devices.id, {
      onDelete: "cascade",
    }),
    adminProfileId: uuid("admin_profile_id").references(
      () => adminVpnProfiles.id,
      { onDelete: "cascade" }
    ),
    direction: text("direction").$type<ConnectionDirection>().notNull(),
    verdict: text("verdict").$type<ConnectionVerdict>().notNull(),
    protocol: text("protocol").$type<ConnectionProtocol>().notNull(),
    dstIp: inet("dst_ip").notNull(),
    dstPort: integer("dst_port").notNull().default(0),
    connections: integer("connections").notNull().default(0),
    bytes: bigint("bytes", { mode: "number" }).notNull().default(0),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    uniqueBucket: uniqueIndex("connection_daily_bucket_idx").on(
      table.day,
      table.subjectKey,
      table.direction,
      table.verdict,
      table.protocol,
      table.dstIp,
      table.dstPort
    ),
    deviceDayIdx: index("connection_daily_device_day_idx").on(
      table.deviceId,
      table.day
    ),
    organizationDayIdx: index("connection_daily_organization_day_idx").on(
      table.organizationId,
      table.day
    ),
    dayIdx: index("connection_daily_day_idx").on(table.day),
  })
)

export const notificationChannels = pgTable(
  "notification_channels",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    type: text("type").$type<NotificationChannelType>().notNull(),
    enabled: boolean("enabled").notNull().default(true),
    config: jsonb("config")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    minSeverity: text("min_severity")
      .$type<AuditSeverity>()
      .notNull()
      .default("info"),
    alertKinds: jsonb("alert_kinds")
      .$type<AlertKind[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    siteIds: jsonb("site_ids")
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    organizationIdx: index("notification_channels_organization_idx").on(
      table.organizationId
    ),
  })
)

export const notificationDeliveries = pgTable(
  "notification_deliveries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    channelId: uuid("channel_id")
      .notNull()
      .references(() => notificationChannels.id, { onDelete: "cascade" }),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    alertId: uuid("alert_id").references(() => alerts.id, {
      onDelete: "set null",
    }),
    event: text("event").$type<NotificationDeliveryEvent>().notNull(),
    status: text("status")
      .$type<NotificationDeliveryStatus>()
      .notNull()
      .default("pending"),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    lastResponse: text("last_response"),
    payload: jsonb("payload")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    sentAt: timestamp("sent_at", { withTimezone: true }),
  },
  (table) => ({
    dueIdx: index("notification_deliveries_due_idx").on(
      table.status,
      table.nextAttemptAt
    ),
    organizationCreatedIdx: index(
      "notification_deliveries_organization_created_idx"
    ).on(table.organizationId, table.createdAt),
    channelCreatedIdx: index("notification_deliveries_channel_created_idx").on(
      table.channelId,
      table.createdAt
    ),
  })
)

/**
 * Per-organization connectors that forward the audit log, alerts, VPN
 * activity and connection flows to an outside log store (an OTLP/HTTP
 * collector, Axiom, or any SIEM that speaks OTLP). Header values hold API
 * tokens, so they are stored encrypted in `config.headers`.
 */
export const logExportConnectors = pgTable(
  "log_export_connectors",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    type: text("type").$type<LogExportConnectorType>().notNull(),
    enabled: boolean("enabled").notNull().default(true),
    config: jsonb("config")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    streams: jsonb("streams")
      .$type<LogExportStream[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    /** Audit-derived records below this severity are not forwarded. */
    minSeverity: text("min_severity")
      .$type<AuditSeverity>()
      .notNull()
      .default("info"),
    /** Also forward hub-wide events that belong to no organization. */
    includeHubEvents: boolean("include_hub_events").notNull().default(false),
    lastExportedAt: timestamp("last_exported_at", { withTimezone: true }),
    lastError: text("last_error"),
    lastErrorAt: timestamp("last_error_at", { withTimezone: true }),
    consecutiveFailures: integer("consecutive_failures").notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    exportedRecords: bigint("exported_records", { mode: "number" })
      .notNull()
      .default(0),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    organizationIdx: index("log_export_connectors_organization_idx").on(
      table.organizationId
    ),
  })
)

/**
 * How far each connector has read each source table. Rows are read in
 * (created_at, id) order, so the pair is a stable resume point.
 */
export const logExportCursors = pgTable(
  "log_export_cursors",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    connectorId: uuid("connector_id")
      .notNull()
      .references(() => logExportConnectors.id, { onDelete: "cascade" }),
    /** `audit_events` or `connection_events`. */
    source: text("source").notNull(),
    cursorAt: timestamp("cursor_at", { withTimezone: true }).notNull(),
    cursorId: uuid("cursor_id"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    connectorSourceIdx: uniqueIndex(
      "log_export_cursors_connector_source_idx"
    ).on(table.connectorId, table.source),
  })
)

export const alertPolicies = pgTable(
  "alert_policies",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    siteId: uuid("site_id").references(() => sites.id, { onDelete: "cascade" }),
    kind: text("kind").$type<AlertKind>().notNull(),
    enabled: boolean("enabled").notNull().default(true),
    severity: text("severity").$type<AuditSeverity>(),
    escalateAfterMinutes: integer("escalate_after_minutes"),
    thresholds: jsonb("thresholds")
      .$type<{ offlineHours?: number }>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    orgKindIdx: uniqueIndex("alert_policies_org_kind_idx")
      .on(table.organizationId, table.kind)
      .where(sql`${table.siteId} is null`),
    siteKindIdx: uniqueIndex("alert_policies_site_kind_idx")
      .on(table.organizationId, table.siteId, table.kind)
      .where(sql`${table.siteId} is not null`),
    organizationIdx: index("alert_policies_organization_idx").on(
      table.organizationId
    ),
  })
)

export const maintenanceWindows = pgTable(
  "maintenance_windows",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    siteId: uuid("site_id").references(() => sites.id, { onDelete: "cascade" }),
    deviceId: uuid("device_id").references(() => devices.id, {
      onDelete: "cascade",
    }),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
    timeZone: text("time_zone").notNull().default("UTC"),
    recurrence: text("recurrence")
      .$type<MaintenanceWindowRecurrence>()
      .notNull()
      .default("none"),
    reason: text("reason").notNull().default(""),
    createdByUserId: text("created_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    organizationStartsIdx: index(
      "maintenance_windows_organization_starts_idx"
    ).on(table.organizationId, table.startsAt),
    siteIdx: index("maintenance_windows_site_idx").on(table.siteId),
    deviceIdx: index("maintenance_windows_device_idx").on(table.deviceId),
  })
)

export const deviceUptimeDaily = pgTable(
  "device_uptime_daily",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    deviceId: uuid("device_id")
      .notNull()
      .references(() => devices.id, { onDelete: "cascade" }),
    day: timestamp("day", { withTimezone: true }).notNull(),
    onlineMs: integer("online_ms").notNull().default(0),
    observedMs: integer("observed_ms").notNull().default(0),
    sampleCount: integer("sample_count").notNull().default(0),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    deviceDayIdx: uniqueIndex("device_uptime_daily_device_day_idx").on(
      table.deviceId,
      table.day
    ),
    dayIdx: index("device_uptime_daily_day_idx").on(table.day),
  })
)

export const reportSchedules = pgTable(
  "report_schedules",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    siteId: uuid("site_id").references(() => sites.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    type: text("type").$type<ReportType>().notNull(),
    cadence: text("cadence").$type<ReportCadence>().notNull(),
    channelId: uuid("channel_id")
      .notNull()
      .references(() => notificationChannels.id, { onDelete: "cascade" }),
    enabled: boolean("enabled").notNull().default(true),
    lastSentAt: timestamp("last_sent_at", { withTimezone: true }),
    createdByUserId: text("created_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    organizationIdx: index("report_schedules_organization_idx").on(
      table.organizationId
    ),
    channelIdx: index("report_schedules_channel_idx").on(table.channelId),
  })
)

export const agentReleases = pgTable(
  "agent_releases",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    platform: text("platform").$type<AgentReleasePlatform>().notNull(),
    version: text("version").notNull(),
    channel: text("channel").$type<AgentChannel>().notNull(),
    downloadUrl: text("download_url").notNull(),
    sha256: text("sha256").notNull(),
    /** Release key signature; agents built with a release key require it. */
    signature: text("signature"),
    notes: text("notes"),
    createdByUserId: text("created_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    channelPlatformVersionIdx: uniqueIndex(
      "agent_releases_channel_platform_version_idx"
    ).on(table.channel, table.platform, table.version),
    channelIdx: index("agent_releases_channel_idx").on(table.channel),
  })
)

export const deviceCommands = pgTable(
  "device_commands",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    deviceId: uuid("device_id")
      .notNull()
      .references(() => devices.id, { onDelete: "cascade" }),
    kind: text("kind").$type<AgentCommandKind>().notNull(),
    status: text("status")
      .$type<DeviceCommandStatus>()
      .notNull()
      .default("pending"),
    createdByUserId: text("created_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    resultDetail: text("result_detail"),
    serviceName: text("service_name"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    deviceStatusIdx: index("device_commands_device_status_idx").on(
      table.deviceId,
      table.status
    ),
    createdAtIdx: index("device_commands_created_at_idx").on(table.createdAt),
  })
)

export const playbooks = pgTable(
  "playbooks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    siteId: uuid("site_id").references(() => sites.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    enabled: boolean("enabled").notNull().default(true),
    alertKind: text("alert_kind").$type<AlertKind>().notNull(),
    action: text("action").$type<PlaybookAction>().notNull(),
    requireApproval: boolean("require_approval").notNull().default(false),
    cooldownMinutes: integer("cooldown_minutes").notNull().default(60),
    createdByUserId: text("created_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    orgKindIdx: uniqueIndex("playbooks_org_kind_idx")
      .on(table.organizationId, table.alertKind)
      .where(sql`${table.siteId} is null`),
    siteKindIdx: uniqueIndex("playbooks_site_kind_idx")
      .on(table.organizationId, table.siteId, table.alertKind)
      .where(sql`${table.siteId} is not null`),
    organizationIdx: index("playbooks_organization_idx").on(
      table.organizationId
    ),
  })
)

export const playbookRuns = pgTable(
  "playbook_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    playbookId: uuid("playbook_id")
      .notNull()
      .references(() => playbooks.id, { onDelete: "cascade" }),
    alertId: uuid("alert_id")
      .notNull()
      .references(() => alerts.id, { onDelete: "cascade" }),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    siteId: uuid("site_id").references(() => sites.id, {
      onDelete: "set null",
    }),
    deviceId: uuid("device_id").references(() => devices.id, {
      onDelete: "cascade",
    }),
    action: text("action").$type<PlaybookAction>().notNull(),
    status: text("status")
      .$type<PlaybookRunStatus>()
      .notNull()
      .default("pending_approval"),
    skipReason: text("skip_reason").$type<PlaybookSkipReason>(),
    deviceCommandId: uuid("device_command_id").references(
      () => deviceCommands.id,
      { onDelete: "set null" }
    ),
    decidedByUserId: text("decided_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    playbookAlertIdx: uniqueIndex("playbook_runs_playbook_alert_idx").on(
      table.playbookId,
      table.alertId
    ),
    statusIdx: index("playbook_runs_status_idx").on(
      table.status,
      table.createdAt
    ),
    deviceCreatedIdx: index("playbook_runs_device_created_idx").on(
      table.deviceId,
      table.createdAt
    ),
    organizationStatusIdx: index("playbook_runs_organization_status_idx").on(
      table.organizationId,
      table.status
    ),
  })
)

export type Organization = typeof organizations.$inferSelect
export type OrganizationMembership = typeof organizationMemberships.$inferSelect
export type Site = typeof sites.$inferSelect
export type SiteMembership = typeof siteMemberships.$inferSelect
export type Asset = typeof assets.$inferSelect
export type DeviceModel = typeof deviceModels.$inferSelect
export type CustomFieldDefinition = typeof customFieldDefinitions.$inferSelect
export type AuthUser = typeof user.$inferSelect
export type AuthSession = typeof session.$inferSelect
export type FieldAuthHandoff = typeof fieldAuthHandoffs.$inferSelect
export type Passkey = typeof passkey.$inferSelect
export type UserInvitation = typeof userInvitations.$inferSelect
export type Device = typeof devices.$inferSelect
export type RoutePolicy = typeof routePolicies.$inferSelect
export type VpnIdentity = typeof vpnIdentities.$inferSelect
export type AdminVpnProfile = typeof adminVpnProfiles.$inferSelect
export type ManagementService = typeof managementServices.$inferSelect
export type ManagementServiceCredential =
  typeof managementServiceCredentials.$inferSelect
export type SiteSshCredential = typeof siteSshCredentials.$inferSelect
export type OrganizationSshCredential =
  typeof organizationSshCredentials.$inferSelect
export type EnrollmentToken = typeof enrollmentTokens.$inferSelect
export type RemoteSession = typeof remoteSessions.$inferSelect
export type AccessRequest = typeof accessRequests.$inferSelect
export type InfrastructureAccessGrant =
  typeof infrastructureAccessGrants.$inferSelect
export type AuditEvent = typeof auditEvents.$inferSelect
export type VpnPeerSample = typeof vpnPeerSamples.$inferSelect
export type Alert = typeof alerts.$inferSelect
export type AlertPolicy = typeof alertPolicies.$inferSelect
export type Ticket = typeof tickets.$inferSelect
export type TicketComment = typeof ticketComments.$inferSelect
export type MaintenanceWindow = typeof maintenanceWindows.$inferSelect
export type NotificationChannel = typeof notificationChannels.$inferSelect
export type LogExportConnector = typeof logExportConnectors.$inferSelect
export type NotificationDelivery = typeof notificationDeliveries.$inferSelect
export type DeviceUptimeDaily = typeof deviceUptimeDaily.$inferSelect
export type ReportSchedule = typeof reportSchedules.$inferSelect
export type AgentRelease = typeof agentReleases.$inferSelect
export type DeviceCommand = typeof deviceCommands.$inferSelect
export type Playbook = typeof playbooks.$inferSelect
export type PlaybookRun = typeof playbookRuns.$inferSelect

/**
 * One row per site per close. Device commands it queued live in
 * `device_commands`; the per-device outcome list here is the run's receipt.
 */
export const siteAfterHoursRuns = pgTable(
  "site_after_hours_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    siteId: uuid("site_id")
      .notNull()
      .references(() => sites.id, { onDelete: "cascade" }),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    closedAt: timestamp("closed_at", { withTimezone: true }).notNull(),
    steps: jsonb("steps").$type<PlaybookAction[]>().notNull(),
    requireApproval: boolean("require_approval").notNull().default(false),
    status: text("status")
      .$type<AfterHoursRunStatus>()
      .notNull()
      .default("queued"),
    deviceResults: jsonb("device_results")
      .$type<AfterHoursDeviceResult[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    queuedDeviceCount: integer("queued_device_count").notNull().default(0),
    skippedDeviceCount: integer("skipped_device_count").notNull().default(0),
    cancelReason: text("cancel_reason").$type<AfterHoursCancelReason>(),
    decidedByUserId: text("decided_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    siteCreatedIdx: index("site_after_hours_runs_site_created_idx").on(
      table.siteId,
      table.createdAt
    ),
    organizationStatusIdx: index(
      "site_after_hours_runs_organization_status_idx"
    ).on(table.organizationId, table.status),
    statusIdx: index("site_after_hours_runs_status_idx").on(
      table.status,
      table.createdAt
    ),
  })
)

export type SiteAfterHoursRun = typeof siteAfterHoursRuns.$inferSelect

export const apiKeys = pgTable(
  "api_keys",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    prefix: text("prefix").notNull(),
    secretHash: text("secret_hash").notNull(),
    createdByUserId: text("created_by_user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    organizationId: uuid("organization_id").references(() => organizations.id, {
      onDelete: "cascade",
    }),
    permissions: jsonb("permissions")
      .$type<Permission[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    prefixIdx: uniqueIndex("api_keys_prefix_idx").on(table.prefix),
    createdByIdx: index("api_keys_created_by_idx").on(table.createdByUserId),
    organizationIdx: index("api_keys_organization_idx").on(
      table.organizationId
    ),
  })
)

export type ApiKey = typeof apiKeys.$inferSelect
export type ConnectionEvent = typeof connectionEvents.$inferSelect
export type ConnectionDailyRow = typeof connectionDaily.$inferSelect

export const deviceMetricsLatest = pgTable("device_metrics_latest", {
  deviceId: uuid("device_id")
    .primaryKey()
    .references(() => devices.id, { onDelete: "cascade" }),
  collectedAt: timestamp("collected_at", { withTimezone: true }).notNull(),
  uptimeSeconds: bigint("uptime_seconds", { mode: "number" }).notNull(),
  cpuLoad1: doublePrecision("cpu_load1"),
  cpuLoad5: doublePrecision("cpu_load5"),
  cpuLoad15: doublePrecision("cpu_load15"),
  cpuCores: integer("cpu_cores"),
  memoryTotalBytes: bigint("memory_total_bytes", { mode: "number" }),
  memoryAvailableBytes: bigint("memory_available_bytes", { mode: "number" }),
  memoryUsedBytes: bigint("memory_used_bytes", { mode: "number" }),
  disks: jsonb("disks")
    .$type<Array<Record<string, unknown>>>()
    .notNull()
    .default(sql`'[]'::jsonb`),
  network: jsonb("network")
    .$type<Array<Record<string, unknown>>>()
    .notNull()
    .default(sql`'[]'::jsonb`),
  wgHandshakeAgeSeconds: integer("wg_handshake_age_seconds"),
  rebootRequired: boolean("reboot_required").notNull().default(false),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
})

export const deviceMetricsSamples = pgTable(
  "device_metrics_samples",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    deviceId: uuid("device_id")
      .notNull()
      .references(() => devices.id, { onDelete: "cascade" }),
    sampledAt: timestamp("sampled_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    uptimeSeconds: bigint("uptime_seconds", { mode: "number" }).notNull(),
    cpuLoad1: doublePrecision("cpu_load1"),
    cpuLoad5: doublePrecision("cpu_load5"),
    cpuLoad15: doublePrecision("cpu_load15"),
    cpuCores: integer("cpu_cores"),
    memoryTotalBytes: bigint("memory_total_bytes", { mode: "number" }),
    memoryAvailableBytes: bigint("memory_available_bytes", { mode: "number" }),
    memoryUsedBytes: bigint("memory_used_bytes", { mode: "number" }),
    disks: jsonb("disks")
      .$type<Array<Record<string, unknown>>>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    network: jsonb("network")
      .$type<Array<Record<string, unknown>>>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    wgHandshakeAgeSeconds: integer("wg_handshake_age_seconds"),
    rebootRequired: boolean("reboot_required").notNull().default(false),
  },
  (table) => ({
    deviceSampledIdx: index("device_metrics_samples_device_sampled_idx").on(
      table.deviceId,
      table.sampledAt
    ),
    sampledAtIdx: index("device_metrics_samples_sampled_at_idx").on(
      table.sampledAt
    ),
  })
)

export const devicePackages = pgTable(
  "device_packages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    deviceId: uuid("device_id")
      .notNull()
      .references(() => devices.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    version: text("version").notNull(),
    source: text("source").notNull().default("unknown"),
    availableVersion: text("available_version"),
    updateSeverity: text("update_severity").$type<"security" | "critical">(),
    installImmediately: boolean("install_immediately").notNull().default(false),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    deviceNameSourceIdx: uniqueIndex(
      "device_packages_device_name_source_idx"
    ).on(table.deviceId, table.name, table.source),
    deviceIdx: index("device_packages_device_idx").on(table.deviceId),
    installImmediatelyIdx: index("device_packages_install_immediately_idx")
      .on(table.installImmediately)
      .where(sql`${table.installImmediately} = true`),
  })
)

export const deviceTitles = pgTable(
  "device_titles",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    deviceId: uuid("device_id")
      .notNull()
      .references(() => devices.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    title: text("title").notNull(),
    build: text("build").notNull().default(""),
    configHash: text("config_hash"),
    processRunning: boolean("process_running"),
    processName: text("process_name"),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    deviceKeyIdx: uniqueIndex("device_titles_device_key_idx").on(
      table.deviceId,
      table.key
    ),
    deviceIdx: index("device_titles_device_idx").on(table.deviceId),
  })
)

export const agentModules = pgTable(
  "agent_modules",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    kind: text("kind").$type<AgentModuleKind>().notNull(),
    collectors: jsonb("collectors")
      .$type<AgentModuleCollector[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    createdByUserId: text("created_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    organizationIdx: index("agent_modules_organization_idx").on(
      table.organizationId
    ),
  })
)

export const agentModuleAssignments = pgTable(
  "agent_module_assignments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    moduleId: uuid("module_id")
      .notNull()
      .references(() => agentModules.id, { onDelete: "cascade" }),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    siteId: uuid("site_id").references(() => sites.id, { onDelete: "cascade" }),
    deviceId: uuid("device_id").references(() => devices.id, {
      onDelete: "cascade",
    }),
    createdByUserId: text("created_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    orgWideIdx: uniqueIndex("agent_module_assignments_org_idx")
      .on(table.moduleId)
      .where(sql`${table.siteId} is null and ${table.deviceId} is null`),
    siteIdx: uniqueIndex("agent_module_assignments_site_idx")
      .on(table.moduleId, table.siteId)
      .where(sql`${table.siteId} is not null and ${table.deviceId} is null`),
    deviceIdx: uniqueIndex("agent_module_assignments_device_idx")
      .on(table.moduleId, table.deviceId)
      .where(sql`${table.deviceId} is not null`),
    organizationIdx: index("agent_module_assignments_organization_idx").on(
      table.organizationId
    ),
  })
)

export const agentServices = pgTable(
  "agent_services",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    target: text("target").notNull(),
    createdByUserId: text("created_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    organizationNameIdx: uniqueIndex("agent_services_organization_name_idx").on(
      table.organizationId,
      table.name
    ),
    organizationIdx: index("agent_services_organization_idx").on(
      table.organizationId
    ),
  })
)

export const agentServiceAssignments = pgTable(
  "agent_service_assignments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    serviceId: uuid("service_id")
      .notNull()
      .references(() => agentServices.id, { onDelete: "cascade" }),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    siteId: uuid("site_id").references(() => sites.id, { onDelete: "cascade" }),
    deviceId: uuid("device_id").references(() => devices.id, {
      onDelete: "cascade",
    }),
    createdByUserId: text("created_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    orgWideIdx: uniqueIndex("agent_service_assignments_org_idx")
      .on(table.serviceId)
      .where(sql`${table.siteId} is null and ${table.deviceId} is null`),
    siteIdx: uniqueIndex("agent_service_assignments_site_idx")
      .on(table.serviceId, table.siteId)
      .where(sql`${table.siteId} is not null and ${table.deviceId} is null`),
    deviceIdx: uniqueIndex("agent_service_assignments_device_idx")
      .on(table.serviceId, table.deviceId)
      .where(sql`${table.deviceId} is not null`),
    organizationIdx: index("agent_service_assignments_organization_idx").on(
      table.organizationId
    ),
  })
)

export const deviceModuleObservations = pgTable(
  "device_module_observations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    deviceId: uuid("device_id")
      .notNull()
      .references(() => devices.id, { onDelete: "cascade" }),
    moduleId: uuid("module_id")
      .notNull()
      .references(() => agentModules.id, { onDelete: "cascade" }),
    collectorId: text("collector_id").notNull(),
    collectorType: text("collector_type").notNull(),
    payload: jsonb("payload")
      .$type<AgentModuleObservation>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    uniqueIdx: uniqueIndex("device_module_observations_unique_idx").on(
      table.deviceId,
      table.moduleId,
      table.collectorId
    ),
    deviceIdx: index("device_module_observations_device_idx").on(
      table.deviceId
    ),
  })
)

export const organizationSsoSettings = pgTable(
  "organization_sso_settings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    enabled: boolean("enabled").notNull().default(false),
    required: boolean("required").notNull().default(false),
    protocol: text("protocol").$type<SsoProtocol>().notNull().default("oidc"),
    usePlatformIdp: boolean("use_platform_idp").notNull().default(true),
    allowedDomains: jsonb("allowed_domains")
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    trustIdpMfa: boolean("trust_idp_mfa").notNull().default(false),
    claimsMap: jsonb("claims_map")
      .$type<SsoClaimsMap>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    defaultOrganizationRole: organizationRoleEnum("default_organization_role")
      .notNull()
      .default("technician"),
    providerId: text("provider_id"),
    issuer: text("issuer"),
    discoveryUrl: text("discovery_url"),
    clientId: text("client_id"),
    clientSecret: jsonb("client_secret").$type<{
      ciphertext: string
      iv: string
      authTag: string
    } | null>(),
    samlEntryPoint: text("saml_entry_point"),
    samlCertificate: text("saml_certificate"),
    samlAudience: text("saml_audience"),
    samlMetadataXml: text("saml_metadata_xml"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    organizationIdx: uniqueIndex(
      "organization_sso_settings_organization_idx"
    ).on(table.organizationId),
    providerIdx: uniqueIndex("organization_sso_settings_provider_idx")
      .on(table.providerId)
      .where(sql`${table.providerId} is not null`),
  })
)

export const ssoProvider = pgTable(
  "sso_provider",
  {
    id: text("id").primaryKey(),
    issuer: text("issuer").notNull(),
    domain: text("domain").notNull(),
    oidcConfig: text("oidc_config"),
    samlConfig: text("saml_config"),
    userId: text("user_id").references(() => user.id, { onDelete: "set null" }),
    providerId: text("provider_id").notNull(),
    organizationId: text("organization_id"),
  },
  (table) => ({
    providerIdIdx: uniqueIndex("sso_provider_provider_id_idx").on(
      table.providerId
    ),
    organizationIdx: index("sso_provider_organization_idx").on(
      table.organizationId
    ),
  })
)

export type DeviceMetricsLatest = typeof deviceMetricsLatest.$inferSelect
export type DeviceMetricsSample = typeof deviceMetricsSamples.$inferSelect
export type DevicePackage = typeof devicePackages.$inferSelect
export type DeviceTitle = typeof deviceTitles.$inferSelect
export type AgentModule = typeof agentModules.$inferSelect
export type AgentModuleAssignment = typeof agentModuleAssignments.$inferSelect
export type DeviceModuleObservation =
  typeof deviceModuleObservations.$inferSelect
export type OrganizationSsoSettings =
  typeof organizationSsoSettings.$inferSelect
export type SsoProvider = typeof ssoProvider.$inferSelect
