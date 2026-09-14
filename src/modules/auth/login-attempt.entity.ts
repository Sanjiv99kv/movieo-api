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

export const LOGIN_FAILURE_REASONS = [
  "no_such_user",
  "bad_password",
  "bad_code",
  "code_expired",
  "account_locked",
  "account_suspended",
  "email_unverified",
  "rate_limited",
] as const;
export type LoginFailureReason = (typeof LOGIN_FAILURE_REASONS)[number];

/**
 * The durable record behind "why is this customer locked out?" — answerable in
 * the portal without reading application logs. Lockout counting itself happens
 * in Redis; this is the audit trail, not the hot path.
 */
@Entity({ name: "login_attempts" })
@Index("idx_login_attempts_email", ["email", "createdAt"])
@Index("idx_login_attempts_ip", ["ip", "createdAt"])
export class LoginAttempt {
  /** High volume with 90-day retention, so bigint rather than uuid. */
  @PrimaryGeneratedColumn("increment", {
    type: "bigint",
    primaryKeyConstraintName: "pk_login_attempts",
  })
  id!: string;

  /** As typed by whoever was at the keyboard — it may match no user at all. */
  @Column({ type: "citext" })
  email!: string;

  @Column({ type: "uuid", name: "user_id", nullable: true })
  userId!: string | null;

  @ManyToOne(() => User, (user) => user.loginAttempts, {
    onDelete: "SET NULL",
    nullable: true,
  })
  @JoinColumn({ name: "user_id", foreignKeyConstraintName: "fk_login_attempts_user" })
  user!: User | null;

  @Column({ type: "boolean" })
  succeeded!: boolean;

  @Column({
    type: "enum",
    enum: LOGIN_FAILURE_REASONS,
    enumName: "login_failure_reason",
    name: "failure_reason",
    nullable: true,
  })
  failureReason!: LoginFailureReason | null;

  @Column({ type: "inet", nullable: true })
  ip!: string | null;

  @Column({ type: "text", name: "user_agent", nullable: true })
  userAgent!: string | null;

  @CreateDateColumn({ type: "timestamptz", name: "created_at" })
  createdAt!: Date;
}
