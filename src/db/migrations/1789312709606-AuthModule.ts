import type { MigrationInterface, QueryRunner } from "typeorm";

export class AuthModule1789312709606 implements MigrationInterface {
  name = "AuthModule1789312709606";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "refresh_tokens" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "family_id" uuid NOT NULL, "token_hash" bytea NOT NULL, "previous_id" uuid, "issued_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "expires_at" TIMESTAMP WITH TIME ZONE NOT NULL, "used_at" TIMESTAMP WITH TIME ZONE, CONSTRAINT "pk_refresh_tokens" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_refresh_tokens_expires_at" ON "refresh_tokens"  ("expires_at") `,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_refresh_tokens_family" ON "refresh_tokens"  ("family_id") `,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "uq_refresh_tokens_previous" ON "refresh_tokens"  ("previous_id") `,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "uq_refresh_tokens_token_hash" ON "refresh_tokens"  ("token_hash") `,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."family_revoke_reason" AS ENUM('logout', 'logout_all', 'reuse_detected', 'password_change', 'admin')`,
    );
    await queryRunner.query(
      `CREATE TABLE "refresh_token_families" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "user_id" uuid NOT NULL, "device_label" character varying(60), "user_agent" text, "ip" inet, "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "last_used_at" TIMESTAMP WITH TIME ZONE NOT NULL, "absolute_expires_at" TIMESTAMP WITH TIME ZONE NOT NULL, "revoked_at" TIMESTAMP WITH TIME ZONE, "revoked_reason" "public"."family_revoke_reason", CONSTRAINT "pk_refresh_token_families" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_families_active_by_user" ON "refresh_token_families"  ("user_id") WHERE revoked_at IS NULL`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."verification_purpose" AS ENUM('email_verify', 'password_reset', 'login_code', 'email_change')`,
    );
    await queryRunner.query(
      `CREATE TABLE "verification_tokens" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "user_id" uuid, "email" citext NOT NULL, "purpose" "public"."verification_purpose" NOT NULL, "token_hash" bytea NOT NULL, "new_email" citext, "attempt_count" smallint NOT NULL DEFAULT '0', "max_attempts" smallint NOT NULL, "resend_count" smallint NOT NULL DEFAULT '0', "next_resend_at" TIMESTAMP WITH TIME ZONE, "expires_at" TIMESTAMP WITH TIME ZONE NOT NULL, "consumed_at" TIMESTAMP WITH TIME ZONE, "revoked_at" TIMESTAMP WITH TIME ZONE, "created_ip" inet, "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "pk_verification_tokens" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_verification_tokens_expires_at" ON "verification_tokens"  ("expires_at") `,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_verification_tokens_live" ON "verification_tokens"  ("email", "purpose") WHERE consumed_at IS NULL AND revoked_at IS NULL`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."user_status" AS ENUM('active', 'suspended', 'deleted')`,
    );
    await queryRunner.query(
      `CREATE TABLE "users" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "email" citext NOT NULL, "email_verified_at" TIMESTAMP WITH TIME ZONE, "password_hash" text, "password_changed_at" TIMESTAMP WITH TIME ZONE, "full_name" character varying(120), "status" "public"."user_status" NOT NULL DEFAULT 'active', "token_version" integer NOT NULL DEFAULT '0', "failed_login_count" smallint NOT NULL DEFAULT '0', "locked_until" TIMESTAMP WITH TIME ZONE, "last_login_at" TIMESTAMP WITH TIME ZONE, "mfa_enabled" boolean NOT NULL DEFAULT false, "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "pk_users" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(`CREATE UNIQUE INDEX "uq_users_email" ON "users"  ("email") `);
    await queryRunner.query(
      `CREATE TYPE "public"."login_failure_reason" AS ENUM('no_such_user', 'bad_password', 'bad_code', 'code_expired', 'account_locked', 'account_suspended', 'email_unverified', 'rate_limited')`,
    );
    await queryRunner.query(
      `CREATE TABLE "login_attempts" ("id" BIGSERIAL NOT NULL, "email" citext NOT NULL, "user_id" uuid, "succeeded" boolean NOT NULL, "failure_reason" "public"."login_failure_reason", "ip" inet, "user_agent" text, "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "pk_login_attempts" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_login_attempts_ip" ON "login_attempts"  ("ip", "created_at") `,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_login_attempts_email" ON "login_attempts"  ("email", "created_at") `,
    );
    await queryRunner.query(
      `ALTER TABLE "refresh_tokens" ADD CONSTRAINT "fk_refresh_tokens_family" FOREIGN KEY ("family_id") REFERENCES "refresh_token_families"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "refresh_tokens" ADD CONSTRAINT "fk_refresh_tokens_previous" FOREIGN KEY ("previous_id") REFERENCES "refresh_tokens"("id") ON DELETE SET NULL ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "refresh_token_families" ADD CONSTRAINT "fk_families_user" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "verification_tokens" ADD CONSTRAINT "fk_verification_tokens_user" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "login_attempts" ADD CONSTRAINT "fk_login_attempts_user" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "login_attempts" DROP CONSTRAINT "fk_login_attempts_user"`,
    );
    await queryRunner.query(
      `ALTER TABLE "verification_tokens" DROP CONSTRAINT "fk_verification_tokens_user"`,
    );
    await queryRunner.query(
      `ALTER TABLE "refresh_token_families" DROP CONSTRAINT "fk_families_user"`,
    );
    await queryRunner.query(
      `ALTER TABLE "refresh_tokens" DROP CONSTRAINT "fk_refresh_tokens_previous"`,
    );
    await queryRunner.query(
      `ALTER TABLE "refresh_tokens" DROP CONSTRAINT "fk_refresh_tokens_family"`,
    );
    await queryRunner.query(`DROP INDEX "public"."idx_login_attempts_email"`);
    await queryRunner.query(`DROP INDEX "public"."idx_login_attempts_ip"`);
    await queryRunner.query(`DROP TABLE "login_attempts"`);
    await queryRunner.query(`DROP TYPE "public"."login_failure_reason"`);
    await queryRunner.query(`DROP INDEX "public"."uq_users_email"`);
    await queryRunner.query(`DROP TABLE "users"`);
    await queryRunner.query(`DROP TYPE "public"."user_status"`);
    await queryRunner.query(`DROP INDEX "public"."idx_verification_tokens_live"`);
    await queryRunner.query(`DROP INDEX "public"."idx_verification_tokens_expires_at"`);
    await queryRunner.query(`DROP TABLE "verification_tokens"`);
    await queryRunner.query(`DROP TYPE "public"."verification_purpose"`);
    await queryRunner.query(`DROP INDEX "public"."idx_families_active_by_user"`);
    await queryRunner.query(`DROP TABLE "refresh_token_families"`);
    await queryRunner.query(`DROP TYPE "public"."family_revoke_reason"`);
    await queryRunner.query(`DROP INDEX "public"."uq_refresh_tokens_token_hash"`);
    await queryRunner.query(`DROP INDEX "public"."uq_refresh_tokens_previous"`);
    await queryRunner.query(`DROP INDEX "public"."idx_refresh_tokens_family"`);
    await queryRunner.query(`DROP INDEX "public"."idx_refresh_tokens_expires_at"`);
    await queryRunner.query(`DROP TABLE "refresh_tokens"`);
  }
}
