import type { EntityManager } from "typeorm";

import {
  generateLinkSecret,
  generateLoginCode,
  hashVerificationSecret,
  secretsMatch,
} from "../../lib/crypto.js";
import { VerificationToken, type VerificationPurpose } from "./verification-token.entity.js";

/** Per the design: 6-digit codes get five tries, links get one. */
const POLICY: Record<
  VerificationPurpose,
  { ttlMs: number; maxAttempts: number; code: boolean }
> = {
  login_code: { ttlMs: 5 * 60_000, maxAttempts: 5, code: true },
  email_verify: { ttlMs: 24 * 3_600_000, maxAttempts: 1, code: false },
  password_reset: { ttlMs: 60 * 60_000, maxAttempts: 1, code: false },
  email_change: { ttlMs: 60 * 60_000, maxAttempts: 1, code: false },
};

const RESEND_COOLDOWN_MS = 60_000;

export interface IssuedSecret {
  /** The plaintext to put in the email. Never stored. */
  secret: string;
  token: VerificationToken;
}

export type IssueOutcome =
  | { ok: true; issued: IssuedSecret }
  | { ok: false; reason: "cooldown"; retryAfterSeconds: number };

/**
 * Issues a secret for an address, superseding any live one for the same
 * purpose. Two live reset links is two chances for an attacker, so the previous
 * is revoked rather than left to expire.
 */
export async function issueSecret(
  manager: EntityManager,
  params: {
    email: string;
    purpose: VerificationPurpose;
    userId?: string | null;
    newEmail?: string | null;
    ip?: string | null;
  },
): Promise<IssueOutcome> {
  const repo = manager.getRepository(VerificationToken);
  const policy = POLICY[params.purpose];
  const now = new Date();

  const live = await repo
    .createQueryBuilder("token")
    .where("token.email = :email AND token.purpose = :purpose", params)
    .andWhere("token.consumed_at IS NULL AND token.revoked_at IS NULL")
    .andWhere("token.expires_at > :now", { now })
    .orderBy("token.created_at", "DESC")
    .getOne();

  if (live?.nextResendAt && live.nextResendAt > now) {
    return {
      ok: false,
      reason: "cooldown",
      retryAfterSeconds: Math.ceil((live.nextResendAt.getTime() - now.getTime()) / 1000),
    };
  }

  const resendCount = live ? live.resendCount + 1 : 0;

  if (live) {
    await repo.update({ id: live.id }, { revokedAt: now });
  }

  const secret = policy.code ? generateLoginCode() : generateLinkSecret();

  const token = await repo.save(
    repo.create({
      userId: params.userId ?? null,
      email: params.email,
      purpose: params.purpose,
      tokenHash: hashVerificationSecret(params.email, params.purpose, secret),
      newEmail: params.newEmail ?? null,
      maxAttempts: policy.maxAttempts,
      resendCount,
      nextResendAt: new Date(now.getTime() + RESEND_COOLDOWN_MS),
      expiresAt: new Date(now.getTime() + policy.ttlMs),
      createdIp: params.ip ?? null,
    }),
  );

  return { ok: true, issued: { secret, token } };
}

export type ConsumeOutcome =
  | { ok: true; token: VerificationToken }
  | { ok: false; reason: "not_found" | "expired" | "attempts_exhausted" | "mismatch" };

/**
 * Verifies a secret against a stated address.
 *
 * The lookup is keyed on `(email, purpose)` and never on the hash alone. A
 * global lookup would mean an attacker guessing six digits at random need not
 * target anyone in particular — any live code would log them in as whoever
 * holds it, and per-email and per-IP rate limits never see that attack.
 */
export async function consumeSecret(
  manager: EntityManager,
  params: { email: string; purpose: VerificationPurpose; secret: string },
): Promise<ConsumeOutcome> {
  const repo = manager.getRepository(VerificationToken);
  const now = new Date();

  const token = await repo
    .createQueryBuilder("token")
    .setLock("pessimistic_write")
    .where("token.email = :email AND token.purpose = :purpose", params)
    .andWhere("token.consumed_at IS NULL AND token.revoked_at IS NULL")
    .orderBy("token.created_at", "DESC")
    .getOne();

  if (!token) return { ok: false, reason: "not_found" };
  if (token.expiresAt <= now) return { ok: false, reason: "expired" };
  if (token.attemptCount >= token.maxAttempts) {
    return { ok: false, reason: "attempts_exhausted" };
  }

  const expected = hashVerificationSecret(params.email, params.purpose, params.secret);

  if (!secretsMatch(token.tokenHash, expected)) {
    await repo.increment({ id: token.id }, "attemptCount", 1);
    // Burning the last attempt kills the token, so a guesser cannot keep trying
    // against the same issued code.
    if (token.attemptCount + 1 >= token.maxAttempts) {
      await repo.update({ id: token.id }, { revokedAt: now });
    }
    return { ok: false, reason: "mismatch" };
  }

  await repo.update({ id: token.id }, { consumedAt: now });
  token.consumedAt = now;

  return { ok: true, token };
}
