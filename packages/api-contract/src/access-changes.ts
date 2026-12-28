import Redis from "ioredis"

import { ACCESS_CHANGED_CHANNEL } from "@nms/shared"

let publisher: Redis | null = null

/**
 * Asks the hub to apply access changes now. Never fails the caller: without
 * the message the change still lands on the next scheduled pass.
 */
export async function announceAccessChange() {
  const redisUrl = process.env.REDIS_URL
  if (!redisUrl) return
  try {
    if (!publisher) {
      publisher = new Redis(redisUrl, {
        lazyConnect: true,
        maxRetriesPerRequest: 1,
      })
      publisher.on("error", (error) => {
        console.warn("access change connection failed", error.message)
      })
    }
    await publisher.publish(ACCESS_CHANGED_CHANNEL, "changed")
  } catch (error) {
    console.warn("could not announce access change", error)
  }
}
