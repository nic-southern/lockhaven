"use client"

import Link from "next/link"

import { SectionCard } from "@/components/dashboard/section-card"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { formatRelativeTime } from "@/lib/dashboard"
import { trpc } from "@/lib/trpc"

/** Shown only while something still connects without a timed session. */
export function UnprovisionedCard() {
  const query = trpc.accessSessions.unprovisioned.useQuery(undefined, {
    refetchInterval: 60_000,
  })
  const items = query.data?.items ?? []
  if (items.length === 0) return null
  const total = query.data?.total ?? 0

  return (
    <SectionCard
      title="Connected without a session"
      description={`${total === 1 ? "1 connection" : `${total} connections`} in the last 7 days. These stop working on tunnels that require sessions.`}
    >
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Device</TableHead>
            <TableHead>From</TableHead>
            <TableHead>Port</TableHead>
            <TableHead className="text-right">Connections</TableHead>
            <TableHead className="text-right">Last</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {items.map((item) => (
            <TableRow
              key={`${item.deviceId}:${item.adminProfileId}:${item.protocol}:${item.port}`}
            >
              <TableCell>
                <Link
                  href={`/devices/${item.deviceId}?tab=network`}
                  className="font-medium hover:underline"
                >
                  {item.deviceName}
                </Link>
              </TableCell>
              <TableCell>
                {item.tunnelLabel || "Unnamed tunnel"}
                {item.startedBy ? (
                  <span className="text-muted-foreground">
                    {" "}
                    ({item.startedBy})
                  </span>
                ) : null}
              </TableCell>
              <TableCell className="font-mono text-xs">
                {item.port ? `${item.protocol}/${item.port}` : item.protocol}
              </TableCell>
              <TableCell className="text-right">{item.connections}</TableCell>
              <TableCell className="text-right whitespace-nowrap text-muted-foreground">
                {formatRelativeTime(item.lastAt)}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </SectionCard>
  )
}
