import { eq } from "drizzle-orm"
import { z } from "zod"

import {
  disconnectApps,
  getConnectedAppResource,
  listConnectedApps,
} from "@nms/auth"
import { oauthClient } from "@nms/db"

import { requireActor } from "../access"
import { writeAuditEvent } from "../audit"
import { adminProcedure, createTRPCRouter } from "../trpc"

const clientInput = z.object({ clientId: z.string().min(1).max(2048) })

export const connectedAppsRouter = createTRPCRouter({
  /** The caller's own connected apps and the address new ones connect to. */
  list: adminProcedure.query(async ({ ctx }) => ({
    address: getConnectedAppResource(),
    apps: await listConnectedApps(requireActor(ctx.actor).id),
  })),
  /** Name of the app that is asking to connect. */
  describe: adminProcedure.input(clientInput).query(async ({ ctx, input }) => {
    const [client] = await ctx.db
      .select({ name: oauthClient.name })
      .from(oauthClient)
      .where(eq(oauthClient.clientId, input.clientId))
    return { name: client?.name ?? null }
  }),
  disconnect: adminProcedure
    .input(clientInput)
    .mutation(async ({ ctx, input }) => {
      const removed = await disconnectApps(
        requireActor(ctx.actor).id,
        input.clientId
      )
      if (removed.length > 0) {
        await writeAuditEvent(ctx, {
          eventType: "app_disconnected",
          eventData: { clientId: input.clientId },
        })
      }
      return { disconnected: removed.length > 0 }
    }),
})
