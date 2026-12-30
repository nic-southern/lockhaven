import { EventEmitter } from "node:events"

import Redis from "ioredis"

import { ACCESS_CHANGED_CHANNEL, APPROVALS_CHANGED_CHANNEL } from "@nms/shared"

let publisher: Redis | null = null

/** Never fails the caller: whoever listens also looks on a schedule. */
async function announce(channel: string, message: string) {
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
    await publisher.publish(channel, message)
  } catch (error) {
    console.warn("could not announce access change", error)
  }
}

/** Asks the hub to apply access changes now. */
export async function announceAccessChange() {
  await announce(ACCESS_CHANGED_CHANNEL, "changed")
}

/** Tells one person's open apps, or everybody's, that a request changed. */
export async function announceApprovalChange(userId: string | null) {
  await announce(APPROVALS_CHANGED_CHANNEL, userId ?? "*")
}

let subscriber: Redis | null = null
const changes = new EventEmitter()
changes.setMaxListeners(0)

/** Calls `changed` when a person's requests changed. Returns a way to stop. */
export function onApprovalChange(userId: string, changed: () => void) {
  const redisUrl = process.env.REDIS_URL
  if (redisUrl && !subscriber) {
    subscriber = new Redis(redisUrl, { maxRetriesPerRequest: null })
    subscriber.on("error", (error) => {
      console.warn("approval change connection failed", error.message)
    })
    subscriber.on("message", (_channel, message: string) => {
      changes.emit(message)
    })
    subscriber.subscribe(APPROVALS_CHANGED_CHANNEL).catch((error: unknown) => {
      console.warn("could not follow approval changes", error)
    })
  }
  changes.on(userId, changed)
  changes.on("*", changed)
  return () => {
    changes.off(userId, changed)
    changes.off("*", changed)
  }
}
