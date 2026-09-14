import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";

import { env } from "../config/env.js";

/** 32 bytes of CSPRNG, base64url — 43 characters. */
export function generateRefreshSecret(): string {
  return randomBytes(32).toString("base64url");
}

/**
 * Plain SHA-256 is right for refresh tokens: the input is already 32 random
 * bytes, so there is no low-entropy secret for an attacker to grind on, and
 * this runs on every single refresh. Argon2 here would buy nothing and cost
 * latency on the hot path.
 */
export function hashRefreshSecret(secret: string): Buffer {
  return createHash("sha256").update(secret).digest();
}

/** A link secret: long enough that guessing is not a strategy. */
export function generateLinkSecret(): string {
  return randomBytes(32).toString("base64url");
}

/** Six digits, uniformly distributed — randomInt is rejection-sampled. */
export function generateLoginCode(): string {
  return randomInt(0, 1_000_000).toString().padStart(6, "0");
}

/**
 * Verification secrets are keyed, not merely digested.
 *
 * A 6-digit code has 10^6 values, so a bare SHA-256 of it is reversible with a
 * table anyone can build in seconds. Keying with a server-side secret puts a
 * leaked table out of reach, and mixing in the address and purpose means two
 * users holding the same six digits produce different rows — which is why this
 * column carries no unique index.
 */
export function hashVerificationSecret(
  email: string,
  purpose: string,
  secret: string,
): Buffer {
  return createHmac("sha256", env.VERIFICATION_TOKEN_KEY)
    .update(`${email.toLowerCase()}|${purpose}|${secret}`)
    .digest();
}

/** Constant-time compare that tolerates length mismatch without leaking it. */
export function secretsMatch(a: Buffer, b: Buffer): boolean {
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}
