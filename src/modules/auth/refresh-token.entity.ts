import { Column, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn } from "typeorm";

import { RefreshTokenFamily } from "./refresh-token-family.entity.js";

/**
 * The chain, and nothing else: one row per issued token, each pointing at the
 * one it replaced. No user_id and no revocation columns — the family owns both.
 *
 * A token is spendable when `usedAt` is null, `expiresAt` is in the future, and
 * its family is neither revoked nor past `absoluteExpiresAt`. Finding a row
 * whose `usedAt` is already set is the reuse signal: revoke the whole family.
 */
@Entity({ name: "refresh_tokens" })
@Index("uq_refresh_tokens_token_hash", ["tokenHash"], { unique: true })
// A token may be superseded exactly once. Two concurrent refreshes spending the
// same token both try to claim it as their predecessor; this constraint is what
// makes the loser fail rather than fork the chain.
@Index("uq_refresh_tokens_previous", ["previousId"], { unique: true })
@Index("idx_refresh_tokens_family", ["familyId"])
@Index("idx_refresh_tokens_expires_at", ["expiresAt"])
export class RefreshToken {
  @PrimaryGeneratedColumn("uuid", { primaryKeyConstraintName: "pk_refresh_tokens" })
  id!: string;

  @Column({ type: "uuid", name: "family_id" })
  familyId!: string;

  @ManyToOne(() => RefreshTokenFamily, (family) => family.tokens, {
    onDelete: "CASCADE",
    nullable: false,
  })
  @JoinColumn({ name: "family_id", foreignKeyConstraintName: "fk_refresh_tokens_family" })
  family!: RefreshTokenFamily;

  /**
   * SHA-256 of 32 CSPRNG bytes, stored as its raw 32 bytes. No argon2 here:
   * there is no low-entropy secret to slow an attacker on, and this is hashed
   * on every single refresh. The unique index is both the lookup path and the
   * tiebreaker when two requests race to spend the same token.
   */
  @Column({ type: "bytea", name: "token_hash" })
  tokenHash!: Buffer;

  @Column({ type: "uuid", name: "previous_id", nullable: true })
  previousId!: string | null;

  /**
   * Self-reference, so the chain can be reconstructed after a compromise.
   *
   * Declared ManyToOne rather than OneToOne: OneToOne adds its own UNIQUE
   * constraint with a generated hash for a name, duplicating
   * `uq_refresh_tokens_previous` above. One named constraint enforcing the rule
   * beats two, one of which cannot be matched on in an error handler.
   */
  @ManyToOne(() => RefreshToken, { onDelete: "SET NULL", nullable: true })
  @JoinColumn({ name: "previous_id", foreignKeyConstraintName: "fk_refresh_tokens_previous" })
  previous!: RefreshToken | null;

  @Column({ type: "timestamptz", name: "issued_at", default: () => "now()" })
  issuedAt!: Date;

  @Column({ type: "timestamptz", name: "expires_at" })
  expiresAt!: Date;

  /** Set when rotated. Non-null on a presented token means reuse. */
  @Column({ type: "timestamptz", name: "used_at", nullable: true })
  usedAt!: Date | null;
}
