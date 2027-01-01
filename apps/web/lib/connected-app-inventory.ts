import type { McpServer } from "@modelcontextprotocol/server"
import { TRPCError } from "@trpc/server"
import { z } from "zod"

import {
  appRouter,
  applyDeviceNames,
  securitySetupComplete,
  type ApiContext,
} from "@nms/api-contract"
import { hasPermission } from "@nms/auth"
import { assetStatusSchema, DEVICE_NAMES_MAX } from "@nms/shared"

const LIST_DEFAULT = 25
const LIST_MAX = 100

export const INVENTORY_INSTRUCTIONS = `Inventory: assets are the things the user owns, with a tag, model, cost, purchase date and warranty. Devices are machines on the private network; an asset can be linked to one device. Hardware models hold the cost and lifetime that assets of that model share. Look for an existing model before you create one, and search for an asset by tag and serial before you create it. Change only what the user asked for. To retire or dispose of an asset, set its status.

To copy names from another system, call rename_devices with the hostname each machine reports and its name there. Run it with dry_run first, show the user what would change, and apply it once they agree.`

export type Run = (
  work: () => Promise<Record<string, unknown>>
) => Promise<{ content: { type: "text"; text: string }[] }>

export type Caller = ReturnType<typeof appRouter.createCaller>
type AssetRow = Awaited<ReturnType<Caller["assets"]["page"]>>["items"][number]
type ModelRow = Awaited<ReturnType<Caller["deviceModels"]["list"]>>[number]

export const cost = z
  .number()
  .min(0)
  .max(9_999_999_999)
  .nullable()
  .describe("Cost of one, in the user's currency. Null clears it")
export const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .nullable()
  .describe("YYYY-MM-DD. Null clears it")
const months = z
  .number()
  .int()
  .min(1)
  .max(600)
  .nullable()
  .describe("Months in use before it should be replaced. Null clears it")

export const readOnly = { readOnlyHint: true, openWorldHint: false }
export const creates = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
}
export const overwrites = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: true,
  openWorldHint: false,
}

export function moneyValue(value: number | null | undefined) {
  return value == null ? value : value.toFixed(2)
}

const yearlyCost = cost.describe("Running cost per year. Null clears it")

/** Where a new asset or model goes when the app didn't say. */
export function pickOrganization(
  organizations: { id: string; name: string }[],
  requested: string | undefined
) {
  if (requested) return requested
  if (organizations.length === 1) return organizations[0]!.id
  throw new TRPCError({
    code: "BAD_REQUEST",
    message:
      organizations.length === 0
        ? "You don't belong to an organization."
        : "Say which organization with organization_id. list_sites shows them.",
  })
}

function showAsset(asset: AssetRow) {
  return {
    id: asset.id,
    tag: asset.tag,
    status: asset.status,
    organization_id: asset.organizationId,
    site_id: asset.siteId,
    site: asset.siteName,
    model_id: asset.deviceModelId,
    model_name: asset.deviceModelName,
    manufacturer: asset.vendor,
    model: asset.model,
    serial: asset.serial,
    hostname: asset.hostname,
    device_id: asset.deviceId,
    device_name: asset.deviceName,
    is_folder: asset.isFolder,
    folder_id: asset.parentAssetId,
    folder_tag: asset.parentTag,
    purchase_date: asset.purchaseDate,
    purchase_cost: asset.purchaseCost,
    annual_cost: asset.annualCost,
    model_annual_cost: asset.modelAnnualCost,
    warranty_expires_on: asset.warrantyExpiresOn,
    retire_after_months: asset.retireAfterMonths,
    retire_on: asset.retireOn,
    lifecycle: asset.lifecycle,
    notes: asset.notes,
  }
}

function showModel(model: ModelRow) {
  return {
    id: model.id,
    organization_id: model.organizationId,
    name: model.name,
    manufacturer: model.manufacturer,
    model: model.model,
    purchase_cost: model.purchaseCost,
    replacement_cost: model.replacementCost,
    annual_cost: model.annualCost,
    default_purchase_date: model.defaultPurchaseDate,
    end_of_support_on: model.endOfSupportOn,
    retire_after_months: model.retireAfterMonths,
    notes: model.notes,
  }
}

const assetFields = {
  tag: z.string().trim().min(1).max(80),
  site_id: z
    .string()
    .uuid()
    .nullable()
    .describe("From list_sites. Null takes it off any site"),
  model_id: z.string().uuid().nullable().describe("From list_hardware_models"),
  manufacturer: z
    .string()
    .trim()
    .max(120)
    .nullable()
    .describe("Only when there is no model_id"),
  model: z
    .string()
    .trim()
    .max(120)
    .nullable()
    .describe("Only when there is no model_id"),
  serial: z.string().trim().max(120).nullable(),
  hostname: z.string().trim().max(253).nullable(),
  status: assetStatusSchema,
  purchase_date: day,
  purchase_cost: cost,
  annual_cost: yearlyCost.describe(
    "Running cost per year, when it differs from the model's. Null uses the model's"
  ),
  warranty_expires_on: day,
  retire_after_months: months,
  retire_on: day,
  notes: z.string().trim().max(4000).nullable(),
}
const assetInput = z.object(assetFields).partial()

function assetPatch(input: z.infer<typeof assetInput>) {
  return {
    siteId: input.site_id,
    deviceModelId: input.model_id,
    vendor: input.manufacturer,
    model: input.model,
    serial: input.serial,
    hostname: input.hostname,
    status: input.status,
    purchaseDate: input.purchase_date,
    purchaseCost: moneyValue(input.purchase_cost),
    annualCost: moneyValue(input.annual_cost),
    warrantyExpiresOn: input.warranty_expires_on,
    retireAfterMonths: input.retire_after_months,
    retireOn: input.retire_on,
    notes: input.notes,
  }
}

const modelInput = z
  .object({
    name: z.string().trim().min(1).max(80),
    manufacturer: z.string().trim().max(120).nullable(),
    model: z.string().trim().min(1).max(120),
    purchase_cost: cost,
    replacement_cost: cost,
    annual_cost: yearlyCost,
    default_purchase_date: day,
    end_of_support_on: day.describe(
      "When the maker stops supporting it, YYYY-MM-DD. Null clears it"
    ),
    retire_after_months: months,
    notes: z.string().trim().max(4000).nullable(),
  })
  .partial()

function modelPatch(input: z.infer<typeof modelInput>) {
  return {
    manufacturer: input.manufacturer,
    purchaseCost: moneyValue(input.purchase_cost),
    replacementCost: moneyValue(input.replacement_cost),
    annualCost: moneyValue(input.annual_cost),
    defaultPurchaseDate: input.default_purchase_date,
    endOfSupportOn: input.end_of_support_on,
    retireAfterMonths: input.retire_after_months,
    notes: input.notes,
  }
}

/** Tools for a connection that was allowed to manage inventory. */
export function registerInventoryTools(
  server: McpServer,
  ctx: ApiContext,
  caller: Caller,
  run: Run
) {
  async function loadAsset(id: string) {
    const asset = await caller.assets.byId({ id })
    if (!asset) throw new TRPCError({ code: "NOT_FOUND" })
    return showAsset(asset)
  }

  server.registerTool(
    "list_sites",
    {
      title: "List sites",
      description:
        "List the user's organizations and sites, with the ids that assets and models need.",
      inputSchema: z.object({}),
      annotations: readOnly,
    },
    () =>
      run(async () => {
        const [organizations, sites] = await Promise.all([
          caller.organizations.list(),
          caller.sites.list(),
        ])
        return {
          organizations: organizations.map(({ id, name }) => ({ id, name })),
          sites: sites.map((site) => ({
            id: site.id,
            name: site.name,
            organization_id: site.organizationId,
          })),
        }
      })
  )

  server.registerTool(
    "rename_devices",
    {
      title: "Rename devices",
      description: `Set the display name of up to ${DEVICE_NAMES_MAX} devices, each given by hostname or device_id. A blank name, or one that only repeats the hostname, is skipped so it can't replace a chosen name. The result says what happened to each.`,
      inputSchema: z.object({
        devices: z
          .array(
            z.object({
              device_id: z.string().uuid().optional(),
              hostname: z
                .string()
                .trim()
                .min(1)
                .max(253)
                .optional()
                .describe("Name the machine reports for itself"),
              name: z.string().trim().max(120).nullable(),
            })
          )
          .min(1)
          .max(DEVICE_NAMES_MAX),
        dry_run: z
          .boolean()
          .default(false)
          .describe("Show what would change without changing it"),
      }),
      annotations: overwrites,
    },
    (input) =>
      run(async () => {
        if (
          !ctx.actor ||
          !hasPermission(ctx.actor.permissions, "device:update") ||
          !securitySetupComplete(ctx.actor)
        ) {
          throw new TRPCError({ code: "FORBIDDEN" })
        }
        if (
          input.devices.some(
            (entry) => Boolean(entry.device_id) === Boolean(entry.hostname)
          )
        ) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Give each device either a device_id or a hostname.",
          })
        }
        const result = await applyDeviceNames(
          ctx,
          {
            devices: input.devices.map((entry) => ({
              deviceId: entry.device_id,
              hostname: entry.hostname,
              name: entry.name,
            })),
            dryRun: input.dry_run,
          },
          "claude"
        )
        return {
          dry_run: result.dryRun,
          renamed: result.renamed,
          devices: result.results.map((entry) => ({
            device_id: entry.deviceId,
            hostname: entry.hostname,
            status: entry.status,
            name: entry.name,
            previous_name: entry.previousName,
          })),
        }
      })
  )

  server.registerTool(
    "list_assets",
    {
      title: "List assets",
      description:
        "Search the user's assets by tag, serial, hostname, manufacturer, model or site.",
      inputSchema: z.object({
        search: z.string().trim().max(200).optional(),
        site_id: z.string().uuid().optional(),
        status: z.array(assetStatusSchema).min(1).optional(),
        linked: z
          .boolean()
          .optional()
          .describe("Only assets with, or without, a linked device"),
        warranty_ending: z
          .literal(true)
          .optional()
          .describe("Only warranties that ended or end within 90 days"),
        limit: z.number().int().min(1).max(LIST_MAX).default(LIST_DEFAULT),
        cursor: z
          .string()
          .max(200)
          .optional()
          .describe("next_cursor from the previous page"),
      }),
      annotations: readOnly,
    },
    (input) =>
      run(async () => {
        const page = await caller.assets.page({
          search: input.search,
          limit: input.limit,
          cursor: input.cursor,
          sort: [{ id: "tag", desc: false }],
          filters: {
            ...(input.site_id ? { siteId: [input.site_id] } : {}),
            ...(input.status ? { status: input.status } : {}),
            ...(input.linked === undefined
              ? {}
              : { managed: [String(input.linked)] }),
            ...(input.warranty_ending ? { warranty: ["expiring"] } : {}),
          },
        })
        return {
          total: page.total,
          next_cursor: page.nextCursor,
          assets: page.items.map(showAsset),
        }
      })
  )

  server.registerTool(
    "get_asset",
    {
      title: "Get an asset",
      description: "Get one asset by id.",
      inputSchema: z.object({ asset_id: z.string().uuid() }),
      annotations: readOnly,
    },
    (input) => run(() => loadAsset(input.asset_id))
  )

  server.registerTool(
    "create_asset",
    {
      title: "Create an asset",
      description:
        "Add an asset. If the tag or serial is already taken, nothing is created; use update_asset for the one that exists.",
      inputSchema: assetInput.extend({
        tag: assetFields.tag,
        organization_id: z
          .string()
          .uuid()
          .optional()
          .describe("Needed only when the user has several organizations"),
      }),
      annotations: creates,
    },
    (input) =>
      run(async () => {
        const organizationId = pickOrganization(
          await caller.organizations.list(),
          input.organization_id
        )
        // Creating over a taken tag or serial would change the existing asset,
        // which is what the scanner wants but not what was asked for here.
        for (const taken of [input.tag, input.serial]) {
          if (!taken) continue
          const page = await caller.assets.page({ search: taken, limit: 100 })
          const match = page.items.find(
            (asset) =>
              asset.organizationId === organizationId &&
              [asset.tag, asset.serial].some(
                (value) => value?.toLowerCase() === taken.toLowerCase()
              )
          )
          if (match) {
            throw new TRPCError({
              code: "CONFLICT",
              message: `An asset with that tag or serial already exists: ${match.id}.`,
            })
          }
        }
        const created = await caller.assets.create({
          ...assetPatch(input),
          organizationId,
          tag: input.tag,
        })
        return loadAsset(created!.id)
      })
  )

  server.registerTool(
    "update_asset",
    {
      title: "Update an asset",
      description:
        "Change an asset. Fields you leave out stay as they are. Status retired or disposed takes it out of use.",
      inputSchema: assetInput.extend({ asset_id: z.string().uuid() }),
      annotations: overwrites,
    },
    (input) =>
      run(async () => {
        await caller.assets.update({
          ...assetPatch(input),
          id: input.asset_id,
          tag: input.tag,
        })
        return loadAsset(input.asset_id)
      })
  )

  server.registerTool(
    "update_assets",
    {
      title: "Update several assets",
      description:
        "Set the same values on up to 500 assets of one organization, such as a model, cost or purchase date. Fields you leave out stay as they are. It changes all of them or none. Show the user which assets and values first.",
      inputSchema: assetInput
        .pick({
          model_id: true,
          status: true,
          purchase_date: true,
          purchase_cost: true,
          annual_cost: true,
          warranty_expires_on: true,
          retire_after_months: true,
          retire_on: true,
        })
        .extend({ asset_ids: z.array(z.string().uuid()).min(1).max(500) }),
      annotations: overwrites,
    },
    (input) =>
      run(() =>
        caller.assets.bulkUpdate({
          ids: input.asset_ids,
          deviceModelId: input.model_id,
          status: input.status,
          purchaseDate: input.purchase_date,
          purchaseCost: moneyValue(input.purchase_cost),
          annualCost: moneyValue(input.annual_cost),
          warrantyExpiresOn: input.warranty_expires_on,
          retireAfterMonths: input.retire_after_months,
          retireOn: input.retire_on,
        })
      )
  )

  server.registerTool(
    "link_asset",
    {
      title: "Link an asset to a device",
      description:
        "Link an asset to the device it is, replacing its current link. A null device_id removes the link.",
      inputSchema: z.object({
        asset_id: z.string().uuid(),
        device_id: z.string().uuid().nullable().describe("From find_devices"),
      }),
      annotations: overwrites,
    },
    (input) =>
      run(async () => {
        if (input.device_id) {
          await caller.assets.linkDevice({
            id: input.asset_id,
            deviceId: input.device_id,
          })
        } else {
          await caller.assets.unlinkDevice({ id: input.asset_id })
        }
        return loadAsset(input.asset_id)
      })
  )

  server.registerTool(
    "list_hardware_models",
    {
      title: "List hardware models",
      description:
        "List hardware models with the costs and lifetime their assets share.",
      inputSchema: z.object({
        organization_id: z.string().uuid().optional(),
      }),
      annotations: readOnly,
    },
    (input) =>
      run(async () => {
        const models = await caller.deviceModels.list({
          organizationId: pickOrganization(
            await caller.organizations.list(),
            input.organization_id
          ),
        })
        return { models: models.map(showModel) }
      })
  )

  server.registerTool(
    "create_hardware_model",
    {
      title: "Create a hardware model",
      description: "Add a hardware model. Needs an organization administrator.",
      inputSchema: modelInput.extend({
        name: z.string().trim().min(1).max(80),
        model: z.string().trim().min(1).max(120),
        organization_id: z.string().uuid().optional(),
      }),
      annotations: creates,
    },
    (input) =>
      run(async () =>
        showModel(
          await caller.deviceModels.create({
            ...modelPatch(input),
            organizationId: pickOrganization(
              await caller.organizations.list(),
              input.organization_id
            ),
            name: input.name,
            model: input.model,
          })
        )
      )
  )

  server.registerTool(
    "update_hardware_model",
    {
      title: "Update a hardware model",
      description:
        "Change a hardware model. Fields you leave out stay as they are. Needs an organization administrator.",
      inputSchema: modelInput.extend({ model_id: z.string().uuid() }),
      annotations: overwrites,
    },
    (input) =>
      run(async () =>
        showModel(
          await caller.deviceModels.update({
            ...modelPatch(input),
            id: input.model_id,
            name: input.name,
            model: input.model,
          })
        )
      )
  )
}
