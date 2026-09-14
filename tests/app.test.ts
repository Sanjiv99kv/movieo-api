import express from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";

import { createApp } from "../src/app.js";
import { errorHandler, notFoundHandler } from "../src/middleware/error-handler.js";
import { ConflictError } from "../src/lib/errors.js";

const app = createApp();

describe("app wiring", () => {
  it("serves liveness without touching dependencies", async () => {
    const res = await request(app).get("/api/v1/health");

    expect(res.status).toBe(200);
    expect(res.body.status).toBe("ok");
    expect(typeof res.body.uptimeSeconds).toBe("number");
  });

  it("describes the v1 surface at the router root", async () => {
    const res = await request(app).get("/api/v1");

    expect(res.status).toBe(200);
    expect(res.body.name).toBe("movieo-api");
  });

  it("returns a structured 404 for an unknown route", async () => {
    const res = await request(app).get("/api/v1/nope");

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("NOT_FOUND");
    expect(res.body.error.requestId).toEqual(expect.any(String));
  });

  it("echoes an inbound request id", async () => {
    const res = await request(app).get("/api/v1/health").set("x-request-id", "trace-me-123");

    expect(res.headers["x-request-id"]).toBe("trace-me-123");
  });

  it("mints a request id when the client sends none", async () => {
    const res = await request(app).get("/api/v1/health");

    expect(res.headers["x-request-id"]).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("rejects malformed JSON with a 400 rather than a stack trace", async () => {
    const res = await request(app)
      .post("/api/v1/health")
      .set("Content-Type", "application/json")
      .send("{ not json");

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("MALFORMED_JSON");
  });

  it("does not advertise the server framework", async () => {
    const res = await request(app).get("/api/v1/health");

    expect(res.headers["x-powered-by"]).toBeUndefined();
  });
});

describe("error handler", () => {
  it("maps an AppError to its own status and code", async () => {
    const probe = express();
    probe.get("/boom", (_req, _res, next) => {
      next(new ConflictError("Seats already held", { seats: ["A10"] }));
    });
    probe.use(notFoundHandler);
    probe.use(errorHandler);

    const res = await request(probe).get("/boom");

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("CONFLICT");
    expect(res.body.error.message).toBe("Seats already held");
    expect(res.body.error.details).toEqual({ seats: ["A10"] });
  });

  it("reports an unexpected throw as an opaque 500", async () => {
    const probe = express();
    probe.get("/boom", () => {
      throw new Error("database on fire");
    });
    probe.use(errorHandler);

    const res = await request(probe).get("/boom");

    expect(res.status).toBe(500);
    expect(res.body.error.code).toBe("INTERNAL_ERROR");
    expect(res.body.error.message).not.toContain("database on fire");
  });
});
