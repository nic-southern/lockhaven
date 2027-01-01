import { z } from "zod"

import type { AuditEventType } from "./domain"

/**
 * Severity attached to every audit event so the Activity log can be
 * filtered to "things that need a human" without knowing every event type.
 */
export const auditSeverities = [
  "info",
  "notice",
  "warning",
  "critical",
] as const

export type AuditSeverity = (typeof auditSeverities)[number]

export const auditSeveritySchema = z.enum(auditSeverities)

const severityByEventType: Partial<Record<AuditEventType, AuditSeverity>> = {
  admin_login_failed: "warning",
  field_session_issued: "notice",
  field_session_revoked: "notice",
  two_factor_reset: "notice",
  passkey_removed: "notice",
  password_changed: "notice",
  session_revoked: "notice",
  user_invited: "notice",
  user_role_changed: "notice",
  user_membership_changed: "notice",
  user_site_access_changed: "notice",
  user_suspended: "warning",
  user_password_reset_forced: "notice",
  credential_revealed: "notice",
  remote_session_terminated: "notice",
  access_session_started: "notice",
  access_session_extended: "notice",
  access_session_ended: "notice",
  ssh_certificate_issued: "notice",
  device_ssh_certificates_changed: "notice",
  device_ssh_certificates_reported: "notice",
  device_screen_tunnel_changed: "notice",
  device_screen_password_deleted: "notice",
  device_revoked: "warning",
  device_deleted: "warning",
  device_archived: "notice",
  device_unarchived: "notice",
  device_infrastructure_changed: "notice",
  infrastructure_access_requested: "notice",
  infrastructure_access_granted: "notice",
  infrastructure_access_expired: "notice",
  infrastructure_access_revoked: "notice",
  vpn_peer_down: "notice",
  vpn_endpoint_changed: "notice",
  firewall_sync_failed: "critical",
  device_enroll_failed: "warning",
  device_reenrolled: "notice",
  device_join_approved: "notice",
  device_join_declined: "notice",
  device_tunnel_reissued: "notice",
  device_agent_attached: "notice",
  device_agent_attach_failed: "warning",
  device_check_in_failed: "warning",
  device_check_in_secret_mismatch: "critical",
  device_check_in_hostname_mismatch: "warning",
  device_hostname_changed: "notice",
  device_hostname_change_allowed: "notice",
  enrollment_token_revoked: "notice",
  enrollment_token_secret_rotated: "notice",
  route_policy_deleted: "notice",
  route_policy_devices_reassigned: "notice",
  alert_raised: "warning",
  alert_escalated: "warning",
  alert_snoozed: "notice",
  alert_policy_updated: "notice",
  maintenance_window_created: "notice",
  maintenance_window_updated: "notice",
  maintenance_window_deleted: "notice",
  notification_channel_created: "notice",
  notification_channel_updated: "notice",
  notification_channel_deleted: "notice",
  log_export_created: "notice",
  log_export_updated: "notice",
  log_export_deleted: "warning",
  ticket_opened: "notice",
  ticket_created: "notice",
  ticket_updated: "notice",
  ticket_comment_added: "notice",
  api_key_created: "notice",
  api_key_revoked: "notice",
  access_request_created: "notice",
  access_request_approved: "notice",
  access_request_denied: "notice",
  sso_settings_updated: "notice",
  sso_login_failed: "warning",
  app_connected: "notice",
  app_disconnected: "notice",
  app_session_approval_changed: "warning",
  app_session_requested: "notice",
  app_session_approved: "notice",
  app_session_declined: "notice",
  approval_notifications_added: "notice",
  approval_notifications_removed: "notice",
  report_schedule_created: "notice",
  report_schedule_updated: "notice",
  report_schedule_deleted: "notice",
  report_schedule_sent: "info",
  agent_release_created: "notice",
  agent_release_updated: "notice",
  agent_release_deleted: "notice",
  agent_channel_updated: "notice",
  organization_updated: "notice",
  device_command_enqueued: "notice",
  playbook_created: "notice",
  playbook_updated: "notice",
  playbook_deleted: "notice",
  playbook_run_queued: "notice",
  playbook_run_approved: "notice",
  playbook_run_denied: "notice",
  after_hours_run_requested: "notice",
  after_hours_run_queued: "notice",
  after_hours_run_skipped: "info",
  after_hours_run_approved: "notice",
  after_hours_run_denied: "notice",
  after_hours_run_cancelled: "notice",
  asset_created: "notice",
  asset_updated: "info",
  asset_deleted: "notice",
  asset_linked: "notice",
  asset_unlinked: "notice",
  device_model_created: "notice",
  device_model_updated: "notice",
  device_model_deleted: "notice",
  risk_created: "notice",
  risk_updated: "notice",
  risk_deleted: "notice",
  custom_field_definition_created: "notice",
  custom_field_definition_updated: "notice",
  custom_field_definition_deleted: "notice",
  inventory_imported: "notice",
  agent_module_created: "notice",
  agent_module_updated: "notice",
  agent_module_deleted: "notice",
  agent_module_assigned: "notice",
  agent_module_unassigned: "notice",
  device_module_payload_rejected: "warning",
  agent_service_created: "notice",
  agent_service_updated: "notice",
  agent_service_deleted: "notice",
  agent_service_assigned: "notice",
  agent_service_unassigned: "notice",
  device_command_completed: "notice",
}

/** Default severity for an event type; explicit overrides win at write time. */
export function severityForEvent(eventType: AuditEventType): AuditSeverity {
  return severityByEventType[eventType] ?? "info"
}

export const alertKinds = [
  "new_endpoint",
  "peer_flapping",
  "device_offline",
  "firewall_sync_failed",
  "concentrator_probe",
  "check_in_secret_mismatch",
  "agent_outdated",
  "warranty_expiring",
  "archived_device_online",
  "disk_full",
  "agent_stale",
] as const

export type AlertKind = (typeof alertKinds)[number]

export const alertKindSchema = z.enum(alertKinds)

export const alertStatuses = [
  "open",
  "acknowledged",
  "suppressed",
  "resolved",
] as const

export type AlertStatus = (typeof alertStatuses)[number]

export const alertStatusSchema = z.enum(alertStatuses)

export const alertKindLabels: Record<AlertKind, string> = {
  new_endpoint: "New public endpoint",
  peer_flapping: "Tunnel flapping",
  device_offline: "Device offline",
  firewall_sync_failed: "Firewall sync failed",
  concentrator_probe: "Unexpected traffic to the hub",
  check_in_secret_mismatch: "Check-in secret rejected",
  agent_outdated: "Agent outdated",
  warranty_expiring: "Warranty expiring",
  archived_device_online: "Archived device came online",
  disk_full: "Disk full",
  agent_stale: "Agent not checking in",
}

export const alertKindDefaultSeverity: Record<AlertKind, AuditSeverity> = {
  new_endpoint: "notice",
  peer_flapping: "warning",
  device_offline: "warning",
  firewall_sync_failed: "critical",
  concentrator_probe: "warning",
  check_in_secret_mismatch: "critical",
  agent_outdated: "warning",
  warranty_expiring: "notice",
  archived_device_online: "warning",
  disk_full: "critical",
  agent_stale: "warning",
}

export const notificationChannelTypes = ["email", "webhook"] as const
export type NotificationChannelType = (typeof notificationChannelTypes)[number]
export const notificationChannelTypeSchema = z.enum(notificationChannelTypes)

export const notificationDeliveryEvents = [
  "alert.opened",
  "alert.resolved",
  "alert.escalated",
  "access.requested",
  "playbook.requested",
  "channel.test",
] as const
export type NotificationDeliveryEvent =
  (typeof notificationDeliveryEvents)[number]
export const notificationDeliveryEventSchema = z.enum(
  notificationDeliveryEvents
)

export const notificationDeliveryStatuses = [
  "pending",
  "sending",
  "sent",
  "failed",
] as const
export type NotificationDeliveryStatus =
  (typeof notificationDeliveryStatuses)[number]
export const notificationDeliveryStatusSchema = z.enum(
  notificationDeliveryStatuses
)

/**
 * What a log export connector can forward. `alerts`, `vpn` and `audit` are
 * slices of the audit log split by event type; `flows` is the per-connection
 * log from the concentrator firewall.
 */
export const logExportStreams = ["alerts", "vpn", "audit", "flows"] as const
export type LogExportStream = (typeof logExportStreams)[number]
export const logExportStreamSchema = z.enum(logExportStreams)

export const logExportStreamLabels: Record<LogExportStream, string> = {
  alerts: "Alerts",
  vpn: "VPN activity",
  audit: "Audit log",
  flows: "Connection flows",
}

export const logExportConnectorTypes = ["otlp"] as const
export type LogExportConnectorType = (typeof logExportConnectorTypes)[number]
export const logExportConnectorTypeSchema = z.enum(logExportConnectorTypes)

/** Audit event types forwarded under the `alerts` stream. */
export const logExportAlertEventTypes = [
  "alert_raised",
  "alert_acknowledged",
  "alert_resolved",
  "alert_snoozed",
  "alert_escalated",
] as const

/** Audit event types forwarded under the `vpn` stream. */
export const logExportVpnEventTypes = [
  "vpn_peer_up",
  "vpn_peer_down",
  "vpn_endpoint_changed",
  "firewall_synced",
  "firewall_sync_failed",
  "admin_vpn_created",
  "admin_vpn_reissued",
  "admin_vpn_revoked",
  "admin_vpn_updated",
  "admin_vpn_deleted",
  "admin_vpn_peer_added",
  "device_tunnel_reissued",
  "route_policy_created",
  "route_policy_updated",
  "route_policy_deleted",
  "route_policy_default_changed",
  "route_policy_devices_reassigned",
] as const

/** Which stream an audit event belongs to. */
export function logExportStreamForAuditEvent(
  eventType: string
): Exclude<LogExportStream, "flows"> {
  if ((logExportAlertEventTypes as readonly string[]).includes(eventType)) {
    return "alerts"
  }
  if ((logExportVpnEventTypes as readonly string[]).includes(eventType)) {
    return "vpn"
  }
  return "audit"
}

/** Hours a device must be silent before an offline alert opens. */
export const DEVICE_OFFLINE_ALERT_HOURS = 24

/** A disk at or above this used percentage counts as full. */
export const DISK_FULL_USED_PERCENT_DEFAULT = 95

/** A disk with less than this many bytes free counts as full (2 GiB). */
export const DISK_FULL_FREE_BYTES_DEFAULT = 2 * 1024 * 1024 * 1024

/**
 * The free-space floor only applies to volumes at least this large (16 GiB).
 * Smaller volumes can never hold the floor and are judged by percent only.
 */
export const DISK_FULL_FLOOR_MIN_TOTAL_BYTES_DEFAULT = 16 * 1024 * 1024 * 1024

/** Minutes without an agent check-in before the agent counts as stale. */
export const AGENT_STALE_MINUTES_DEFAULT = 15

/** Hours a concentrator-probe alert may stay quiet before it auto-resolves. */
export const CONCENTRATOR_PROBE_AUTO_RESOLVE_HOURS = 24

/** Up/down transitions within the window that count as flapping. */
export const PEER_FLAP_THRESHOLD = 4
export const PEER_FLAP_WINDOW_MS = 15 * 60 * 1000

/** Peer samples older than this are pruned by the worker. */
export const PEER_SAMPLE_RETENTION_DAYS = 90

/** Minimum spacing between routine (non-transition) peer samples. */
export const PEER_SAMPLE_INTERVAL_MS = 60 * 60 * 1000

/** Raw connection events are pruned after this many days by default. */
export const FLOW_RETENTION_DAYS_DEFAULT = 30

/** Daily connection rollups are pruned after this many days by default. */
export const FLOW_ROLLUP_RETENTION_DAYS_DEFAULT = 365

export const connectionVerdicts = ["accept", "drop"] as const
export type ConnectionVerdict = (typeof connectionVerdicts)[number]

/**
 * Where a logged connection was headed: `hub` for traffic addressed to the
 * concentrator itself, `forward` for traffic routed on to another peer or
 * allowed network.
 */
export const connectionDirections = ["hub", "forward"] as const
export type ConnectionDirection = (typeof connectionDirections)[number]

export const connectionProtocols = ["tcp", "udp", "icmp", "other"] as const
export type ConnectionProtocol = (typeof connectionProtocols)[number]
