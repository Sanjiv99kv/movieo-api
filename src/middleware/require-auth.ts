import type { RequestHandler } from "express";

import { UnauthorizedError } from "../lib/errors.js";
import { getCachedTokenVersion, verifyAccessToken } from "../modules/auth/token.service.js";

/**
 * Verifies the bearer token, then checks `tv` against the user's current
 * token_version.
 *
 * That check is the one lookup this middleware always pays, and it is what
 * makes suspension, password change and logout-everywhere take effect on the
 * next request rather than whenever the 15-minute token happens to expire. It
 * reads from Redis, falling back to Postgres on a miss.
 */
export const requireAuth: RequestHandler = (req, _res, next) => {
  void (async () => {
    try {
      const header = req.get("authorization");
      if (!header?.startsWith("Bearer ")) {
        throw new UnauthorizedError("Authentication required");
      }

      const claims = verifyAccessToken(header.slice("Bearer ".length).trim());
      const currentVersion = await getCachedTokenVersion(claims.sub);

      if (currentVersion === null) throw new UnauthorizedError("Account no longer exists");
      if (currentVersion !== claims.tv) {
        throw new UnauthorizedError("This session has ended. Please sign in again.");
      }

      req.auth = claims;
      next();
    } catch (error) {
      next(error);
    }
  })();
};
