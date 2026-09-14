import { errorResponseSchema } from "../lib/schemas.js";
import type { ResponseDoc } from "./registry.js";

/** A failure response carrying the standard error envelope. */
export function errorResponse(description: string): ResponseDoc {
  return { description, schema: errorResponseSchema };
}

/**
 * Responses every route can produce, merged into its own declarations. Keeps
 * the rate-limit and unexpected-failure cases documented without repeating
 * them on forty operations.
 */
export function withCommonErrors(
  responses: Record<number, ResponseDoc>,
): Record<number, ResponseDoc> {
  return {
    ...responses,
    429: errorResponse("Rate limit exceeded"),
    500: errorResponse("Unexpected failure"),
  };
}
