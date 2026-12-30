import type { AccessSessionServiceType } from "./access-sessions"

/**
 * A session that a connected app asks for can wait until the person approves
 * it in the app or the Console. An unanswered request runs out by itself.
 */
export const SESSION_APPROVAL_TTL_MS = 5 * 60 * 1000

/** More than this waiting at once would teach people to tap without reading. */
export const SESSION_APPROVAL_MAX_PENDING = 3

/** An approved request with no outcome after this long was interrupted. */
export const SESSION_APPROVAL_STUCK_MS = 60 * 1000

/** A phone that hasn't connected for this long has to be added again. */
export const APPROVAL_LISTENER_IDLE_MS = 30 * 24 * 60 * 60 * 1000

export const sessionApprovalKinds = ["start", "extend"] as const
export type SessionApprovalKind = (typeof sessionApprovalKinds)[number]

export const sessionApprovalStatuses = [
  "pending",
  "approved",
  "done",
  "denied",
  "expired",
  "failed",
] as const
export type SessionApprovalStatus = (typeof sessionApprovalStatuses)[number]

export function effectiveSessionApprovalStatus(
  row: {
    status: SessionApprovalStatus
    expiresAt: Date
    decidedAt: Date | null
  },
  now: Date
): SessionApprovalStatus {
  if (row.status === "pending" && row.expiresAt.getTime() <= now.getTime()) {
    return "expired"
  }
  if (
    row.status === "approved" &&
    row.decidedAt &&
    now.getTime() - row.decidedAt.getTime() > SESSION_APPROVAL_STUCK_MS
  ) {
    return "failed"
  }
  return row.status
}

/** What a request asks for, to tell a repeat from a new one. */
export type SessionApprovalAsk = {
  kind: SessionApprovalKind
  serviceType: AccessSessionServiceType
  deviceIds: string[]
  adminProfileId: string
  minutes: number
  reason: string | null
  groupId: string | null
}

export function sameSessionApprovalAsk(
  a: SessionApprovalAsk,
  b: SessionApprovalAsk
) {
  const key = (ask: SessionApprovalAsk) =>
    JSON.stringify([
      ask.kind,
      ask.serviceType,
      [...ask.deviceIds].sort(),
      ask.adminProfileId,
      ask.minutes,
      ask.reason,
      ask.groupId,
    ])
  return key(a) === key(b)
}

/** One entry in the list of things waiting for a person's answer. */
export type WaitingRequest = {
  id: string
  /** `session` is the person's own, from an app. `site` is someone else's. */
  type: "session" | "site"
  kind: SessionApprovalKind
  serviceType: string | null
  deviceNames: string[]
  /** Null when the request doesn't set one. */
  minutes: number | null
  reason: string | null
  /** Who asks, or null for the person's own connected app. */
  requestedBy: string | null
  siteName: string | null
  createdAt: Date
  expiresAt: Date
  /** What is asked, in words, so every app and notification says the same. */
  title: string
  detail: string
}

const NAMES_SHOWN = 3

/** Names and reasons are typed by others; keep them from faking a layout. */
export function oneLine(text: string) {
  return text.replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim()
}

export function minutesInWords(minutes: number) {
  if (minutes === 1) return "1 minute"
  if (minutes < 60 || minutes % 60 !== 0) return `${minutes} minutes`
  return minutes === 60 ? "1 hour" : `${minutes / 60} hours`
}

export function describeWaitingRequest(
  request: Omit<WaitingRequest, "title" | "detail">
) {
  const names = request.deviceNames.map(oneLine)
  const more = names.length - NAMES_SHOWN
  const devices =
    more > 0
      ? `${names.length} devices: ${names.slice(0, NAMES_SHOWN).join(", ")} and ${more} more`
      : names.join(", ")
  const service = request.serviceType?.toUpperCase() ?? "a session"
  const who =
    request.type === "session"
      ? "Claude"
      : oneLine(request.requestedBy ?? "Someone")
  const time = request.minutes === null ? null : minutesInWords(request.minutes)
  if (request.kind === "extend") {
    return {
      title: `${who} wants more time for ${service} to ${devices}`,
      detail: `Keeps it open for ${time} from now.`,
    }
  }
  return {
    title: `${who} wants to open ${service} to ${devices}`,
    detail: [
      request.siteName ? `At ${oneLine(request.siteName)}.` : null,
      time ? `Stays open for ${time}.` : null,
    ]
      .filter(Boolean)
      .join(" "),
  }
}

/** Published with a person's id, or `*`, when a list like that changed. */
export const APPROVALS_CHANGED_CHANNEL = "lockhaven:approvals-changed"

/** Where the app hears about requests. */
export const APPROVAL_STREAM_PATH = "/api/app/requests"
