import { z } from "zod";

import { registerSchema } from "../docs/registry.js";

/**
 * The shape every failure response takes. Registered as a named component so
 * the spec references it instead of inlining it on each of the ~40 error
 * responses the API will eventually declare.
 */
export const errorResponseSchema = registerSchema(
  "ErrorResponse",
  z
    .object({
      error: z.object({
        code: z
          .string()
          .describe("Stable machine-readable code, e.g. SEAT_UNAVAILABLE")
          .meta({ example: "NOT_FOUND" }),
        message: z.string().describe("Human-readable explanation"),
        details: z
          .unknown()
          .optional()
          .describe("Field-level errors or context, when the failure has any"),
        requestId: z
          .string()
          .describe("Correlation id, also returned as the x-request-id header"),
      }),
    })
    .describe("Standard error envelope"),
);

export type ErrorResponse = z.infer<typeof errorResponseSchema>;
