import type { Server } from "node:http";

import { createApp } from "./app.js";
import { AppDataSource } from "./config/data-source.js";
import { env } from "./config/env.js";
import { connectRedis, disconnectRedis } from "./config/redis.js";
import { logger } from "./lib/logger.js";
import { logShutdownReport, logStartupReport, redactUrl } from "./lib/startup-report.js";

const SHUTDOWN_TIMEOUT_MS = 10_000;

const describeTarget = (name: string): string =>
  redactUrl(name === "Postgres" ? env.DATABASE_URL : env.REDIS_URL);

/** The one line that actually says what went wrong. */
function reasonFor(error: unknown): string {
  const pg = error as { code?: string; message?: string };
  switch (pg.code) {
    case "28P01":
      return "password authentication failed";
    case "3D000":
      return "that database does not exist";
    case "ECONNREFUSED":
      return "connection refused (nothing is listening there)";
    case "ETIMEDOUT":
      return "connection timed out";
    case "ENOTFOUND":
      return "host not found";
    default:
      return pg.message ?? "unknown error";
  }
}

/** What to actually do about it, rather than making the reader guess. */
function hintFor(name: string, error: unknown): string {
  const code = (error as { code?: string }).code;

  if (code === "ECONNREFUSED") {
    return "Start the local stack with 'npm run db:up', or point DATABASE_URL/REDIS_URL somewhere that is running.";
  }
  if (code === "28P01") {
    return "Check the username and password in DATABASE_URL.";
  }
  if (code === "3D000") {
    return "Create it, then run 'npm run migration:run'.";
  }
  return `Check the ${name === "Postgres" ? "DATABASE_URL" : "REDIS_URL"} setting in .env.`;
}

/** Returns how long the connection took, so the boot report can show it. */
async function connectWithRetry(
  name: string,
  connect: () => Promise<unknown>,
  attempts = 5,
): Promise<number> {
  const startedAt = Date.now();

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      await connect();
      return Date.now() - startedAt;
    } catch (error) {
      const last = attempt === attempts;

      // One readable line per attempt. Five identical stack traces for one wrong
      // password tells you nothing the first line did not.
      logger.warn(
        { attempt, attempts, target: describeTarget(name), reason: reasonFor(error) },
        `${name} not reachable (attempt ${String(attempt)}/${String(attempts)})`,
      );

      if (last) {
        logger.fatal(
          { err: error, target: describeTarget(name) },
          `Cannot reach ${name} at ${describeTarget(name)} — ${reasonFor(error)}. ${hintFor(name, error)}`,
        );
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, attempt * 1_000));
    }
  }

  // Unreachable: the final attempt either returns or rethrows.
  throw new Error(`${name} connection failed`);
}

/** Finish in-flight requests, then close dependencies, then exit. */
function registerShutdown(server: Server): void {
  let shuttingDown = false;

  const shutdown = (signal: string) => {
    void (async () => {
      if (shuttingDown) return;
      shuttingDown = true;
      logShutdownReport(signal, Math.round(process.uptime()));

      const force = setTimeout(() => {
        logger.error("Graceful shutdown timed out, forcing exit");
        process.exit(1);
      }, SHUTDOWN_TIMEOUT_MS);
      force.unref();

      try {
        await new Promise<void>((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()));
        });
        if (AppDataSource.isInitialized) await AppDataSource.destroy();
        await disconnectRedis();
        logger.info("Shutdown complete");
        process.exit(0);
      } catch (error) {
        logger.error({ err: error }, "Error during shutdown");
        process.exit(1);
      }
    })();
  };

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));

  process.on("unhandledRejection", (reason) => {
    logger.fatal({ err: reason }, "Unhandled promise rejection");
    shutdown("unhandledRejection");
  });

  process.on("uncaughtException", (error) => {
    logger.fatal({ err: error }, "Uncaught exception");
    process.exit(1);
  });
}

async function bootstrap(): Promise<void> {
  const startedAt = Date.now();

  const postgresMs = await connectWithRetry("Postgres", () => AppDataSource.initialize());
  const redisMs = await connectWithRetry("Redis", () => connectRedis());

  // Importing the router tree is what makes every module register its routes,
  // so the boot report can count them.
  const app = createApp();

  await new Promise<void>((resolve, reject) => {
    const server = app.listen(env.PORT, env.HOST, () => {
      resolve();
    });
    // A port already in use must fail the boot, not hang it.
    server.once("error", reject);
    registerShutdown(server);
  });

  await logStartupReport({ postgresMs, redisMs, totalMs: Date.now() - startedAt });
}

bootstrap().catch(() => {
  // The cause was already reported in full by whichever step failed; repeating
  // the stack here just doubles the noise.
  process.exit(1);
});
