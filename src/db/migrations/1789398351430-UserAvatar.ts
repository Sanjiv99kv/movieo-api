import type { MigrationInterface, QueryRunner } from "typeorm";

export class UserAvatar1789398351430 implements MigrationInterface {
  name = "UserAvatar1789398351430";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "users" ADD "avatar_url" text`);
    await queryRunner.query(
      `ALTER TABLE "users" ADD "avatar_public_id" character varying(255)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN "avatar_public_id"`);
    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN "avatar_url"`);
  }
}
