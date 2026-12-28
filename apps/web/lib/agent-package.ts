/** Written by apps/lockhaven-agent/cmd/package-deb. Keep both in step. */
export const HUB_URL_SLOT = `@LOCKHAVEN_HUB_URL@${"#".repeat(181)}`

const packageFile = /^lockhaven-agent_(amd64|arm64)\.deb(\.sha256)?$/

export function parseAgentPackageName(file: string) {
  const match = packageFile.exec(file)
  if (!match) return null
  return {
    template: `lockhaven-agent-${match[1]}.deb.in`,
    checksum: Boolean(match[2]),
  }
}

/** The address agents report to: HTTPS, except on a development machine. */
export function agentHubUrl(value: string | undefined, production: boolean) {
  if (!value || !URL.canParse(value)) return null
  const url = new URL(value)
  if (url.protocol !== "https:" && (production || url.protocol !== "http:")) {
    return null
  }
  // Goes into a root shell script, so only what a host and port can hold.
  return /^https?:\/\/[A-Za-z0-9.-]+(:\d+)?$/.test(url.origin)
    ? url.origin
    : null
}

/** This Hub's own address, or null when it isn't set to one agents can use. */
export function configuredHubUrl() {
  return agentHubUrl(
    process.env.APP_BASE_URL ?? process.env.BETTER_AUTH_URL,
    process.env.NODE_ENV === "production"
  )
}

/** The command that installs the agent from a terminal. */
export function agentInstallCommand(hubUrl: string) {
  return `curl -fsSL ${hubUrl}/install/agent | sudo sh`
}

/**
 * Fills in this Hub's address. The package reserves a fixed-width slot, so
 * nothing else in the archive moves.
 */
export function fillAgentPackage(template: Buffer, hubUrl: string) {
  const slot = Buffer.from(HUB_URL_SLOT, "latin1")
  const start = template.indexOf(slot)
  if (
    start < 0 ||
    template.indexOf(slot, start + 1) >= 0 ||
    hubUrl.length > slot.length
  ) {
    return null
  }
  const filled = Buffer.from(template)
  filled.write(hubUrl.padEnd(slot.length, " "), start, "latin1")
  return filled
}
