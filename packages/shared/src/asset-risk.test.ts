import assert from "node:assert/strict"
import test from "node:test"

import {
  resolveAssetValue,
  resolvePurchaseValue,
  summarizeInstalledValue,
} from "./asset-risk"

test("resolveAssetValue prefers model replacement over purchase", () => {
  const resolved = resolveAssetValue({
    modelReplacementCost: "1200.00",
    modelPurchaseCost: "900.00",
    assetPurchaseCost: "800.00",
  })
  assert.deepEqual(resolved, {
    amount: "1200.00",
    source: "model_replacement",
  })
})

test("resolveAssetValue falls back to model purchase then asset purchase", () => {
  assert.deepEqual(
    resolveAssetValue({
      modelReplacementCost: null,
      modelPurchaseCost: "900.5",
      assetPurchaseCost: "800",
    }),
    { amount: "900.50", source: "model_purchase" }
  )
  assert.deepEqual(
    resolveAssetValue({
      modelReplacementCost: null,
      modelPurchaseCost: null,
      assetPurchaseCost: "800",
    }),
    { amount: "800.00", source: "asset_purchase" }
  )
  assert.equal(
    resolveAssetValue({
      modelReplacementCost: null,
      modelPurchaseCost: null,
      assetPurchaseCost: null,
    }),
    null
  )
})

test("resolvePurchaseValue ignores replacement and prefers model purchase", () => {
  assert.deepEqual(
    resolvePurchaseValue({
      modelReplacementCost: "1200.00",
      modelPurchaseCost: "900.00",
      assetPurchaseCost: "800.00",
    }),
    { amount: "900.00", source: "model_purchase" }
  )
  assert.deepEqual(
    resolvePurchaseValue({
      modelReplacementCost: "1200.00",
      modelPurchaseCost: null,
      assetPurchaseCost: "800",
    }),
    { amount: "800.00", source: "asset_purchase" }
  )
  assert.equal(
    resolvePurchaseValue({
      modelReplacementCost: "1200.00",
      modelPurchaseCost: null,
      assetPurchaseCost: null,
    }),
    null
  )
})

const installedValueFixture = [
  {
    id: "a1",
    parentAssetId: null as string | null,
    tag: "LH-AAA",
    status: "in_service" as const,
    linked: true,
    siteId: "s1",
    siteName: "Floor A",
    organizationId: "o1",
    organizationName: "Org",
    deviceModelName: "PC",
    modelReplacementCost: "1000.00",
    modelPurchaseCost: "800.00",
    assetPurchaseCost: null,
  },
  {
    id: "a2",
    parentAssetId: null as string | null,
    tag: "LH-BBB",
    status: "in_service" as const,
    linked: true,
    siteId: "s1",
    siteName: "Floor A",
    organizationId: "o1",
    organizationName: "Org",
    deviceModelName: "Monitor",
    modelReplacementCost: null,
    modelPurchaseCost: null,
    assetPurchaseCost: null,
  },
  {
    id: "a3",
    parentAssetId: null as string | null,
    tag: "LH-CCC",
    status: "in_service" as const,
    linked: true,
    siteId: "s2",
    siteName: "Floor B",
    organizationId: "o1",
    organizationName: "Org",
    deviceModelName: "PC",
    modelReplacementCost: "500.00",
    modelPurchaseCost: null,
    assetPurchaseCost: "450.00",
  },
  {
    id: "a4",
    parentAssetId: null as string | null,
    tag: "LH-DDD",
    status: "stock" as const,
    linked: true,
    siteId: "s1",
    siteName: "Floor A",
    organizationId: "o1",
    organizationName: "Org",
    deviceModelName: "PC",
    modelReplacementCost: "2000.00",
    modelPurchaseCost: "1500.00",
    assetPurchaseCost: null,
  },
  {
    id: "a5",
    parentAssetId: null as string | null,
    tag: "LH-EEE",
    status: "in_service" as const,
    linked: false,
    siteId: "s2",
    siteName: "Floor B",
    organizationId: "o1",
    organizationName: "Org",
    deviceModelName: "PC",
    modelReplacementCost: "700.00",
    modelPurchaseCost: "600.00",
    assetPurchaseCost: null,
  },
]

test("summarizeInstalledValue scopes to one site and excludes no-cost", () => {
  const siteA = summarizeInstalledValue(installedValueFixture, {
    siteId: "s1",
  })
  assert.equal(siteA.inServiceCount, 2)
  assert.equal(siteA.withCostCount, 1)
  assert.equal(siteA.noCostCount, 1)
  assert.equal(siteA.totalInstalledValue, "1000.00")
  assert.equal(siteA.totalPurchaseValue, "800.00")
  assert.equal(siteA.sites.length, 1)
  assert.equal(siteA.sites[0]?.siteId, "s1")
  assert.equal(siteA.lines.length, 1)
  assert.equal(siteA.lines[0]?.tag, "LH-AAA")
  assert.equal(siteA.lines[0]?.installedValueSource, "model_replacement")
})

test("summarizeInstalledValue org rollup sums sites and ignores stock only", () => {
  const org = summarizeInstalledValue(installedValueFixture)
  // Includes site-assigned in-service assets whether or not linked to a device.
  assert.equal(org.inServiceCount, 4)
  assert.equal(org.withCostCount, 3)
  assert.equal(org.noCostCount, 1)
  assert.equal(org.totalInstalledValue, "2200.00")
  // Site B: model purchase on unlinked asset + asset purchase fallback on linked.
  assert.equal(org.totalPurchaseValue, "1850.00")
  assert.equal(org.sites.length, 2)
  const floorA = org.sites.find((site) => site.siteId === "s1")
  const floorB = org.sites.find((site) => site.siteId === "s2")
  assert.equal(floorA?.totalInstalledValue, "1000.00")
  assert.equal(floorA?.noCostCount, 1)
  assert.equal(floorB?.totalInstalledValue, "1200.00")
  assert.equal(floorB?.totalPurchaseValue, "1050.00")
  assert.equal(floorB?.inServiceCount, 2)
})

test("summarizeInstalledValue counts a priced folder and not its parts", () => {
  const [pc, unpriced] = installedValueFixture
  const folder = { ...pc, id: "f1", tag: "CAB-1", modelReplacementCost: "3000" }
  const rows = [
    folder,
    { ...pc, parentAssetId: "f1" },
    { ...unpriced, parentAssetId: "f1" },
  ]
  const summary = summarizeInstalledValue(rows)
  assert.equal(summary.totalInstalledValue, "3000.00")
  assert.equal(summary.totalPurchaseValue, "800.00")
  assert.equal(summary.inServiceCount, 3)
  assert.equal(summary.coveredCount, 2)
  assert.equal(summary.noCostCount, 0)
  assert.equal(summary.sites[0]?.totalInstalledValue, "3000.00")
  assert.deepEqual(
    summary.lines.map((line) => line.tag),
    ["CAB-1"]
  )

  // A folder without a price, or one not in service, covers nothing.
  const rack = {
    ...folder,
    modelReplacementCost: null,
    modelPurchaseCost: null,
  }
  for (const other of [
    rack,
    { ...rack, modelReplacementCost: "0" },
    { ...folder, status: "stock" as const },
  ]) {
    const result = summarizeInstalledValue([other, ...rows.slice(1)])
    assert.equal(result.totalInstalledValue, "1000.00")
    assert.equal(result.coveredCount, 0)
  }
})
