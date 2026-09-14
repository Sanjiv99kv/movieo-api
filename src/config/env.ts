import "dotenv/config";
import { z } from "zod";

/**
 * Every environment variable the API reads is declared here and nowhere else.
 * The process refuses to boot on an invalid config rather than failing later
 * on the first request that happens to touch a missing value.
 */
/**
 * An optional setting written as `KEY=` in a .env file arrives as an empty
 * string, not as absent. People write that to mean "not set" — most obviously
 * `SMTP_USER=` for a relay that needs no auth — so treat it that way instead of
 * failing the boot on a min-length rule.
 */
const optionalString = z.preprocess(
  (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
  z.string().min(1).optional(),
);

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().max(65535).default(4000),
  HOST: z.string().min(1).default("0.0.0.0"),

  /** Postgres connection string, e.g. postgres://user:pass@localhost:5432/movieo */
  DATABASE_URL: z.url(),
  /** Log every SQL statement TypeORM runs. Noisy; useful when debugging queries. */
  DATABASE_LOGGING: z
    .enum(["true", "false"])
    .default("false")
    .transform((value) => value === "true"),

  /** Signs access tokens. Rotating it logs everyone out, which is the point. */
  JWT_SECRET: z.string().min(32, "must be at least 32 characters"),

  /**
   * Keys the HMAC over verification secrets. Separate from JWT_SECRET so a
   * leaked signing key does not also make every stored login code reversible.
   */
  VERIFICATION_TOKEN_KEY: z.string().min(32, "must be at least 32 characters"),

  ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().positive().default(900),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().positive().default(30),
  /** The cap on a whole session, never extended by activity. */
  SESSION_ABSOLUTE_TTL_DAYS: z.coerce.number().int().positive().default(90),

  /**
   * "lax" is correct only while the front end and API are same-site. Split them
   * across domains and the refresh cookie is silently withheld — see the README.
   */
  COOKIE_SAMESITE: z.enum(["lax", "strict", "none"]).default("lax"),
  COOKIE_SECURE: z
    .enum(["true", "false"])
    .optional()
    .transform((value) => (value === undefined ? undefined : value === "true")),

  /**
   * Google sign-in. All three are optional: without them the OAuth routes stay
   * mounted but answer 503, so a fresh clone runs without Google credentials.
   */
  GOOGLE_CLIENT_ID: optionalString,
  GOOGLE_CLIENT_SECRET: optionalString,
  GOOGLE_REDIRECT_URI: z.url().optional(),

  /**
   * The switch. false (the default) keeps the console transport: messages are
   * logged, never sent — which is what you want on a laptop, where a real send
   * to a typo'd address is a real email to a real stranger.
   */
  MAIL_ENABLED: z
    .enum(["true", "false"])
    .default("false")
    .transform((value) => value === "true"),

  /** SMTP, required only when MAIL_ENABLED=true. Validated together, below. */
  SMTP_HOST: optionalString,
  SMTP_PORT: z.coerce.number().int().positive().max(65535).default(587),
  /** true for implicit TLS on 465; false for STARTTLS on 587. */
  SMTP_SECURE: z
    .enum(["true", "false"])
    .default("false")
    .transform((value) => value === "true"),
  SMTP_USER: optionalString,
  SMTP_PASS: optionalString,

  /** The From header, e.g. "MOVIEO <no-reply@movieo.app>". */
  MAIL_FROM: z.string().min(1).default("MOVIEO <no-reply@movieo.local>"),
  /** Where "this wasn't me" replies should land. Omitted if unset. */
  MAIL_REPLY_TO: optionalString,

  /**
   * Cloudinary, for profile pictures. All three optional: without them the
   * avatar endpoints answer 503 and the rest of the profile still works.
   */
  CLOUDINARY_CLOUD_NAME: optionalString,
  CLOUDINARY_API_KEY: optionalString,
  CLOUDINARY_API_SECRET: optionalString,
  /** Everything is uploaded under this folder, so the account stays tidy. */
  CLOUDINARY_FOLDER: z.string().min(1).default("movieo/avatars"),

  /** Front-end base URL, used to build links in emails. */
  APP_URL: z.url().default("http://localhost:8080"),

  /** Redis connection string, e.g. redis://localhost:6379 */
  REDIS_URL: z.string().min(1),

  /** Comma-separated list of browser origins allowed to send credentialed requests. */
  CORS_ORIGINS: z
    .string()
    .default("http://localhost:8080")
    .transform((value) =>
      value
        .split(",")
        .map((origin) => origin.trim())
        .filter(Boolean),
    ),

  /**
   * Serve Swagger UI and the OpenAPI document at /api/v1/docs. Left on by
   * default — the spec is the contract the front end is built against.
   */
  DOCS_ENABLED: z
    .enum(["true", "false"])
    .default("true")
    .transform((value) => value === "true"),

  LOG_LEVEL: z
    .enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"])
    .default("info"),

  /** Requests allowed per IP per window, applied to the /api surface. */
  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
  RATE_LIMIT_MAX: z.coerce.number().int().positive().default(120),
});

const validatedSchema = envSchema.refine(
  (value) => !value.MAIL_ENABLED || Boolean(value.SMTP_HOST),
  {
    path: ["SMTP_HOST"],
    message: "required when MAIL_ENABLED=true",
  },
);

export type Env = z.infer<typeof envSchema>;

function loadEnv(): Env {
  const parsed = validatedSchema.safeParse(process.env);

  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `  - ${issue.path.join(".") || "(root)"}: ${issue.message}`)
      .join("\n");
    // The logger itself depends on env, so this one case writes to stderr directly.
    console.error(`Invalid environment configuration:\n${details}\n`);
    process.exit(1);
  }

  return parsed.data;
}

export const env = loadEnv();

export const isProduction = env.NODE_ENV === "production";
export const isTest = env.NODE_ENV === "test";
export const isDevelopment = env.NODE_ENV === "development";
