"use client"

import * as React from "react"
import type { ColumnDef } from "@tanstack/react-table"
import { toast } from "sonner"
import { DownloadIcon, PlusIcon } from "lucide-react"

import {
  assetsInRiskScope,
  calculateRisk,
  csfCategories,
  estimateSourceLabels,
  estimateSources,
  riskCreateSchema,
  riskGapLabels,
  riskLossUnitLabels,
  riskLossUnits,
  riskResponseLabels,
  riskResponses,
  riskStatusLabels,
  riskStatuses,
  type RiskFigures,
} from "@nms/shared"

import { AccessDenied } from "@/components/dashboard/access-denied"
import { ConfirmDialog } from "@/components/dashboard/confirm-dialog"
import {
  DataTable,
  DataTableColumnHeader,
} from "@/components/dashboard/data-table"
import { DetailSheet } from "@/components/dashboard/detail-sheet"
import { FormField } from "@/components/dashboard/form-field"
import { PageHeader } from "@/components/dashboard/page-header"
import { SelectField } from "@/components/dashboard/select-field"
import { StatStrip } from "@/components/dashboard/stat-strip"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { Textarea } from "@/components/ui/textarea"
import { downloadTextFile } from "@/lib/devices"
import { formatMoney } from "@/lib/money"
import { trpc, type RouterOutputs } from "@/lib/trpc"
import { usePermissions } from "@/lib/use-permissions"

type RiskRow = RouterOutputs["risks"]["list"]["items"][number]

const emptyForm = {
  title: "",
  description: "",
  csfCategory: "",
  status: "open",
  owner: "",
  reviewOn: "",
  valueBasis: "assets",
  siteId: "",
  deviceModelId: "",
  lossUnit: "one_asset",
  manualValue: "",
  manualValueNote: "",
  exposureFactorPercent: "",
  exposureFactorSource: "",
  exposureFactorNote: "",
  eventCount: "",
  eventYears: "",
  eventSource: "",
  eventNote: "",
  response: "",
  treatmentPlan: "",
  treatmentAnnualCost: "",
  treatedExposureFactorPercent: "",
  treatedEventCount: "",
  treatedEventYears: "",
  treatedNote: "",
}

type RiskForm = typeof emptyForm
type RiskField = keyof RiskForm

const numberFields = new Set<RiskField>([
  "exposureFactorPercent",
  "eventCount",
  "eventYears",
  "treatedExposureFactorPercent",
  "treatedEventCount",
  "treatedEventYears",
])

function formFromRisk(risk: RiskRow): RiskForm {
  return Object.fromEntries(
    (Object.keys(emptyForm) as RiskField[]).map((key) => [
      key,
      risk[key] == null ? "" : String(risk[key]),
    ])
  ) as RiskForm
}

/** Blank becomes null; text that is not a number fails validation. */
function valuesFromForm(form: RiskForm) {
  return Object.fromEntries(
    (Object.keys(form) as RiskField[]).map((key) => {
      const value = form[key].trim()
      if (!value) return [key, null]
      return [key, numberFields.has(key) ? Number(value) : value]
    })
  )
}

function formatRate(value: number | null) {
  if (value === null) return "—"
  return value.toLocaleString(undefined, { maximumFractionDigits: 3 })
}

function Figures({ figures }: { figures: RiskFigures }) {
  const rows = [
    ["Asset value (AV)", formatMoney(figures.assetValue)],
    ["Loss per event (SLE)", formatMoney(figures.singleLossExpectancy)],
    ["Events per year (ARO)", formatRate(figures.annualRateOfOccurrence)],
    ["Expected loss per year (ALE)", formatMoney(figures.annualLossExpectancy)],
    [
      "Expected loss per year after treatment",
      formatMoney(figures.treatedAnnualLossExpectancy),
    ],
    [
      "Yearly saving after paying for treatment",
      formatMoney(figures.treatmentNetBenefit),
    ],
  ]
  return (
    <div className="rounded-lg border bg-muted/20 p-4 text-sm">
      <dl className="grid gap-2">
        {rows.map(([label, value]) => (
          <div key={label} className="flex justify-between gap-4">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="font-medium tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      {figures.missing.length > 0 ? (
        <p className="mt-3 text-muted-foreground">
          Still needs{" "}
          {figures.missing.map((gap) => riskGapLabels[gap]).join(", ")}.
        </p>
      ) : null}
      {figures.assetsWithoutCost > 0 ? (
        <p className="mt-3 text-amber-700 dark:text-amber-300">
          {figures.assetsWithoutCost} of {figures.assetCount} assets in scope
          have no cost, so they are left out of the asset value.
        </p>
      ) : null}
    </div>
  )
}

export default function RisksPage() {
  const { can, isLoading: accessLoading } = usePermissions()
  const canManage = can("organization:admin")
  const utils = trpc.useUtils()

  const organizationsQuery = trpc.organizations.list.useQuery(undefined, {
    enabled: canManage,
  })
  const organizations = organizationsQuery.data ?? []
  const [chosenOrganizationId, setChosenOrganizationId] = React.useState("")
  const organizationId = chosenOrganizationId || organizations[0]?.id || ""
  const enabled = canManage && Boolean(organizationId)

  const [editing, setEditing] = React.useState<RiskRow | "new" | null>(null)
  const [form, setForm] = React.useState<RiskForm>(emptyForm)
  const [showErrors, setShowErrors] = React.useState(false)
  const [deleteOpen, setDeleteOpen] = React.useState(false)

  const risksQuery = trpc.risks.list.useQuery({ organizationId }, { enabled })
  const sitesQuery = trpc.sites.list.useQuery(undefined, { enabled })
  const modelsQuery = trpc.deviceModels.list.useQuery(
    { organizationId },
    { enabled }
  )
  const assetsQuery = trpc.assets.list.useQuery(undefined, {
    enabled: enabled && editing !== null,
  })

  async function saved(message: string) {
    await utils.risks.list.invalidate()
    setEditing(null)
    setDeleteOpen(false)
    toast.success(message)
  }
  const onError = (error: { message: string }) =>
    void toast.error(error.message || "We couldn't save that risk.")
  const createRisk = trpc.risks.create.useMutation({
    onSuccess: () => saved("Risk added"),
    onError,
  })
  const updateRisk = trpc.risks.update.useMutation({
    onSuccess: () => saved("Risk saved"),
    onError,
  })
  const deleteRisk = trpc.risks.delete.useMutation({
    onSuccess: () => saved("Risk removed"),
    onError,
  })

  const columns = React.useMemo<ColumnDef<RiskRow>[]>(
    () => [
      {
        accessorKey: "title",
        meta: { label: "Risk" },
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title="Risk" />
        ),
        cell: ({ row }) => (
          <div className="min-w-48 whitespace-normal">
            <p className="font-medium">{row.original.title}</p>
            <p className="text-xs text-muted-foreground">
              {[row.original.reference, row.original.csfCategory]
                .filter(Boolean)
                .join(" · ")}
            </p>
          </div>
        ),
      },
      {
        id: "assetValue",
        accessorFn: (row) => Number(row.figures.assetValue ?? -1),
        meta: { label: "Asset value", align: "right" },
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title="Asset value" />
        ),
        cell: ({ row }) => formatMoney(row.original.figures.assetValue),
      },
      {
        id: "ef",
        accessorFn: (row) => row.exposureFactorPercent ?? -1,
        meta: { label: "Share lost", align: "right" },
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title="Share lost" />
        ),
        cell: ({ row }) => (
          <div>
            {row.original.exposureFactorPercent === null
              ? "—"
              : `${row.original.exposureFactorPercent}%`}
            {row.original.exposureFactorSource ? (
              <p className="text-xs text-muted-foreground">
                {estimateSourceLabels[row.original.exposureFactorSource]}
              </p>
            ) : null}
          </div>
        ),
      },
      {
        id: "sle",
        accessorFn: (row) => Number(row.figures.singleLossExpectancy ?? -1),
        meta: { label: "Loss per event", align: "right" },
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title="Loss per event" />
        ),
        cell: ({ row }) =>
          formatMoney(row.original.figures.singleLossExpectancy),
      },
      {
        id: "aro",
        accessorFn: (row) => row.figures.annualRateOfOccurrence ?? -1,
        meta: { label: "Events per year", align: "right" },
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title="Events per year" />
        ),
        cell: ({ row }) => (
          <div>
            {formatRate(row.original.figures.annualRateOfOccurrence)}
            {row.original.eventSource ? (
              <p className="text-xs text-muted-foreground">
                {estimateSourceLabels[row.original.eventSource]}
              </p>
            ) : null}
          </div>
        ),
      },
      {
        id: "ale",
        accessorFn: (row) => Number(row.figures.annualLossExpectancy ?? -1),
        meta: { label: "Expected loss per year", align: "right" },
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title="Loss per year" />
        ),
        cell: ({ row }) =>
          row.original.figures.annualLossExpectancy ? (
            <span className="font-medium">
              {formatMoney(row.original.figures.annualLossExpectancy)}
            </span>
          ) : (
            <span className="text-muted-foreground">Incomplete</span>
          ),
      },
      {
        id: "treated",
        accessorFn: (row) =>
          Number(row.figures.treatedAnnualLossExpectancy ?? -1),
        meta: { label: "After treatment", align: "right" },
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title="After treatment" />
        ),
        cell: ({ row }) =>
          formatMoney(row.original.figures.treatedAnnualLossExpectancy),
      },
      {
        accessorKey: "status",
        meta: { label: "Status" },
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title="Status" />
        ),
        cell: ({ row }) => (
          <Badge variant="outline">
            {riskStatusLabels[row.original.status]}
          </Badge>
        ),
      },
    ],
    []
  )

  if (accessLoading) return <Skeleton className="h-64 w-full rounded-xl" />
  if (!canManage) {
    return (
      <AccessDenied description="The risk register is limited to organization administrators." />
    )
  }

  const parsed = riskCreateSchema.safeParse({
    ...valuesFromForm(form),
    organizationId,
  })
  const errors = new Map<string, string>()
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const key = String(issue.path[0])
      if (!errors.has(key)) {
        errors.set(
          key,
          numberFields.has(key as RiskField) && issue.code !== "custom"
            ? "Enter a number in range."
            : key === "title"
              ? "Name the risk."
              : issue.message
        )
      }
    }
  }

  const models = modelsQuery.data ?? []
  const preview = parsed.success
    ? calculateRisk(
        {
          ...parsed.data,
          scopeMissing: false,
        },
        assetsInRiskScope(assetsQuery.data ?? [], parsed.data).map((asset) => {
          const model = models.find((entry) => entry.id === asset.deviceModelId)
          return {
            id: asset.id,
            parentAssetId: asset.parentAssetId,
            modelReplacementCost: model?.replacementCost ?? null,
            modelPurchaseCost: model?.purchaseCost ?? null,
            assetPurchaseCost: asset.purchaseCost,
          }
        })
      )
    : null

  const set = (key: RiskField) => (value: string) =>
    setForm((current) => ({ ...current, [key]: value }))

  const field = (
    key: RiskField,
    label: string,
    options: {
      type?: "text" | "number" | "date" | "area"
      description?: string
      placeholder?: string
      wide?: boolean
    } = {}
  ) => {
    const props = {
      id: `risk-${key}`,
      value: form[key],
      placeholder: options.placeholder,
      onChange: (
        event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>
      ) => set(key)(event.target.value),
    }
    return (
      <FormField
        label={label}
        htmlFor={props.id}
        description={options.description}
        error={showErrors ? errors.get(key) : undefined}
        className={options.wide ? "sm:col-span-2" : undefined}
      >
        {options.type === "area" ? (
          <Textarea rows={2} {...props} />
        ) : (
          <Input
            type={options.type === "date" ? "date" : "text"}
            inputMode={options.type === "number" ? "decimal" : undefined}
            {...props}
          />
        )}
      </FormField>
    )
  }

  const choice = (
    key: RiskField,
    label: string,
    options: Array<{ value: string; label: string }>,
    emptyLabel?: string
  ) => (
    <FormField
      label={label}
      htmlFor={`risk-${key}`}
      error={showErrors ? errors.get(key) : undefined}
    >
      <SelectField
        id={`risk-${key}`}
        value={form[key]}
        onValueChange={set(key)}
        options={options}
        emptyLabel={emptyLabel}
      />
    </FormField>
  )

  const sourceOptions = estimateSources.map((source) => ({
    value: source,
    label: estimateSourceLabels[source],
  }))

  function open(risk: RiskRow | "new") {
    setForm(risk === "new" ? emptyForm : formFromRisk(risk))
    setShowErrors(false)
    setEditing(risk)
  }

  function save() {
    if (!parsed.success) {
      setShowErrors(true)
      toast.error("Some fields need attention.")
      return
    }
    if (editing === "new") createRisk.mutate(parsed.data)
    else if (editing) updateRisk.mutate({ ...parsed.data, id: editing.id })
  }

  async function download() {
    try {
      const result = await utils.risks.export.fetch({ organizationId })
      downloadTextFile(result.filename, result.csv)
    } catch {
      toast.error("We couldn't download the register.")
    }
  }

  const scopeRemoved =
    editing !== null &&
    editing !== "new" &&
    editing.figures.missing.includes("scope")
  const totals = risksQuery.data?.totals
  const grid = "grid gap-4 sm:grid-cols-2"

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Risk register"
        description="A list of what could go wrong and what each risk is likely to cost you in a year, worked out from your asset costs and your own estimates."
        actions={
          <>
            <Button
              variant="outline"
              disabled={!risksQuery.data?.items.length}
              onClick={() => void download()}
            >
              <DownloadIcon />
              Download CSV
            </Button>
            <Button disabled={!organizationId} onClick={() => open("new")}>
              <PlusIcon />
              Add risk
            </Button>
          </>
        }
      />

      {organizations.length > 1 ? (
        <FormField label="Organization" htmlFor="risk-org">
          <SelectField
            id="risk-org"
            value={organizationId}
            onValueChange={setChosenOrganizationId}
            options={organizations.map((organization) => ({
              value: organization.id,
              label: organization.name,
            }))}
          />
        </FormField>
      ) : null}

      <StatStrip
        className="xl:grid-cols-3"
        items={[
          { label: "Risks not closed", value: totals?.riskCount ?? 0 },
          {
            label: "Expected loss per year",
            value: formatMoney(totals?.annualLossExpectancy),
            hint: totals?.incompleteCount
              ? "Leaves out incomplete risks"
              : undefined,
          },
          {
            label: "Incomplete",
            value: totals?.incompleteCount ?? 0,
            hint: "Still missing a value, a share lost or a rate",
          },
        ]}
      />

      <DataTable
        columns={columns}
        data={risksQuery.data?.items}
        isLoading={risksQuery.isLoading}
        getRowId={(row) => row.id}
        searchPlaceholder="Search risks"
        facets={[
          {
            columnId: "status",
            title: "Status",
            options: riskStatuses.map((status) => ({
              value: status,
              label: riskStatusLabels[status],
            })),
          },
        ]}
        initialSorting={[{ id: "ale", desc: true }]}
        onRowClick={open}
        emptyTitle="No risks yet"
        emptyDescription="A risk is something that could go wrong, such as a stolen terminal or a failed drive. Add one now and fill in the estimates when you have them."
      />

      <DetailSheet
        open={editing !== null}
        onOpenChange={(next) => {
          if (!next) setEditing(null)
        }}
        title={
          editing === "new" || editing === null
            ? "Add risk"
            : `Edit ${editing.reference}`
        }
        description="You can save with estimates missing and come back to them."
        className="data-[side=right]:sm:max-w-2xl"
      >
        <div className={grid}>
          {field("title", "Risk", {
            wide: true,
            placeholder: "Example: a terminal is stolen from a site",
          })}
          {field("description", "Description", { type: "area", wide: true })}
          {choice(
            "csfCategory",
            "CSF 2.0 category",
            csfCategories.map((entry) => ({
              value: entry.id,
              label: `${entry.id} ${entry.label}`,
            })),
            "Not set"
          )}
          {choice(
            "status",
            "Status",
            riskStatuses.map((value) => ({
              value,
              label: riskStatusLabels[value],
            }))
          )}
          {field("owner", "Owner")}
          {field("reviewOn", "Review on", { type: "date" })}
        </div>

        <section className="flex flex-col gap-4">
          <h3 className="font-medium">What is at stake (AV)</h3>
          {scopeRemoved ? (
            <p className="text-sm text-destructive">
              The site or model this risk was limited to was removed. Choose the
              scope again before you save, or it will cover everything.
            </p>
          ) : null}
          <div className={grid}>
            {choice("valueBasis", "Value from", [
              { value: "assets", label: "Assets on record" },
              { value: "manual", label: "An amount I enter" },
            ])}
            {form.valueBasis === "manual" ? (
              <>
                {field("manualValue", "Value at stake", { type: "number" })}
                {field("manualValueNote", "Where this value comes from", {
                  type: "area",
                  wide: true,
                })}
              </>
            ) : (
              <>
                {choice(
                  "lossUnit",
                  "One event affects",
                  riskLossUnits.map((value) => ({
                    value,
                    label: riskLossUnitLabels[value],
                  }))
                )}
                {choice(
                  "siteId",
                  "Site",
                  (sitesQuery.data ?? [])
                    .filter((site) => site.organizationId === organizationId)
                    .map((site) => ({ value: site.id, label: site.name })),
                  "All sites"
                )}
                {choice(
                  "deviceModelId",
                  "Device model",
                  models.map((model) => ({
                    value: model.id,
                    label: model.label,
                  })),
                  "All models"
                )}
              </>
            )}
          </div>
        </section>

        <section className="flex flex-col gap-4">
          <h3 className="font-medium">How much is lost (EF)</h3>
          <div className={grid}>
            {field("exposureFactorPercent", "Share of the value lost (%)", {
              type: "number",
              description:
                "The share of the value one event destroys. 100 is a total loss.",
            })}
            {choice(
              "exposureFactorSource",
              "Source",
              sourceOptions,
              "Choose a source"
            )}
            {field("exposureFactorNote", "Source details", {
              type: "area",
              wide: true,
            })}
          </div>
        </section>

        <section className="flex flex-col gap-4">
          <h3 className="font-medium">How often it happens (ARO)</h3>
          <p className="text-sm text-muted-foreground">
            Count events across everything in scope. Once every five years is 1
            event in 5 years.
          </p>
          <div className={grid}>
            {field("eventCount", "Events", { type: "number" })}
            {field("eventYears", "In how many years", { type: "number" })}
            {choice("eventSource", "Source", sourceOptions, "Choose a source")}
            {field("eventNote", "Source details", { type: "area" })}
          </div>
        </section>

        <section className="flex flex-col gap-4">
          <h3 className="font-medium">Treatment</h3>
          <p className="text-sm text-muted-foreground">
            Leave a figure empty if the treatment doesn&apos;t change it.
          </p>
          <div className={grid}>
            {choice(
              "response",
              "Response",
              riskResponses.map((value) => ({
                value,
                label: riskResponseLabels[value],
              })),
              "Not decided"
            )}
            {field("treatmentAnnualCost", "Treatment cost per year", {
              type: "number",
            })}
            {field("treatmentPlan", "Plan", { type: "area", wide: true })}
            {field("treatedExposureFactorPercent", "Share lost after (%)", {
              type: "number",
            })}
            <div className="hidden sm:block" />
            {field("treatedEventCount", "Events after", { type: "number" })}
            {field("treatedEventYears", "In how many years", {
              type: "number",
            })}
            {field("treatedNote", "Why you expect this", {
              type: "area",
              wide: true,
            })}
          </div>
        </section>

        {preview && !assetsQuery.isLoading ? (
          <Figures figures={preview} />
        ) : (
          <p className="text-sm text-muted-foreground">
            {parsed.success
              ? "Working out the figures…"
              : `To see the figures: ${[...new Set(errors.values())].join(" ")}`}
          </p>
        )}

        <div className="flex flex-wrap gap-2">
          <Button
            disabled={createRisk.isPending || updateRisk.isPending}
            onClick={save}
          >
            Save
          </Button>
          {editing !== "new" ? (
            <Button variant="ghost" onClick={() => setDeleteOpen(true)}>
              Remove
            </Button>
          ) : null}
        </div>
      </DetailSheet>

      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title="Remove this risk?"
        description="The risk and its estimates are deleted. To keep the history, set its status to Closed instead."
        confirmLabel="Remove"
        destructive
        pending={deleteRisk.isPending}
        onConfirm={() => {
          if (editing && editing !== "new")
            deleteRisk.mutate({ id: editing.id })
        }}
      />
    </div>
  )
}
