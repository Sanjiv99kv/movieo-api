import type { Request, Response } from "express";

import { UnauthorizedError } from "../../lib/errors.js";
import { validatedBody, validatedParams } from "../../middleware/validate.js";
import * as authService from "./auth.service.js";
import { clearRefreshCookie, readRefreshCookie, setRefreshCookie } from "./auth.cookie.js";
import type {
  EmailOnlyBody,
  LoginBody,
  RegisterBody,
  ResetPasswordBody,
  SessionIdParams,
  VerifyCodeBody,
  VerifyEmailBody,
} from "./auth.schema.js";
import type { IssuedSession } from "./token.service.js";

const contextFrom = (req: Request): authService.RequestContext => ({
  ip: req.ip ?? null,
  userAgent: req.get("user-agent") ?? null,
});

/** The refresh secret leaves as a cookie; only the access token is in the body. */
function sendSession(res: Response, session: IssuedSession, status = 200): void {
  setRefreshCookie(res, session.refreshSecret);
  res.status(status).json({
    accessToken: session.accessToken,
    expiresIn: session.expiresIn,
    tokenType: "Bearer",
  });
}

export async function register(req: Request, res: Response): Promise<void> {
  await authService.register(validatedBody<RegisterBody>(req), contextFrom(req));
  res.status(202).json({ status: "accepted" });
}

export async function verifyEmail(req: Request, res: Response): Promise<void> {
  await authService.verifyEmail(validatedBody<VerifyEmailBody>(req));
  res.json({ status: "ok" });
}

export async function login(req: Request, res: Response): Promise<void> {
  const session = await authService.login(validatedBody<LoginBody>(req), contextFrom(req));
  sendSession(res, session);
}

export async function requestLoginCode(req: Request, res: Response): Promise<void> {
  await authService.requestLoginCode(validatedBody<EmailOnlyBody>(req), contextFrom(req));
  res.status(202).json({ status: "accepted" });
}

export async function verifyLoginCode(req: Request, res: Response): Promise<void> {
  const session = await authService.verifyLoginCode(
    validatedBody<VerifyCodeBody>(req),
    contextFrom(req),
  );
  sendSession(res, session);
}

export async function refresh(req: Request, res: Response): Promise<void> {
  const secret = readRefreshCookie(req);
  if (!secret) throw new UnauthorizedError("No session to refresh");

  try {
    sendSession(res, await authService.refresh(secret));
  } catch (error) {
    // The cookie is worthless now — clear it so the browser stops replaying it
    // on every subsequent attempt.
    clearRefreshCookie(res);
    throw error;
  }
}

export async function logout(req: Request, res: Response): Promise<void> {
  await authService.logout(readRefreshCookie(req));
  clearRefreshCookie(res);
  res.json({ status: "ok" });
}

export async function logoutEverywhere(req: Request, res: Response): Promise<void> {
  if (!req.auth) throw new UnauthorizedError("Authentication required");
  await authService.logoutEverywhere(req.auth.sub);
  clearRefreshCookie(res);
  res.json({ status: "ok" });
}

export async function forgotPassword(req: Request, res: Response): Promise<void> {
  await authService.forgotPassword(validatedBody<EmailOnlyBody>(req), contextFrom(req));
  res.status(202).json({ status: "accepted" });
}

export async function resetPassword(req: Request, res: Response): Promise<void> {
  await authService.resetPassword(validatedBody<ResetPasswordBody>(req));
  clearRefreshCookie(res);
  res.json({ status: "ok" });
}

export async function me(req: Request, res: Response): Promise<void> {
  if (!req.auth) throw new UnauthorizedError("Authentication required");
  res.json(await authService.getCurrentUser(req.auth.sub));
}

export async function logoutOthers(req: Request, res: Response): Promise<void> {
  if (!req.auth) throw new UnauthorizedError("Authentication required");
  const result = await authService.logoutOtherSessions(req.auth.sub, req.auth.sid);
  res.json({ status: "ok", ...result });
}

export async function listSessions(req: Request, res: Response): Promise<void> {
  if (!req.auth) throw new UnauthorizedError("Authentication required");
  const sessions = await authService.listSessions(req.auth.sub, req.auth.sid);
  res.json({ sessions });
}

export async function revokeSession(req: Request, res: Response): Promise<void> {
  if (!req.auth) throw new UnauthorizedError("Authentication required");
  const { sessionId } = validatedParams<SessionIdParams>(req);
  await authService.revokeSession(req.auth.sub, sessionId);
  res.json({ status: "ok" });
}
