import { parseMoney } from "./assets"

export type AssetValueSource =
  | "model_replacement"
  | "model_purchase"
  | "asset_purchase"
  | null

export type AssetRiskCostInput = {
  modelReplacementCost?: string | null
  modelPurchaseCost?: string | null
  /** Used only when the catalog model has no cost set. */
  assetPurchaseCost?: string | null
}

/**
 * Asset value for expected-loss and installed-value math. Replacement cost on
 * the device model is preferred; model purchase is next; asset purchase is a
 * last-resort fallback when the catalog has no cost. Model costs remain the
 * source of truth.
 */
export function resolveAssetValue(
  input: AssetRiskCostInput
): { amount: string; source: Exclude<AssetValueSource, null> } | null {
  const replacement = parseMoney(input.modelReplacementCost)
  if (replacement !== null) {
    return { amount: replacement, source: "model_replacement" }
  }
  const modelPurchase = parseMoney(input.modelPurchaseCost)
  if (modelPurchase !== null) {
    return { amount: modelPurchase, source: "model_purchase" }
  }
  const assetPurchase = parseMoney(input.assetPurchaseCost)
  if (assetPurchase !== null) {
    return { amount: assetPurchase, source: "asset_purchase" }
  }
  return null
}

export type PurchaseValueSource = "model_purchase" | "asset_purchase"

/**
 * Purchase-only value (ignores replacement). Model purchase first, then asset
 * purchase. Used for the optional purchase rollup beside installed value.
 */
export function resolvePurchaseValue(
  input: AssetRiskCostInput
): { amount: string; source: PurchaseValueSource } | null {
  const modelPurchase = parseMoney(input.modelPurchaseCost)
  if (modelPurchase !== null) {
    return { amount: modelPurchase, source: "model_purchase" }
  }
  const assetPurchase = parseMoney(input.assetPurchaseCost)
  if (assetPurchase !== null) {
    return { amount: assetPurchase, source: "asset_purchase" }
  }
  return null
}

export function moneyToCents(value: string | null | undefined): number | null {
  const parsed = parseMoney(value)
  if (parsed === null) return null
  return Math.round(Number(parsed) * 100)
}

export function centsToMoney(cents: number): string {
  return (cents / 100).toFixed(2)
}

/**
 * Parts whose folder is in `rows` and has its own price, keyed by part id with
 * the folder as the value. The folder's price covers what is inside it, so
 * adding the part as well would count it twice. A folder with no price, such
 * as a rack, covers nothing. Pass only the rows being added up: a part still
 * counts when its folder is out of scope.
 */
export function findPartsCoveredByFolder<
  T extends AssetRiskCostInput & { id: string; parentAssetId: string | null },
>(rows: readonly T[]): Map<string, T> {
  const priced = new Map<string, T>()
  for (const row of rows) {
    if ((moneyToCents(resolveAssetValue(row)?.amount) ?? 0) > 0) {
      priced.set(row.id, row)
    }
  }
  const covered = new Map<string, T>()
  for (const row of rows) {
    const folder = row.parentAssetId ? priced.get(row.parentAssetId) : undefined
    if (folder) covered.set(row.id, folder)
  }
  return covered
}

export type AssetRiskRowInput = {
  id: string
  /** The folder this asset is in, such as a cabinet. */
  parentAssetId: string | null
  tag: string
  status: string
  linked: boolean
  siteId: string | null
  siteName: string | null
  organizationId: string
  organizationName: string | null
  deviceModelName: string | null
  modelReplacementCost: string | null
  modelPurchaseCost: string | null
  assetPurchaseCost: string | null
}

export type InstalledValueLine = {
  assetId: string
  tag: string
  siteId: string | null
  siteName: string | null
  organizationId: string
  organizationName: string | null
  deviceModelName: string | null
  installedValue: string
  installedValueSource: Exclude<AssetValueSource, null>
  purchaseValue: string | null
  purchaseValueSource: PurchaseValueSource | null
}

export type InstalledValueSiteRollup = {
  siteId: string | null
  siteName: string | null
  inServiceCount: number
  withCostCount: number
  noCostCount: number
  totalInstalledValue: string
  totalPurchaseValue: string
}

export type InstalledValueSummary = {
  inServiceCount: number
  withCostCount: number
  noCostCount: number
  /** Parts left out because the price of their folder covers them. */
  coveredCount: number
  /** Sum of resolveAssetValue (replacement preferred). */
  totalInstalledValue: string
  /** Sum of purchase-only costs; assets with only replacement cost contribute 0. */
  totalPurchaseValue: string
  sites: InstalledValueSiteRollup[]
  lines: InstalledValueLine[]
}

export type SummarizeInstalledValueOptions = {
  /** When set, only assets at this site are included. */
  siteId?: string | null
}

type SiteAccumulator = {
  siteId: string | null
  siteName: string | null
  inServiceCount: number
  withCostCount: number
  noCostCount: number
  installedCents: number
  purchaseCents: number
}

/**
 * Site / org installed-value rollup for in-service assets assigned to a site
 * (device link not required). Uses the same cost resolution as expected loss.
 * Missing cost is fail-closed — excluded from dollar totals and counted as
 * “no cost set.” Parts inside a priced folder are left out too, and counted in
 * `coveredCount`.
 */
export function summarizeInstalledValue(
  rows: AssetRiskRowInput[],
  options?: SummarizeInstalledValueOptions
): InstalledValueSummary {
  const siteFilter = options?.siteId
  const eligible = rows.filter((row) => {
    if (row.status !== "in_service") return false
    if (siteFilter) return row.siteId === siteFilter
    return true
  })

  const lines: InstalledValueLine[] = []
  let totalInstalledCents = 0
  let totalPurchaseCents = 0
  let noCostCount = 0
  const covered = findPartsCoveredByFolder(eligible)
  const bySite = new Map<string, SiteAccumulator>()

  function siteKey(siteId: string | null) {
    return siteId ?? ""
  }

  function ensureSite(row: AssetRiskRowInput): SiteAccumulator {
    const key = siteKey(row.siteId)
    const existing = bySite.get(key)
    if (existing) return existing
    const created: SiteAccumulator = {
      siteId: row.siteId,
      siteName: row.siteName,
      inServiceCount: 0,
      withCostCount: 0,
      noCostCount: 0,
      installedCents: 0,
      purchaseCents: 0,
    }
    bySite.set(key, created)
    return created
  }

  for (const row of eligible) {
    const site = ensureSite(row)
    site.inServiceCount += 1
    if (covered.has(row.id)) continue

    const resolved = resolveAssetValue({
      modelReplacementCost: row.modelReplacementCost,
      modelPurchaseCost: row.modelPurchaseCost,
      assetPurchaseCost: row.assetPurchaseCost,
    })
    if (!resolved) {
      noCostCount += 1
      site.noCostCount += 1
      continue
    }
    const valueCents = moneyToCents(resolved.amount)
    if (valueCents === null) {
      noCostCount += 1
      site.noCostCount += 1
      continue
    }

    const purchase = resolvePurchaseValue({
      modelPurchaseCost: row.modelPurchaseCost,
      assetPurchaseCost: row.assetPurchaseCost,
    })
    const purchaseCents = purchase ? moneyToCents(purchase.amount) : null

    totalInstalledCents += valueCents
    site.installedCents += valueCents
    site.withCostCount += 1
    if (purchaseCents !== null) {
      totalPurchaseCents += purchaseCents
      site.purchaseCents += purchaseCents
    }

    lines.push({
      assetId: row.id,
      tag: row.tag,
      siteId: row.siteId,
      siteName: row.siteName,
      organizationId: row.organizationId,
      organizationName: row.organizationName,
      deviceModelName: row.deviceModelName,
      installedValue: centsToMoney(valueCents),
      installedValueSource: resolved.source,
      purchaseValue:
        purchaseCents !== null ? centsToMoney(purchaseCents) : null,
      purchaseValueSource: purchase?.source ?? null,
    })
  }

  lines.sort((left, right) => {
    const bySiteName = (left.siteName ?? "").localeCompare(right.siteName ?? "")
    if (bySiteName !== 0) return bySiteName
    return left.tag.localeCompare(right.tag)
  })

  const sites = [...bySite.values()]
    .map((entry) => ({
      siteId: entry.siteId,
      siteName: entry.siteName,
      inServiceCount: entry.inServiceCount,
      withCostCount: entry.withCostCount,
      noCostCount: entry.noCostCount,
      totalInstalledValue: centsToMoney(entry.installedCents),
      totalPurchaseValue: centsToMoney(entry.purchaseCents),
    }))
    .sort((left, right) =>
      (left.siteName ?? "").localeCompare(right.siteName ?? "")
    )

  return {
    inServiceCount: eligible.length,
    withCostCount: lines.length,
    noCostCount,
    coveredCount: covered.size,
    totalInstalledValue: centsToMoney(totalInstalledCents),
    totalPurchaseValue: centsToMoney(totalPurchaseCents),
    sites,
    lines,
  }
}
