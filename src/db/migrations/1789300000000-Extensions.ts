import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Extensions the schema depends on, installed before anything references them.
 *
 * - citext: case-insensitive email columns, so lookups do not depend on every
 *   query remembering to lower().
 * - pgcrypto: gen_random_uuid() for primary keys.
 *
 * Kept separate from the tables so a failed schema migration can be rolled back
 * without dropping types other modules may already be using.
 */
export class Extensions1789300000000 implements MigrationInterface {
  name = "Extensions1789300000000";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE EXTENSION IF NOT EXISTS "citext"`);
    await queryRunner.query(`CREATE EXTENSION IF NOT EXISTS "pgcrypto"`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Dropped only if nothing else depends on them; RESTRICT is the default and
    // is what we want — failing loudly beats silently breaking another module.
    await queryRunner.query(`DROP EXTENSION IF EXISTS "pgcrypto"`);
    await queryRunner.query(`DROP EXTENSION IF EXISTS "citext"`);
  }
}
