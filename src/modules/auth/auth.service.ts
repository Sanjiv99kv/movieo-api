import type { EntityManager } from "typeorm";

import { AppDataSource } from "../../config/data-source.js";
import { env } from "../../config/env.js";
import { hashRefreshSecret } from "../../lib/crypto.js";
import { deviceLabelFrom } from "../../lib/device.js";
import { describeWait } from "../../lib/duration.js";
import { NotFoundError, TooManyRequestsError, UnauthorizedError } from "../../lib/errors.js";
import * as templates from "../../lib/email-templates.js";
import { getMailer } from "../../lib/mailer.js";
import { burnPasswordTime, hashPassword, verifyPassword } from "../../lib/password.js";
import { User } from "../users/user.entity.js";
import { LoginAttempt, type LoginFailureReason } from "./login-attempt.entity.js";
import { clearFailures, getLockState, recordFailure } from "./lockout.service.js";
import { RefreshTokenFamily } from "./refresh-token-family.entity.js";
import { RefreshToken } from "./refresh-token.entity.js";
import {
  invalidateTokenVersionCache,
  issueToken,
  revokeAllFamilies,
  revokeFamily,
  revokeOtherFamilies,
  signAccessToken,
  startSession,
  type IssuedSession,
} from "./token.service.js";
import { VerificationToken } from "./verification-token.entity.js";
import { consumeSecret, issueSecret } from "./verification.service.js";

export interface RequestContext {
  ip: string | null;
  userAgent: string | null;
}

const sessionContext = (context: RequestContext) => ({
  ip: context.ip,
  userAgent: context.userAgent,
  deviceLabel: deviceLabelFrom(context.userAgent),
});

async function recordAttempt(
  manager: EntityManager,
  params: {
    email: string;
    userId: string | null;
    succeeded: boolean;
    failureReason?: LoginFailureReason;
    context: RequestContext;
  },
): Promise<void> {
  await manager.getRepository(LoginAttempt).insert({
    email: params.email,
    userId: params.userId,
    succeeded: params.succeeded,
    failureReason: params.failureReason ?? null,
    ip: params.context.ip,
    userAgent: params.context.userAgent,
  });
}

// ---------------------------------------------------------------- registration

/**
 * Always reports success, even when the address is already registered.
 *
 * Returning "email taken" would turn this endpoint into a membership oracle:
 * anyone could test addresses to learn who has an account. The existing owner
 * instead gets a mail telling them someone tried, which is information only
 * they can act on.
 */
export async function register(
  input: { email: string; password: string; fullName?: string },
  context: RequestContext,
): Promise<void> {
  await AppDataSource.transaction(async (manager) => {
    const users = manager.getRepository(User);
    const existing = await users.findOne({
      where: { email: input.email },
      select: { id: true, email: true },
    });

    if (existing) {
      await getMailer().send({ to: existing.email, ...templates.duplicateSignup() });
      return;
    }

    const user = await users.save(
      users.create({
        email: input.email,
        passwordHash: await hashPassword(input.password),
        passwordChangedAt: new Date(),
        fullName: input.fullName ?? null,
      }),
    );

    const outcome = await issueSecret(manager, {
      email: user.email,
      purpose: "email_verify",
      userId: user.id,
      ip: context.ip,
    });

    if (outcome.ok) {
      const url = `${env.APP_URL}/verify-email?token=${outcome.issued.secret}&email=${encodeURIComponent(user.email)}`;
      await getMailer().send({ to: user.email, ...templates.verifyEmail({ url }) });
    }
  });
}

export async function verifyEmail(input: { email: string; token: string }): Promise<void> {
  // Returns a verdict instead of throwing inside the transaction: a throw would
  // roll back the failed-attempt counter that consumeSecret just incremented,
  // so a wrong secret would cost the guesser nothing.
  const verified = await AppDataSource.transaction(async (manager) => {
    const outcome = await consumeSecret(manager, {
      email: input.email,
      purpose: "email_verify",
      secret: input.token,
    });
    if (!outcome.ok) return false;

    await manager
      .getRepository(User)
      .update({ email: input.email }, { emailVerifiedAt: new Date() });
    return true;
  });

  if (!verified)
    throw new UnauthorizedError("That confirmation link is invalid or has expired");
}

// ----------------------------------------------------------------------- login

export async function login(
  input: { email: string; password: string },
  context: RequestContext,
): Promise<IssuedSession> {
  const lock = await getLockState(input.email);
  if (lock.locked) {
    await AppDataSource.transaction((manager) =>
      recordAttempt(manager, {
        email: input.email,
        userId: null,
        succeeded: false,
        failureReason: "account_locked",
        context,
      }),
    );
    throw new TooManyRequestsError(
      `Too many failed attempts. Try again in ${describeWait(lock.retryAfterSeconds)}.`,
      { retryAfterSeconds: lock.retryAfterSeconds },
    );
  }

  const users = AppDataSource.getRepository(User);
  const user = await users.findOne({
    where: { email: input.email },
    select: { id: true, email: true, passwordHash: true, status: true, tokenVersion: true },
  });

  const fail = async (reason: LoginFailureReason): Promise<never> => {
    await AppDataSource.transaction((manager) =>
      recordAttempt(manager, {
        email: input.email,
        userId: user?.id ?? null,
        succeeded: false,
        failureReason: reason,
        context,
      }),
    );
    await recordFailure(input.email, context.ip);
    // One message for every failure mode: anything more specific tells a
    // stranger whether the address has an account.
    throw new UnauthorizedError("Email or password is incorrect");
  };

  if (!user?.passwordHash) {
    // Equalise response time so "no such user" is indistinguishable from
    // "wrong password" — otherwise latency alone enumerates the customer list.
    await burnPasswordTime();
    return fail(user ? "bad_password" : "no_such_user");
  }

  if (!(await verifyPassword(user.passwordHash, input.password))) {
    return fail("bad_password");
  }

  if (user.status !== "active") return fail("account_suspended");

  return completeLogin(user.id, input.email, context);
}

/**
 * The shared tail of a federated sign-in. Split from completeLogin only so the
 * OAuth module can reach it without importing the password flow.
 */
export function completeFederatedLogin(
  userId: string,
  email: string,
  context: RequestContext,
): Promise<IssuedSession> {
  return completeLogin(userId, email, context);
}

/** The shared tail of every successful sign-in, whichever door was used. */
async function completeLogin(
  userId: string,
  email: string,
  context: RequestContext,
): Promise<IssuedSession> {
  const session = await AppDataSource.transaction(async (manager) => {
    const users = manager.getRepository(User);
    await users.update({ id: userId }, { lastLoginAt: new Date(), failedLoginCount: 0 });

    const user = await users.findOneOrFail({ where: { id: userId } });
    const issued = await startSession(manager, user, sessionContext(context));

    await recordAttempt(manager, { email, userId, succeeded: true, context });
    return issued;
  });

  await clearFailures(email, context.ip);
  return session;
}

// ------------------------------------------------------------------ login code

/**
 * Always reports success. The response must not tell a stranger which addresses
 * have accounts — and because this flow doubles as signup, "no account" is not
 * an error condition in the first place.
 */
export async function requestLoginCode(
  input: { email: string },
  context: RequestContext,
): Promise<void> {
  await AppDataSource.transaction(async (manager) => {
    const user = await manager
      .getRepository(User)
      .findOne({ where: { email: input.email }, select: { id: true, status: true } });

    if (user && user.status !== "active") return;

    const outcome = await issueSecret(manager, {
      email: input.email,
      purpose: "login_code",
      userId: user?.id ?? null,
      ip: context.ip,
    });

    if (!outcome.ok) return;

    await getMailer().send({
      to: input.email,
      ...templates.loginCode({ code: outcome.issued.secret }),
    });
  });
}

/**
 * Verifying a code both signs in and signs up: receiving it proves the address,
 * so an account is created if there is none, and `email_verified_at` is set
 * either way.
 */
export async function verifyLoginCode(
  input: { email: string; code: string },
  context: RequestContext,
): Promise<IssuedSession> {
  const lock = await getLockState(input.email);
  if (lock.locked) {
    throw new TooManyRequestsError(
      `Too many failed attempts. Try again in ${describeWait(lock.retryAfterSeconds)}.`,
      { retryAfterSeconds: lock.retryAfterSeconds },
    );
  }

  const userId = await AppDataSource.transaction(async (manager) => {
    const outcome = await consumeSecret(manager, {
      email: input.email,
      purpose: "login_code",
      secret: input.code,
    });

    if (!outcome.ok) {
      const reason: LoginFailureReason =
        outcome.reason === "expired" ? "code_expired" : "bad_code";
      await recordAttempt(manager, {
        email: input.email,
        userId: null,
        succeeded: false,
        failureReason: reason,
        context,
      });
      return null;
    }

    const users = manager.getRepository(User);
    const existing = await users.findOne({
      where: { email: input.email },
      select: { id: true, status: true },
    });

    if (existing) {
      if (existing.status !== "active") return null;
      // Holding the code proves the address, so verification is a side effect.
      await users.update({ id: existing.id }, { emailVerifiedAt: new Date() });
      // Backfill the token now that there is a row to point at.
      await manager
        .getRepository(VerificationToken)
        .update({ id: outcome.token.id }, { userId: existing.id });
      return existing.id;
    }

    const created = await users.save(
      users.create({ email: input.email, emailVerifiedAt: new Date() }),
    );
    await manager
      .getRepository(VerificationToken)
      .update({ id: outcome.token.id }, { userId: created.id });
    return created.id;
  });

  if (!userId) {
    await recordFailure(input.email, context.ip);
    throw new UnauthorizedError("That code is invalid or has expired");
  }

  return completeLogin(userId, input.email, context);
}

// --------------------------------------------------------------------- refresh

/**
 * Spends a refresh token and returns its successor.
 *
 * Presenting a token whose `used_at` is already set means two parties hold the
 * same secret. The server cannot tell the thief from the victim, so it ends the
 * session for both — that is the point of rotation, not a side effect.
 */
type RefreshOutcome =
  | { kind: "ok"; session: IssuedSession }
  | { kind: "invalid" }
  | { kind: "reuse"; familyId: string; userId: string }
  | { kind: "inactive"; familyId: string };

export async function refresh(secret: string): Promise<IssuedSession> {
  // The inspection runs in its own transaction and *returns* its verdict rather
  // than throwing it. Revoking inside a transaction that then throws would roll
  // the revocation straight back — the reuse would be detected and then
  // silently forgiven, which is worse than not checking at all.
  const outcome = await AppDataSource.transaction<RefreshOutcome>(async (manager) => {
    const tokens = manager.getRepository(RefreshToken);
    const now = new Date();

    const token = await tokens
      .createQueryBuilder("token")
      .setLock("pessimistic_write")
      .where("token.token_hash = :hash", { hash: hashRefreshSecret(secret) })
      .getOne();
    if (!token) return { kind: "invalid" };

    const families = manager.getRepository(RefreshTokenFamily);
    const family = await families.findOne({ where: { id: token.familyId } });
    if (!family) return { kind: "invalid" };

    if (token.usedAt) return { kind: "reuse", familyId: family.id, userId: family.userId };

    if (family.revokedAt || family.absoluteExpiresAt <= now || token.expiresAt <= now) {
      return { kind: "invalid" };
    }

    const user = await manager
      .getRepository(User)
      .findOneOrFail({ where: { id: family.userId } });
    if (user.status !== "active") return { kind: "inactive", familyId: family.id };

    await tokens.update({ id: token.id }, { usedAt: now });
    const nextSecret = await issueToken(manager, family.id, token.id);
    await families.update({ id: family.id }, { lastUsedAt: now });

    return {
      kind: "ok",
      session: {
        accessToken: signAccessToken(user, family.id),
        refreshSecret: nextSecret,
        familyId: family.id,
        expiresIn: env.ACCESS_TOKEN_TTL_SECONDS,
      },
    };
  });

  if (outcome.kind === "ok") return outcome.session;

  if (outcome.kind === "reuse") {
    // Two parties hold this secret and the server cannot tell which is which,
    // so the session ends for both — including the honest one's live token.
    await AppDataSource.transaction((manager) =>
      revokeFamily(manager, outcome.familyId, "reuse_detected"),
    );
    await invalidateTokenVersionCache(outcome.userId);
    throw new UnauthorizedError(
      "This session was ended because its refresh token was used twice. Please sign in again.",
    );
  }

  if (outcome.kind === "inactive") {
    await AppDataSource.transaction((manager) =>
      revokeFamily(manager, outcome.familyId, "admin"),
    );
    throw new UnauthorizedError("This account is not active");
  }

  throw new UnauthorizedError("Session expired. Please sign in again.");
}

// ---------------------------------------------------------------------- logout

/** Idempotent: an unknown or already-dead token is still a successful logout. */
export async function logout(secret: string | undefined): Promise<void> {
  if (!secret) return;

  await AppDataSource.transaction(async (manager) => {
    const token = await manager
      .getRepository(RefreshToken)
      .findOne({ where: { tokenHash: hashRefreshSecret(secret) } });
    if (!token) return;
    await revokeFamily(manager, token.familyId, "logout");
  });
}

export async function logoutEverywhere(userId: string): Promise<void> {
  await AppDataSource.transaction(async (manager) => {
    await revokeAllFamilies(manager, userId, "logout_all");
    await manager.getRepository(User).increment({ id: userId }, "tokenVersion", 1);
  });
  // Access tokens already issued die with the bumped version, not on TTL.
  await invalidateTokenVersionCache(userId);
}

/**
 * Signs out every other device and leaves this one alone.
 *
 * Deliberately does not bump `token_version`: that is the one lever which
 * reaches access tokens, and pulling it would invalidate the caller's own token
 * along with everybody else's. The other devices therefore keep a working
 * access token until it expires — at most 15 minutes — but cannot refresh, so
 * they cannot outlive it. Use logout-everywhere when that window matters.
 */
export async function logoutOtherSessions(
  userId: string,
  currentFamilyId: string,
): Promise<{ endedSessions: number }> {
  const endedSessions = await AppDataSource.transaction((manager) =>
    revokeOtherFamilies(manager, userId, currentFamilyId, "logout_all"),
  );

  return { endedSessions };
}

// ------------------------------------------------------------------- passwords

export async function forgotPassword(
  input: { email: string },
  context: RequestContext,
): Promise<void> {
  await AppDataSource.transaction(async (manager) => {
    const user = await manager
      .getRepository(User)
      .findOne({ where: { email: input.email }, select: { id: true, email: true } });

    // Silence for an unknown address, and the same 200 either way.
    if (!user) return;

    const outcome = await issueSecret(manager, {
      email: user.email,
      purpose: "password_reset",
      userId: user.id,
      ip: context.ip,
    });
    if (!outcome.ok) return;

    const url = `${env.APP_URL}/reset-password?token=${outcome.issued.secret}&email=${encodeURIComponent(user.email)}`;
    await getMailer().send({ to: user.email, ...templates.passwordReset({ url }) });
  });
}

/**
 * A reset also ends every live session. A password change that leaves the
 * attacker's session alive achieves nothing.
 */
export async function resetPassword(input: {
  email: string;
  token: string;
  password: string;
}): Promise<void> {
  // Same reason as verifyEmail: throwing in here would undo the attempt count.
  const userId = await AppDataSource.transaction<string | null>(async (manager) => {
    const outcome = await consumeSecret(manager, {
      email: input.email,
      purpose: "password_reset",
      secret: input.token,
    });
    if (!outcome.ok) return null;

    const users = manager.getRepository(User);
    const user = await users.findOne({ where: { email: input.email }, select: { id: true } });
    if (!user) return null;

    await users.update(
      { id: user.id },
      {
        passwordHash: await hashPassword(input.password),
        passwordChangedAt: new Date(),
        lockedUntil: null,
        failedLoginCount: 0,
      },
    );
    await users.increment({ id: user.id }, "tokenVersion", 1);
    await revokeAllFamilies(manager, user.id, "password_change");

    return user.id;
  });

  if (!userId) throw new UnauthorizedError("That reset link is invalid or has expired");

  await invalidateTokenVersionCache(userId);
  await clearFailures(input.email, null);
}

// ------------------------------------------------------------------- identity

export interface CurrentUser {
  id: string;
  email: string;
  fullName: string | null;
  emailVerified: boolean;
  createdAt: Date;
}

/**
 * The access token carries only `sub` — deliberately, since a JWT is a bearer
 * credential and not a place to cache a profile that can change. The UI asks
 * for the rest here.
 */
export async function getCurrentUser(userId: string): Promise<CurrentUser> {
  const user = await AppDataSource.getRepository(User).findOne({ where: { id: userId } });
  if (!user || user.status !== "active") {
    throw new UnauthorizedError("This account is no longer active");
  }

  return {
    id: user.id,
    email: user.email,
    fullName: user.fullName,
    emailVerified: user.emailVerifiedAt !== null,
    createdAt: user.createdAt,
  };
}

// -------------------------------------------------------------------- sessions

export interface SessionSummary {
  id: string;
  deviceLabel: string | null;
  ip: string | null;
  createdAt: Date;
  lastUsedAt: Date;
  current: boolean;
}

/** Reads families alone — the whole payoff of splitting them from the chain. */
export async function listSessions(
  userId: string,
  currentFamilyId: string,
): Promise<SessionSummary[]> {
  const families = await AppDataSource.getRepository(RefreshTokenFamily).find({
    where: { userId },
    order: { lastUsedAt: "DESC" },
  });

  return families
    .filter((family) => !family.revokedAt && family.absoluteExpiresAt > new Date())
    .map((family) => ({
      id: family.id,
      deviceLabel: family.deviceLabel,
      ip: family.ip,
      createdAt: family.createdAt,
      lastUsedAt: family.lastUsedAt,
      current: family.id === currentFamilyId,
    }));
}

export async function revokeSession(userId: string, sessionId: string): Promise<void> {
  const family = await AppDataSource.getRepository(RefreshTokenFamily).findOne({
    where: { id: sessionId },
  });

  // Same response whether it never existed or belongs to someone else: a 404
  // that distinguishes them lets a user probe for other people's session ids.
  if (!family || family.userId !== userId) {
    throw new NotFoundError("No such session");
  }

  await AppDataSource.transaction((manager) => revokeFamily(manager, sessionId, "logout"));
}
