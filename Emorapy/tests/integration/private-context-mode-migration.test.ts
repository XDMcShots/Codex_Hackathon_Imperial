import { randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { Client } from "pg";
import { describe, expect, it } from "vitest";

import { parseDemoSessionEnvironment } from "@/server/config/demo-session-environment";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);
const modeMigrationFile = "0097_ctx003a9_private_context_mode_authority.sql";

async function migrationFiles() {
  return (await readdir(migrationsFolder))
    .filter((fileName) => /^\d{4}_.+\.sql$/.test(fileName))
    .sort();
}

async function applyMigration(client: Client, migrationFile: string) {
  const migrationSql = await readFile(
    path.join(migrationsFolder, migrationFile),
    "utf8",
  );
  const statements = migrationSql
    .split("--> statement-breakpoint")
    .filter((statement) => statement.trim().length > 0);
  if (Number(migrationFile.slice(0, 4)) < 72) {
    for (const statement of statements) await client.query(statement);
    return;
  }
  await client.query("begin");
  try {
    for (const statement of statements) await client.query(statement);
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  }
}

async function withScratchDatabase(
  testBody: (target: Client) => Promise<void>,
) {
  const environment = parseDemoSessionEnvironment(process.env);
  const databaseName = `emorapy_ctx003a9_migration_${randomUUID().replaceAll("-", "")}`;
  if (!/^emorapy_ctx003a9_migration_[0-9a-f]{32}$/.test(databaseName)) {
    throw new Error("Refusing an unexpected scratch database name.");
  }
  const adminUrl = new URL(environment.DATABASE_URL);
  adminUrl.pathname = "/postgres";
  const targetUrl = new URL(environment.DATABASE_URL);
  targetUrl.pathname = `/${databaseName}`;
  const admin = new Client({ connectionString: adminUrl.toString() });
  let target: Client | undefined;
  let created = false;
  await admin.connect();
  try {
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    created = true;
    target = new Client({ connectionString: targetUrl.toString() });
    await target.connect();
    await testBody(target);
  } finally {
    await target?.end();
    if (created) {
      await admin.query(
        "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()",
        [databaseName],
      );
      await admin.query(`DROP DATABASE "${databaseName}"`);
    }
    await admin.end();
  }
}

describe("[EMO-CTX-PRI-061][EMO-CTX-PRI-069] CTX-003A9 context-mode migration", () => {
  // Full schema replay uses the existing migration-fixture budget.
  it("truthfully records every existing authority as ordinary v1 without mutating transcript or decisions", async () => {
    await withScratchDatabase(async (target) => {
      const files = await migrationFiles();
      expect(files).toContain(modeMigrationFile);
      for (const migrationFile of files.filter(
        (fileName) => Number(fileName.slice(0, 4)) <= 96,
      )) {
        await applyMigration(target, migrationFile);
      }

      const namespace = "ctx003a9-migration-existing";
      const ownerId = "00000000-0000-4000-8000-00000000f901";
      const threadId = "00000000-0000-4000-8000-00000000f910";
      await target.query(
        `INSERT INTO users (id, fixture_key, display_name, avatar_key, fixture_namespace)
         VALUES ($1, 'ctx003a9-existing-owner', 'Existing Owner', 'owner', $2)`,
        [ownerId, namespace],
      );
      await target.query(
        `INSERT INTO private_threads (
           id, owner_user_id, purpose, status, created_at, updated_at, version,
           fixture_namespace
         ) VALUES ($1, $2, 'daily_reflection', 'active', now(), now(), 1, $3)`,
        [threadId, ownerId, namespace],
      );
      const before = await target.query<{
        segment_id: string;
        continuity_epoch: string;
        eligibility_epoch: string;
        authority_version: string;
        lifecycle_version: string;
      }>(
        `SELECT current_context_segment_id AS segment_id, continuity_epoch,
                eligibility_epoch, authority_version, lifecycle_version
         FROM private_thread_context_authorities WHERE thread_id = $1`,
        [threadId],
      );

      await applyMigration(target, modeMigrationFile);
      const after = await target.query<{
        segment_id: string;
        continuity_epoch: string;
        eligibility_epoch: string;
        authority_version: string;
        lifecycle_version: string;
        context_mode: string;
        context_mode_version: string;
      }>(
        `SELECT current_context_segment_id AS segment_id, continuity_epoch,
                eligibility_epoch, authority_version, lifecycle_version,
                context_mode, context_mode_version
         FROM private_thread_context_authorities WHERE thread_id = $1`,
        [threadId],
      );

      expect(after.rows[0]).toEqual({
        ...before.rows[0],
        context_mode: "ordinary",
        context_mode_version: "1",
      });
      expect(
        (
          await target.query(
            "SELECT count(*)::int AS value FROM private_continuity_eligibility_decisions",
          )
        ).rows,
      ).toEqual([{ value: 0 }]);
    });
  }, 30_000);
});
