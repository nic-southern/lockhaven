import assert from "node:assert/strict"
import test from "node:test"

import { parseAssetBulkCsv } from "./assets"
import { planReplacements, type ReplacementPlanRow } from "./replacement-plan"
import {
  assetsInRiskScope,
  calculateRisk,
  formatRiskCsv,
  mergeRiskChanges,
  riskCreateSchema,
  summarizeRisks,
  unknownRiskFields,
  type RiskCalculationInput,
} from "./risks"

const base: RiskCalculationInput = {
  valueBasis: "assets",
  lossUnit: "one_asset",
  manualValue: null,
  exposureFactorPercent: 50,
  eventCount: 2,
  eventYears: 5,
  treatmentAnnualCost: null,
  treatedExposureFactorPercent: null,
  treatedEventCount: null,
  treatedEventYears: null,
  scopeMissing: false,
}
const cost = (
  value: string | null,
  id = "asset",
  parentAssetId: string | null = null
) => ({
  id,
  parentAssetId,
  modelReplacementCost: value,
  modelPurchaseCost: null,
  assetPurchaseCost: null,
})
const organizationId = "00000000-0000-4000-8000-000000000001"

test("calculateRisk works out SLE, ARO and ALE", () => {
  const assets = [cost("1000"), cost("3000"), cost(null)]
  const one = calculateRisk(base, assets)
  assert.equal(one.assetValue, "2000.00")
  assert.equal(one.singleLossExpectancy, "1000.00")
  assert.equal(one.annualRateOfOccurrence, 0.4)
  assert.equal(one.annualLossExpectancy, "400.00")
  assert.equal(one.assetCount, 3)
  assert.equal(one.assetsWithoutCost, 1)
  assert.deepEqual(one.missing, [])

  const all = calculateRisk({ ...base, lossUnit: "all_assets" }, assets)
  assert.equal(all.assetValue, "4000.00")
  assert.equal(all.annualLossExpectancy, "800.00")
})

test("calculateRisk counts a priced folder and not its parts", () => {
  const cabinet = cost("3000", "cabinet")
  const part = cost("1000", "part", "cabinet")
  const both = calculateRisk({ ...base, lossUnit: "all_assets" }, [
    cabinet,
    part,
    cost(null, "unpriced", "cabinet"),
  ])
  assert.equal(both.assetValue, "3000.00")
  assert.equal(both.assetCount, 1)
  assert.equal(both.assetsWithoutCost, 0)
  assert.equal(calculateRisk(base, [cabinet, part]).assetValue, "3000.00")

  // A risk limited to the part's model doesn't have the cabinet in scope.
  assert.equal(calculateRisk(base, [part]).assetValue, "1000.00")
})

test("calculateRisk never fills in a missing input", () => {
  const empty = calculateRisk(
    {
      ...base,
      exposureFactorPercent: null,
      eventCount: null,
      eventYears: null,
    },
    [cost(null)]
  )
  assert.equal(empty.annualLossExpectancy, null)
  assert.deepEqual(empty.missing, [
    "asset_value",
    "exposure_factor",
    "event_rate",
  ])
  // Zero is an answer, not a gap.
  const zero = calculateRisk({ ...base, eventCount: 0 }, [cost("100")])
  assert.equal(zero.annualLossExpectancy, "0.00")
  // A removed site must not widen the scope to every asset.
  const removed = calculateRisk({ ...base, scopeMissing: true }, [cost("100")])
  assert.equal(removed.assetValue, null)
  assert.deepEqual(removed.missing, ["scope"])
})

test("calculateRisk compares a treatment with its cost", () => {
  const figures = calculateRisk(
    {
      ...base,
      valueBasis: "manual",
      manualValue: "10000",
      treatedEventCount: 1,
      treatedEventYears: 10,
      treatmentAnnualCost: "300",
    },
    []
  )
  assert.equal(figures.annualLossExpectancy, "2000.00")
  // The blank exposure factor carries over.
  assert.equal(figures.treatedAnnualLossExpectancy, "500.00")
  assert.equal(figures.treatmentNetBenefit, "1200.00")
  assert.equal(
    calculateRisk({ ...base, treatmentAnnualCost: "300" }, [cost("100")])
      .treatedAnnualLossExpectancy,
    null
  )
})

test("assetsInRiskScope keeps in-service assets for the site and model", () => {
  const row = {
    status: "in_service",
    organizationId,
    siteId: "s",
    deviceModelId: "m",
  }
  const rows = [
    row,
    { ...row, status: "stock" },
    { ...row, siteId: "other" },
    { ...row, organizationId: "other" },
  ]
  const scope = { organizationId, siteId: "s", deviceModelId: null }
  assert.equal(assetsInRiskScope(rows, scope).length, 1)
  assert.equal(assetsInRiskScope(rows, { ...scope, siteId: null }).length, 2)
})

test("riskCreateSchema wants a source for every estimate", () => {
  const draft = { organizationId, title: "Example" }
  assert.equal(riskCreateSchema.safeParse(draft).success, true)
  for (const bad of [
    { exposureFactorPercent: 40 },
    { eventCount: 1, eventYears: 5 },
    { eventCount: 1, eventSource: "history" },
    { valueBasis: "manual", manualValue: "50" },
    { treatedExposureFactorPercent: 10 },
    { exposureFactorPercent: 101, exposureFactorSource: "vendor" },
  ]) {
    const result = riskCreateSchema.safeParse({ ...draft, ...bad })
    assert.equal(result.success, false, JSON.stringify(bad))
  }
})

test("summarizeRisks counts incomplete risks and skips closed ones", () => {
  const done = calculateRisk(base, [cost("1000")])
  const gap = calculateRisk(base, [])
  assert.deepEqual(
    summarizeRisks([
      { status: "open", figures: done },
      { status: "open", figures: gap },
      { status: "closed", figures: done },
    ]),
    { riskCount: 2, incompleteCount: 1, annualLossExpectancy: "200.00" }
  )
})

test("formatRiskCsv puts sources beside figures and defuses formulas", () => {
  const { organizationId: _organizationId, ...fields } = riskCreateSchema.parse(
    {
      organizationId,
      title: "=1+1",
      exposureFactorPercent: 50,
      exposureFactorSource: "judgement",
      exposureFactorNote: "two of us agreed",
    }
  )
  const csv = formatRiskCsv([
    {
      ...fields,
      number: 7,
      siteName: null,
      limitedToSite: true,
      deviceModelName: null,
      limitedToModel: false,
      figures: calculateRisk(
        { ...base, eventCount: null, eventYears: null },
        []
      ),
    },
  ])
  assert.match(csv, /R-007,'=1\+1/)
  assert.match(csv, /removed site, all models/)
  assert.match(csv, /50,Judgement: two of us agreed/)
  assert.match(csv, /an asset value; an event rate/)
})

test("planReplacements groups by year and uses the earlier date", () => {
  const row: ReplacementPlanRow = {
    id: "1",
    parentAssetId: null,
    tag: "A",
    status: "in_service",
    siteName: null,
    deviceModelName: null,
    purchaseDate: "2024-03-01",
    retireAfterMonths: null,
    retireOn: null,
    modelDefaultPurchaseDate: null,
    modelRetireAfterMonths: 60,
    modelEndOfSupportOn: null,
    modelReplacementCost: "500",
    modelPurchaseCost: null,
    assetPurchaseCost: null,
    modelAnnualCost: "20",
    assetAnnualCost: null,
  }
  const plan = planReplacements(
    [
      row,
      { ...row, tag: "B", modelEndOfSupportOn: "2028-01-01" },
      { ...row, tag: "C", retireOn: "2026-01-01", assetAnnualCost: "5" },
      {
        ...row,
        tag: "D",
        purchaseDate: null,
        modelReplacementCost: null,
        modelAnnualCost: null,
      },
      { ...row, tag: "E", status: "retired" },
    ],
    new Date("2027-01-01T00:00:00Z")
  )
  assert.deepEqual(
    plan.periods.map((entry) => [entry.period, entry.assetCount, entry.cost]),
    [
      ["overdue", 1, "500.00"],
      ["2028", 1, "500.00"],
      ["2029", 1, "500.00"],
      ["none", 1, "0.00"],
    ]
  )
  assert.equal(plan.lines[1].reason, "end_of_support")
  assert.equal(plan.annualCost, "45.00")
  assert.equal(plan.noAnnualCostCount, 1)
})

test("planReplacements leaves out parts replaced with their folder", () => {
  const cabinet: ReplacementPlanRow = {
    id: "cabinet",
    parentAssetId: null,
    tag: "CAB-1",
    status: "in_service",
    siteName: null,
    deviceModelName: null,
    purchaseDate: null,
    retireAfterMonths: null,
    retireOn: "2030-06-01",
    modelDefaultPurchaseDate: null,
    modelRetireAfterMonths: null,
    modelEndOfSupportOn: null,
    modelReplacementCost: "3000",
    modelPurchaseCost: null,
    assetPurchaseCost: null,
    modelAnnualCost: null,
    assetAnnualCost: null,
  }
  const part = { ...cabinet, parentAssetId: "cabinet" }
  const plan = planReplacements(
    [
      cabinet,
      // Due in the same year as the cabinet, with no date, and two years early.
      { ...part, id: "p1", tag: "SAME", modelReplacementCost: "400" },
      { ...part, id: "p2", tag: "UNDATED", retireOn: null },
      {
        ...part,
        id: "p3",
        tag: "EARLY",
        retireOn: "2028-01-01",
        modelReplacementCost: "500",
        modelAnnualCost: "20",
      },
    ],
    new Date("2027-01-01T00:00:00Z")
  )
  assert.deepEqual(
    plan.periods.map((entry) => [entry.period, entry.assetCount, entry.cost]),
    [
      ["2028", 1, "500.00"],
      ["2030", 2, "3000.00"],
      ["none", 1, "0.00"],
    ]
  )
  assert.equal(plan.noCostCount, 0)
  assert.equal(plan.annualCost, "20.00")
  assert.deepEqual(
    plan.lines.map((line) => [line.tag, line.cost, line.coveredByTag]),
    [
      ["EARLY", "500.00", null],
      ["CAB-1", "3000.00", null],
      ["SAME", null, "CAB-1"],
      ["UNDATED", null, "CAB-1"],
    ]
  )
})

test("parseAssetBulkCsv reports only the columns a file has", () => {
  const result = parseAssetBulkCsv(
    "tag,purchase_cost,annual_cost,retire_after_years\nA,100,12.5,5\nB,1,-2,5"
  )
  assert.deepEqual([...result.fields].sort(), [
    "annualCost",
    "purchaseCost",
    "retireAfterMonths",
  ])
  assert.equal(result.rows[0].retireAfterMonths, 60)
  assert.equal(result.rows[0].status, null)
  assert.equal(result.errors.length, 1)
})

test("mergeRiskChanges keeps the rest and wants a source for a new figure", () => {
  const { organizationId: _organizationId, ...current } =
    riskCreateSchema.parse({
      organizationId,
      title: "Example",
      owner: "Ops",
      valueBasis: "manual",
      manualValue: "50.00",
      manualValueNote: "invoice",
      exposureFactorPercent: 50,
      exposureFactorSource: "vendor",
      exposureFactorNote: "their datasheet",
    })

  const status = mergeRiskChanges(current, { status: "accepted" })
  assert.deepEqual(status, {
    ok: true,
    fields: { ...current, status: "accepted" },
  })
  // The same amount written another way isn't a new estimate.
  const same = mergeRiskChanges(current, { manualValue: "50" })
  assert.ok(same.ok && same.fields.manualValueNote === "invoice")

  for (const changes of [
    { exposureFactorPercent: 20 },
    { manualValue: "60" },
    { eventCount: 1, eventYears: 5 },
    { treatedEventCount: 1, treatedEventYears: 5 },
  ]) {
    const result = mergeRiskChanges(current, changes)
    assert.ok(
      !result.ok && /^Say where the new /.test(result.message),
      JSON.stringify(changes)
    )
  }

  const changed = mergeRiskChanges(current, {
    exposureFactorPercent: 20,
    exposureFactorSource: "history",
  })
  assert.ok(changed.ok && changed.fields.exposureFactorNote === null)
  const cleared = mergeRiskChanges(current, { exposureFactorPercent: null })
  assert.ok(cleared.ok && cleared.fields.exposureFactorSource === null)
})

test("unknownRiskFields catches typos", () => {
  assert.deepEqual(unknownRiskFields({ title: "x", exposureFactor: 5 }), [
    "exposureFactor",
  ])
})
