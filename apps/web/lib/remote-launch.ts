import {
  BROWSER_CONNECTION_METHOD,
  type RemoteConnectionMethod,
} from "@nms/shared"

export type RemoteLaunchResult = {
  url: string | null
  nativeUrl: string | null
  /** One-time ticket that can be exchanged for the session secret. */
  launchTicket?: string | null
  mode: RemoteConnectionMethod | "pending_approval"
  request?: {
    id: string
    status: string
    expiresAt: Date | string
    reason: string | null
  } | null
} | null

export type RemoteLaunchOpenResult = {
  mode: RemoteConnectionMethod | "pending_approval"
  copiedSecret: boolean
}

export type RemoteLaunchOptions = {
  /**
   * Exchanges a one-time launch ticket for the secret to place on the
   * clipboard. Resolves to `null` when the ticket is invalid or expired.
   */
  redeemTicket?: (ticket: string) => Promise<string | null>
}

function followLink(url: string) {
  const link = document.createElement("a")
  link.href = url
  link.rel = "noopener"
  document.body.appendChild(link)
  link.click()
  link.remove()
}

export async function openRemoteLaunchResult(
  result: RemoteLaunchResult,
  options: RemoteLaunchOptions = {}
): Promise<RemoteLaunchOpenResult | null> {
  if (!result) {
    return null
  }

  if (result.mode === "pending_approval") {
    return { mode: "pending_approval", copiedSecret: false }
  }

  if (result.mode === "native" && result.nativeUrl) {
    let copiedSecret = false
    if (result.launchTicket && options.redeemTicket) {
      try {
        const secret = await options.redeemTicket(result.launchTicket)
        if (secret) {
          await navigator.clipboard.writeText(secret)
          copiedSecret = true
        }
      } catch {
        copiedSecret = false
      }
    }

    followLink(result.nativeUrl)
    return { mode: "native", copiedSecret }
  }

  if (result.url) {
    window.open(result.url, "_blank", "noopener,noreferrer")
    return { mode: BROWSER_CONNECTION_METHOD, copiedSecret: false }
  }

  return null
}

/** The Lockhaven app starts its own session, so the Hub never sees this one. */
export const LOCKHAVEN_APP_METHOD = "lockhaven_app"

export type ConnectChoice = RemoteConnectionMethod | typeof LOCKHAVEN_APP_METHOD

/** Only names the device. The app asks the person before it connects. */
export function lockhavenAppUrl(args: {
  hub: string
  deviceId: string
  serviceType: "vnc" | "ssh"
}) {
  const query = new URLSearchParams({
    hub: args.hub,
    device: args.deviceId,
    service: args.serviceType,
  })
  return `lockhaven://connect?${query.toString()}`
}

/**
 * Opens the app. A page can't ask whether an app is installed, but the browser
 * loses focus when it hands a link over, so `onNothing` runs when that doesn't
 * happen.
 */
export function openLockhavenApp(
  args: Parameters<typeof lockhavenAppUrl>[0],
  onNothing: () => void
) {
  let left = false
  const leave = () => {
    left = true
  }
  window.addEventListener("blur", leave, { once: true })
  window.setTimeout(() => {
    window.removeEventListener("blur", leave)
    if (!left) onNothing()
  }, 2_000)
  followLink(lockhavenAppUrl(args))
}

const CHOICE_KEY = "lockhaven.connect-choice"

/** What this browser last chose for a kind of connection. */
export function readConnectChoice(serviceType: string): ConnectChoice | null {
  try {
    const value = window.localStorage.getItem(`${CHOICE_KEY}.${serviceType}`)
    return value === LOCKHAVEN_APP_METHOD ||
      value === "native" ||
      value === BROWSER_CONNECTION_METHOD
      ? value
      : null
  } catch {
    return null
  }
}

export function saveConnectChoice(serviceType: string, choice: ConnectChoice) {
  try {
    window.localStorage.setItem(`${CHOICE_KEY}.${serviceType}`, choice)
  } catch {
    // Private windows can refuse storage; the choice lasts for this page.
  }
}

/** The saved choice, unless it can't work right now. */
export function resolveConnectChoice(args: {
  chosen: ConnectChoice | null
  vpnConnected: boolean
  serviceType: string
}): ConnectChoice {
  if (args.chosen && (args.chosen !== "native" || args.vpnConnected)) {
    return args.chosen
  }
  return preferredConnectionMethod(args)
}

export function preferredConnectionMethod(args: {
  vpnConnected: boolean
  serviceType: "vnc" | "rdp" | "ssh" | "winrm_https" | string
}): RemoteConnectionMethod {
  if (!args.vpnConnected) {
    return BROWSER_CONNECTION_METHOD
  }

  if (args.serviceType === "vnc" || args.serviceType === "ssh") {
    return "native"
  }

  return BROWSER_CONNECTION_METHOD
}
