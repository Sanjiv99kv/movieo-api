import type { Express } from "express";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../../src/app.js";
import { AppDataSource } from "../../src/config/data-source.js";
import { connectRedis, disconnectRedis, redis } from "../../src/config/redis.js";
import { MemoryMailer, setMailer } from "../../src/lib/mailer.js";
import {
  setGoogleProvider,
  type FederatedProfile,
  type GoogleProvider,
} from "../../src/modules/auth/google.provider.js";
import { UserIdentity } from "../../src/modules/auth/user-identity.entity.js";
import { User } from "../../src/modules/users/user.entity.js";

/**
 * Google's OAuth dance is library work and not worth re-testing. The linking
 * rules are where an account takeover lives, so the provider is stubbed at the
 * point where a *verified* profile comes back.
 */
class StubGoogle implements GoogleProvider {
  profile: FederatedProfile = {
    subject: "google-subject-1",
    email: "viewer@example.com",
    emailVerified: true,
    fullName: "A Viewer",
  };
  lastVerifier: string | null = null;

  isConfigured(): boolean {
    return true;
  }

  authorizationUrl({
    state,
    codeChallenge,
  }: {
    state: string;
    codeChallenge: string;
  }): string {
    return `https://accounts.google.test/authorize?state=${state}&code_challenge=${codeChallenge}`;
  }

  exchange({
    codeVerifier,
  }: {
    code: string;
    codeVerifier: string;
  }): Promise<FederatedProfile> {
    this.lastVerifier = codeVerifier;
    return Promise.resolve(this.profile);
  }
}

const google = new StubGoogle();
const mailer = new MemoryMailer();
let app: Express;

const APP_CALLBACK = "http://localhost:8080/auth/callback";

/** The Location header, as a URL. Fails loudly if the response was not a redirect. */
function location(res: request.Response): URL {
  const raw: unknown = res.headers.location;
  if (typeof raw !== "string") throw new Error("expected a redirect, got none");
  return new URL(raw);
}

const redirectParams = (res: request.Response): URLSearchParams => location(res).searchParams;

/** Drives the redirect to Google, then hands its state back to the callback. */
async function signInWithGoogle(): Promise<request.Response> {
  const start = await request(app).get("/api/v1/auth/oauth/google").expect(302);
  const state = location(start).searchParams.get("state") ?? "";
  return request(app)
    .get("/api/v1/auth/oauth/google/callback")
    .query({ code: "google-auth-code", state })
    .expect(302);
}

describe("google sign-in", () => {
  beforeAll(async () => {
    setGoogleProvider(google);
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
    google.profile = {
      subject: "google-subject-1",
      email: "viewer@example.com",
      emailVerified: true,
      fullName: "A Viewer",
    };
    await AppDataSource.query(
      `TRUNCATE users, refresh_token_families, refresh_tokens, verification_tokens, login_attempts, user_identities RESTART IDENTITY CASCADE`,
    );
    await redis.flushdb();
  });

  const users = () => AppDataSource.getRepository(User);
  const identities = () => AppDataSource.getRepository(UserIdentity);

  describe("the authorization redirect", () => {
    it("sends the user to Google with a state value and a PKCE challenge", async () => {
      const res = await request(app).get("/api/v1/auth/oauth/google").expect(302);
      const params = location(res).searchParams;

      expect(params.get("state")).toEqual(expect.any(String));
      expect(params.get("code_challenge")).toEqual(expect.any(String));
      // The challenge is a hash of the verifier, so it must not be the verifier.
      expect(params.get("code_challenge")).not.toBe(params.get("state"));
    });

    it("refuses a callback whose state was never issued", async () => {
      const res = await request(app)
        .get("/api/v1/auth/oauth/google/callback")
        .query({ code: "x", state: "a-state-nobody-issued" })
        .expect(302);

      expect(redirectParams(res).get("reason")).toBe("invalid_state");
    });

    it("refuses to replay a state that was already spent", async () => {
      const start = await request(app).get("/api/v1/auth/oauth/google").expect(302);
      const state = location(start).searchParams.get("state") ?? "";

      await request(app)
        .get("/api/v1/auth/oauth/google/callback")
        .query({ code: "c", state })
        .expect(302);

      // An attacker replaying the same callback URL gets nothing.
      const replay = await request(app)
        .get("/api/v1/auth/oauth/google/callback")
        .query({ code: "c", state })
        .expect(302);

      expect(redirectParams(replay).get("reason")).toBe("invalid_state");
    });

    it("treats a refusal at the consent screen as a cancellation", async () => {
      const res = await request(app)
        .get("/api/v1/auth/oauth/google/callback")
        .query({ error: "access_denied", state: "whatever" })
        .expect(302);

      expect(redirectParams(res).get("status")).toBe("cancelled");
    });
  });

  describe("a brand new user", () => {
    it("creates the account and the identity, with no password", async () => {
      const res = await signInWithGoogle();

      expect(location(res).href.startsWith(APP_CALLBACK)).toBe(true);
      expect(redirectParams(res).get("status")).toBe("ok");

      const user = await users().findOneByOrFail({ email: "viewer@example.com" });
      expect(user.passwordHash).toBeUndefined();
      expect(user.emailVerifiedAt).toBeInstanceOf(Date);

      const identity = await identities().findOneByOrFail({ userId: user.id });
      expect(identity.provider).toBe("google");
      expect(identity.providerUserId).toBe("google-subject-1");
    });

    it("hands the session over as a cookie, never in the redirect URL", async () => {
      const res = await signInWithGoogle();

      const cookies = res.headers["set-cookie"] as unknown as string[];
      const refresh = cookies.find((c) => c.startsWith("movieo_refresh"));
      expect(refresh).toContain("HttpOnly");
      expect(refresh).toContain("Path=/api/v1/auth");

      // A token in the query string would leak via Referer, history and proxy logs.
      const secret = refresh?.split(";")[0]?.split("=")[1] ?? "impossible";
      expect(location(res).href).not.toContain(secret);
      expect([...redirectParams(res).keys()]).toEqual(["status"]);
    });

    it("produces a session the refresh endpoint accepts", async () => {
      const res = await signInWithGoogle();
      const cookies = res.headers["set-cookie"] as unknown as string[];
      const refresh = cookies.find((c) => c.startsWith("movieo_refresh"))!.split(";")[0]!;

      await request(app).post("/api/v1/auth/refresh").set("Cookie", refresh).expect(200);
    });
  });

  describe("a returning user", () => {
    it("matches on the subject, not the email", async () => {
      await signInWithGoogle();

      // The same Google account, now reporting a changed address. `sub` is what
      // stays stable, so this must be the same user — not a second account.
      google.profile = { ...google.profile, email: "renamed@example.com" };
      await signInWithGoogle();

      expect(await users().count()).toBe(1);
      expect(await identities().count()).toBe(1);
      const identity = await identities().findOneByOrFail({
        providerUserId: "google-subject-1",
      });
      expect(identity.providerEmail).toBe("renamed@example.com");
      expect(identity.lastUsedAt).toBeInstanceOf(Date);
    });
  });

  describe("linking to an existing local account", () => {
    const credentials = { email: "viewer@example.com", password: "a-long-enough-password" };

    async function registerLocal(verify: boolean): Promise<void> {
      await request(app).post("/api/v1/auth/register").send(credentials).expect(202);
      if (!verify) return;
      const body = mailer.lastTo(credentials.email)?.text ?? "";
      const token = /token=([A-Za-z0-9_-]+)/.exec(body)?.[1] ?? "";
      await request(app)
        .post("/api/v1/auth/verify-email")
        .send({ email: credentials.email, token })
        .expect(200);
    }

    it("links when both sides have verified the address", async () => {
      await registerLocal(true);

      const res = await signInWithGoogle();

      expect(redirectParams(res).get("status")).toBe("ok");
      expect(await users().count()).toBe(1);
      expect(await identities().count()).toBe(1);
    });

    it("refuses to link when the local account never verified its email", async () => {
      // The attack: register victim@gmail.com, never verify it, and wait for the
      // real owner to arrive via Google. Linking on a matching address alone
      // would hand one of them the other's account.
      await registerLocal(false);

      const res = await signInWithGoogle();

      expect(redirectParams(res).get("status")).toBe("link_required");
      expect(redirectParams(res).get("email")).toBe(credentials.email);
      expect(await identities().count()).toBe(0);
      // And emphatically no session.
      expect(res.headers["set-cookie"]).toBeUndefined();
    });

    it("refuses to link when the provider says the address is unverified", async () => {
      await registerLocal(true);
      google.profile = { ...google.profile, emailVerified: false };

      const res = await signInWithGoogle();

      expect(redirectParams(res).get("status")).toBe("link_required");
      expect(await identities().count()).toBe(0);
    });

    it("refuses to sign in a suspended account", async () => {
      await registerLocal(true);
      await users().update({ email: credentials.email }, { status: "suspended" });

      const res = await signInWithGoogle();

      expect(redirectParams(res).get("status")).toBe("link_required");
      expect(res.headers["set-cookie"]).toBeUndefined();
    });
  });

  describe("when a provider account is already claimed", () => {
    it("cannot be attached to a second user", async () => {
      await signInWithGoogle();
      const first = await users().findOneByOrFail({ email: "viewer@example.com" });

      const other = await users().save(
        users().create({ email: "someone-else@example.com", emailVerifiedAt: new Date() }),
      );

      // The database is the last line of defence behind the linking rules.
      await expect(
        identities().insert({
          userId: other.id,
          provider: "google",
          providerUserId: "google-subject-1",
          providerEmail: "viewer@example.com",
          emailVerified: true,
        }),
      ).rejects.toThrow(/uq_identities_provider_subject/);

      expect(await identities().countBy({ userId: first.id })).toBe(1);
    });
  });
});
