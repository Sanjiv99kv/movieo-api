import express from "express";
import rateLimit from "express-rate-limit";
import request from "supertest";
import { describe, expect, it } from "vitest";

import { describeWait } from "../src/lib/duration.js";
import { errorHandler } from "../src/middleware/error-handler.js";
import { TooManyRequestsError } from "../src/lib/errors.js";

describe("describeWait", () => {
  it("keeps seconds as seconds", () => {
    expect(describeWait(1)).toBe("1 second");
    expect(describeWait(45)).toBe("45 seconds");
    expect(describeWait(59)).toBe("59 seconds");
  });

  it("switches to minutes only once a minute is the clearer unit", () => {
    expect(describeWait(60)).toBe("1 minute");
    expect(describeWait(61)).toBe("2 minutes");
    expect(describeWait(900)).toBe("15 minutes");
  });

  it("never reports a zero or negative wait", () => {
    expect(describeWait(0)).toBe("1 second");
    expect(describeWait(-10)).toBe("1 second");
  });
});

describe("a throttled request", () => {
  /** The real limiter, minus the test-mode skip that the shared config sets. */
  function throttledApp() {
    const app = express();
    app.use(
      rateLimit({
        windowMs: 60_000,
        limit: 1,
        standardHeaders: "draft-8",
        legacyHeaders: false,
        handler: (req, res, next, options) => {
          const info = (req as { rateLimit?: { resetTime?: Date } }).rateLimit;
          const retryAfterSeconds = info?.resetTime
            ? Math.max(1, Math.ceil((info.resetTime.getTime() - Date.now()) / 1000))
            : Math.ceil(options.windowMs / 1000);
          res.setHeader("Retry-After", String(retryAfterSeconds));
          next(
            new TooManyRequestsError(
              `Too many attempts. Try again in ${describeWait(retryAfterSeconds)}.`,
              { retryAfterSeconds },
            ),
          );
        },
      }),
    );
    app.get("/thing", (_req, res) => {
      res.json({ ok: true });
    });
    app.use(errorHandler);
    return app;
  }

  it("says how long to wait, instead of just refusing", async () => {
    const app = throttledApp();
    await request(app).get("/thing").expect(200);

    const res = await request(app).get("/thing").expect(429);

    expect(res.body.error.code).toBe("TOO_MANY_REQUESTS");
    // The whole point: a number the reader can act on.
    expect(res.body.error.message).toMatch(/try again in \d+ (second|minute)s?\./i);
    expect(res.body.error.details.retryAfterSeconds).toBeGreaterThan(0);
  });

  it("sets the standard Retry-After header too", async () => {
    const app = throttledApp();
    await request(app).get("/thing").expect(200);

    const res = await request(app).get("/thing").expect(429);

    expect(Number(res.headers["retry-after"])).toBeGreaterThan(0);
  });
});
