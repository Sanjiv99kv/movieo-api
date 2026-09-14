import { Router } from "express";

import { env } from "../config/env.js";
import { docsRouter } from "../docs/docs.routes.js";
import { registerRoute } from "../docs/registry.js";
import { withCommonErrors } from "../docs/responses.js";
import { authRouter } from "../modules/auth/auth.routes.js";
import { healthRouter } from "../modules/health/health.routes.js";
import { usersRouter } from "../modules/users/user.routes.js";
import { serviceInfoSchema } from "../modules/health/health.schema.js";

/**
 * The v1 surface. Feature routers mount here as modules land — movies,
 * cinemas, showtimes, bookings, payments, offers, watchlist.
 */
export const apiRouter: Router = Router();

apiRouter.use("/health", healthRouter);
apiRouter.use("/auth", authRouter);
apiRouter.use("/users", usersRouter);

if (env.DOCS_ENABLED) {
  apiRouter.use("/docs", docsRouter);
}

registerRoute({
  method: "get",
  path: "/",
  tags: ["Meta"],
  summary: "Describe the API surface",
  responses: withCommonErrors({
    200: { description: "Service description", schema: serviceInfoSchema },
  }),
});
apiRouter.get("/", (_req, res) => {
  res.json({
    name: "movieo-api",
    version: "v1",
    docs: "/api/v1/docs",
    health: "/api/v1/health",
  });
});
