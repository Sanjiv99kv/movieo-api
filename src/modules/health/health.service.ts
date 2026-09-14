import { AppDataSource } from "../../config/data-source.js";
import { redis } from "../../config/redis.js";
import { logger } from "../../lib/logger.js";

export type DependencyStatus = "up" | "down";

export interface HealthReport {
  status: "ok" | "degraded";
  uptimeSeconds: number;
  timestamp: string;
  dependencies: {
    database: DependencyStatus;
    redis: DependencyStatus;
  };
}

async function checkDatabase(): Promise<DependencyStatus> {
  if (!AppDataSource.isInitialized) return "down";
  try {
    await AppDataSource.query("SELECT 1");
    return "up";
  } catch (error) {
    logger.warn({ err: error }, "Database health check failed");
    return "down";
  }
}

async function checkRedis(): Promise<DependencyStatus> {
  try {
    const pong = await redis.ping();
    return pong === "PONG" ? "up" : "down";
  } catch (error) {
    logger.warn({ err: error }, "Redis health check failed");
    return "down";
  }
}

/**
 * Readiness: can this instance actually serve traffic right now? A load
 * balancer should pull the instance out while any dependency is down.
 */
export async function getHealthReport(): Promise<HealthReport> {
  const [database, redisStatus] = await Promise.all([checkDatabase(), checkRedis()]);
  const healthy = database === "up" && redisStatus === "up";

  return {
    status: healthy ? "ok" : "degraded",
    uptimeSeconds: Math.round(process.uptime()),
    timestamp: new Date().toISOString(),
    dependencies: { database, redis: redisStatus },
  };
}
