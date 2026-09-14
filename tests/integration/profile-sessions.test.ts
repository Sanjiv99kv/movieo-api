import type { Express } from "express";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../../src/app.js";
import { AppDataSource } from "../../src/config/data-source.js";
import { connectRedis, disconnectRedis, redis } from "../../src/config/redis.js";
import { MemoryMailer, setMailer } from "../../src/lib/mailer.js";
import {
  setImageStore,
  type ImageStore,
  type UploadedImage,
} from "../../src/modules/users/cloudinary.provider.js";

/** Stands in for Cloudinary: the endpoint's rules are the point, not their SDK. */
class StubStore implements ImageStore {
  configured = true;
  uploads: { bytes: number; userId: string }[] = [];
  removed: string[] = [];

  isConfigured(): boolean {
    return this.configured;
  }

  upload(file: Buffer, params: { userId: string }): Promise<UploadedImage> {
    this.uploads.push({ bytes: file.length, userId: params.userId });
    return Promise.resolve({
      url: `https://res.cloudinary.test/movieo/avatars/${params.userId}.webp`,
      publicId: `movieo/avatars/${params.userId}`,
    });
  }

  remove(publicId: string): Promise<void> {
    this.removed.push(publicId);
    return Promise.resolve();
  }
}

const store = new StubStore();
const mailer = new MemoryMailer();
let app: Express;

/** A 1×1 PNG — real bytes with a real magic number, not a random buffer. */
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

describe("profile and sessions", () => {
  beforeAll(async () => {
    setMailer(mailer);
    setImageStore(store);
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
    store.configured = true;
    store.uploads.length = 0;
    store.removed.length = 0;
    await AppDataSource.query(
      `TRUNCATE users, refresh_token_families, refresh_tokens, verification_tokens, login_attempts, user_identities RESTART IDENTITY CASCADE`,
    );
    await redis.flushdb();
  });

  const credentials = { email: "profile@example.com", password: "a-long-enough-password" };

  async function signIn(): Promise<{ token: string; cookie: string }> {
    const res = await request(app).post("/api/v1/auth/login").send(credentials).expect(200);
    const raw = res.headers["set-cookie"] as unknown as string[];
    const cookie = raw.find((c) => c.startsWith("movieo_refresh"))!.split(";")[0]!;
    return { token: res.body.accessToken as string, cookie };
  }

  async function register(): Promise<{ token: string; cookie: string }> {
    await request(app).post("/api/v1/auth/register").send(credentials).expect(202);
    return signIn();
  }

  describe("GET /users/me", () => {
    it("returns the profile, and never the password hash", async () => {
      const { token } = await register();

      const res = await request(app)
        .get("/api/v1/users/me")
        .set("Authorization", `Bearer ${token}`)
        .expect(200);

      expect(res.body).toMatchObject({
        email: credentials.email,
        avatarUrl: null,
        emailVerified: false,
        hasPassword: true,
      });
      expect(JSON.stringify(res.body)).not.toContain("$argon2");
    });

    it("reports hasPassword false for an account created by a sign-in code", async () => {
      await request(app)
        .post("/api/v1/auth/code/request")
        .send({ email: "codeonly@example.com" })
        .expect(202);
      const code = /\b(\d{6})\b/.exec(
        mailer.lastTo("codeonly@example.com")?.subject ?? "",
      )![1]!;
      const session = await request(app)
        .post("/api/v1/auth/code/verify")
        .send({ email: "codeonly@example.com", code })
        .expect(200);

      const res = await request(app)
        .get("/api/v1/users/me")
        .set("Authorization", `Bearer ${session.body.accessToken as string}`)
        .expect(200);

      expect(res.body.hasPassword).toBe(false);
    });

    it("refuses without a token", async () => {
      await request(app).get("/api/v1/users/me").expect(401);
    });
  });

  describe("PATCH /users/me", () => {
    it("changes the name and leaves everything else alone", async () => {
      const { token } = await register();

      const res = await request(app)
        .patch("/api/v1/users/me")
        .set("Authorization", `Bearer ${token}`)
        .send({ fullName: "Aditi Rao" })
        .expect(200);

      expect(res.body.fullName).toBe("Aditi Rao");
      expect(res.body.email).toBe(credentials.email);
    });

    it("can clear the name", async () => {
      const { token } = await register();
      await request(app)
        .patch("/api/v1/users/me")
        .set("Authorization", `Bearer ${token}`)
        .send({ fullName: "Aditi Rao" })
        .expect(200);

      const res = await request(app)
        .patch("/api/v1/users/me")
        .set("Authorization", `Bearer ${token}`)
        .send({ fullName: null })
        .expect(200);

      expect(res.body.fullName).toBeNull();
    });

    it("rejects a name longer than the column", async () => {
      const { token } = await register();

      await request(app)
        .patch("/api/v1/users/me")
        .set("Authorization", `Bearer ${token}`)
        .send({ fullName: "x".repeat(200) })
        .expect(422);
    });
  });

  describe("avatar upload", () => {
    it("stores the returned URL on the profile", async () => {
      const { token } = await register();

      const res = await request(app)
        .post("/api/v1/users/me/avatar")
        .set("Authorization", `Bearer ${token}`)
        .attach("avatar", PNG, { filename: "me.png", contentType: "image/png" })
        .expect(200);

      expect(res.body.avatarUrl).toMatch(/^https:\/\/res\.cloudinary\.test\//);
      expect(store.uploads).toHaveLength(1);
      expect(store.uploads[0]?.bytes).toBe(PNG.length);
    });

    it("refuses a file that is not an image", async () => {
      const { token } = await register();

      const res = await request(app)
        .post("/api/v1/users/me/avatar")
        .set("Authorization", `Bearer ${token}`)
        .attach("avatar", Buffer.from("#!/bin/sh\nrm -rf /"), {
          filename: "payload.sh",
          contentType: "application/x-sh",
        })
        .expect(400);

      expect(res.body.error.code).toBe("BAD_REQUEST");
      expect(store.uploads).toHaveLength(0);
    });

    it("refuses an image over 2 MB", async () => {
      const { token } = await register();

      await request(app)
        .post("/api/v1/users/me/avatar")
        .set("Authorization", `Bearer ${token}`)
        .attach("avatar", Buffer.alloc(3 * 1024 * 1024, 1), {
          filename: "huge.png",
          contentType: "image/png",
        })
        .expect(400);

      expect(store.uploads).toHaveLength(0);
    });

    it("answers 503 when Cloudinary is not configured, without touching the account", async () => {
      const { token } = await register();
      store.configured = false;

      const res = await request(app)
        .post("/api/v1/users/me/avatar")
        .set("Authorization", `Bearer ${token}`)
        .attach("avatar", PNG, { filename: "me.png", contentType: "image/png" })
        .expect(503);

      expect(res.body.error.code).toBe("SERVICE_UNAVAILABLE");
      expect(store.uploads).toHaveLength(0);
    });

    it("clears the avatar and asks the store to delete the file", async () => {
      const { token } = await register();
      await request(app)
        .post("/api/v1/users/me/avatar")
        .set("Authorization", `Bearer ${token}`)
        .attach("avatar", PNG, { filename: "me.png", contentType: "image/png" })
        .expect(200);

      const res = await request(app)
        .delete("/api/v1/users/me/avatar")
        .set("Authorization", `Bearer ${token}`)
        .expect(200);

      expect(res.body.avatarUrl).toBeNull();
      expect(store.removed).toHaveLength(1);
    });

    it("refuses without a token", async () => {
      await request(app)
        .post("/api/v1/users/me/avatar")
        .attach("avatar", PNG, { filename: "me.png", contentType: "image/png" })
        .expect(401);
    });
  });

  describe("POST /auth/logout-others", () => {
    it("ends every other session and keeps this one working", async () => {
      await register();
      const laptop = await signIn();
      const phone = await signIn();
      const tablet = await signIn();

      const res = await request(app)
        .post("/api/v1/auth/logout-others")
        .set("Authorization", `Bearer ${tablet.token}`)
        .expect(200);

      expect(res.body.endedSessions).toBe(3); // register's session, laptop, phone

      // The others cannot refresh...
      await request(app).post("/api/v1/auth/refresh").set("Cookie", laptop.cookie).expect(401);
      await request(app).post("/api/v1/auth/refresh").set("Cookie", phone.cookie).expect(401);
      // ...and this one still can.
      await request(app).post("/api/v1/auth/refresh").set("Cookie", tablet.cookie).expect(200);
    });

    it("leaves the caller's own access token valid", async () => {
      await register();
      await signIn();
      const current = await signIn();

      await request(app)
        .post("/api/v1/auth/logout-others")
        .set("Authorization", `Bearer ${current.token}`)
        .expect(200);

      // token_version is deliberately not bumped, so this still works.
      await request(app)
        .get("/api/v1/users/me")
        .set("Authorization", `Bearer ${current.token}`)
        .expect(200);
    });

    it("reports zero when there is nothing else to end", async () => {
      const only = await register();

      const res = await request(app)
        .post("/api/v1/auth/logout-others")
        .set("Authorization", `Bearer ${only.token}`)
        .expect(200);

      expect(res.body.endedSessions).toBe(0);
    });

    it("leaves the sessions list showing only the current device", async () => {
      await register();
      await signIn();
      const current = await signIn();

      await request(app)
        .post("/api/v1/auth/logout-others")
        .set("Authorization", `Bearer ${current.token}`)
        .expect(200);

      const res = await request(app)
        .get("/api/v1/auth/sessions")
        .set("Authorization", `Bearer ${current.token}`)
        .expect(200);

      expect(res.body.sessions).toHaveLength(1);
      expect(res.body.sessions[0].current).toBe(true);
    });
  });
});
