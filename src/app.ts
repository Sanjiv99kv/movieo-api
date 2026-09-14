import compression from "compression";
import cookieParser from "cookie-parser";
import cors from "cors";
import express, { type Express } from "express";
import helmet from "helmet";
import pinoHttp from "pino-http";

import { env, isDevelopment, isTest } from "./config/env.js";
import { logger } from "./lib/logger.js";
import { errorHandler, notFoundHandler } from "./middleware/error-handler.js";
import { apiRateLimiter } from "./middleware/rate-limit.js";
import { requestId } from "./middleware/request-id.js";
import { apiRouter } from "./routes/index.js";

/** `POST /api/v1/auth/login 401 30ms` — one line, the whole story. */
function requestLine(
  req: { method?: string; originalUrl?: string; url?: string },
  statusCode: number,
  responseTime?: number,
): string {
  const path = req.originalUrl ?? req.url ?? "?";
  const took = responseTime === undefined ? "" : ` ${String(responseTime)}ms`;
  return `${req.method ?? "?"} ${path} ${String(statusCode)}${took}`;
}

/**
 * Builds the Express app without binding a port, so tests can drive it through
 * supertest and the process entry point stays separate from the wiring.
 */
export function createApp(): Express {
  const app = express();

  // Behind a load balancer or Render/Railway proxy: needed for correct client
  // IPs in rate limiting and logs.
  app.set("trust proxy", 1);
  app.disable("x-powered-by");

  app.use(requestId);

  if (!isTest) {
    app.use(
      pinoHttp({
        logger,
        genReqId: (req) => (req as { id?: string }).id ?? "unknown",
        customLogLevel: (_req, res, err) => {
          if (err || res.statusCode >= 500) return "error";
          if (res.statusCode >= 400) return "warn";
          return "info";
        },
        autoLogging: {
          ignore: (req) =>
            req.url?.startsWith("/api/v1/health") ||
            req.url?.startsWith("/api/v1/docs") ||
            false,
        },
        // One readable line per request locally. The full req/res objects are
        // dozens of lines of headers each, which buries everything worth
        // reading; production keeps them, because that is what a log shipper
        // indexes on.
        ...(isDevelopment
          ? {
              // Express rewrites req.url to be relative to the mounted router by
              // the time the response finishes, so /api/v1/auth/login arrives
              // here as /login. originalUrl is the one that stays true.
              customSuccessMessage: (req, res, responseTime) =>
                requestLine(req, res.statusCode, responseTime),
              customErrorMessage: (req, res) => requestLine(req, res.statusCode),
              // The message already carries method, path, status and duration.
              // Two mechanisms are needed to suppress the rest: pino-http binds
              // `req` to the child logger (dropped by the serializers) and adds
              // `responseTime` to the log object (dropped by these).
              customSuccessObject: () => ({}),
              customErrorObject: () => ({}),
              serializers: {
                req: () => undefined,
                res: () => undefined,
              },
            }
          : {}),
      }),
    );
  }

  app.use(helmet());
  app.use(
    cors({
      origin: env.CORS_ORIGINS,
      credentials: true,
      methods: ["GET", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"],
      // Retry-After so a browser client can read the wait off a 429.
      exposedHeaders: ["x-request-id", "retry-after"],
    }),
  );
  app.use(compression());
  app.use(express.json({ limit: "1mb" }));
  app.use(express.urlencoded({ extended: true, limit: "1mb" }));
  app.use(cookieParser());

  app.use("/api", apiRateLimiter);
  app.use("/api/v1", apiRouter);

  // Bare /health for platform probes that will not prefix a version.
  app.get("/health", (_req, res) => {
    res.json({ status: "ok" });
  });

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
