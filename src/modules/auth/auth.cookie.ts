import type { CookieOptions, Response, Request } from "express";

import { env, isProduction } from "../../config/env.js";

export const REFRESH_COOKIE = "movieo_refresh";

/**
 * Scoped to the auth path so the refresh token is not attached to the hundreds
 * of ordinary API calls that have no use for it — and it is versioned, because
 * the API is.
 *
 * SameSite is configurable because "lax" is only correct while the site and the
 * API are same-site. Split them across registrable domains and a lax cookie is
 * silently withheld on the cross-site refresh call: every session then dies at
 * the access-token TTL with nothing in the logs to say why.
 */
function cookieOptions(): CookieOptions {
  const sameSite = env.COOKIE_SAMESITE;
  return {
    httpOnly: true,
    secure: env.COOKIE_SECURE ?? (isProduction || sameSite === "none"),
    sameSite,
    path: "/api/v1/auth",
    maxAge: env.REFRESH_TOKEN_TTL_DAYS * 86_400_000,
  };
}

export function setRefreshCookie(res: Response, secret: string): void {
  res.cookie(REFRESH_COOKIE, secret, cookieOptions());
}

export function clearRefreshCookie(res: Response): void {
  const { maxAge: _maxAge, ...options } = cookieOptions();
  res.clearCookie(REFRESH_COOKIE, options);
}

export function readRefreshCookie(req: Request): string | undefined {
  const cookies = req.cookies as Record<string, string> | undefined;
  return cookies?.[REFRESH_COOKIE];
}
