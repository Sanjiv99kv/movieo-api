import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { QueryFailedError } from "typeorm";

import { AppDataSource } from "../../src/config/data-source.js";
import { RefreshTokenFamily } from "../../src/modules/auth/refresh-token-family.entity.js";
import { RefreshToken } from "../../src/modules/auth/refresh-token.entity.js";
import { VerificationToken } from "../../src/modules/auth/verification-token.entity.js";
import { User } from "../../src/modules/users/user.entity.js";

/**
 * These assert the *database* enforces the design, not that the application
 * remembers to. Every rule below is one a bug in a service could otherwise
 * violate silently.
 */

const UNIQUE_VIOLATION = "23505";
const NOT_NULL_VIOLATION = "23502";

/** Postgres error details hide behind TypeORM's wrapper. */
function pgError(error: unknown): { code?: string; constraint?: string } {
  const driver: unknown = error instanceof QueryFailedError ? error.driverError : error;
  return driver ?? {};
}

/** `DataSource.query` is typed `any`; give callers real rows. */
async function sql<T>(query: string, params?: unknown[]): Promise<T[]> {
  const rows: T[] = await AppDataSource.query(query, params);
  return rows;
}

async function expectViolation(
  promise: Promise<unknown>,
  code: string,
  constraint?: string,
): Promise<void> {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );

  expect(error, "expected the insert to be rejected").not.toBeNull();
  const pg = pgError(error);
  expect(pg.code).toBe(code);
  if (constraint) expect(pg.constraint).toBe(constraint);
}

function hash(seed: string): Buffer {
  return Buffer.from(seed.padEnd(32, "\0").slice(0, 32), "utf8");
}

const in30Days = () => new Date(Date.now() + 30 * 864e5);

describe("auth schema", () => {
  beforeAll(async () => {
    if (!AppDataSource.isInitialized) await AppDataSource.initialize();
  });

  afterAll(async () => {
    if (AppDataSource.isInitialized) await AppDataSource.destroy();
  });

  beforeEach(async () => {
    // login_attempts and verification_tokens do not cascade from users in every
    // case, so truncate the lot and restart the bigserial.
    await AppDataSource.query(
      `TRUNCATE users, refresh_token_families, refresh_tokens, verification_tokens, login_attempts RESTART IDENTITY CASCADE`,
    );
  });

  const users = () => AppDataSource.getRepository(User);
  const families = () => AppDataSource.getRepository(RefreshTokenFamily);
  const tokens = () => AppDataSource.getRepository(RefreshToken);
  const verifications = () => AppDataSource.getRepository(VerificationToken);

  async function makeUser(email = "reader@example.com"): Promise<User> {
    return users().save(users().create({ email }));
  }

  async function makeFamily(user: User): Promise<RefreshTokenFamily> {
    return families().save(
      families().create({
        userId: user.id,
        lastUsedAt: new Date(),
        absoluteExpiresAt: in30Days(),
      }),
    );
  }

  describe("users.email", () => {
    it("is citext, so the same address in another case is the same account", async () => {
      await makeUser("Reader@Example.com");

      await expectViolation(
        users().save(users().create({ email: "reader@example.com" })),
        UNIQUE_VIOLATION,
        "uq_users_email",
      );
    });

    it("finds a user regardless of the case typed at the login form", async () => {
      await makeUser("reader@example.com");

      const found = await users().findOneBy({ email: "READER@EXAMPLE.COM" });

      expect(found).not.toBeNull();
    });
  });

  describe("verification_tokens", () => {
    it("accepts a login code for an address that has no account yet", async () => {
      // The whole point of making user_id nullable: passwordless signup issues
      // a code before there is anything to point a foreign key at.
      const token = await verifications().save(
        verifications().create({
          userId: null,
          email: "stranger@example.com",
          purpose: "login_code",
          tokenHash: hash("code-1"),
          maxAttempts: 5,
          expiresAt: new Date(Date.now() + 5 * 60_000),
        }),
      );

      expect(token.id).toEqual(expect.any(String));
      expect(token.userId).toBeNull();
    });

    it("still requires the address", async () => {
      await expectViolation(
        sql(
          `INSERT INTO verification_tokens (purpose, token_hash, max_attempts, expires_at)
           VALUES ('login_code', $1, 5, now() + interval '5 minutes')`,
          [hash("code-2")],
        ),
        NOT_NULL_VIOLATION,
      );
    });

    it("lets two users hold the same six digits at once", async () => {
      // Under the old UNIQUE (purpose, token_hash) this was a 500 for whoever
      // requested second. The hash is keyed per address precisely so it is not.
      const base = {
        purpose: "login_code" as const,
        maxAttempts: 5,
        expiresAt: new Date(Date.now() + 5 * 60_000),
      };

      await verifications().save(
        verifications().create({
          ...base,
          email: "a@example.com",
          tokenHash: hash("123456|a"),
        }),
      );
      const second = await verifications().save(
        verifications().create({
          ...base,
          email: "b@example.com",
          tokenHash: hash("123456|b"),
        }),
      );

      expect(second.id).toEqual(expect.any(String));
      expect(await verifications().count()).toBe(2);
    });

    it("keeps consumed and revoked as distinct states", async () => {
      const token = await verifications().save(
        verifications().create({
          email: "a@example.com",
          purpose: "password_reset",
          tokenHash: hash("link"),
          maxAttempts: 1,
          expiresAt: in30Days(),
          revokedAt: new Date(),
        }),
      );

      expect(token.revokedAt).toBeInstanceOf(Date);
      expect(token.consumedAt).toBeNull();
    });
  });

  describe("refresh token chain", () => {
    it("rejects a second token reusing the same hash", async () => {
      const family = await makeFamily(await makeUser());
      const shared = hash("same");

      await tokens().save(
        tokens().create({ familyId: family.id, tokenHash: shared, expiresAt: in30Days() }),
      );

      await expectViolation(
        tokens().save(
          tokens().create({ familyId: family.id, tokenHash: shared, expiresAt: in30Days() }),
        ),
        UNIQUE_VIOLATION,
        "uq_refresh_tokens_token_hash",
      );
    });

    it("refuses to fork the chain when two refreshes race on one token", async () => {
      const family = await makeFamily(await makeUser());
      const first = await tokens().save(
        tokens().create({
          familyId: family.id,
          tokenHash: hash("rt1"),
          expiresAt: in30Days(),
        }),
      );

      await tokens().save(
        tokens().create({
          familyId: family.id,
          tokenHash: hash("rt2"),
          previousId: first.id,
          expiresAt: in30Days(),
        }),
      );

      // The loser of the race: a second successor claiming the same predecessor.
      await expectViolation(
        tokens().save(
          tokens().create({
            familyId: family.id,
            tokenHash: hash("rt2-rival"),
            previousId: first.id,
            expiresAt: in30Days(),
          }),
        ),
        UNIQUE_VIOLATION,
        "uq_refresh_tokens_previous",
      );
    });

    it("takes the whole chain with the family", async () => {
      const family = await makeFamily(await makeUser());
      await tokens().save(
        tokens().create({
          familyId: family.id,
          tokenHash: hash("rt1"),
          expiresAt: in30Days(),
        }),
      );

      await families().delete({ id: family.id });

      expect(await tokens().count()).toBe(0);
    });

    it("takes every session with the user", async () => {
      const user = await makeUser();
      const family = await makeFamily(user);
      await tokens().save(
        tokens().create({
          familyId: family.id,
          tokenHash: hash("rt1"),
          expiresAt: in30Days(),
        }),
      );

      await users().delete({ id: user.id });

      expect(await families().count()).toBe(0);
      expect(await tokens().count()).toBe(0);
    });
  });

  describe("the partial index on live verification tokens", () => {
    it("is keyed on the address and excludes spent tokens", async () => {
      // Asserted against the catalog rather than an EXPLAIN: Postgres will not
      // choose any index on a table this small, so a plan proves nothing.
      const [index] = await sql<{ indexdef: string }>(
        `SELECT indexdef FROM pg_indexes WHERE indexname = 'idx_verification_tokens_live'`,
      );

      expect(index?.indexdef).toContain("(email, purpose)");
      expect(index?.indexdef).toContain("(consumed_at IS NULL) AND (revoked_at IS NULL)");
    });

    it("puts no unique constraint on token_hash", async () => {
      // A unique index here is what made two users sharing six digits collide,
      // and what let a global lookup find any user's live code.
      const indexes = await sql<{ indexdef: string }>(
        `SELECT indexdef FROM pg_indexes WHERE tablename = 'verification_tokens'`,
      );

      const uniqueOnHash = indexes.filter(
        (row) => row.indexdef.includes("UNIQUE") && row.indexdef.includes("token_hash"),
      );

      expect(uniqueOnHash).toEqual([]);
    });
  });
});
