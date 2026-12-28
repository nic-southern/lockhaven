"use client"

import * as React from "react"
import { toast } from "sonner"

import { CodeBlock } from "@/components/dashboard/code-block"
import { FormField } from "@/components/dashboard/form-field"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Textarea } from "@/components/ui/textarea"
import { formatDate } from "@/lib/dashboard"
import { trpc } from "@/lib/trpc"

const KEY_PATH = "~/.ssh/lockhaven"

export function SshCertificateDialog({
  groupId,
  address,
  open,
  onOpenChange,
}: {
  groupId: string
  /** One device in the session, for the example command. */
  address: string | undefined
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const [publicKey, setPublicKey] = React.useState("")
  const request = trpc.accessSessions.sshCertificate.useMutation({
    onError(error) {
      toast.error(error.message || "We couldn't make a certificate.")
    },
  })
  const result = request.data
  const files =
    result?.certificates.map((_, index) =>
      index === 0 ? `${KEY_PATH}-cert.pub` : `${KEY_PATH}-${index + 1}-cert.pub`
    ) ?? []

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) request.reset()
        onOpenChange(next)
      }}
    >
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Session certificate</DialogTitle>
          <DialogDescription>
            Log in to this session&apos;s devices with your own key. The
            certificate stops working when the session ends.
          </DialogDescription>
        </DialogHeader>
        {result ? (
          <div className="flex min-w-0 flex-col gap-4">
            <p className="text-sm">
              Works until {formatDate(result.expiresAt)}. Ask for a new one if
              you extend the session.
            </p>
            {result.certificates.map((certificate, index) => (
              <CodeBlock
                key={files[index]}
                label={`Save as ${files[index]}`}
                value={certificate}
                className="max-h-48 overflow-auto"
              />
            ))}
            <CodeBlock
              label="Connect"
              value={`ssh -i ${KEY_PATH} ${files
                .map((file) => `-o CertificateFile=${file}`)
                .join(" ")} ${result.loginUsers[0]}@${address ?? "<address>"}`}
            />
            {result.notCovered.length > 0 ? (
              <p className="text-sm text-muted-foreground">
                Use your saved login for{" "}
                {result.notCovered
                  .slice(0, 5)
                  .map((device) => device.deviceName)
                  .join(", ")}
                {result.notCovered.length > 5
                  ? ` and ${result.notCovered.length - 5} more`
                  : ""}
                .
              </p>
            ) : null}
          </div>
        ) : (
          <div className="flex min-w-0 flex-col gap-4">
            <CodeBlock
              label="Make a key once"
              value={`ssh-keygen -t ed25519 -f ${KEY_PATH}`}
            />
            <FormField
              label="Public key"
              htmlFor="ssh-public-key"
              description={`Paste ${KEY_PATH}.pub. Never paste the file without .pub.`}
            >
              <Textarea
                id="ssh-public-key"
                value={publicKey}
                onChange={(event) => setPublicKey(event.target.value)}
                placeholder="ssh-ed25519 …"
                className="font-mono text-xs"
                rows={3}
              />
            </FormField>
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {result ? "Done" : "Cancel"}
          </Button>
          {result ? null : (
            <Button
              disabled={request.isPending || !publicKey.trim()}
              onClick={() => request.mutate({ groupId, publicKey })}
            >
              {request.isPending ? "Making…" : "Get certificate"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
