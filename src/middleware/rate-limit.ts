import type { Request } from "express";
import rateLimit, { type Options } from "express-rate-limit";

import { env, isTest } from "../config/env.js";
import { describeWait } from "../lib/duration.js";
import { TooManyRequestsError } from "../lib/errors.js";

/**
 * express-rate-limit attaches this at runtime but stopped declaring it on
 * Express's Request in v8, so the shape is named here rather than augmented
 * globally.
 */
interface RateLimitedRequest extends Request {
  rateLimit?: { limit: number; used: number; remaining: number; resetTime?: Date };
}

/** Seconds until this client's window rolls over. */
function secondsUntilReset(req: Request, windowMs: number): number {
  const resetTime = (req as RateLimitedRequest).rateLimit?.resetTime;
  // No reset time means a store that does not track one; the full window is the
  // honest upper bound, and overstating the wait beats understating it.
  if (!resetTime) return Math.ceil(windowMs / 1000);
  return Math.max(1, Math.ceil((resetTime.getTime() - Date.now()) / 1000));
}

const shared: Partial<Options> = {
  standardHeaders: "draft-8",
  legacyHeaders: false,
  // Disabled under test so suites are not throttled by their own volume.
  skip: () => isTest,
  handler: (req, res, next, options) => {
    const retryAfterSeconds = secondsUntilReset(req, options.windowMs);

    // The standard header, for anything reading this programmatically.
    res.setHeader("Retry-After", String(retryAfterSeconds));

    // "Too many requests" leaves someone staring at a form with no idea
    // whether to wait seconds or come back tomorrow. Say which.
    next(
      new TooManyRequestsError(
        `Too many attempts. Try again in ${describeWait(retryAfterSeconds)}.`,
        { retryAfterSeconds },
      ),
    );
  },
};

/** Applied to the whole /api surface. */
export const apiRateLimiter = rateLimit({
  ...shared,
  windowMs: env.RATE_LIMIT_WINDOW_MS,
  limit: env.RATE_LIMIT_MAX,
});

/** Tighter budget for endpoints worth brute-forcing — sign-in, codes, resets. */
export const strictRateLimiter = rateLimit({
  ...shared,
  windowMs: 15 * 60_000,
  limit: 10,
});
