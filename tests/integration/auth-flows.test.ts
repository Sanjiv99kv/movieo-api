import type { Express } from "express";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../../src/app.js";
import { AppDataSource } from "../../src/config/data-source.js";
import { connectRedis, disconnectRedis, redis } from "../../src/config/redis.js";
import { MemoryMailer, setMailer } from "../../src/lib/mailer.js";
import { clearFailures } from "../../src/modules/auth/lockout.service.js";
import { RefreshTokenFamily } from "../../src/modules/auth/refresh-token-family.entity.js";
import { User } from "../../src/modules/users/user.entity.js";

const mailer = new MemoryMailer();
let app: Express;

const REFRESH_COOKIE = "movieo_refresh";

/** supertest gives raw Set-Cookie strings; pull one cookie's value out. */
function setCookies(res: request.Response): string[] {
  const raw: unknown = res.headers["set-cookie"];
  if (Array.isArray(raw)) return raw as string[];
  return typeof raw === "string" ? [raw] : [];
}

function cookieValue(res: request.Response, name: string): string | undefined {
  const hit = setCookies(res).find((cookie) => cookie.startsWith(`${name}=`));
  const value = hit?.split(";")[0]?.slice(name.length + 1);
  return value === "" ? undefined : value;
}

const asCookie = (secret: string): string => `${REFRESH_COOKIE}=${secret}`;

/** Pulls the 6-digit code or link token out of whatever was "emailed". */
function secretFor(email: string, kind: "code" | "token"): string {
  const sent = mailer.lastTo(email);
  if (!sent) throw new Error(`no email sent to ${email}`);
  // Read the plain-text part: it carries the same secret as the HTML and is
  // not littered with escaped markup.
  const match =
    kind === "code"
      ? /\b(\d{6})\b/.exec(`${sent.subject} ${sent.text}`)
      : /token=([A-Za-z0-9_-]+)/.exec(sent.text);
  if (!match?.[1]) throw new Error(`no ${kind} in email to ${email}: ${sent.text}`);
  return match[1];
}

describe("auth flows", () => {
  beforeAll(async () => {
    setMailer(mailer);
    if (!AppDataSource.isInitialized) await AppDataSource.initialize();
    await connectRedis();
    app = createApp();
  });

  afterAll(async () => {
    if (AppDataSource.isInitialized) await AppDataSource.destroy();
    await disconnectRedis();
  });

  beforeEach(async () => {
    mailer.clear();
    await AppDataSource.query(
      `TRUNCATE users, refresh_token_families, refresh_tokens, verification_tokens, login_attempts RESTART IDENTITY CASCADE`,
    );
    await redis.flushdb();
  });

  const credentials = { email: "viewer@example.com", password: "a-long-enough-password" };

  async function registerAndVerify(): Promise<void> {
    await request(app).post("/api/v1/auth/register").send(credentials).expect(202);
    await request(app)
      .post("/api/v1/auth/verify-email")
      .send({ email: credentials.email, token: secretFor(credentials.email, "token") })
      .expect(200);
  }

  async function signIn(): Promise<{ accessToken: string; refreshSecret: string }> {
    const res = await request(app).post("/api/v1/auth/login").send(credentials).expect(200);
    const refreshSecret = cookieValue(res, REFRESH_COOKIE);
    if (!refreshSecret) throw new Error("login did not set a refresh cookie");
    return { accessToken: res.body.accessToken as string, refreshSecret };
  }

  describe("registration", () => {
    it("creates an unverified account and emails a confirmation link", async () => {
      await request(app).post("/api/v1/auth/register").send(credentials).expect(202);

      const user = await AppDataSource.getRepository(User).findOneByOrFail({
        email: credentials.email,
      });
      expect(user.emailVerifiedAt).toBeNull();
      expect(mailer.lastTo(credentials.email)?.subject).toContain("Confirm");
    });

    it("does not reveal that an address is already taken", async () => {
      await request(app).post("/api/v1/auth/register").send(credentials).expect(202);
      mailer.clear();

      const second = await request(app)
        .post("/api/v1/auth/register")
        .send({ ...credentials, password: "a-completely-different-one" })
        .expect(202);

      // Same status and body as a fresh signup...
      expect(second.body).toEqual({ status: "accepted" });
      // ...and no second account.
      expect(
        await AppDataSource.getRepository(User).countBy({ email: credentials.email }),
      ).toBe(1);
      // The owner is told instead, which only they can act on.
      expect(mailer.lastTo(credentials.email)?.subject).toContain("Someone tried");
    });

    it("rejects a password under ten characters", async () => {
      const res = await request(app)
        .post("/api/v1/auth/register")
        .send({ email: "short@example.com", password: "abc123" })
        .expect(422);

      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    });

    it("confirms the address with the emailed link", async () => {
      await registerAndVerify();

      const user = await AppDataSource.getRepository(User).findOneByOrFail({
        email: credentials.email,
      });
      expect(user.emailVerifiedAt).toBeInstanceOf(Date);
    });

    it("refuses to spend the same confirmation link twice", async () => {
      await registerAndVerify();

      await request(app)
        .post("/api/v1/auth/verify-email")
        .send({ email: credentials.email, token: secretFor(credentials.email, "token") })
        .expect(401);
    });
  });

  describe("password login", () => {
    it("returns an access token and sets an httpOnly refresh cookie", async () => {
      await registerAndVerify();

      const res = await request(app).post("/api/v1/auth/login").send(credentials).expect(200);

      expect(res.body.tokenType).toBe("Bearer");
      expect(res.body.accessToken).toEqual(expect.any(String));
      // The refresh secret must never be readable by page scripts.
      expect(JSON.stringify(res.body)).not.toContain(cookieValue(res, REFRESH_COOKIE) ?? "??");

      const cookie = setCookies(res).find((c) => c.startsWith(REFRESH_COOKIE));
      expect(cookie).toContain("HttpOnly");
      expect(cookie).toContain("Path=/api/v1/auth");
    });

    it("gives the same answer for a wrong password and an unknown address", async () => {
      await registerAndVerify();

      const wrongPassword = await request(app)
        .post("/api/v1/auth/login")
        .send({ ...credentials, password: "not-the-right-password" })
        .expect(401);

      const unknownUser = await request(app)
        .post("/api/v1/auth/login")
        .send({ email: "nobody@example.com", password: "not-the-right-password" })
        .expect(401);

      expect(wrongPassword.body.error.message).toBe(unknownUser.body.error.message);
      expect(wrongPassword.body.error.code).toBe(unknownUser.body.error.code);
    });

    it("locks the account after five failures and says when to come back", async () => {
      await registerAndVerify();

      for (let attempt = 0; attempt < 5; attempt += 1) {
        await request(app)
          .post("/api/v1/auth/login")
          .send({ ...credentials, password: "wrong-password-here" })
          .expect(401);
      }

      const locked = await request(app)
        .post("/api/v1/auth/login")
        .send(credentials)
        .expect(429);

      expect(locked.body.error.code).toBe("TOO_MANY_REQUESTS");
      expect(locked.body.error.message).toMatch(/try again in/i);
    });

    it("records every attempt for the portal to read back", async () => {
      await registerAndVerify();
      await request(app)
        .post("/api/v1/auth/login")
        .send({ ...credentials, password: "wrong-password-here" })
        .expect(401);
      await request(app).post("/api/v1/auth/login").send(credentials).expect(200);

      const attempts = await AppDataSource.query<
        { succeeded: boolean; failure_reason: string | null }[]
      >(`SELECT succeeded, failure_reason FROM login_attempts ORDER BY id`);

      expect(attempts).toEqual([
        { succeeded: false, failure_reason: "bad_password" },
        { succeeded: true, failure_reason: null },
      ]);
    });
  });

  describe("passwordless code login", () => {
    it("creates an account for an address that had none", async () => {
      const email = "newcomer@example.com";
      await request(app).post("/api/v1/auth/code/request").send({ email }).expect(202);

      const res = await request(app)
        .post("/api/v1/auth/code/verify")
        .send({ email, code: secretFor(email, "code") })
        .expect(200);

      expect(res.body.accessToken).toEqual(expect.any(String));
      const user = await AppDataSource.getRepository(User).findOneByOrFail({ email });
      // Holding the code proved the address, and no password was ever set.
      expect(user.emailVerifiedAt).toBeInstanceOf(Date);
      expect(user.passwordHash).toBeUndefined();
    });

    it("answers the same for a known and an unknown address", async () => {
      await registerAndVerify();

      const known = await request(app)
        .post("/api/v1/auth/code/request")
        .send({ email: credentials.email })
        .expect(202);
      const unknown = await request(app)
        .post("/api/v1/auth/code/request")
        .send({ email: "ghost@example.com" })
        .expect(202);

      expect(known.body).toEqual(unknown.body);
    });

    it("lets two people hold the same six digits at once", async () => {
      // The design's reason for dropping the unique index on token_hash. Rather
      // than hope for a collision, write the same code for both and check the
      // second request is accepted and independently verifiable.
      await request(app)
        .post("/api/v1/auth/code/request")
        .send({ email: "a@example.com" })
        .expect(202);
      const codeA = secretFor("a@example.com", "code");
      await request(app)
        .post("/api/v1/auth/code/request")
        .send({ email: "b@example.com" })
        .expect(202);

      await AppDataSource.query(
        `UPDATE verification_tokens SET token_hash = (
           SELECT token_hash FROM verification_tokens WHERE email = 'a@example.com'
         ) WHERE email = 'b@example.com'`,
      );

      // b's row now carries a's hash. a's own code still works, because the
      // lookup is scoped to the address rather than the hash.
      await request(app)
        .post("/api/v1/auth/code/verify")
        .send({ email: "a@example.com", code: codeA })
        .expect(200);
    });

    it("does not accept another address's code", async () => {
      await request(app)
        .post("/api/v1/auth/code/request")
        .send({ email: "a@example.com" })
        .expect(202);
      const codeA = secretFor("a@example.com", "code");
      await request(app)
        .post("/api/v1/auth/code/request")
        .send({ email: "b@example.com" })
        .expect(202);

      await request(app)
        .post("/api/v1/auth/code/verify")
        .send({ email: "b@example.com", code: codeA })
        .expect(401);
    });

    it("burns the code after five wrong guesses", async () => {
      const email = "guessed@example.com";
      await request(app).post("/api/v1/auth/code/request").send({ email }).expect(202);
      const real = secretFor(email, "code");
      const wrong = real === "000000" ? "111111" : "000000";

      for (let attempt = 0; attempt < 5; attempt += 1) {
        await request(app)
          .post("/api/v1/auth/code/verify")
          .send({ email, code: wrong })
          .expect(401);
      }

      // Five failures also trip the account lockout, which would answer 429 and
      // mask what this test is about. Clear it so the next request reaches the
      // code check itself.
      await clearFailures(email, null);

      // Even the correct code is dead now — burning the last attempt kills the
      // token, so a guesser cannot keep working against one issued code.
      await request(app)
        .post("/api/v1/auth/code/verify")
        .send({ email, code: real })
        .expect(401);
    });
  });

  describe("refresh rotation", () => {
    it("issues a new refresh secret and invalidates the old one", async () => {
      await registerAndVerify();
      const { refreshSecret } = await signIn();

      const rotated = await request(app)
        .post("/api/v1/auth/refresh")
        .set("Cookie", asCookie(refreshSecret))
        .expect(200);

      const next = cookieValue(rotated, REFRESH_COOKIE);
      expect(next).toBeDefined();
      expect(next).not.toBe(refreshSecret);
      expect(rotated.body.accessToken).toEqual(expect.any(String));
    });

    it("ends the whole session when a spent token is replayed", async () => {
      await registerAndVerify();
      const { refreshSecret } = await signIn();

      const rotated = await request(app)
        .post("/api/v1/auth/refresh")
        .set("Cookie", asCookie(refreshSecret))
        .expect(200);
      const live = cookieValue(rotated, REFRESH_COOKIE)!;

      // The attacker replays the token the real user already spent.
      const replay = await request(app)
        .post("/api/v1/auth/refresh")
        .set("Cookie", asCookie(refreshSecret))
        .expect(401);
      expect(replay.body.error.message).toMatch(/used twice/i);

      // And the victim's live token dies with it. That is the point: the server
      // cannot tell thief from victim, so it ends the session for both.
      await request(app)
        .post("/api/v1/auth/refresh")
        .set("Cookie", asCookie(live))
        .expect(401);

      const family = await AppDataSource.getRepository(RefreshTokenFamily).findOneByOrFail({});
      expect(family.revokedReason).toBe("reuse_detected");
    });

    it("clears the cookie when the session is gone", async () => {
      const res = await request(app)
        .post("/api/v1/auth/refresh")
        .set("Cookie", asCookie("not-a-real-secret"))
        .expect(401);

      expect(cookieValue(res, REFRESH_COOKIE)).toBeUndefined();
    });

    it("refuses to refresh a session that was logged out", async () => {
      await registerAndVerify();
      const { refreshSecret } = await signIn();

      await request(app)
        .post("/api/v1/auth/logout")
        .set("Cookie", asCookie(refreshSecret))
        .expect(200);

      await request(app)
        .post("/api/v1/auth/refresh")
        .set("Cookie", asCookie(refreshSecret))
        .expect(401);
    });
  });

  describe("sessions", () => {
    it("lists every device and marks the one asking", async () => {
      await registerAndVerify();
      const first = await signIn();
      await signIn();

      const res = await request(app)
        .get("/api/v1/auth/sessions")
        .set("Authorization", `Bearer ${first.accessToken}`)
        .expect(200);

      const listed: { id: string; current: boolean }[] = res.body.sessions;
      expect(listed).toHaveLength(2);
      expect(listed.filter((session) => session.current)).toHaveLength(1);
    });

    it("signs out one device without touching the others", async () => {
      await registerAndVerify();
      const keep = await signIn();
      const drop = await signIn();

      const sessions = await request(app)
        .get("/api/v1/auth/sessions")
        .set("Authorization", `Bearer ${keep.accessToken}`)
        .expect(200);
      const listed: { id: string; current: boolean }[] = sessions.body.sessions;
      const other = listed.find((session) => !session.current)!;

      await request(app)
        .delete(`/api/v1/auth/sessions/${other.id}`)
        .set("Authorization", `Bearer ${keep.accessToken}`)
        .expect(200);

      await request(app)
        .post("/api/v1/auth/refresh")
        .set("Cookie", asCookie(drop.refreshSecret))
        .expect(401);
      await request(app)
        .post("/api/v1/auth/refresh")
        .set("Cookie", asCookie(keep.refreshSecret))
        .expect(200);
    });

    it("will not let one user revoke another's session", async () => {
      await registerAndVerify();
      const mine = await signIn();

      await request(app)
        .post("/api/v1/auth/code/request")
        .send({ email: "other@example.com" })
        .expect(202);
      const theirs = await request(app)
        .post("/api/v1/auth/code/verify")
        .send({ email: "other@example.com", code: secretFor("other@example.com", "code") })
        .expect(200);
      const theirSessions = await request(app)
        .get("/api/v1/auth/sessions")
        .set("Authorization", `Bearer ${theirs.body.accessToken as string}`)
        .expect(200);
      const victimId = (theirSessions.body.sessions as { id: string }[])[0]!.id;

      // 404, not 403 — distinguishing them would let a user probe for other
      // people's session ids.
      await request(app)
        .delete(`/api/v1/auth/sessions/${victimId}`)
        .set("Authorization", `Bearer ${mine.accessToken}`)
        .expect(404);
    });

    it("rejects a request with no bearer token", async () => {
      await request(app).get("/api/v1/auth/sessions").expect(401);
    });
  });

  describe("the signed-in account", () => {
    it("returns the profile behind the access token", async () => {
      await registerAndVerify();
      const { accessToken } = await signIn();

      const res = await request(app)
        .get("/api/v1/auth/me")
        .set("Authorization", `Bearer ${accessToken}`)
        .expect(200);

      expect(res.body).toMatchObject({
        email: credentials.email,
        emailVerified: true,
      });
      expect(res.body.id).toEqual(expect.any(String));
      // A profile is not a credential: nothing hash-shaped may come back.
      expect(JSON.stringify(res.body)).not.toContain("$argon2");
      expect(res.body.passwordHash).toBeUndefined();
    });

    it("reports an unverified account as such", async () => {
      await request(app).post("/api/v1/auth/register").send(credentials).expect(202);
      const { accessToken } = await signIn();

      const res = await request(app)
        .get("/api/v1/auth/me")
        .set("Authorization", `Bearer ${accessToken}`)
        .expect(200);

      expect(res.body.emailVerified).toBe(false);
    });

    it("refuses without a token", async () => {
      await request(app).get("/api/v1/auth/me").expect(401);
    });
  });

  describe("logout everywhere", () => {
    it("kills access tokens already handed out, not just refresh tokens", async () => {
      await registerAndVerify();
      const first = await signIn();
      const second = await signIn();

      await request(app)
        .post("/api/v1/auth/logout-all")
        .set("Authorization", `Bearer ${first.accessToken}`)
        .expect(200);

      // token_version moved, so the still-unexpired access token is refused on
      // its very next request rather than lasting out its TTL.
      await request(app)
        .get("/api/v1/auth/sessions")
        .set("Authorization", `Bearer ${second.accessToken}`)
        .expect(401);
      await request(app)
        .post("/api/v1/auth/refresh")
        .set("Cookie", asCookie(second.refreshSecret))
        .expect(401);
    });
  });

  describe("password reset", () => {
    it("changes the password and ends every session", async () => {
      await registerAndVerify();
      const existing = await signIn();

      await request(app)
        .post("/api/v1/auth/forgot-password")
        .send({ email: credentials.email })
        .expect(202);

      const newPassword = "an-entirely-new-password";
      await request(app)
        .post("/api/v1/auth/reset-password")
        .send({
          email: credentials.email,
          token: secretFor(credentials.email, "token"),
          password: newPassword,
        })
        .expect(200);

      // The attacker's session does not survive the reset.
      await request(app)
        .post("/api/v1/auth/refresh")
        .set("Cookie", asCookie(existing.refreshSecret))
        .expect(401);
      await request(app)
        .get("/api/v1/auth/sessions")
        .set("Authorization", `Bearer ${existing.accessToken}`)
        .expect(401);

      await request(app).post("/api/v1/auth/login").send(credentials).expect(401);
      await request(app)
        .post("/api/v1/auth/login")
        .send({ email: credentials.email, password: newPassword })
        .expect(200);
    });

    it("burns its single attempt on a wrong token", async () => {
      await registerAndVerify();
      await request(app)
        .post("/api/v1/auth/forgot-password")
        .send({ email: credentials.email })
        .expect(202);
      const real = secretFor(credentials.email, "token");

      await request(app)
        .post("/api/v1/auth/reset-password")
        .send({
          email: credentials.email,
          token: "not-the-real-token",
          password: "brand-new-password",
        })
        .expect(401);

      // Links get one attempt, so the real one is spent too. The counter has to
      // survive the rejected request to mean anything.
      await request(app)
        .post("/api/v1/auth/reset-password")
        .send({ email: credentials.email, token: real, password: "brand-new-password" })
        .expect(401);
    });

    it("answers 202 for an address with no account", async () => {
      const res = await request(app)
        .post("/api/v1/auth/forgot-password")
        .send({ email: "nobody@example.com" })
        .expect(202);

      expect(res.body).toEqual({ status: "accepted" });
      expect(mailer.sent).toHaveLength(0);
    });

    it("clears a lockout, so a locked-out user can get back in", async () => {
      await registerAndVerify();
      for (let attempt = 0; attempt < 5; attempt += 1) {
        await request(app)
          .post("/api/v1/auth/login")
          .send({ ...credentials, password: "wrong-password-here" })
          .expect(401);
      }
      await request(app).post("/api/v1/auth/login").send(credentials).expect(429);

      await request(app)
        .post("/api/v1/auth/forgot-password")
        .send({ email: credentials.email })
        .expect(202);
      const newPassword = "another-new-password";
      await request(app)
        .post("/api/v1/auth/reset-password")
        .send({
          email: credentials.email,
          token: secretFor(credentials.email, "token"),
          password: newPassword,
        })
        .expect(200);

      await request(app)
        .post("/api/v1/auth/login")
        .send({ email: credentials.email, password: newPassword })
        .expect(200);
    });
  });
});
