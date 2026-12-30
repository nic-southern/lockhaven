import { z } from "zod"

import {
  addApprovalListener,
  appSessionsNeedApproval,
  listApprovalListeners,
  removeApprovalListener,
  setAppSessionsNeedApproval,
  waitingRequests,
} from "../session-approvals"
import { decideSessionApproval } from "../session-approval-decision"
import { adminProcedure, createTRPCRouter } from "../trpc"

export const sessionApprovalsRouter = createTRPCRouter({
  /** What waits for the caller's answer, site approvals included. */
  waiting: adminProcedure.query(({ ctx }) => waitingRequests(ctx)),
  decide: adminProcedure
    .input(
      z.object({
        id: z.string().uuid(),
        decision: z.enum(["approved", "denied"]),
      })
    )
    .mutation(({ ctx, input }) => decideSessionApproval(ctx, input)),
  settings: adminProcedure.query(async ({ ctx }) => ({
    required: await appSessionsNeedApproval(ctx),
    phones: await listApprovalListeners(ctx),
  })),
  setRequired: adminProcedure
    .input(z.object({ required: z.boolean() }))
    .mutation(({ ctx, input }) =>
      setAppSessionsNeedApproval(ctx, input.required)
    ),
  addPhone: adminProcedure
    .input(z.object({ label: z.string().trim().min(1).max(100) }))
    .mutation(({ ctx, input }) => addApprovalListener(ctx, input.label)),
  removePhone: adminProcedure
    .input(z.object({ id: z.string().uuid() }))
    .mutation(({ ctx, input }) => removeApprovalListener(ctx, input.id)),
})
