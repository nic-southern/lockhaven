import { z } from "zod"

import {
  centsToMoney,
  findPartsCoveredByFolder,
  moneyToCents,
  resolveAssetValue,
  type AssetRiskRowInput,
} from "./asset-risk"
import { csvCell } from "./reporting"

/** NIST Cybersecurity Framework 2.0 categories. */
export const csfCategories = [
  { id: "GV.OC", label: "Organizational Context" },
  { id: "GV.RM", label: "Risk Management Strategy" },
  { id: "GV.RR", label: "Roles, Responsibilities, and Authorities" },
  { id: "GV.PO", label: "Policy" },
  { id: "GV.OV", label: "Oversight" },
  { id: "GV.SC", label: "Cybersecurity Supply Chain Risk Management" },
  { id: "ID.AM", label: "Asset Management" },
  { id: "ID.RA", label: "Risk Assessment" },
  { id: "ID.IM", label: "Improvement" },
  {
    id: "PR.AA",
    label: "Identity Management, Authentication, and Access Control",
  },
  { id: "PR.AT", label: "Awareness and Training" },
  { id: "PR.DS", label: "Data Security" },
  { id: "PR.PS", label: "Platform Security" },
  { id: "PR.IR", label: "Technology Infrastructure Resilience" },
  { id: "DE.CM", label: "Continuous Monitoring" },
  { id: "DE.AE", label: "Adverse Event Analysis" },
  { id: "RS.MA", label: "Incident Management" },
  { id: "RS.AN", label: "Incident Analysis" },
  { id: "RS.CO", label: "Incident Response Reporting and Communication" },
  { id: "RS.MI", label: "Incident Mitigation" },
  { id: "RC.RP", label: "Incident Recovery Plan Execution" },
  { id: "RC.CO", label: "Incident Recovery Communication" },
] as const

export type CsfCategoryId = (typeof csfCategories)[number]["id"]

const csfCategoryIds = csfCategories.map((entry) => entry.id) as [
  CsfCategoryId,
  ...CsfCategoryId[],
]

export const riskStatuses = ["open", "treating", "accepted", "closed"] as const
export type RiskStatus = (typeof riskStatuses)[number]
export const riskStatusLabels: Record<RiskStatus, string> = {
  open: "Open",
  treating: "Being treated",
  accepted: "Accepted",
  closed: "Closed",
}

export const riskResponses = [
  "mitigate",
  "transfer",
  "avoid",
  "accept",
] as const
export type RiskResponse = (typeof riskResponses)[number]
export const riskResponseLabels: Record<RiskResponse, string> = {
  mitigate: "Mitigate",
  transfer: "Transfer",
  avoid: "Avoid",
  accept: "Accept",
}

/** Where the asset value (AV) comes from. */
export const riskValueBases = ["assets", "manual"] as const
export type RiskValueBasis = (typeof riskValueBases)[number]

/** What a single event hits, when the value comes from assets. */
export const riskLossUnits = ["one_asset", "all_assets"] as const
export type RiskLossUnit = (typeof riskLossUnits)[number]
export const riskLossUnitLabels: Record<RiskLossUnit, string> = {
  one_asset: "One asset at a time",
  all_assets: "Every asset in scope at once",
}

/** Where an estimate came from. Every stored estimate must name one. */
export const estimateSources = [
  "history",
  "vendor",
  "published",
  "judgement",
] as const
export type EstimateSource = (typeof estimateSources)[number]
export const estimateSourceLabels: Record<EstimateSource, string> = {
  history: "Our own records",
  vendor: "Vendor figure",
  published: "Published study",
  judgement: "Judgement",
}

const noteSchema = z.string().trim().max(1000).nullable().default(null)
const costSchema = z
  .string()
  .trim()
  .regex(/^\d{1,10}(\.\d{1,2})?$/, "Cost must be a number.")
  .nullable()
  .default(null)
const percentSchema = z.number().min(0).max(100).nullable().default(null)
const eventsSchema = z.number().min(0).max(100_000).nullable().default(null)
const yearsSchema = z.number().min(0.01).max(1000).nullable().default(null)
const dateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use a calendar date.")
  .nullable()
  .default(null)

const riskFields = z.object({
  title: z.string().trim().min(1).max(160),
  description: z.string().trim().max(4000).nullable().default(null),
  csfCategory: z.enum(csfCategoryIds).nullable().default(null),
  status: z.enum(riskStatuses).default("open"),
  owner: z.string().trim().max(120).nullable().default(null),
  reviewOn: dateSchema,

  valueBasis: z.enum(riskValueBases).default("assets"),
  siteId: z.string().uuid().nullable().default(null),
  deviceModelId: z.string().uuid().nullable().default(null),
  lossUnit: z.enum(riskLossUnits).default("one_asset"),
  manualValue: costSchema,
  manualValueNote: noteSchema,

  exposureFactorPercent: percentSchema,
  exposureFactorSource: z.enum(estimateSources).nullable().default(null),
  exposureFactorNote: noteSchema,

  /** Rate of occurrence, entered as "this many events in this many years". */
  eventCount: eventsSchema,
  eventYears: yearsSchema,
  eventSource: z.enum(estimateSources).nullable().default(null),
  eventNote: noteSchema,

  response: z.enum(riskResponses).nullable().default(null),
  treatmentPlan: z.string().trim().max(4000).nullable().default(null),
  treatmentAnnualCost: costSchema,
  treatedExposureFactorPercent: percentSchema,
  treatedEventCount: eventsSchema,
  treatedEventYears: yearsSchema,
  treatedNote: noteSchema,
})

type RiskFields = z.infer<typeof riskFields>

function checkRisk(value: RiskFields, ctx: z.RefinementCtx) {
  const need = (path: keyof RiskFields, message: string) =>
    ctx.addIssue({ code: "custom", path: [path], message })

  if (value.valueBasis === "manual" && value.manualValue !== null) {
    if (!value.manualValueNote) {
      need("manualValueNote", "Say where the asset value came from.")
    }
  }
  if (value.exposureFactorPercent !== null && !value.exposureFactorSource) {
    need("exposureFactorSource", "Say where the exposure factor came from.")
  }
  if ((value.eventCount === null) !== (value.eventYears === null)) {
    need("eventYears", "Enter both the number of events and the years.")
  }
  if (value.eventCount !== null && !value.eventSource) {
    need("eventSource", "Say where the event rate came from.")
  }
  if (
    (value.treatedEventCount === null) !==
    (value.treatedEventYears === null)
  ) {
    need("treatedEventYears", "Enter both the number of events and the years.")
  }
  if (
    (value.treatedEventCount !== null ||
      value.treatedExposureFactorPercent !== null) &&
    !value.treatedNote
  ) {
    need("treatedNote", "Say why you expect these figures after treatment.")
  }
}

export const riskCreateSchema = riskFields
  .extend({ organizationId: z.string().uuid() })
  .superRefine(checkRisk)
/** An update sends the whole record, so a stale field cannot linger. */
export const riskUpdateSchema = riskFields
  .extend({ id: z.string().uuid() })
  .superRefine(checkRisk)

type RiskEstimate = {
  values: (keyof RiskFields)[]
  source: keyof RiskFields | null
  note: keyof RiskFields
  label: string
}
const riskEstimates: RiskEstimate[] = [
  {
    values: ["manualValue"],
    source: null,
    note: "manualValueNote",
    label: "asset value",
  },
  {
    values: ["exposureFactorPercent"],
    source: "exposureFactorSource",
    note: "exposureFactorNote",
    label: "exposure factor",
  },
  {
    values: ["eventCount", "eventYears"],
    source: "eventSource",
    note: "eventNote",
    label: "event rate",
  },
  {
    values: [
      "treatedExposureFactorPercent",
      "treatedEventCount",
      "treatedEventYears",
    ],
    source: null,
    note: "treatedNote",
    label: "figures after treatment",
  },
]

export type RiskChanges = Partial<Record<keyof RiskFields, unknown>>

/** Names of fields a risk doesn't have, so a typo isn't silently ignored. */
export function unknownRiskFields(changes: Record<string, unknown>) {
  return Object.keys(changes).filter((key) => !(key in riskFields.shape))
}

/**
 * Lays a few changed fields over a stored risk. A changed estimate has to come
 * with its own source: the old one explained the old figure.
 */
export function mergeRiskChanges(
  current: RiskFields,
  changes: RiskChanges
): { ok: true; fields: RiskChanges } | { ok: false; message: string } {
  const fields: RiskChanges = {}
  for (const key of Object.keys(riskFields.shape) as (keyof RiskFields)[]) {
    fields[key] = changes[key] === undefined ? current[key] : changes[key]
  }
  const same = (key: keyof RiskFields) => {
    const before = current[key]
    const after = fields[key]
    if (before === null || after === null) return before === after
    return Number(before) === Number(after)
  }
  for (const { values, source, note, label } of riskEstimates) {
    if (values.every(same)) continue
    const cleared = values.every((key) => fields[key] === null)
    const basis = source ?? note
    if (!cleared && changes[basis] === undefined) {
      return {
        ok: false,
        message: `Say where the new ${label} came from (${basis}).`,
      }
    }
    if (source && changes[source] === undefined) fields[source] = null
    if (changes[note] === undefined) fields[note] = null
  }
  return { ok: true, fields }
}

export type RiskCalculationInput = Pick<
  RiskFields,
  | "valueBasis"
  | "lossUnit"
  | "manualValue"
  | "exposureFactorPercent"
  | "eventCount"
  | "eventYears"
  | "treatmentAnnualCost"
  | "treatedExposureFactorPercent"
  | "treatedEventCount"
  | "treatedEventYears"
> & {
  /** The site or model this risk was limited to has since been removed. */
  scopeMissing: boolean
}

export const riskGaps = [
  "scope",
  "asset_value",
  "exposure_factor",
  "event_rate",
] as const
export type RiskGap = (typeof riskGaps)[number]
export const riskGapLabels: Record<RiskGap, string> = {
  scope: "the site or model in scope (it was removed)",
  asset_value: "an asset value",
  exposure_factor: "an exposure factor",
  event_rate: "an event rate",
}

export type RiskFigures = {
  /** AV: what one event puts at stake. */
  assetValue: string | null
  assetCount: number
  /** In-scope assets with no cost on record, left out of the asset value. */
  assetsWithoutCost: number
  /** SLE = AV x EF. */
  singleLossExpectancy: string | null
  /** ARO = events / years. */
  annualRateOfOccurrence: number | null
  /** ALE = SLE x ARO. */
  annualLossExpectancy: string | null
  treatedAnnualLossExpectancy: string | null
  /** ALE before treatment - ALE after - yearly cost of the treatment. */
  treatmentNetBenefit: string | null
  /** Inputs still needed before ALE can be worked out. */
  missing: RiskGap[]
}

export function annualRate(
  events: number | null,
  years: number | null
): number | null {
  if (events === null || years === null || !(years > 0)) return null
  return events / years
}

/** In-service assets a risk covers. */
export function assetsInRiskScope<
  T extends {
    status: string
    organizationId: string
    siteId: string | null
    deviceModelId: string | null
  },
>(
  rows: readonly T[],
  scope: {
    organizationId: string
    siteId: string | null
    deviceModelId: string | null
  }
): T[] {
  return rows.filter(
    (row) =>
      row.status === "in_service" &&
      row.organizationId === scope.organizationId &&
      (!scope.siteId || row.siteId === scope.siteId) &&
      (!scope.deviceModelId || row.deviceModelId === scope.deviceModelId)
  )
}

type AssetCosts = Pick<
  AssetRiskRowInput,
  | "id"
  | "parentAssetId"
  | "modelReplacementCost"
  | "modelPurchaseCost"
  | "assetPurchaseCost"
>

/**
 * Quantitative risk figures. Nothing is assumed: when an input is missing, the
 * figures that need it are null and `missing` names the gap. A part inside a
 * priced folder that is also in scope is left out, since the folder's price
 * covers it.
 */
export function calculateRisk(
  risk: RiskCalculationInput,
  scopedAssets: readonly AssetCosts[]
): RiskFigures {
  let valueCents: number | null = null
  let assetCount = 0
  let assetsWithoutCost = 0

  if (risk.valueBasis === "manual") {
    valueCents = moneyToCents(risk.manualValue)
  } else if (!risk.scopeMissing) {
    const covered = findPartsCoveredByFolder(scopedAssets)
    assetCount = scopedAssets.length - covered.size
    let total = 0
    let priced = 0
    for (const asset of scopedAssets) {
      if (covered.has(asset.id)) continue
      const cents = moneyToCents(resolveAssetValue(asset)?.amount)
      if (cents === null) assetsWithoutCost += 1
      else {
        total += cents
        priced += 1
      }
    }
    if (priced > 0) {
      valueCents = risk.lossUnit === "one_asset" ? total / priced : total
    }
  }

  const aro = annualRate(risk.eventCount, risk.eventYears)
  const ef = risk.exposureFactorPercent
  const sleCents =
    valueCents !== null && ef !== null ? (valueCents * ef) / 100 : null
  const aleCents = sleCents !== null && aro !== null ? sleCents * aro : null

  // After treatment, a figure left blank keeps its current value.
  const hasTreated =
    risk.treatedExposureFactorPercent !== null ||
    risk.treatedEventCount !== null
  const treatedEf = risk.treatedExposureFactorPercent ?? ef
  const treatedAro =
    annualRate(risk.treatedEventCount, risk.treatedEventYears) ?? aro
  const treatedCents =
    hasTreated &&
    valueCents !== null &&
    treatedEf !== null &&
    treatedAro !== null
      ? ((valueCents * treatedEf) / 100) * treatedAro
      : null
  const costCents = moneyToCents(risk.treatmentAnnualCost)
  const benefitCents =
    aleCents !== null && treatedCents !== null && costCents !== null
      ? aleCents - treatedCents - costCents
      : null

  const missing: RiskGap[] = []
  if (risk.valueBasis === "assets" && risk.scopeMissing) missing.push("scope")
  else if (valueCents === null) missing.push("asset_value")
  if (ef === null) missing.push("exposure_factor")
  if (aro === null) missing.push("event_rate")

  const money = (cents: number | null) =>
    cents === null ? null : centsToMoney(Math.round(cents))

  return {
    assetValue: money(valueCents),
    assetCount,
    assetsWithoutCost,
    singleLossExpectancy: money(sleCents),
    annualRateOfOccurrence: aro,
    annualLossExpectancy: money(aleCents),
    treatedAnnualLossExpectancy: money(treatedCents),
    treatmentNetBenefit: money(benefitCents),
    missing,
  }
}

export type RiskTotals = {
  riskCount: number
  /** Risks left out of the total because an input is missing. */
  incompleteCount: number
  annualLossExpectancy: string
}

/** Closed risks are left out. */
export function summarizeRisks(
  risks: readonly { status: RiskStatus; figures: RiskFigures }[]
): RiskTotals {
  const active = risks.filter((risk) => risk.status !== "closed")
  let cents = 0
  let incompleteCount = 0
  for (const risk of active) {
    const value = moneyToCents(risk.figures.annualLossExpectancy)
    if (value === null) incompleteCount += 1
    else cents += value
  }
  return {
    riskCount: active.length,
    incompleteCount,
    annualLossExpectancy: centsToMoney(cents),
  }
}

export function riskReference(number: number) {
  return `R-${String(number).padStart(3, "0")}`
}

export type RiskCsvRow = RiskFields & {
  number: number
  siteName: string | null
  limitedToSite: boolean
  deviceModelName: string | null
  limitedToModel: boolean
  figures: RiskFigures
}

/** Keeps spreadsheet apps from running typed text as a formula. */
function textCell(value: string | null) {
  return value && /^[=+\-@\t\r]/.test(value) ? `'${value}` : value
}

function sourceCell(source: EstimateSource | null, note: string | null) {
  return textCell(
    [source ? estimateSourceLabels[source] : null, note]
      .filter(Boolean)
      .join(": ")
  )
}

/** Risk register for a report: every figure sits beside its source. */
export function formatRiskCsv(rows: readonly RiskCsvRow[]): string {
  const columns: Array<[string, (row: RiskCsvRow) => unknown]> = [
    ["reference", (row) => riskReference(row.number)],
    ["risk", (row) => textCell(row.title)],
    ["description", (row) => textCell(row.description)],
    ["csf_category", (row) => row.csfCategory],
    ["status", (row) => riskStatusLabels[row.status]],
    ["owner", (row) => textCell(row.owner)],
    ["review_on", (row) => row.reviewOn],
    [
      "value_from",
      (row) =>
        row.valueBasis === "manual"
          ? textCell(`Entered by hand: ${row.manualValueNote ?? ""}`)
          : textCell(
              [
                riskLossUnitLabels[row.lossUnit],
                row.siteName ??
                  (row.limitedToSite ? "removed site" : "all sites"),
                row.deviceModelName ??
                  (row.limitedToModel ? "removed model" : "all models"),
              ].join(", ")
            ),
    ],
    [
      "assets_in_scope",
      (row) => (row.valueBasis === "assets" ? row.figures.assetCount : null),
    ],
    [
      "assets_without_cost",
      (row) =>
        row.valueBasis === "assets" ? row.figures.assetsWithoutCost : null,
    ],
    ["asset_value", (row) => row.figures.assetValue],
    ["exposure_factor_percent", (row) => row.exposureFactorPercent],
    [
      "exposure_factor_source",
      (row) => sourceCell(row.exposureFactorSource, row.exposureFactorNote),
    ],
    ["single_loss_expectancy", (row) => row.figures.singleLossExpectancy],
    ["events", (row) => row.eventCount],
    ["years", (row) => row.eventYears],
    [
      "annual_rate_of_occurrence",
      (row) =>
        row.figures.annualRateOfOccurrence === null
          ? null
          : Number(row.figures.annualRateOfOccurrence.toFixed(4)),
    ],
    ["event_rate_source", (row) => sourceCell(row.eventSource, row.eventNote)],
    ["annual_loss_expectancy", (row) => row.figures.annualLossExpectancy],
    [
      "response",
      (row) => (row.response ? riskResponseLabels[row.response] : null),
    ],
    ["treatment_plan", (row) => textCell(row.treatmentPlan)],
    ["treatment_annual_cost", (row) => row.treatmentAnnualCost],
    [
      "treated_annual_loss_expectancy",
      (row) => row.figures.treatedAnnualLossExpectancy,
    ],
    ["treated_basis", (row) => textCell(row.treatedNote)],
    ["treatment_net_benefit", (row) => row.figures.treatmentNetBenefit],
    [
      "missing",
      (row) => row.figures.missing.map((gap) => riskGapLabels[gap]).join("; "),
    ],
  ]
  const lines = [columns.map(([header]) => header).join(",")]
  for (const row of rows) {
    lines.push(columns.map(([, value]) => csvCell(value(row))).join(","))
  }
  return `${lines.join("\r\n")}\r\n`
}
