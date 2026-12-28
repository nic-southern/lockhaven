const DAY_MS = 24 * 60 * 60 * 1000

/** Longest an imaging token lasts. Shared ones get written into images. */
export const IMAGING_TOKEN_DAYS = 7
export const SHARED_IMAGING_TOKEN_DAYS = 90

/**
 * End date for a token without a site. A requested date is kept up to the
 * limit, and no date means the limit. Saving other changes to an existing
 * imaging token leaves its end date alone, including older tokens that have
 * none, so editing one never cuts off installers already in use.
 */
export function imagingTokenExpiry(args: {
  siteWide: boolean
  requested?: Date | null
  existing?: {
    siteId: string | null
    siteWide: boolean
    expiresAt: Date | null
  }
  now?: Date
}): Date | null {
  const now = args.now ?? new Date()
  const days = args.siteWide ? SHARED_IMAGING_TOKEN_DAYS : IMAGING_TOKEN_DAYS
  const limit = new Date(now.getTime() + days * DAY_MS)

  if (args.requested) return args.requested < limit ? args.requested : limit
  if (
    args.existing &&
    !args.existing.siteId &&
    args.existing.siteWide === args.siteWide
  ) {
    return args.existing.expiresAt
  }
  return limit
}
