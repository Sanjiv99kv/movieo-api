import { redis } from "../../config/redis.js";

/**
 * 5 failures in 15 minutes locks the account for 15 minutes.
 *
 * Counted in Redis because it is the hot path and the data is disposable;
 * `login_attempts` is the durable record the portal reads. Both an email key
 * and an IP key are tracked — rate-limiting on either alone is trivially
 * sidestepped by varying the other.
 */
const WINDOW_SECONDS = 15 * 60;
const MAX_FAILURES = 5;
const LOCK_SECONDS = 15 * 60;

const failureKey = (scope: "email" | "ip", value: string): string =>
  `auth:fail:${scope}:${value.toLowerCase()}`;
const lockKey = (email: string): string => `auth:lock:${email.toLowerCase()}`;

export interface LockState {
  locked: boolean;
  retryAfterSeconds: number;
}

export async function getLockState(email: string): Promise<LockState> {
  const ttl = await redis.ttl(lockKey(email));
  return ttl > 0
    ? { locked: true, retryAfterSeconds: ttl }
    : { locked: false, retryAfterSeconds: 0 };
}

/** Returns the lock state *after* this failure is counted. */
export async function recordFailure(email: string, ip: string | null): Promise<LockState> {
  const keys = [failureKey("email", email), ...(ip ? [failureKey("ip", ip)] : [])];

  const pipeline = redis.pipeline();
  for (const key of keys) {
    pipeline.incr(key);
    pipeline.expire(key, WINDOW_SECONDS);
  }
  const results = await pipeline.exec();

  const counts = (results ?? [])
    .filter((_, index) => index % 2 === 0)
    .map(([, value]) => Number(value ?? 0));

  if (counts.some((count) => count >= MAX_FAILURES)) {
    await redis.set(lockKey(email), "1", "EX", LOCK_SECONDS);
    return { locked: true, retryAfterSeconds: LOCK_SECONDS };
  }

  return { locked: false, retryAfterSeconds: 0 };
}

/** A successful login clears the counters for that address. */
export async function clearFailures(email: string, ip: string | null): Promise<void> {
  const keys = [
    failureKey("email", email),
    lockKey(email),
    ...(ip ? [failureKey("ip", ip)] : []),
  ];
  await redis.del(...keys);
}
