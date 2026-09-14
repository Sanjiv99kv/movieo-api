import { z } from "zod";

import { registerSchema } from "../../docs/registry.js";

export const livenessSchema = registerSchema(
  "Liveness",
  z
    .object({
      status: z.literal("ok"),
      uptimeSeconds: z.number().int().describe("Seconds since the process started"),
    })
    .describe("The process is up and the event loop is responsive"),
);

export const readinessSchema = registerSchema(
  "Readiness",
  z
    .object({
      status: z.enum(["ok", "degraded"]),
      uptimeSeconds: z.number().int(),
      timestamp: z.iso.datetime().describe("When the check ran"),
      dependencies: z.object({
        database: z.enum(["up", "down"]),
        redis: z.enum(["up", "down"]),
      }),
    })
    .describe("Whether every dependency this instance needs is reachable"),
);

export const serviceInfoSchema = registerSchema(
  "ServiceInfo",
  z
    .object({
      name: z.string(),
      version: z.string(),
      docs: z.string(),
      health: z.string(),
    })
    .describe("Short description of the API surface"),
);
