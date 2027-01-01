"use client"

import * as React from "react"
import { toast } from "sonner"

import {
  assetStatusLabels,
  assetStatuses,
  yearsToRetireMonths,
  type AssetStatus,
} from "@nms/shared"

import { FormField } from "@/components/dashboard/form-field"
import { SelectField } from "@/components/dashboard/select-field"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { trpc } from "@/lib/trpc"

const emptyForm = {
  deviceModelId: "",
  status: "",
  purchaseDate: "",
  purchaseCost: "",
  annualCost: "",
  warrantyExpiresOn: "",
  retireAfterYears: "",
  retireOn: "",
}

/** Sets the same model, status, costs or dates on several assets. */
export function BulkEditDialog({
  organizationId,
  assetIds,
  open,
  onOpenChange,
  onSaved,
}: {
  organizationId: string
  assetIds: string[]
  open: boolean
  onOpenChange: (open: boolean) => void
  onSaved: () => void
}) {
  const utils = trpc.useUtils()
  const [form, setForm] = React.useState(emptyForm)
  const modelsQuery = trpc.deviceModels.list.useQuery(
    { organizationId },
    { enabled: open && Boolean(organizationId) }
  )
  const bulkUpdate = trpc.assets.bulkUpdate.useMutation({
    async onSuccess(result) {
      await utils.assets.invalidate()
      setForm(emptyForm)
      onOpenChange(false)
      onSaved()
      toast.success(
        `${result.updated} asset${result.updated === 1 ? "" : "s"} updated`
      )
    },
    onError(error) {
      toast.error(error.message || "We couldn't update those assets.")
    },
  })

  const set = (key: keyof typeof emptyForm) => (value: string) =>
    setForm((current) => ({ ...current, [key]: value }))
  const years = form.retireAfterYears.trim()
  const retireAfterMonths = years ? yearsToRetireMonths(Number(years)) : null
  const yearsInvalid = Boolean(years) && retireAfterMonths === null
  const hasChange = Object.values(form).some((value) => value.trim())

  const text = (
    key: keyof typeof emptyForm,
    label: string,
    type: "date" | "decimal"
  ) => (
    <FormField label={label} htmlFor={`bulk-${key}`}>
      <Input
        id={`bulk-${key}`}
        type={type === "date" ? "date" : "text"}
        inputMode={type === "decimal" ? "decimal" : undefined}
        value={form[key]}
        onChange={(event) => set(key)(event.target.value)}
      />
    </FormField>
  )

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            Edit {assetIds.length} asset{assetIds.length === 1 ? "" : "s"}
          </DialogTitle>
          <DialogDescription>
            Fields you leave empty stay as they are on each asset.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-4 sm:grid-cols-2">
          <FormField label="Device model" htmlFor="bulk-model">
            <SelectField
              id="bulk-model"
              value={form.deviceModelId}
              onValueChange={set("deviceModelId")}
              emptyLabel="No change"
              options={(modelsQuery.data ?? []).map((model) => ({
                value: model.id,
                label: model.label,
              }))}
            />
          </FormField>
          <FormField label="Status" htmlFor="bulk-status">
            <SelectField
              id="bulk-status"
              value={form.status}
              onValueChange={set("status")}
              emptyLabel="No change"
              options={assetStatuses.map((status) => ({
                value: status,
                label: assetStatusLabels[status],
              }))}
            />
          </FormField>
          {text("purchaseDate", "Purchased", "date")}
          {text("purchaseCost", "Purchase cost (each)", "decimal")}
          {text("annualCost", "Yearly cost (each)", "decimal")}
          {text("warrantyExpiresOn", "Warranty ends", "date")}
          {text("retireAfterYears", "Retire after (years)", "decimal")}
          {text("retireOn", "Retire on", "date")}
        </div>
        {yearsInvalid ? (
          <p className="text-sm text-destructive">
            Retire after must be a number of years.
          </p>
        ) : null}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            disabled={!hasChange || yearsInvalid || bulkUpdate.isPending}
            onClick={() =>
              bulkUpdate.mutate({
                ids: assetIds,
                deviceModelId: form.deviceModelId || undefined,
                status: (form.status as AssetStatus) || undefined,
                purchaseDate: form.purchaseDate || undefined,
                purchaseCost: form.purchaseCost.trim() || undefined,
                annualCost: form.annualCost.trim() || undefined,
                warrantyExpiresOn: form.warrantyExpiresOn || undefined,
                retireAfterMonths: retireAfterMonths ?? undefined,
                retireOn: form.retireOn || undefined,
              })
            }
          >
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
