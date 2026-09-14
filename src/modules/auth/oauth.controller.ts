import type { Request, Response } from "express";

import { env } from "../../config/env.js";
import { ServiceUnavailableError } from "../../lib/errors.js";
import { logger } from "../../lib/logger.js";
import { setRefreshCookie } from "./auth.cookie.js";
import { getGoogleProvider } from "./google.provider.js";
import { consumeState, resolveFederatedLogin, startFlow } from "./oauth.service.js";

/**
 * The callback lands in a browser, so the result is a redirect rather than
 * JSON. Tokens are deliberately NOT in that URL: query strings leak through the
 * Referer header, browser history, and any proxy or access log in between. The
 * refresh cookie is set instead, and the front end calls POST /auth/refresh to
 * pick up an access token.
 */
function redirectToApp(res: Response, params: Record<string, string>): void {
  const url = new URL("/auth/callback", env.APP_URL);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  res.redirect(url.toString());
}

export async function startGoogle(_req: Request, res: Response): Promise<void> {
  const provider = getGoogleProvider();
  if (!provider.isConfigured()) {
    throw new ServiceUnavailableError("Google sign-in is not configured on this server");
  }

  const flow = await startFlow();
  res.redirect(
    provider.authorizationUrl({ state: flow.state, codeChallenge: flow.codeChallenge }),
  );
}

export async function googleCallback(req: Request, res: Response): Promise<void> {
  const provider = getGoogleProvider();
  if (!provider.isConfigured()) {
    throw new ServiceUnavailableError("Google sign-in is not configured on this server");
  }

  const query = req.query as Record<string, string | undefined>;

  // The user pressed "cancel" on Google's consent screen. Not an error worth
  // showing a stack trace for.
  if (query.error) {
    redirectToApp(res, { status: "cancelled" });
    return;
  }

  const code = query.code;
  const state = query.state;

  if (!code || !state) {
    redirectToApp(res, { status: "error", reason: "missing_parameters" });
    return;
  }

  // Single-use and server-side. Without this an attacker can feed the callback
  // their own authorization code and land the victim in the attacker's account.
  const codeVerifier = await consumeState(state);
  if (!codeVerifier) {
    redirectToApp(res, { status: "error", reason: "invalid_state" });
    return;
  }

  let profile;
  try {
    profile = await provider.exchange({ code, codeVerifier });
  } catch (error) {
    logger.warn({ err: error }, "Google token exchange failed");
    redirectToApp(res, { status: "error", reason: "exchange_failed" });
    return;
  }

  const outcome = await resolveFederatedLogin("google", profile, {
    ip: req.ip ?? null,
    userAgent: req.get("user-agent") ?? null,
  });

  if (outcome.kind === "link_requires_proof") {
    // Deliberately not linked. The front end should ask the user to sign in
    // with their password, or verify the address, before attaching Google.
    redirectToApp(res, { status: "link_required", email: outcome.email });
    return;
  }

  setRefreshCookie(res, outcome.session.refreshSecret);
  redirectToApp(res, { status: "ok" });
}
