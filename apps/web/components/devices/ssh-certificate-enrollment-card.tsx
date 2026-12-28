"use client"

import * as React from "react"
import { toast } from "sonner"

import { ConfirmDialog } from "@/components/dashboard/confirm-dialog"
import { SectionCard } from "@/components/dashboard/section-card"
import { Switch } from "@/components/ui/switch"
import { trpc } from "@/lib/trpc"

/** Chooses, per organization, how newly enrolled Linux devices accept SSH. */
export function SshCertificateEnrollmentCard({
  organizations,
}: {
  organizations: Array<{
    id: string
    name: string
    sshCertificateEnrollment: boolean
  }>
}) {
  const utils = trpc.useUtils()
  const statusQuery = trpc.accessSessions.certificateStatus.useQuery()
  const [confirmId, setConfirmId] = React.useState<string | null>(null)
  const update = trpc.organizations.update.useMutation({
    async onSuccess() {
      setConfirmId(null)
      await utils.organizations.list.invalidate()
      toast.success("Enrollment updated")
    },
    onError(error) {
      toast.error(error.message || "We couldn't update enrollment.")
    },
  })

  if (!statusQuery.data?.available) return null

  return (
    <SectionCard
      title="SSH on new devices"
      description="Linux devices that enroll while this is on accept session certificates and never receive the shared SSH key."
    >
      <ul className="flex flex-col divide-y">
        {organizations.map((organization) => (
          <li
            key={organization.id}
            className="flex items-center justify-between gap-4 py-3 first:pt-0 last:pb-0"
          >
            <span className="text-sm font-medium">{organization.name}</span>
            <Switch
              checked={organization.sshCertificateEnrollment}
              disabled={update.isPending}
              aria-label={`Certificate logins for new devices in ${organization.name}`}
              onCheckedChange={(checked) => {
                if (checked) setConfirmId(organization.id)
                else {
                  update.mutate({
                    id: organization.id,
                    sshCertificateEnrollment: false,
                  })
                }
              }}
            />
          </li>
        ))}
      </ul>
      <ConfirmDialog
        open={confirmId !== null}
        onOpenChange={(open) => {
          if (!open) setConfirmId(null)
        }}
        title="Stop sending the shared key?"
        description="New and re-enrolled Linux devices will only accept Hub's certificates once their agent is running. Devices that are already set up keep what they have."
        confirmLabel="Turn on"
        pending={update.isPending}
        onConfirm={() => {
          if (confirmId) {
            update.mutate({ id: confirmId, sshCertificateEnrollment: true })
          }
        }}
      />
    </SectionCard>
  )
}
