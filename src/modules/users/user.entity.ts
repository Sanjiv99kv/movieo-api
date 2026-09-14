import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  OneToMany,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

import { LoginAttempt } from "../auth/login-attempt.entity.js";
import { RefreshTokenFamily } from "../auth/refresh-token-family.entity.js";
import { UserIdentity } from "../auth/user-identity.entity.js";
import { VerificationToken } from "../auth/verification-token.entity.js";

export const USER_STATUSES = ["active", "suspended", "deleted"] as const;
export type UserStatus = (typeof USER_STATUSES)[number];

/**
 * Email is the only identifier — there is no phone column anywhere by design.
 * Auth-relevant columns only; profile and city fields land with their module.
 */
@Entity({ name: "users" })
// Named explicitly: a 23505 handler matching "uq_users_email" is readable,
// and TypeORM's generated hash names are not.
@Index("uq_users_email", ["email"], { unique: true })
export class User {
  @PrimaryGeneratedColumn("uuid", { primaryKeyConstraintName: "pk_users" })
  id!: string;

  /**
   * citext, so lookups are case-insensitive without every query remembering to
   * lower(). The unique index on this column is the whole account model.
   */
  @Column({ type: "citext" })
  email!: string;

  /** Null means unverified. Such a user can browse, but cannot complete a booking. */
  @Column({ type: "timestamptz", name: "email_verified_at", nullable: true })
  emailVerifiedAt!: Date | null;

  /** argon2id PHC string. Null for code-only and OAuth users, who never set one. */
  @Column({ type: "text", name: "password_hash", nullable: true, select: false })
  passwordHash!: string | null;

  @Column({ type: "timestamptz", name: "password_changed_at", nullable: true })
  passwordChangedAt!: Date | null;

  @Column({ type: "varchar", length: 120, name: "full_name", nullable: true })
  fullName!: string | null;

  /**
   * The delivery URL of the profile picture. Stored whole rather than as a
   * Cloudinary public_id: it is what the browser needs, and keeping it opaque
   * means swapping storage later does not require a migration.
   */
  @Column({ type: "text", name: "avatar_url", nullable: true })
  avatarUrl!: string | null;

  /** The Cloudinary asset id, kept so the old file can be deleted on replace. */
  @Column({ type: "varchar", length: 255, name: "avatar_public_id", nullable: true })
  avatarPublicId!: string | null;

  @Column({ type: "enum", enum: USER_STATUSES, enumName: "user_status", default: "active" })
  status!: UserStatus;

  /**
   * Bumped to invalidate every access token at once — suspension, password
   * change, logout-everywhere, role grant. Carried as the `tv` claim and
   * compared against a Redis-cached copy on each authenticated request.
   */
  @Column({ type: "integer", name: "token_version", default: 0 })
  tokenVersion!: number;

  @Column({ type: "smallint", name: "failed_login_count", default: 0 })
  failedLoginCount!: number;

  @Column({ type: "timestamptz", name: "locked_until", nullable: true })
  lockedUntil!: Date | null;

  @Column({ type: "timestamptz", name: "last_login_at", nullable: true })
  lastLoginAt!: Date | null;

  /** Reserved for a later MFA module; always false in v1. */
  @Column({ type: "boolean", name: "mfa_enabled", default: false })
  mfaEnabled!: boolean;

  @CreateDateColumn({ type: "timestamptz", name: "created_at" })
  createdAt!: Date;

  @UpdateDateColumn({ type: "timestamptz", name: "updated_at" })
  updatedAt!: Date;

  @OneToMany(() => RefreshTokenFamily, (family) => family.user)
  refreshTokenFamilies!: RefreshTokenFamily[];

  @OneToMany(() => VerificationToken, (token) => token.user)
  verificationTokens!: VerificationToken[];

  @OneToMany(() => LoginAttempt, (attempt) => attempt.user)
  loginAttempts!: LoginAttempt[];

  @OneToMany(() => UserIdentity, (identity) => identity.user)
  identities!: UserIdentity[];
}
