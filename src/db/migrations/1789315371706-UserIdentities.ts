import type { MigrationInterface, QueryRunner } from "typeorm";

export class UserIdentities1789315371706 implements MigrationInterface {
  name = "UserIdentities1789315371706";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TYPE "public"."identity_provider" AS ENUM('google', 'apple', 'facebook')`,
    );
    await queryRunner.query(
      `CREATE TABLE "user_identities" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "user_id" uuid NOT NULL, "provider" "public"."identity_provider" NOT NULL, "provider_user_id" character varying(191) NOT NULL, "provider_email" citext, "email_verified" boolean NOT NULL DEFAULT false, "linked_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "last_used_at" TIMESTAMP WITH TIME ZONE, CONSTRAINT "pk_user_identities" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "uq_identities_user_provider" ON "user_identities"  ("user_id", "provider") `,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "uq_identities_provider_subject" ON "user_identities"  ("provider", "provider_user_id") `,
    );
    await queryRunner.query(
      `ALTER TABLE "user_identities" ADD CONSTRAINT "fk_identities_user" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "user_identities" DROP CONSTRAINT "fk_identities_user"`,
    );
    await queryRunner.query(`DROP INDEX "public"."uq_identities_provider_subject"`);
    await queryRunner.query(`DROP INDEX "public"."uq_identities_user_provider"`);
    await queryRunner.query(`DROP TABLE "user_identities"`);
    await queryRunner.query(`DROP TYPE "public"."identity_provider"`);
  }
}
