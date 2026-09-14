import { Router } from "express";

import { registerRoute } from "../../docs/registry.js";
import { errorResponse, withCommonErrors } from "../../docs/responses.js";
import { strictRateLimiter } from "../../middleware/rate-limit.js";
import { requireAuth } from "../../middleware/require-auth.js";
import { validate } from "../../middleware/validate.js";
import * as controller from "./auth.controller.js";
import * as oauth from "./oauth.controller.js";
import {
  acceptedResponseSchema,
  currentUserSchema,
  emailOnlySchemaBody,
  loginSchemaBody,
  okResponseSchema,
  registerSchemaBody,
  resetPasswordSchemaBody,
  sessionIdParams,
  sessionsEndedSchema,
  sessionListSchema,
  sessionResponseSchema,
  verifyCodeSchemaBody,
  verifyEmailSchemaBody,
} from "./auth.schema.js";

export const authRouter: Router = Router();

const TAGS = ["Auth"];

registerRoute({
  method: "post",
  path: "/auth/register",
  tags: TAGS,
  summary: "Create an account with a password",
  description:
    "Answers 202 whether or not the address is already registered. Reporting " +
    "'email taken' would turn this into a membership oracle anyone could use to " +
    "test addresses; the existing owner is emailed instead.",
  request: { body: registerSchemaBody },
  responses: withCommonErrors({
    202: { description: "Request accepted; check the inbox", schema: acceptedResponseSchema },
    422: errorResponse("The password is too short, or the email is malformed"),
  }),
});
authRouter.post(
  "/register",
  strictRateLimiter,
  validate({ body: registerSchemaBody }),
  controller.register,
);

registerRoute({
  method: "post",
  path: "/auth/verify-email",
  tags: TAGS,
  summary: "Confirm an email address",
  request: { body: verifyEmailSchemaBody },
  responses: withCommonErrors({
    200: { description: "Address confirmed", schema: okResponseSchema },
    401: errorResponse("The link is invalid, spent or expired"),
  }),
});
authRouter.post(
  "/verify-email",
  validate({ body: verifyEmailSchemaBody }),
  controller.verifyEmail,
);

registerRoute({
  method: "post",
  path: "/auth/login",
  tags: TAGS,
  summary: "Sign in with email and password",
  description:
    "Sets the refresh token as an httpOnly cookie scoped to /api/v1/auth and " +
    "returns the access token in the body. Every failure mode shares one message: " +
    "anything more specific tells a stranger whether the address has an account.",
  request: { body: loginSchemaBody },
  responses: withCommonErrors({
    200: { description: "Signed in", schema: sessionResponseSchema },
    401: errorResponse("Email or password is incorrect"),
    429: errorResponse("Locked after five failures in fifteen minutes"),
  }),
});
authRouter.post(
  "/login",
  strictRateLimiter,
  validate({ body: loginSchemaBody }),
  controller.login,
);

registerRoute({
  method: "post",
  path: "/auth/code/request",
  tags: TAGS,
  summary: "Email a six-digit sign-in code",
  description:
    "Doubles as signup: a code verified against an address with no account " +
    "creates one. Always answers 202, for the same reason register does.",
  request: { body: emailOnlySchemaBody },
  responses: withCommonErrors({
    202: { description: "Request accepted", schema: acceptedResponseSchema },
  }),
});
authRouter.post(
  "/code/request",
  strictRateLimiter,
  validate({ body: emailOnlySchemaBody }),
  controller.requestLoginCode,
);

registerRoute({
  method: "post",
  path: "/auth/code/verify",
  tags: TAGS,
  summary: "Exchange a sign-in code for a session",
  description:
    "Creates the account if the address has none, and sets email_verified_at " +
    "either way — holding the code proves the address.",
  request: { body: verifyCodeSchemaBody },
  responses: withCommonErrors({
    200: { description: "Signed in", schema: sessionResponseSchema },
    401: errorResponse("The code is wrong, spent or expired"),
    429: errorResponse("Locked after five failures in fifteen minutes"),
  }),
});
authRouter.post(
  "/code/verify",
  strictRateLimiter,
  validate({ body: verifyCodeSchemaBody }),
  controller.verifyLoginCode,
);

registerRoute({
  method: "post",
  path: "/auth/refresh",
  tags: TAGS,
  summary: "Rotate the refresh token",
  description:
    "Reads the refresh cookie, spends it and issues its successor. Presenting a " +
    "token that was already spent means two parties hold the same secret: the " +
    "whole session is revoked, for both of them.",
  responses: withCommonErrors({
    200: { description: "Rotated", schema: sessionResponseSchema },
    401: errorResponse("No cookie, or the session is expired, revoked or reused"),
  }),
});
authRouter.post("/refresh", controller.refresh);

registerRoute({
  method: "post",
  path: "/auth/logout",
  tags: TAGS,
  summary: "End this session",
  description: "Idempotent — an unknown or already-dead token is still a successful logout.",
  responses: withCommonErrors({
    200: { description: "Session ended", schema: okResponseSchema },
  }),
});
authRouter.post("/logout", controller.logout);

registerRoute({
  method: "post",
  path: "/auth/logout-all",
  tags: TAGS,
  summary: "End every session on every device",
  description:
    "Revokes all families and bumps token_version, so access tokens already " +
    "issued stop working on their next request rather than at their TTL.",
  secured: true,
  responses: withCommonErrors({
    200: { description: "All sessions ended", schema: okResponseSchema },
    401: errorResponse("Authentication required"),
  }),
});
authRouter.post("/logout-all", requireAuth, controller.logoutEverywhere);

registerRoute({
  method: "post",
  path: "/auth/forgot-password",
  tags: TAGS,
  summary: "Email a password reset link",
  description: "Always answers 202; the response must not reveal who has an account.",
  request: { body: emailOnlySchemaBody },
  responses: withCommonErrors({
    202: { description: "Request accepted", schema: acceptedResponseSchema },
  }),
});
authRouter.post(
  "/forgot-password",
  strictRateLimiter,
  validate({ body: emailOnlySchemaBody }),
  controller.forgotPassword,
);

registerRoute({
  method: "post",
  path: "/auth/reset-password",
  tags: TAGS,
  summary: "Set a new password from a reset link",
  description:
    "Also ends every live session. A password change that leaves the attacker's " +
    "session alive achieves nothing.",
  request: { body: resetPasswordSchemaBody },
  responses: withCommonErrors({
    200: { description: "Password changed and all sessions ended", schema: okResponseSchema },
    401: errorResponse("The link is invalid, spent or expired"),
  }),
});
authRouter.post(
  "/reset-password",
  strictRateLimiter,
  validate({ body: resetPasswordSchemaBody }),
  controller.resetPassword,
);

registerRoute({
  method: "post",
  path: "/auth/logout-others",
  tags: TAGS,
  summary: "Sign out every other device, keeping this one",
  description:
    "Revokes every session but the caller's. Deliberately does not bump " +
    "token_version — that would invalidate the caller's own access token too — " +
    "so other devices keep a working access token for at most 15 minutes but " +
    "cannot refresh. Use logout-all when that window matters.",
  secured: true,
  responses: withCommonErrors({
    200: { description: "Other sessions ended", schema: sessionsEndedSchema },
    401: errorResponse("Authentication required"),
  }),
});
authRouter.post("/logout-others", requireAuth, controller.logoutOthers);

registerRoute({
  method: "get",
  path: "/auth/me",
  tags: TAGS,
  summary: "The signed-in account",
  description:
    "The access token carries only a subject id; this returns the profile the " +
    "front end renders a signed-in shell from.",
  secured: true,
  responses: withCommonErrors({
    200: { description: "The current account", schema: currentUserSchema },
    401: errorResponse("Authentication required"),
  }),
});
authRouter.get("/me", requireAuth, controller.me);

registerRoute({
  method: "get",
  path: "/auth/sessions",
  tags: TAGS,
  summary: "List active sessions",
  description: "Reads session rows directly — no scan over the token chain.",
  secured: true,
  responses: withCommonErrors({
    200: {
      description: "Active sessions, most recently used first",
      schema: sessionListSchema,
    },
    401: errorResponse("Authentication required"),
  }),
});
authRouter.get("/sessions", requireAuth, controller.listSessions);

registerRoute({
  method: "delete",
  path: "/auth/sessions/:sessionId",
  tags: TAGS,
  summary: "Sign out one device",
  secured: true,
  request: { params: sessionIdParams },
  responses: withCommonErrors({
    200: { description: "Session ended", schema: okResponseSchema },
    401: errorResponse("Authentication required"),
    404: errorResponse("No such session — also the answer when it belongs to someone else"),
  }),
});
authRouter.delete(
  "/sessions/:sessionId",
  requireAuth,
  validate({ params: sessionIdParams }),
  controller.revokeSession,
);

registerRoute({
  method: "get",
  path: "/auth/oauth/google",
  tags: TAGS,
  summary: "Begin Google sign-in",
  description:
    "Redirects to Google's consent screen with a single-use state value and a " +
    "PKCE challenge. Answers 503 when the server has no Google credentials.",
  responses: withCommonErrors({
    302: { description: "Redirect to Google" },
    503: errorResponse("Google sign-in is not configured on this server"),
  }),
});
authRouter.get("/oauth/google", strictRateLimiter, oauth.startGoogle);

registerRoute({
  method: "get",
  path: "/auth/oauth/google/callback",
  tags: TAGS,
  summary: "Complete Google sign-in",
  description:
    "Verifies the ID token, applies the account-linking rules, and redirects to " +
    "the front end. The session is handed over as the refresh cookie, never in " +
    "the URL — query strings leak through Referer headers, browser history and " +
    "proxy logs. Redirect carries status=ok | cancelled | link_required | error.",
  responses: withCommonErrors({
    302: { description: "Redirect back to the front end" },
    503: errorResponse("Google sign-in is not configured on this server"),
  }),
});
authRouter.get("/oauth/google/callback", oauth.googleCallback);
