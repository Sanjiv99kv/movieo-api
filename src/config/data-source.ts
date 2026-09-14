import path from "node:path";

import "reflect-metadata";
import { DataSource } from "typeorm";

import { LoginAttempt } from "../modules/auth/login-attempt.entity.js";
import { RefreshTokenFamily } from "../modules/auth/refresh-token-family.entity.js";
import { RefreshToken } from "../modules/auth/refresh-token.entity.js";
import { UserIdentity } from "../modules/auth/user-identity.entity.js";
import { VerificationToken } from "../modules/auth/verification-token.entity.js";
import { User } from "../modules/users/user.entity.js";
import { env, isProduction } from "./env.js";

/**
 * `synchronize` is never enabled, in any environment. Schema changes go through
 * committed migrations so the shape of the database is reviewable and
 * reversible.
 *
 * Entities are registered explicitly rather than by glob: an import that fails
 * to resolve is then a compile error instead of a table that silently never
 * gets created.
 */
export const AppDataSource = new DataSource({
  type: "postgres",
  url: env.DATABASE_URL,
  // gen_random_uuid() rather than uuid_generate_v4(): it is core in Postgres 13+
  // instead of needing the uuid-ossp extension.
  uuidExtension: "pgcrypto",
  synchronize: false,
  logging: env.DATABASE_LOGGING ? "all" : ["error", "warn"],
  entities: [
    // Auth (P1)
    User,
    RefreshTokenFamily,
    RefreshToken,
    VerificationToken,
    LoginAttempt,
    UserIdentity,
    // Catalog and booking land here as those modules arrive:
    // Movie, Cinema, Screen, Seat, Showtime, SeatHold, Booking, ...
  ],
  migrations: [path.join(__dirname, "..", "db", "migrations", "*.{ts,js}")],
  migrationsTableName: "movieo_migrations",
  subscribers: [],
  // A conservative pool: Postgres defaults to 100 connections total, and the
  // booking flow holds transactions open while it locks seats.
  poolSize: isProduction ? 20 : 5,
  extra: {
    // Fail fast instead of queueing forever behind an exhausted pool.
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 30_000,
  },
});
