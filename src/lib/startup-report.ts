import { readFileSync } from "node:fs";
import path from "node:path";

import { AppDataSource } from "../config/data-source.js";
import { env, isDevelopment, isProduction } from "../config/env.js";
import { getRoutes } from "../docs/registry.js";
import { redis } from "../config/redis.js";
import { logger } from "./logger.js";
import { getMailer } from "./mailer.js";

export interface BootTiming {
  postgresMs: number;
  redisMs: number;
  totalMs: number;
}

interface PackageJson {
  name?: string;
  version?: string;
}

function readPackageJson(): PackageJson {
  // dist/../package.json when built, src/../package.json under tsx.
  try {
    const raw = readFileSync(path.join(__dirname, "..", "..", "package.json"), "utf8");
    return JSON.parse(raw) as PackageJson;
  } catch {
    return {};
  }
}

/**
 * Strips the password out of a connection string before it goes anywhere near a
 * log. Everything else — host, port, database — is useful and safe.
 */
export function redactUrl(raw: string): string {
  try {
    const url = new URL(raw);
    if (url.password) url.password = "***";
    return url.toString();
  } catch {
    return "<unparseable>";
  }
}

function describeConnection(raw: string): { host: string; database: string } {
  try {
    const url = new URL(raw);
    return {
      host: `${url.hostname}:${url.port || "(default)"}`,
      database: url.pathname.replace(/^\//, "") || "(default)",
    };
  } catch {
    return { host: "(unparseable)", database: "(unparseable)" };
  }
}

/**
 * TLDs reserved by RFC 2606 / 6761 / 6762. Mail from one of these cannot be
 * delivered and cannot be a verified sender at any relay — which is a silent
 * failure, because the relay still answers 250 before dropping the message.
 */
const UNROUTABLE_TLDS = ["local", "localhost", "test", "invalid", "example"];

/** Pulls the domain out of either "a@b.com" or "Name <a@b.com>". */
export function senderDomain(from: string): string | null {
  const address = /<([^>]+)>/.exec(from)?.[1] ?? from;
  const domain = address.trim().split("@")[1]?.toLowerCase();
  return domain ?? null;
}

async function migrationState(): Promise<{ applied: number; total: number; pending: number }> {
  const total = AppDataSource.migrations.length;
  try {
    const rows = await AppDataSource.query<{ count: string }[]>(
      `SELECT count(*)::text AS count FROM ${AppDataSource.options.migrationsTableName ?? "migrations"}`,
    );
    const applied = Number(rows[0]?.count ?? 0);
    return { applied, total, pending: Math.max(total - applied, 0) };
  } catch {
    return { applied: 0, total, pending: total };
  }
}

/**
 * Things that are not errors but that someone should know about before they
 * wonder why the app behaves oddly. Ordered roughly by how much trouble each
 * one causes if ignored.
 */
function preflightWarnings(
  migrations: { pending: number },
  mail: { transport: string; reachable: boolean },
): string[] {
  const warnings: string[] = [];

  if (migrations.pending > 0) {
    warnings.push(
      `${String(migrations.pending)} migration(s) not applied — run 'npm run migration:run'`,
    );
  }

  if (mail.transport === "console") {
    warnings.push(
      "MAIL_ENABLED=false — verification links and login codes are logged, not sent",
    );
  } else if (!mail.reachable) {
    warnings.push(
      `SMTP at ${env.SMTP_HOST ?? "(unset)"}:${String(env.SMTP_PORT)} did not accept a connection — mail will fail to send`,
    );
  } else {
    const domain = senderDomain(env.MAIL_FROM);
    const tld = domain?.split(".").pop() ?? "";

    if (!domain || UNROUTABLE_TLDS.includes(tld)) {
      warnings.push(
        `MAIL_FROM is "${env.MAIL_FROM}" — "${domain ?? "(no domain)"}" is not a routable domain. ` +
          "Relays accept these and then drop them silently, so mail will look sent and never arrive. " +
          "Set MAIL_FROM to an address you have verified with your provider.",
      );
    }
  }

  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET || !env.GOOGLE_REDIRECT_URI) {
    warnings.push("Google sign-in is not configured — its routes will answer 503");
  }

  if (isProduction && env.DOCS_ENABLED) {
    warnings.push("API docs are publicly served in production (DOCS_ENABLED=true)");
  }

  // The cross-site cookie trap: lax cookies are silently withheld when the site
  // and API are not same-site, and every session dies at the access-token TTL.
  const crossSite = env.CORS_ORIGINS.some((origin) => {
    try {
      return new URL(origin).hostname !== "localhost";
    } catch {
      return false;
    }
  });
  if (crossSite && env.COOKIE_SAMESITE === "lax") {
    warnings.push(
      "COOKIE_SAMESITE=lax with a non-localhost CORS origin — the refresh cookie " +
        "will not be sent cross-site; use SameSite=None or one shared domain",
    );
  }

  if (isProduction && env.COOKIE_SECURE === false) {
    warnings.push(
      "COOKIE_SECURE=false in production — the refresh cookie will travel over HTTP",
    );
  }

  return warnings;
}

const pad = (label: string, width = 18): string => `${label}:`.padEnd(width);

export async function logStartupReport(timing: BootTiming): Promise<void> {
  const pkg = readPackageJson();
  const db = describeConnection(env.DATABASE_URL);
  const cache = describeConnection(env.REDIS_URL);
  const migrations = await migrationState();

  // Checked once at boot rather than discovered at the first password reset.
  const mailer = getMailer();
  const mail = { transport: mailer.name, reachable: await mailer.verify() };
  const warnings = preflightWarnings(migrations, mail);

  const routes = getRoutes();
  const tags = new Set(routes.flatMap((route) => route.tags));
  const secured = routes.filter((route) => route.secured).length;

  const base = `http://${env.HOST === "0.0.0.0" ? "localhost" : env.HOST}:${String(env.PORT)}`;

  const facts = {
    service: pkg.name ?? "movieo-api",
    version: pkg.version ?? "0.0.0",
    env: env.NODE_ENV,
    pid: process.pid,
    node: process.version,
    platform: `${process.platform}/${process.arch}`,
    logLevel: env.LOG_LEVEL,

    postgres: db.host,
    database: db.database,
    poolSize: isProduction ? 20 : 5,
    entities: AppDataSource.entityMetadatas.length,
    migrations: `${String(migrations.applied)}/${String(migrations.total)} applied`,

    redis: cache.host,

    accessTokenTtl: `${String(env.ACCESS_TOKEN_TTL_SECONDS)}s`,
    refreshTokenTtl: `${String(env.REFRESH_TOKEN_TTL_DAYS)}d`,
    sessionCap: `${String(env.SESSION_ABSOLUTE_TTL_DAYS)}d`,
    cookieSameSite: env.COOKIE_SAMESITE,
    cookieSecure: env.COOKIE_SECURE ?? (isProduction || env.COOKIE_SAMESITE === "none"),
    googleSignIn: Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET),
    mailer: mail.transport,
    mailHost:
      mail.transport === "smtp" ? `${env.SMTP_HOST ?? "?"}:${String(env.SMTP_PORT)}` : null,
    mailFrom: env.MAIL_ENABLED ? env.MAIL_FROM : null,
    mailReachable: mail.reachable,

    routes: routes.length,
    securedRoutes: secured,
    corsOrigins: env.CORS_ORIGINS,
    rateLimit: `${String(env.RATE_LIMIT_MAX)}/${String(env.RATE_LIMIT_WINDOW_MS / 1000)}s`,
    docsEnabled: env.DOCS_ENABLED,

    startupMs: timing.totalMs,
  };

  // Production ships one structured record a log shipper can index. Humans get
  // the block below instead.
  if (!isDevelopment) {
    logger.info({ startup: facts, warnings }, "movieo-api started");
    return;
  }

  const yes = (value: boolean): string => (value ? "yes" : "no");
  const lines = [
    "",
    `  ${facts.service} v${facts.version}  ·  ${facts.env}`,
    `  ${"─".repeat(58)}`,
    `  ${pad("runtime")}node ${facts.node}  ${facts.platform}  pid ${String(facts.pid)}`,
    `  ${pad("postgres")}${facts.postgres}/${facts.database}  pool ${String(facts.poolSize)}  (${String(timing.postgresMs)}ms)`,
    `  ${pad("entities")}${String(facts.entities)} registered`,
    `  ${pad("migrations")}${facts.migrations}${migrations.pending > 0 ? `  ⚠ ${String(migrations.pending)} PENDING` : ""}`,
    `  ${pad("redis")}${facts.redis}  (${String(timing.redisMs)}ms)`,
    `  ${pad("routes")}${String(facts.routes)} across ${String(tags.size)} tags  ·  ${String(facts.securedRoutes)} require a bearer token`,
    `  ${pad("cors")}${facts.corsOrigins.join(", ") || "(none)"}`,
    `  ${pad("rate limit")}${facts.rateLimit} per IP on /api`,
    `  ${pad("tokens")}access ${facts.accessTokenTtl} · refresh ${facts.refreshTokenTtl} · session cap ${facts.sessionCap}`,
    `  ${pad("cookie")}SameSite=${facts.cookieSameSite} Secure=${yes(facts.cookieSecure)} Path=/api/v1/auth`,
    `  ${pad("google sign-in")}${yes(facts.googleSignIn)}`,
    `  ${pad("mailer")}${
      facts.mailer === "smtp"
        ? `smtp ${facts.mailHost ?? ""}  ${mail.reachable ? "✓ reachable" : "⚠ UNREACHABLE"}`
        : "console (nothing is actually sent)"
    }`,
    `  ${"─".repeat(58)}`,
    `  ${pad("listening")}${base}`,
    `  ${pad("health")}${base}/api/v1/health/ready`,
    ...(facts.docsEnabled ? [`  ${pad("docs")}${base}/api/v1/docs`] : []),
    `  ${pad("ready in")}${String(timing.totalMs)}ms`,
    "",
  ];

  logger.info(lines.join("\n"));

  for (const warning of warnings) {
    logger.warn(warning);
  }
}

/** Logged on the way down, so the shutdown path is as legible as the boot path. */
export function logShutdownReport(signal: string, uptimeSeconds: number): void {
  logger.info(
    { signal, uptimeSeconds, redis: redis.status },
    `Shutting down after ${String(uptimeSeconds)}s`,
  );
}
