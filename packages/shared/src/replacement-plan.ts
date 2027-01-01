import {
  centsToMoney,
  findPartsCoveredByFolder,
  moneyToCents,
  resolveAssetValue,
} from "./asset-risk"
import { parseIsoDate, resolveAssetLifecycle, type AssetStatus } from "./assets"
import { utcDayStart } from "./reporting"

export type ReplacementPlanRow = {
  id: string
  /** The folder this asset is in, such as a cabinet. */
  parentAssetId: string | null
  tag: string
  status: AssetStatus
  siteName: string | null
  deviceModelName: string | null
  purchaseDate: string | null
  retireAfterMonths: number | null
  retireOn: string | null
  modelDefaultPurchaseDate: string | null
  modelRetireAfterMonths: number | null
  modelEndOfSupportOn: string | null
  modelReplacementCost: string | null
  modelPurchaseCost: string | null
  assetPurchaseCost: string | null
  /** Support, licences and similar, per year. The asset overrides its model. */
  modelAnnualCost: string | null
  assetAnnualCost: string | null
}

export type ReplacementReason = "retirement" | "end_of_support"

export type ReplacementPlanLine = {
  assetId: string
  tag: string
  siteName: string | null
  deviceModelName: string | null
  replaceBy: string | null
  reason: ReplacementReason | null
  overdue: boolean
  cost: string | null
  /** Tag of the folder whose price covers this part, so `cost` is null. */
  coveredByTag: string | null
  annualCost: string | null
}

export type ReplacementPlanPeriod = {
  /** "overdue", a calendar year, or "none" when there is no date. */
  period: string
  assetCount: number
  noCostCount: number
  cost: string
}

export type ReplacementPlan = {
  assetCount: number
  noDateCount: number
  noCostCount: number
  annualCost: string
  /** Assets with no yearly cost recorded, left out of `annualCost`. */
  noAnnualCostCount: number
  periods: ReplacementPlanPeriod[]
  lines: ReplacementPlanLine[]
}

/** The earlier of an asset's retirement date and its model's end of support. */
export function resolveReplaceBy(
  row: ReplacementPlanRow,
  now: Date
): { date: string; reason: ReplacementReason } | null {
  const { retireOn } = resolveAssetLifecycle(row, now)
  const support = row.modelEndOfSupportOn
  if (support && (!retireOn || support < retireOn)) {
    return { date: support, reason: "end_of_support" }
  }
  return retireOn ? { date: retireOn, reason: "retirement" } : null
}

function planPeriod(row: ReplacementPlanRow, now: Date) {
  const replace = resolveReplaceBy(row, now)
  const due = parseIsoDate(replace?.date)
  const overdue = due !== null && due.getTime() <= utcDayStart(now).getTime()
  const key = !due ? "none" : overdue ? "overdue" : String(due.getUTCFullYear())
  return { replace, due, overdue, key }
}

// Overdue first, then by year, with undated assets last.
function periodRank(key: string) {
  return key === "overdue" ? 0 : key === "none" ? Infinity : Number(key)
}

/**
 * Yearly replacement budget for assets in service or in maintenance. A part
 * inside a priced folder is replaced with the folder, so it adds no cost of its
 * own unless it falls due in an earlier period and has to be bought separately.
 */
export function planReplacements(
  rows: readonly ReplacementPlanRow[],
  now: Date
): ReplacementPlan {
  const planned = rows.filter(
    (row) => row.status === "in_service" || row.status === "maintenance"
  )
  const folders = findPartsCoveredByFolder(planned)
  const periods = new Map<
    string,
    { assetCount: number; noCostCount: number; cents: number }
  >()
  const lines: ReplacementPlanLine[] = []
  let annualCents = 0
  let noAnnualCostCount = 0
  let noCostCount = 0
  let noDateCount = 0

  for (const row of planned) {
    const { replace, due, overdue, key } = planPeriod(row, now)
    const folder = folders.get(row.id)
    const coveredByTag =
      folder && periodRank(planPeriod(folder, now).key) <= periodRank(key)
        ? folder.tag
        : null
    const cents = coveredByTag
      ? null
      : moneyToCents(resolveAssetValue(row)?.amount)
    const annual = moneyToCents(row.assetAnnualCost ?? row.modelAnnualCost)

    const period = periods.get(key) ?? {
      assetCount: 0,
      noCostCount: 0,
      cents: 0,
    }
    period.assetCount += 1
    if (cents !== null) period.cents += cents
    else if (!coveredByTag) {
      period.noCostCount += 1
      noCostCount += 1
    }
    periods.set(key, period)

    if (!due) noDateCount += 1
    if (annual === null) noAnnualCostCount += 1
    else annualCents += annual

    lines.push({
      assetId: row.id,
      tag: row.tag,
      siteName: row.siteName,
      deviceModelName: row.deviceModelName,
      replaceBy: replace?.date ?? null,
      reason: replace?.reason ?? null,
      overdue,
      cost: cents === null ? null : centsToMoney(cents),
      coveredByTag,
      annualCost: annual === null ? null : centsToMoney(annual),
    })
  }

  lines.sort(
    (left, right) =>
      (left.replaceBy ?? "9999").localeCompare(right.replaceBy ?? "9999") ||
      left.tag.localeCompare(right.tag)
  )

  return {
    assetCount: lines.length,
    noDateCount,
    noCostCount,
    annualCost: centsToMoney(annualCents),
    noAnnualCostCount,
    periods: [...periods.entries()]
      .sort(([left], [right]) => periodRank(left) - periodRank(right))
      .map(([period, entry]) => ({
        period,
        assetCount: entry.assetCount,
        noCostCount: entry.noCostCount,
        cost: centsToMoney(entry.cents),
      })),
    lines,
  }
}
