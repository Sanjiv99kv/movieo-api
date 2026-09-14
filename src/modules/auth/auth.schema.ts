import { z } from "zod";

import { registerSchema } from "../../docs/registry.js";

/**
 * Minimum ten characters and nothing else. Composition rules ("one uppercase,
 * one symbol") push people toward Password1! and buy nothing measurable; length
 * is what matters. A Pwned Passwords check belongs here too, once there is a
 * network call budget for it.
 */
const password = z
  .string()
  .min(10, "Use at least 10 characters")
  .max(200, "That is longer than any password needs to be");

const email = z.email("Enter a valid email address").max(254).toLowerCase().trim();

const loginCode = z
  .string()
  .trim()
  .regex(/^\d{6}$/, "The code is six digits");

export const registerSchemaBody = registerSchema(
  "RegisterRequest",
  z.object({
    email,
    password,
    fullName: z.string().trim().min(1).max(120).optional(),
  }),
);

export const verifyEmailSchemaBody = registerSchema(
  "VerifyEmailRequest",
  z.object({ email, token: z.string().min(1).max(200) }),
);

export const loginSchemaBody = registerSchema(
  "LoginRequest",
  z.object({ email, password: z.string().min(1).max(200) }),
);

export const emailOnlySchemaBody = registerSchema("EmailRequest", z.object({ email }));

export const verifyCodeSchemaBody = registerSchema(
  "VerifyCodeRequest",
  z.object({ email, code: loginCode }),
);

export const resetPasswordSchemaBody = registerSchema(
  "ResetPasswordRequest",
  z.object({ email, token: z.string().min(1).max(200), password }),
);

export const sessionIdParams = z.object({ sessionId: z.uuid() });

/**
 * The refresh token is never in a response body — it goes out as an httpOnly
 * cookie so page scripts cannot read it.
 */
export const sessionResponseSchema = registerSchema(
  "Session",
  z
    .object({
      accessToken: z.string().describe("Bearer token, send as Authorization: Bearer <token>"),
      expiresIn: z.number().int().describe("Access token lifetime in seconds"),
      tokenType: z.literal("Bearer"),
    })
    .describe("A signed-in session"),
);

export const acceptedResponseSchema = registerSchema(
  "Accepted",
  z
    .object({ status: z.literal("accepted") })
    .describe(
      "Deliberately uninformative: these endpoints answer the same way whether or not the address has an account",
    ),
);

export const okResponseSchema = registerSchema("Ok", z.object({ status: z.literal("ok") }));

export const sessionsEndedSchema = registerSchema(
  "SessionsEnded",
  z.object({
    status: z.literal("ok"),
    endedSessions: z.number().int().describe("How many other devices were signed out"),
  }),
);

/** What the front end needs to render a signed-in shell. */
export const currentUserSchema = registerSchema(
  "CurrentUser",
  z
    .object({
      id: z.uuid(),
      email: z.email(),
      fullName: z.string().nullable(),
      emailVerified: z.boolean().describe("An unverified account can browse but not book"),
      createdAt: z.iso.datetime(),
    })
    .describe("The account behind the presented access token"),
);

export const sessionListSchema = registerSchema(
  "SessionList",
  z.object({
    sessions: z.array(
      z.object({
        id: z.uuid(),
        deviceLabel: z.string().nullable(),
        ip: z.string().nullable(),
        createdAt: z.iso.datetime(),
        lastUsedAt: z.iso.datetime(),
        current: z.boolean().describe("The session making this request"),
      }),
    ),
  }),
);

export type RegisterBody = z.infer<typeof registerSchemaBody>;
export type VerifyEmailBody = z.infer<typeof verifyEmailSchemaBody>;
export type LoginBody = z.infer<typeof loginSchemaBody>;
export type EmailOnlyBody = z.infer<typeof emailOnlySchemaBody>;
export type VerifyCodeBody = z.infer<typeof verifyCodeSchemaBody>;
export type ResetPasswordBody = z.infer<typeof resetPasswordSchemaBody>;
export type SessionIdParams = z.infer<typeof sessionIdParams>;
