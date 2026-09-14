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

export const IDENTITY_PROVIDERS = ["google", "apple", "facebook"] as const;
export type IdentityProvider = (typeof IDENTITY_PROVIDERS)[number];

/**
 * One federated login. A user may hold several; a provider account belongs to
 * exactly one user.
 */
@Entity({ name: "user_identities" })
// A provider account cannot be claimed by two users — this constraint is the
// last line of defence behind the linking rules in oauth.service.
@Index("uq_identities_provider_subject", ["provider", "providerUserId"], { unique: true })
// And one user holds at most one account per provider.
@Index("uq_identities_user_provider", ["userId", "provider"], { unique: true })
export class UserIdentity {
  @PrimaryGeneratedColumn("uuid", { primaryKeyConstraintName: "pk_user_identities" })
  id!: string;

  @Column({ type: "uuid", name: "user_id" })
  userId!: string;

  @ManyToOne(() => User, (user) => user.identities, { onDelete: "CASCADE", nullable: false })
  @JoinColumn({ name: "user_id", foreignKeyConstraintName: "fk_identities_user" })
  user!: User;

  @Column({ type: "enum", enum: IDENTITY_PROVIDERS, enumName: "identity_provider" })
  provider!: IdentityProvider;

  /**
   * The `sub` claim. Matching happens on this and never on the email: people
   * change their Gmail address, and `sub` is what stays stable.
   */
  @Column({ type: "varchar", length: 191, name: "provider_user_id" })
  providerUserId!: string;

  /** As asserted by the provider. May drift from `users.email`. */
  @Column({ type: "citext", name: "provider_email", nullable: true })
  providerEmail!: string | null;

  /** The provider's claim about that address — not ours. */
  @Column({ type: "boolean", name: "email_verified", default: false })
  emailVerified!: boolean;

  @CreateDateColumn({ type: "timestamptz", name: "linked_at" })
  linkedAt!: Date;

  @Column({ type: "timestamptz", name: "last_used_at", nullable: true })
  lastUsedAt!: Date | null;
}
