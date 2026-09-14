import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  OneToMany,
  PrimaryGeneratedColumn,
} from "typeorm";

import { User } from "../users/user.entity.js";
import { RefreshToken } from "./refresh-token.entity.js";

export const FAMILY_REVOKE_REASONS = [
  "logout",
  "logout_all",
  "reuse_detected",
  "password_change",
  "admin",
] as const;
export type FamilyRevokeReason = (typeof FAMILY_REVOKE_REASONS)[number];

/**
 * One session. Everything true of the whole token chain is written here once,
 * at login — including revocation, which lives here and nowhere else. That
 * makes "a revoked token inside a live family" unrepresentable rather than
 * merely discouraged.
 */
@Entity({ name: "refresh_token_families" })
// The active-sessions list: a plain select, not a DISTINCT ON over every token
// the session ever issued.
@Index("idx_families_active_by_user", ["userId"], { where: "revoked_at IS NULL" })
export class RefreshTokenFamily {
  @PrimaryGeneratedColumn("uuid", { primaryKeyConstraintName: "pk_refresh_token_families" })
  id!: string;

  @Column({ type: "uuid", name: "user_id" })
  userId!: string;

  @ManyToOne(() => User, (user) => user.refreshTokenFamilies, {
    onDelete: "CASCADE",
    nullable: false,
  })
  @JoinColumn({ name: "user_id", foreignKeyConstraintName: "fk_families_user" })
  user!: User;

  /** Derived from the user agent for display: "Chrome on macOS". */
  @Column({ type: "varchar", length: 60, name: "device_label", nullable: true })
  deviceLabel!: string | null;

  @Column({ type: "text", name: "user_agent", nullable: true })
  userAgent!: string | null;

  /** Where the session began — not updated on rotation. */
  @Column({ type: "inet", nullable: true })
  ip!: string | null;

  @CreateDateColumn({ type: "timestamptz", name: "created_at" })
  createdAt!: Date;

  @Column({ type: "timestamptz", name: "last_used_at" })
  lastUsedAt!: Date;

  /**
   * The hard cap on the session, set at login and never extended. A chain of
   * 30-day tokens still ends here.
   */
  @Column({ type: "timestamptz", name: "absolute_expires_at" })
  absoluteExpiresAt!: Date;

  @Column({ type: "timestamptz", name: "revoked_at", nullable: true })
  revokedAt!: Date | null;

  @Column({
    type: "enum",
    enum: FAMILY_REVOKE_REASONS,
    enumName: "family_revoke_reason",
    name: "revoked_reason",
    nullable: true,
  })
  revokedReason!: FamilyRevokeReason | null;

  @OneToMany(() => RefreshToken, (token) => token.family)
  tokens!: RefreshToken[];
}
