import type { ErrorRequestHandler, RequestHandler } from "express";
import { ZodError } from "zod";

import { AppError, NotFoundError } from "../lib/errors.js";
import { logger } from "../lib/logger.js";
import { isDevelopment, isProduction } from "../config/env.js";

export interface ErrorBody {
  error: {
    code: string;
    message: string;
    details?: unknown;
    requestId: string;
  };
}

/** Terminal 404 for any path that matched no route. */
export const notFoundHandler: RequestHandler = (req, _res, next) => {
  next(new NotFoundError(`Cannot ${req.method} ${req.originalUrl}`));
};

/**
 * The single place a response body for a failure is shaped. Operational errors
 * report their own status and message; anything else is a bug and is reported
 * as an opaque 500.
 */
export const errorHandler: ErrorRequestHandler = (err: unknown, req, res, _next) => {
  // Set by the requestId middleware; typed loosely because pino-http widens it.
  const requestId = typeof req.id === "string" ? req.id : "unknown";

  let statusCode = 500;
  let code = "INTERNAL_ERROR";
  let message = "Something went wrong";
  let details: unknown;

  if (err instanceof AppError) {
    statusCode = err.statusCode;
    code = err.code;
    message = err.message;
    details = err.details;
  } else if (err instanceof ZodError) {
    // A schema parsed outside the validate middleware (a service, say).
    statusCode = 422;
    code = "VALIDATION_FAILED";
    message = "Request validation failed";
    details = err.issues;
  } else if (err instanceof SyntaxError && "body" in err) {
    // Thrown by express.json() on a malformed payload.
    statusCode = 400;
    code = "MALFORMED_JSON";
    message = "Request body is not valid JSON";
  }

  const logPayload = {
    err,
    requestId,
    statusCode,
    code,
    method: req.method,
    url: req.originalUrl,
  };

  // The split that matters is expected vs unexpected, not 4xx vs 5xx. A 503
  // "Google sign-in is not configured" is a deliberate answer, and its stack
  // through the router internals tells nobody anything; an unexpected throw is
  // a bug and needs every frame.
  if (err instanceof AppError) {
    const level = statusCode >= 500 ? "error" : "warn";
    if (isDevelopment) {
      // pino-http already logged the method, path and status.
      logger[level](`${code} · ${message} · req ${requestId.slice(0, 8)}`);
    } else {
      logger[level](
        { requestId, statusCode, code, method: req.method, url: req.originalUrl },
        message,
      );
    }
  } else {
    logger.error(logPayload, "Unhandled request failure");
  }

  // Never leak internals of an unexpected failure in production.
  if (statusCode >= 500 && isProduction) {
    details = undefined;
  } else if (statusCode >= 500 && err instanceof Error) {
    details = { name: err.name, stack: err.stack?.split("\n").slice(0, 5) };
  }

  const body: ErrorBody = {
    error: {
      code,
      message,
      requestId,
      ...(details === undefined ? {} : { details }),
    },
  };

  res.status(statusCode).json(body);
};
