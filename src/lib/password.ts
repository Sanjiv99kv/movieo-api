import { Algorithm, hash, verify } from "@node-rs/argon2";

/** OWASP's argon2id baseline. Stored in the PHC string, so raising them later
 * is a re-hash on next login rather than a migration. */
const ARGON2_OPTIONS = {
  algorithm: Algorithm.Argon2id,
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
} as const;

export function hashPassword(plain: string): Promise<string> {
  return hash(plain, ARGON2_OPTIONS);
}

export async function verifyPassword(digest: string, plain: string): Promise<boolean> {
  try {
    return await verify(digest, plain, ARGON2_OPTIONS);
  } catch {
    // A malformed stored hash is a failed login, not a 500.
    return false;
  }
}

/**
 * A real argon2id hash of a value nobody knows, verified against when the email
 * matches no user. Without it, "unknown address" returns in a millisecond while
 * "wrong password" takes ~50ms, and response time alone enumerates the customer
 * list.
 */
let dummyDigest: Promise<string> | null = null;

export async function burnPasswordTime(): Promise<void> {
  dummyDigest ??= hashPassword("movieo-timing-equaliser");
  await verifyPassword(await dummyDigest, "definitely-not-the-password");
}
