import { z } from "zod";

import { registerSchema } from "../../docs/registry.js";

export const profileSchema = registerSchema(
  "Profile",
  z
    .object({
      id: z.uuid(),
      email: z.email(),
      fullName: z.string().nullable(),
      avatarUrl: z.url().nullable().describe("Delivery URL of the profile picture"),
      emailVerified: z.boolean(),
      createdAt: z.iso.datetime(),
      lastLoginAt: z.iso.datetime().nullable(),
      /** False for accounts created by Google sign-in or an email code. */
      hasPassword: z.boolean(),
    })
    .describe("The signed-in account's profile"),
);

export const updateProfileSchema = registerSchema(
  "UpdateProfile",
  z
    .object({
      // Nullable so the field can be cleared, not only changed.
      fullName: z.string().trim().min(1).max(120).nullable().optional(),
    })
    .describe("Fields to change. Anything omitted is left alone."),
);

export type UpdateProfileBody = z.infer<typeof updateProfileSchema>;
