import type { McpServer } from "@modelcontextprotocol/server"
import { TRPCError } from "@trpc/server"
import { z } from "zod"

import {
  csfCategories,
  estimateSources,
  riskLossUnits,
  riskResponses,
  riskStatuses,
  riskValueBases,
} from "@nms/shared"

import {
  cost,
  creates,
  day,
  moneyValue,
  overwrites,
  pickOrganization,
  readOnly,
  type Caller,
  type Run,
} from "./connected-app-inventory"

export const RISK_INSTRUCTIONS = `Risks: each risk works out asset value x exposure factor = single loss expectancy, and single loss expectancy x annual rate of occurrence = annual loss expectancy. The server does the math; report its figures and don't work out your own.

Exposure factors, event counts, hand-entered values and figures after treatment are the user's estimates. Ask the user for each number and where it came from, and record both. Never make up a number or a source, and never pass off your own guess as the user's judgement. If you find a published figure, show it with its link and let the user decide before you save it. Leave an estimate out when the user doesn't have one: the risk then lists what is missing, which is correct. When you report a total, say how many risks are incomplete and left out of it.`

type RiskRow = NonNullable<Awaited<ReturnType<Caller["risks"]["byId"]>>>

const note = z.string().trim().max(1000).nullable()
const percent = z.number().min(0).max(100).nullable()
const count = z.number().min(0).max(100_000).nullable()
const years = z.number().min(0.01).max(1000).nullable()
const source = z
  .enum(estimateSources)
  .nullable()
  .describe(
    "Where the user says the estimate came from: their own records, a vendor, a published study, or their judgement. Required with the estimate"
  )

const riskInput = z
  .object({
    title: z.string().trim().min(1).max(160),
    description: z.string().trim().max(4000).nullable(),
    csf_category: z
      .enum(csfCategories.map(({ id }) => id))
      .nullable()
      .describe("NIST CSF 2.0 category"),
    status: z.enum(riskStatuses),
    owner: z.string().trim().max(120).nullable(),
    review_on: day,
    value_basis: z
      .enum(riskValueBases)
      .describe(
        "assets: work out the value from the costs of in-service assets. manual: use manual_value"
      ),
    site_id: z
      .string()
      .uuid()
      .nullable()
      .describe("Count only assets at this site. Null counts every site"),
    model_id: z
      .string()
      .uuid()
      .nullable()
      .describe("Count only assets of this model. Null counts every model"),
    loss_unit: z
      .enum(riskLossUnits)
      .describe(
        "one_asset: an event hits one asset, valued at the average. all_assets: it hits everything in scope"
      ),
    manual_value: cost.describe("Asset value when value_basis is manual"),
    manual_value_note: note.describe(
      "Where manual_value came from. Required with it"
    ),
    exposure_factor_percent: percent.describe(
      "Share of the asset value one event destroys, 0 to 100"
    ),
    exposure_factor_source: source,
    exposure_factor_note: note.describe("Details or a link for the source"),
    event_count: count.describe(
      "Events expected in event_years, across everything in scope"
    ),
    event_years: years,
    event_source: source,
    event_note: note.describe("Details or a link for the source"),
    response: z.enum(riskResponses).nullable(),
    treatment_plan: z.string().trim().max(4000).nullable(),
    treatment_annual_cost: cost.describe("What the treatment costs per year"),
    treated_exposure_factor_percent: percent,
    treated_event_count: count,
    treated_event_years: years,
    treated_note: note.describe(
      "Why the user expects these figures after treatment. Required with them"
    ),
  })
  .partial()

export function riskPatch(input: z.infer<typeof riskInput>) {
  return {
    title: input.title,
    description: input.description,
    csfCategory: input.csf_category,
    status: input.status,
    owner: input.owner,
    reviewOn: input.review_on,
    valueBasis: input.value_basis,
    siteId: input.site_id,
    deviceModelId: input.model_id,
    lossUnit: input.loss_unit,
    manualValue: moneyValue(input.manual_value),
    manualValueNote: input.manual_value_note,
    exposureFactorPercent: input.exposure_factor_percent,
    exposureFactorSource: input.exposure_factor_source,
    exposureFactorNote: input.exposure_factor_note,
    eventCount: input.event_count,
    eventYears: input.event_years,
    eventSource: input.event_source,
    eventNote: input.event_note,
    response: input.response,
    treatmentPlan: input.treatment_plan,
    treatmentAnnualCost: moneyValue(input.treatment_annual_cost),
    treatedExposureFactorPercent: input.treated_exposure_factor_percent,
    treatedEventCount: input.treated_event_count,
    treatedEventYears: input.treated_event_years,
    treatedNote: input.treated_note,
  }
}

function showRisk(risk: RiskRow) {
  const { figures } = risk
  return {
    id: risk.id,
    reference: risk.reference,
    organization_id: risk.organizationId,
    title: risk.title,
    description: risk.description,
    csf_category: risk.csfCategory,
    status: risk.status,
    owner: risk.owner,
    review_on: risk.reviewOn,
    value_basis: risk.valueBasis,
    site_id: risk.siteId,
    site: risk.siteName,
    model_id: risk.deviceModelId,
    model_name: risk.deviceModelName,
    loss_unit: risk.lossUnit,
    manual_value: risk.manualValue,
    manual_value_note: risk.manualValueNote,
    exposure_factor_percent: risk.exposureFactorPercent,
    exposure_factor_source: risk.exposureFactorSource,
    exposure_factor_note: risk.exposureFactorNote,
    event_count: risk.eventCount,
    event_years: risk.eventYears,
    event_source: risk.eventSource,
    event_note: risk.eventNote,
    response: risk.response,
    treatment_plan: risk.treatmentPlan,
    treatment_annual_cost: risk.treatmentAnnualCost,
    treated_exposure_factor_percent: risk.treatedExposureFactorPercent,
    treated_event_count: risk.treatedEventCount,
    treated_event_years: risk.treatedEventYears,
    treated_note: risk.treatedNote,
    figures: {
      asset_value: figures.assetValue,
      assets_in_scope: figures.assetCount,
      assets_without_cost: figures.assetsWithoutCost,
      single_loss_expectancy: figures.singleLossExpectancy,
      annual_rate_of_occurrence: figures.annualRateOfOccurrence,
      annual_loss_expectancy: figures.annualLossExpectancy,
      treated_annual_loss_expectancy: figures.treatedAnnualLossExpectancy,
      treatment_net_benefit: figures.treatmentNetBenefit,
      missing: figures.missing,
    },
  }
}

/** Tools for a connection that was allowed to manage the risk register. */
export function registerRiskTools(server: McpServer, caller: Caller, run: Run) {
  async function loadRisk(id: string) {
    const risk = await caller.risks.byId({ id })
    if (!risk) throw new TRPCError({ code: "NOT_FOUND" })
    return showRisk(risk)
  }
  async function organizationFor(requested: string | undefined) {
    return pickOrganization(await caller.organizations.list(), requested)
  }
  const organizationId = z
    .string()
    .uuid()
    .optional()
    .describe("Needed only when the user has several organizations")

  server.registerTool(
    "list_risks",
    {
      title: "List risks",
      description:
        "List the risk register with each risk's estimates, sources and worked-out figures. Needs an organization administrator.",
      inputSchema: z.object({ organization_id: organizationId }),
      annotations: readOnly,
    },
    (input) =>
      run(async () => {
        const register = await caller.risks.list({
          organizationId: await organizationFor(input.organization_id),
        })
        return {
          totals: {
            risks: register.totals.riskCount,
            incomplete: register.totals.incompleteCount,
            annual_loss_expectancy: register.totals.annualLossExpectancy,
          },
          risks: register.items.map(showRisk),
        }
      })
  )

  server.registerTool(
    "create_risk",
    {
      title: "Create a risk",
      description:
        "Add a risk. Include only estimates the user gave you, each with its source. Needs an organization administrator.",
      inputSchema: riskInput.extend({
        title: z.string().trim().min(1).max(160),
        organization_id: organizationId,
      }),
      annotations: creates,
    },
    (input) =>
      run(async () => {
        const created = await caller.risks.create({
          ...riskPatch(input),
          title: input.title,
          organizationId: await organizationFor(input.organization_id),
        })
        return loadRisk(created.id)
      })
  )

  server.registerTool(
    "update_risk",
    {
      title: "Update a risk",
      description:
        "Change a risk. Fields you leave out stay as they are. A new estimate needs the user's source for it in the same call. Needs an organization administrator.",
      inputSchema: riskInput.extend({ risk_id: z.string().uuid() }),
      annotations: overwrites,
    },
    (input) =>
      run(async () => {
        await caller.risks.patch({
          id: input.risk_id,
          changes: riskPatch(input),
        })
        return loadRisk(input.risk_id)
      })
  )
}
