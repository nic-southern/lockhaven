"use client"

import * as React from "react"
import Link from "next/link"
import { CheckIcon, LoaderCircleIcon } from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { EmptyState } from "@/components/dashboard/empty-state"
import { FormField } from "@/components/dashboard/form-field"
import { SelectField } from "@/components/dashboard/select-field"
import { formatRelativeTime } from "@/lib/dashboard"
import { trpc } from "@/lib/trpc"
import { formatJoinCode } from "@nms/shared"

function Detail({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="font-medium break-words">{value}</dd>
    </div>
  )
}

/** Shows what a waiting device is, and where to put it. */
export function JoinReview({
  code,
  onApproved,
  onBack,
}: {
  code: string
  onApproved: (id: string) => void
  onBack: () => void
}) {
  const lookup = trpc.deviceJoins.lookup.useQuery(
    { code },
    { retry: false, refetchOnWindowFocus: false }
  )
  const organizationsQuery = trpc.organizations.list.useQuery()
  const sitesQuery = trpc.sites.list.useQuery()
  const policiesQuery = trpc.routePolicies.list.useQuery()

  const [chosenName, setChosenName] = React.useState<string | null>(null)
  const [chosenOrganizationId, setChosenOrganizationId] = React.useState("")
  const [siteId, setSiteId] = React.useState("")
  const [chosenPolicyId, setChosenPolicyId] = React.useState<string | null>(
    null
  )

  const organizations = organizationsQuery.data ?? []
  const organizationId = chosenOrganizationId || organizations[0]?.id || ""
  const sites = (sitesQuery.data ?? []).filter(
    (site) => site.organizationId === organizationId
  )
  const policies = (policiesQuery.data ?? []).filter(
    (policy) =>
      policy.organizationId === null || policy.organizationId === organizationId
  )
  const defaultPolicy =
    policies.find(
      (policy) => policy.isDefault && policy.organizationId === organizationId
    ) ?? policies.find((policy) => policy.isDefault)
  const policyId = chosenPolicyId ?? defaultPolicy?.id ?? ""
  const name = chosenName ?? lookup.data?.hostname ?? ""

  const check = trpc.deviceJoins.check.useQuery(
    { code, organizationId, siteId: siteId || null },
    { enabled: Boolean(lookup.data && organizationId), retry: false }
  )
  const approve = trpc.deviceJoins.approve.useMutation({
    onSuccess: (result) => onApproved(result.id),
    onError: (error) => {
      toast.error(error.message || "We couldn't approve this device.")
      void check.refetch()
    },
  })
  const decline = trpc.deviceJoins.decline.useMutation({
    onSuccess: () => {
      toast.success("Device declined")
      onBack()
    },
    onError: () => toast.error("We couldn't decline this device."),
  })

  if (lookup.isLoading) return <Skeleton className="h-64 w-full" />
  if (!lookup.data) {
    return (
      <EmptyState
        title="Code not found"
        description={
          lookup.error?.message ?? "Check the code and enter it again."
        }
        bordered
        action={<Button onClick={onBack}>Enter another code</Button>}
      />
    )
  }

  const device = lookup.data
  const model = [device.manufacturer, device.model].filter(Boolean).join(" ")
  const busy = approve.isPending || decline.isPending

  return (
    <div className="grid items-start gap-6 lg:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle>{device.hostname}</CardTitle>
          <CardDescription>
            Make sure this is the computer you expect. It reported these details
            itself.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <dl className="grid gap-4 text-sm sm:grid-cols-2">
            <Detail label="Code" value={formatJoinCode(device.code)} />
            <Detail
              label="Installed"
              value={formatRelativeTime(device.createdAt)}
            />
            <Detail label="Model" value={model || "Not reported"} />
            <Detail label="System" value={device.osVersion} />
            <Detail label="Serial" value={device.serialNumber} />
            <Detail
              label="Asking from"
              value={device.requestIp ?? "Unknown address"}
            />
            <Detail
              label="SSH"
              value={
                device.sshReady
                  ? "Set up after approval"
                  : "Not available until certificate logins are set up"
              }
            />
            <Detail
              label="Screen sharing"
              value={
                device.serviceTypes.includes("vnc")
                  ? "Set up after approval"
                  : "Not available. It needs an X11 desktop"
              }
            />
          </dl>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Where it belongs</CardTitle>
        </CardHeader>
        <CardContent>
          <form
            className="flex flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault()
              approve.mutate({
                code,
                organizationId,
                siteId: siteId || null,
                routePolicyId: policyId || null,
                displayName: name.trim(),
                replacesDeviceId: check.data?.replaces?.id ?? null,
              })
            }}
          >
            <FormField label="Name" htmlFor="join-name">
              <Input
                id="join-name"
                maxLength={120}
                value={name}
                disabled={Boolean(check.data?.replaces)}
                onChange={(event) => setChosenName(event.target.value)}
              />
            </FormField>
            {organizations.length > 1 ? (
              <FormField label="Organization" htmlFor="join-organization">
                <SelectField
                  id="join-organization"
                  value={organizationId}
                  onValueChange={(value) => {
                    setChosenOrganizationId(value)
                    setSiteId("")
                    setChosenPolicyId(null)
                  }}
                  options={organizations.map((organization) => ({
                    value: organization.id,
                    label: organization.name,
                  }))}
                />
              </FormField>
            ) : null}
            <FormField label="Site" htmlFor="join-site">
              <SelectField
                id="join-site"
                value={siteId}
                onValueChange={setSiteId}
                emptyLabel="No site yet"
                options={sites.map((site) => ({
                  value: site.id,
                  label: site.name,
                }))}
              />
            </FormField>
            <FormField
              label="Route policy"
              htmlFor="join-policy"
              description="What this device may reach through the tunnel."
            >
              <SelectField
                id="join-policy"
                value={policyId}
                onValueChange={setChosenPolicyId}
                emptyLabel="No policy"
                options={policies.map((policy) => ({
                  value: policy.id,
                  label: policy.name,
                }))}
              />
            </FormField>
            {check.isError ? (
              <p role="alert" className="text-sm text-destructive">
                We couldn&apos;t check the device list. Reload the page.
              </p>
            ) : null}
            {check.data?.blocked ? (
              <p role="alert" className="text-sm text-destructive">
                {check.data.blocked}
              </p>
            ) : null}
            {check.data?.replaces ? (
              <p
                role="alert"
                className="rounded-lg border border-destructive/40 p-3 text-sm"
              >
                This looks like{" "}
                <Link
                  className="font-medium underline underline-offset-4"
                  href={`/devices/${check.data.replaces.id}`}
                >
                  {check.data.replaces.name}
                </Link>
                , which is already listed. Approving moves that listing to this
                computer, and the old installation loses its connection.
              </p>
            ) : null}
            <div className="flex flex-wrap gap-2">
              <Button
                type="submit"
                disabled={
                  busy ||
                  !name.trim() ||
                  !check.data ||
                  check.isFetching ||
                  Boolean(check.data.blocked)
                }
              >
                {check.data?.replaces ? "Approve and replace" : "Approve"}
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => decline.mutate({ code })}
              >
                Decline
              </Button>
              <Button
                type="button"
                variant="ghost"
                disabled={busy}
                onClick={onBack}
              >
                Back
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>
    </div>
  )
}

type StepState = "done" | "waiting" | "problem"

function Step({
  state,
  children,
}: React.PropsWithChildren<{ state: StepState }>) {
  return (
    <li className="flex items-start gap-3 text-sm">
      {state === "done" ? (
        <CheckIcon className="mt-0.5 size-4 shrink-0 text-primary" />
      ) : state === "waiting" ? (
        <LoaderCircleIcon className="mt-0.5 size-4 shrink-0 animate-spin text-muted-foreground" />
      ) : (
        <span aria-hidden className="w-4 shrink-0 text-center text-destructive">
          !
        </span>
      )}
      <span>{children}</span>
    </li>
  )
}

/** Follows an approved device until people can connect to it. */
export function JoinProgress({
  id,
  onAddAnother,
}: {
  id: string
  onAddAnother: () => void
}) {
  const progress = trpc.deviceJoins.progress.useQuery(
    { id },
    {
      refetchInterval: (query) => {
        const data = query.state.data
        if (!data) return 3000
        const finished = data.device
          ? data.device.checkedIn && (!data.sshReady || data.device.sshStatus)
          : data.expired
        return finished ? false : 3000
      },
    }
  )
  const device = progress.data?.device ?? null
  const expired = Boolean(progress.data?.expired && !device)
  const sshStatus = device?.sshStatus ?? null

  return (
    <Card className="max-w-xl">
      <CardHeader>
        <CardTitle>{device ? device.name : "Approved"}</CardTitle>
        <CardDescription>
          The computer finishes on its own. You can leave this page.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-6">
        <ul className="flex flex-col gap-3">
          <Step state={device ? "done" : expired ? "problem" : "waiting"}>
            {device
              ? "Added to your devices"
              : expired
                ? "The computer didn't finish in time. Get a new code from it."
                : "Waiting for the computer"}
          </Step>
          {device ? (
            <>
              <Step state={device.checkedIn ? "done" : "waiting"}>
                {device.checkedIn ? "Agent connected" : "Connecting the agent"}
              </Step>
              {progress.data?.sshReady ? (
                <Step
                  state={
                    sshStatus === null
                      ? "waiting"
                      : sshStatus === "ready"
                        ? "done"
                        : "problem"
                  }
                >
                  {sshStatus === null
                    ? "Setting up SSH"
                    : sshStatus === "ready"
                      ? "SSH ready"
                      : `SSH isn't ready. ${device.sshDetail ?? ""}`}
                </Step>
              ) : null}
            </>
          ) : null}
        </ul>
        <div className="flex flex-wrap gap-2">
          {device ? (
            <Button asChild>
              <Link href={`/devices/${device.id}`}>Open device</Link>
            </Button>
          ) : null}
          <Button variant="outline" onClick={onAddAnother}>
            Add another
          </Button>
        </div>
      </CardContent>
    </Card>
  )
}
