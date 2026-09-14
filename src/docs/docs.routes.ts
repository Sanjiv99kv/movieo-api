import { Router } from "express";
import helmet from "helmet";
import swaggerUi from "swagger-ui-express";

import { buildOpenApiDocument } from "./openapi.js";

export const docsRouter: Router = Router();

/**
 * Swagger UI boots from an inline script and inline styles, which the global
 * helmet policy (`script-src 'self'`) blocks. Relax the policy for this router
 * only rather than weakening it for the whole API.
 */
docsRouter.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", "'unsafe-inline'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", "data:", "https:"],
        connectSrc: ["'self'"],
      },
    },
  }),
);

// The raw spec, for client generation and for tooling that wants the document
// rather than the viewer.
docsRouter.get("/openapi.json", (_req, res) => {
  res.json(buildOpenApiDocument());
});

docsRouter.use(
  "/",
  swaggerUi.serve,
  swaggerUi.setup(undefined, {
    // Resolved per request, so a route registered later still shows up without
    // a restart in watch mode.
    swaggerOptions: { url: "/api/v1/docs/openapi.json" },
    customSiteTitle: "MOVIEO API",
  }),
);
