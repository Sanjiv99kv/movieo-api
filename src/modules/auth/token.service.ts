import jwt from "jsonwebtoken";
import type { EntityManager } from "typeorm";

import { AppDataSource } from "../../config/data-source.js";
import { env } from "../../config/env.js";
import { redis } from "../../config/redis.js";
import { generateRefreshSecret, hashRefreshSecret } from "../../lib/crypto.js";
import { UnauthorizedError } from "../../lib/errors.js";
import { User } from "../users/user.entity.js";
import { RefreshTokenFamily, type FamilyRevokeReason } from "./refresh-token-family.entity.js";
import { RefreshToken } from "./refresh-token.entity.js";

const DAY_MS = 86_400_000;
const TV_CACHE_PREFIX = "user:tv:";
const TV_CACHE_TTL_SECONDS = 3_600;

export interface AccessClaims {
  sub: string;
  sid: string;
  tv: number;
  roles: RoleClaim[];
}

/** Venue-scoped: `c` is the cinema id, absent for a global grant. */
export interface RoleClaim {
  k: string;
  c?: string;
}

export interface IssuedSession {
  accessToken: string;
  refreshSecret: string;
  familyId: string;
  expiresIn: number;
}

export interface SessionContext {
  userAgent: string | null;
  ip: string | null;
  deviceLabel: string | null;
}

export function signAccessToken(
  user: Pick<User, "id" | "tokenVersion">,
  familyId: string,
  roles: RoleClaim[] = [],
): string {
  const claims: AccessClaims = { sub: user.id, sid: familyId, tv: user.tokenVersion, roles };

  return jwt.sign(claims, env.JWT_SECRET, {
    algorithm: "HS256",
    expiresIn: env.ACCESS_TOKEN_TTL_SECONDS,
    jwtid: crypto.randomUUID(),
    issuer: "movieo-api",
  });
}

export function verifyAccessToken(token: string): AccessClaims {
  try {
    const decoded = jwt.verify(token, env.JWT_SECRET, {
      algorithms: ["HS256"],
      issuer: "movieo-api",
    });
    if (typeof decoded === "string") throw new UnauthorizedError("Malformed access token");
    return decoded as unknown as AccessClaims;
  } catch (error) {
    if (error instanceof UnauthorizedError) throw error;
    throw new UnauthorizedError("Access token is invalid or has expired");
  }
}

/**
 * `token_version` is read on every authenticated request, so it is cached.
 * Postgres remains the source of truth; Redis only saves the round trip.
 */
export async function getCachedTokenVersion(userId: string): Promise<number | null> {
  const cached = await redis.get(`${TV_CACHE_PREFIX}${userId}`);
  if (cached !== null) return Number(cached);

  const user = await AppDataSource.getRepository(User).findOne({
    where: { id: userId },
    select: { id: true, tokenVersion: true },
  });
  if (!user) return null;

  await redis.set(
    `${TV_CACHE_PREFIX}${userId}`,
    String(user.tokenVersion),
    "EX",
    TV_CACHE_TTL_SECONDS,
  );
  return user.tokenVersion;
}

/** Called after any bump, so the next request sees the new value immediately. */
export async function invalidateTokenVersionCache(userId: string): Promise<void> {
  await redis.del(`${TV_CACHE_PREFIX}${userId}`);
}

/** Opens a session: one family, and the first token in its chain. */
export async function startSession(
  manager: EntityManager,
  user: User,
  context: SessionContext,
): Promise<IssuedSession> {
  const now = Date.now();

  const family = await manager.getRepository(RefreshTokenFamily).save(
    manager.getRepository(RefreshTokenFamily).create({
      userId: user.id,
      deviceLabel: context.deviceLabel,
      userAgent: context.userAgent,
      ip: context.ip,
      lastUsedAt: new Date(now),
      absoluteExpiresAt: new Date(now + env.SESSION_ABSOLUTE_TTL_DAYS * DAY_MS),
    }),
  );

  const refreshSecret = await issueToken(manager, family.id, null);

  return {
    accessToken: signAccessToken(user, family.id),
    refreshSecret,
    familyId: family.id,
    expiresIn: env.ACCESS_TOKEN_TTL_SECONDS,
  };
}

async function issueToken(
  manager: EntityManager,
  familyId: string,
  previousId: string | null,
): Promise<string> {
  const secret = generateRefreshSecret();

  await manager.getRepository(RefreshToken).insert({
    familyId,
    previousId,
    tokenHash: hashRefreshSecret(secret),
    expiresAt: new Date(Date.now() + env.REFRESH_TOKEN_TTL_DAYS * DAY_MS),
  });

  return secret;
}

export async function revokeFamily(
  manager: EntityManager,
  familyId: string,
  reason: FamilyRevokeReason,
): Promise<void> {
  // Guarded on revoked_at IS NULL so re-revoking never overwrites the original
  // reason — "reuse_detected" must not be relabelled "logout" by a later call.
  await manager
    .createQueryBuilder()
    .update(RefreshTokenFamily)
    .set({ revokedAt: new Date(), revokedReason: reason })
    .where("id = :familyId AND revoked_at IS NULL", { familyId })
    .execute();
}

/** Every session except the one making the request. */
export async function revokeOtherFamilies(
  manager: EntityManager,
  userId: string,
  keepFamilyId: string,
  reason: FamilyRevokeReason,
): Promise<number> {
  const result = await manager
    .createQueryBuilder()
    .update(RefreshTokenFamily)
    .set({ revokedAt: new Date(), revokedReason: reason })
    .where("user_id = :userId AND id != :keepFamilyId AND revoked_at IS NULL", {
      userId,
      keepFamilyId,
    })
    .execute();

  return result.affected ?? 0;
}

export async function revokeAllFamilies(
  manager: EntityManager,
  userId: string,
  reason: FamilyRevokeReason,
): Promise<void> {
  await manager
    .createQueryBuilder()
    .update(RefreshTokenFamily)
    .set({ revokedAt: new Date(), revokedReason: reason })
    .where("user_id = :userId AND revoked_at IS NULL", { userId })
    .execute();
}

export { issueToken };
