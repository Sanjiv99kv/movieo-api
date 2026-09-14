import { Redis } from "ioredis";

import { logger } from "../lib/logger.js";
import { env } from "./env.js";

/**
 * Redis is an accelerator, not the source of truth. Seat holds live in Postgres
 * under a unique constraint; Redis caches read-heavy catalog responses and will
 * back rate limiting and job queues.
 */
export const redis = new Redis(env.REDIS_URL, {
  lazyConnect: true,
  maxRetriesPerRequest: 3,
  enableReadyCheck: true,
  retryStrategy: (times) => Math.min(times * 200, 5_000),
});

redis.on("error", (error: Error) => {
  logger.error({ err: error }, "Redis connection error");
});

redis.on("ready", () => {
  // Debug, not info: the startup report already states Redis is connected and
  // how long it took. This fires again on every reconnect, where it is useful.
  logger.debug("Redis connection ready");
});

export async function connectRedis(): Promise<void> {
  if (redis.status === "ready" || redis.status === "connecting") return;
  await redis.connect();
}

export async function disconnectRedis(): Promise<void> {
  if (redis.status === "end") return;
  await redis.quit();
}
