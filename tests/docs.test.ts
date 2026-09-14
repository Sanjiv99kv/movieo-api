import request from "supertest";
import { describe, expect, it } from "vitest";

import { createApp } from "../src/app.js";
import { buildOpenApiDocument } from "../src/docs/openapi.js";

const app = createApp();

interface OpenApiDoc {
  openapi: string;
  info: { title: string; version: string };
  paths: Record<string, Record<string, unknown>>;
  components: { schemas: Record<string, unknown>; securitySchemes: Record<string, unknown> };
}

describe("openapi document", () => {
  const doc = buildOpenApiDocument() as unknown as OpenApiDoc;

  it("is a 3.1 document", () => {
    expect(doc.openapi).toBe("3.1.0");
    expect(doc.info.title).toBe("MOVIEO API");
  });

  it("documents every route the router registered", () => {
    expect(Object.keys(doc.paths).sort()).toEqual(
      expect.arrayContaining([
        "/",
        "/health",
        "/health/ready",
        "/auth/register",
        "/auth/verify-email",
        "/auth/login",
        "/auth/code/request",
        "/auth/code/verify",
        "/auth/refresh",
        "/auth/logout",
        "/auth/logout-all",
        "/auth/forgot-password",
        "/auth/reset-password",
        "/auth/sessions",
        "/auth/sessions/{sessionId}",
      ]),
    );
  });

  it("converts express path params to OpenAPI placeholders", () => {
    expect(doc.paths["/auth/sessions/{sessionId}"]).toBeDefined();
    expect(doc.paths["/auth/sessions/:sessionId"]).toBeUndefined();
  });

  it("leaves every pre-sign-in route unauthenticated", () => {
    // Asserted as a rule rather than a list: an exact roster goes stale every
    // time a route is added, and a stale roster teaches people to update the
    // expectation without reading it.
    const mustBePublic = [
      "/auth/register",
      "/auth/login",
      "/auth/verify-email",
      "/auth/code/request",
      "/auth/code/verify",
      "/auth/refresh",
      "/auth/logout",
      "/auth/forgot-password",
      "/auth/reset-password",
      "/auth/oauth/google",
      "/auth/oauth/google/callback",
      "/health",
      "/health/ready",
    ];

    for (const path of mustBePublic) {
      for (const [method, operation] of Object.entries(doc.paths[path] ?? {})) {
        expect(
          (operation as { security?: unknown[] }).security,
          `${method.toUpperCase()} ${path} must not require a token`,
        ).toBeUndefined();
      }
    }
  });

  it("requires a bearer token on everything that acts on your own account", () => {
    const mustBeSecured = [
      "/auth/me",
      "/auth/sessions",
      "/auth/sessions/{sessionId}",
      "/auth/logout-all",
      "/auth/logout-others",
      "/users/me",
      "/users/me/avatar",
    ];

    for (const path of mustBeSecured) {
      const operations = doc.paths[path];
      expect(operations, `${path} is missing from the spec`).toBeDefined();

      for (const [method, operation] of Object.entries(operations ?? {})) {
        expect(
          (operation as { security?: unknown[] }).security,
          `${method.toUpperCase()} ${path} must require a token`,
        ).toBeDefined();
      }
    }
  });

  it("describes both readiness outcomes with the readiness schema, not the error envelope", () => {
    const ready = doc.paths["/health/ready"]?.get as {
      responses: Record<string, { content: Record<string, { schema: { $ref?: string } }> }>;
    };

    expect(Object.keys(ready.responses)).toEqual(expect.arrayContaining(["200", "503"]));

    for (const status of ["200", "503"]) {
      expect(ready.responses[status]?.content["application/json"]?.schema.$ref).toBe(
        "#/components/schemas/Readiness",
      );
    }
  });

  it("merges the common error responses into every operation", () => {
    for (const [path, operations] of Object.entries(doc.paths)) {
      for (const [method, operation] of Object.entries(operations)) {
        const responses = (operation as { responses: Record<string, unknown> }).responses;
        expect(Object.keys(responses), `${method.toUpperCase()} ${path}`).toEqual(
          expect.arrayContaining(["429", "500"]),
        );
      }
    }
  });

  it("refs named schemas instead of inlining them", () => {
    const liveness = doc.paths["/health"]?.get as {
      responses: Record<string, { content: Record<string, { schema: { $ref?: string } }> }>;
    };

    expect(liveness.responses["200"]?.content["application/json"]?.schema.$ref).toBe(
      "#/components/schemas/Liveness",
    );
    expect(Object.keys(doc.components.schemas)).toContain("ErrorResponse");
  });

  it("strips the JSON Schema dialect marker and safe-integer noise", () => {
    const serialized = JSON.stringify(doc);

    expect(serialized).not.toContain("$schema");
    expect(serialized).not.toContain("9007199254740991");
  });

  it("declares a bearer scheme for the routes auth will protect", () => {
    expect(doc.components.securitySchemes.bearerAuth).toMatchObject({
      type: "http",
      scheme: "bearer",
    });
  });
});

describe("docs endpoints", () => {
  it("serves the raw spec as JSON", async () => {
    const res = await request(app).get("/api/v1/docs/openapi.json");

    expect(res.status).toBe(200);
    expect(res.body.openapi).toBe("3.1.0");
    expect(res.body.paths["/health"]).toBeDefined();
  });

  it("serves the Swagger UI page", async () => {
    const res = await request(app).get("/api/v1/docs/").redirects(1);

    expect(res.status).toBe(200);
    expect(res.text).toContain("swagger-ui");
  });

  it("relaxes CSP only on the docs routes", async () => {
    const docs = await request(app).get("/api/v1/docs/openapi.json");
    const api = await request(app).get("/api/v1/health");

    expect(docs.headers["content-security-policy"]).toContain("'unsafe-inline'");
    expect(api.headers["content-security-policy"]).not.toContain(
      "script-src 'self' 'unsafe-inline'",
    );
  });
});
