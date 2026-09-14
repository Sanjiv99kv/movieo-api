import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from "typeorm";

import { User } from "../users/user.entity.js";

export const VERIFICATION_PURPOSES = [
  "email_verify",
  "password_reset",
  "login_code",
  "email_change",
] as const;
export type VerificationPurpose = (typeof VERIFICATION_PURPOSES)[number];

/**
 * Every single-use secret sent to an inbox: verify links, reset links, login
 * codes, and the confirmation that moves an account to a new address.
 *
 * `userId` is nullable on purpose. A login code doubles as signup, so it is
 * issued to an *address*, not to a row that exists yet — `email` is the
 * identity until verification creates the account and backfills `userId`.
 */
@Entity({ name: "verification_tokens" })
// The lookup path. Scoped to the address: a 6-digit code must never be
// findable by its hash alone, or an attacker guessing at random hits whichever
// user happens to hold that code.
@Index("idx_verification_tokens_live", ["email", "purpose"], {
  where: "consumed_at IS NULL AND revoked_at IS NULL",
})
@Index("idx_verification_tokens_expires_at", ["expiresAt"])
export class VerificationToken {
  @PrimaryGeneratedColumn("uuid", { primaryKeyConstraintName: "pk_verification_tokens" })
  id!: string;

  @Column({ type: "uuid", name: "user_id", nullable: true })
  userId!: string | null;

  @ManyToOne(() => User, (user) => user.verificationTokens, {
    onDelete: "CASCADE",
    nullable: true,
  })
  @JoinColumn({ name: "user_id", foreignKeyConstraintName: "fk_verification_tokens_user" })
  user!: User | null;

  /** The address the secret was sent to — the identity before there is a user. */
  @Column({ type: "citext" })
  email!: string;

  @Column({
    type: "enum",
    enum: VERIFICATION_PURPOSES,
    enumName: "verification_purpose",
  })
  purpose!: VerificationPurpose;

  /**
   * HMAC-SHA256(server_key, email || purpose || secret), raw bytes.
   *
   * Keyed rather than a bare digest for two reasons: a 6-digit code has only
   * 10^6 values, so a plain SHA-256 table is trivially reversible; and mixing
   * the email in means two users holding the same six digits produce different
   * rows. Deliberately not unique — uniqueness here collides and leaks.
   */
  @Column({ type: "bytea", name: "token_hash" })
  tokenHash!: Buffer;

  /** Holds the pending address for `email_change` until it is confirmed. */
  @Column({ type: "citext", name: "new_email", nullable: true })
  newEmail!: string | null;

  @Column({ type: "smallint", name: "attempt_count", default: 0 })
  attemptCount!: number;

  /** 5 for codes, 1 for links — a link is either right or forged. */
  @Column({ type: "smallint", name: "max_attempts" })
  maxAttempts!: number;

  @Column({ type: "smallint", name: "resend_count", default: 0 })
  resendCount!: number;

  @Column({ type: "timestamptz", name: "next_resend_at", nullable: true })
  nextResendAt!: Date | null;

  @Column({ type: "timestamptz", name: "expires_at" })
  expiresAt!: Date;

  /** Spent by the holder. */
  @Column({ type: "timestamptz", name: "consumed_at", nullable: true })
  consumedAt!: Date | null;

  /**
   * Superseded or invalidated — deliberately not the same event as being
   * consumed, so the portal can tell "a newer code was issued" from "this one
   * was actually used".
   */
  @Column({ type: "timestamptz", name: "revoked_at", nullable: true })
  revokedAt!: Date | null;

  @Column({ type: "inet", name: "created_ip", nullable: true })
  createdIp!: string | null;

  @CreateDateColumn({ type: "timestamptz", name: "created_at" })
  createdAt!: Date;
}
