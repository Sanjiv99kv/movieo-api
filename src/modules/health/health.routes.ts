import { Router } from "express";

import { registerRoute } from "../../docs/registry.js";
import { withCommonErrors } from "../../docs/responses.js";
import { live, ready } from "./health.controller.js";
import { livenessSchema, readinessSchema } from "./health.schema.js";

export const healthRouter: Router = Router();

registerRoute({
  method: "get",
  path: "/health",
  tags: ["Health"],
  summary: "Liveness probe",
  description:
    "Reports that the process is running. Deliberately checks nothing external — " +
    "a database outage should not get the container restarted in a loop.",
  responses: withCommonErrors({
    200: { description: "The process is alive", schema: livenessSchema },
  }),
});
healthRouter.get("/", live);

registerRoute({
  method: "get",
  path: "/health/ready",
  tags: ["Health"],
  summary: "Readiness probe",
  description:
    "Checks Postgres and Redis. Returns 503 while any dependency is unreachable, " +
    "so a load balancer takes this instance out of rotation instead of failing requests.",
  responses: withCommonErrors({
    200: { description: "Every dependency is reachable", schema: readinessSchema },
    503: { description: "At least one dependency is down", schema: readinessSchema },
  }),
});
healthRouter.get("/ready", ready);
