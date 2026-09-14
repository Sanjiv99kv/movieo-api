import type { RequestHandler } from "express";
import { ZodError, type ZodType } from "zod";

import { ValidationError } from "../lib/errors.js";

export interface ValidationSchemas {
  body?: ZodType;
  query?: ZodType;
  params?: ZodType;
}

function formatIssues(error: ZodError) {
  return error.issues.map((issue) => ({
    path: issue.path.join(".") || "(root)",
    code: issue.code,
    message: issue.message,
  }));
}

/**
 * Parses the parts of a request a route cares about and rejects anything that
 * does not match, before the handler runs.
 *
 * Parsed output is written to `req.validated`. The body is also written back to
 * `req.body` (which is writable) so handlers can use it directly; `query` and
 * `params` are getter-only in Express 5, so read those from `req.validated`.
 */
export function validate(schemas: ValidationSchemas): RequestHandler {
  return (req, _res, next) => {
    req.validated ??= {};

    try {
      if (schemas.params) {
        req.validated.params = schemas.params.parse(req.params);
      }
      if (schemas.query) {
        req.validated.query = schemas.query.parse(req.query);
      }
      if (schemas.body) {
        const parsed = schemas.body.parse(req.body);
        req.validated.body = parsed;
        req.body = parsed;
      }
      next();
    } catch (error) {
      if (error instanceof ZodError) {
        next(new ValidationError("Request validation failed", formatIssues(error)));
        return;
      }
      next(error);
    }
  };
}

/** Typed accessors, so handlers do not litter casts at every call site. */
export const validatedBody = <T>(req: { validated: { body?: unknown } }): T =>
  req.validated.body as T;
export const validatedQuery = <T>(req: { validated: { query?: unknown } }): T =>
  req.validated.query as T;
export const validatedParams = <T>(req: { validated: { params?: unknown } }): T =>
  req.validated.params as T;
