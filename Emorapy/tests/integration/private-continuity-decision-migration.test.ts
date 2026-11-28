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
const decisionMigrationFile = "0087_awesome_red_ghost.sql";

async function loadMigrationFiles() {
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
    for (const statement of statements) {
      await client.query(statement);
    }
    return;
  }

  await client.query("begin");
  try {
    for (const statement of statements) {
      await client.query(statement);
    }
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
  const databaseName = `emorapy_ctx003a2b1_migration_${randomUUID().replaceAll("-", "")}`;
  const databaseNamePattern = /^emorapy_ctx003a2b1_migration_[0-9a-f]{32}$/;
  if (!databaseNamePattern.test(databaseName)) {
    throw new Error("Refusing to use an unexpected scratch database name.");
  }

  const adminUrl = new URL(environment.DATABASE_URL);
  adminUrl.pathname = "/postgres";
  const targetUrl = new URL(environment.DATABASE_URL);
  targetUrl.pathname = `/${databaseName}`;
  const admin = new Client({ connectionString: adminUrl.toString() });
  let target: Client | undefined;
  let databaseCreated = false;

  await admin.connect();
  try {
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    databaseCreated = true;
    target = new Client({ connectionString: targetUrl.toString() });
    await target.connect();
    await testBody(target);
  } finally {
    await target?.end();
    if (databaseCreated) {
      await admin.query(
        "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()",
        [databaseName],
      );
      await admin.query(`DROP DATABASE "${databaseName}"`);
    }
    await admin.end();
  }
}

async function seedInvalidPrivateConversationLineage(client: Client) {
  const fixtureNamespace = "ctx003a2b1-migration-corrupt";
  const ownerId = "00000000-0000-4000-8000-00000000e001";
  const otherOwnerId = "00000000-0000-4000-8000-00000000e002";
  const threadId = "00000000-0000-4000-8000-00000000e010";
  const otherThreadId = "00000000-0000-4000-8000-00000000e011";
  const sourceId = "00000000-0000-4000-8000-00000000e021";
  const runId = "00000000-0000-4000-8000-00000000e031";

  await client.query(
    `
      INSERT INTO users (
        id, fixture_key, display_name, avatar_key, fixture_namespace
      ) VALUES
        ($1, 'ctx003a2b1-owner', 'Decision Owner', 'owner', $3),
        ($2, 'ctx003a2b1-other', 'Other Owner', 'other', $3)
    `,
    [ownerId, otherOwnerId, fixtureNamespace],
  );
  await client.query(
    `
      INSERT INTO private_threads (
        id, owner_user_id, purpose, status, created_at, updated_at, version,
        fixture_namespace
      ) VALUES
        ($1, $3, 'daily_reflection', 'active', now(), now(), 1, $5),
        ($2, $4, 'daily_reflection', 'active', now(), now(), 1, $5)
    `,
    [threadId, otherThreadId, ownerId, otherOwnerId, fixtureNamespace],
  );
  await client.query(
    `
      INSERT INTO private_messages (
        id, thread_id, owner_user_id, author_type, content,
        client_message_id, model_run_id, status, created_at, version,
        fixture_namespace, thread_sequence
      ) VALUES (
        $1, $2, $3, 'human', 'Cross-scope migration preflight source',
        'ctx003a2b1-cross-scope-source', NULL, 'committed', now(), 1, $4, 1
      )
    `,
    [sourceId, otherThreadId, otherOwnerId, fixtureNamespace],
  );

  await client.query(
    "ALTER TABLE private_model_runs DISABLE TRIGGER private_model_runs_guard_source_binding_immutable",
  );
  try {
    await client.query(
      `
        INSERT INTO private_model_runs (
          id, thread_id, owner_user_id, source_message_id, task_id,
          task_version, prompt_version, schema_version, input_manifest_hash,
          status, failure_kind, returned_model, latency_ms, created_at,
          completed_at, fixture_namespace, idempotency_key, started_at
        ) VALUES (
          $1, $2, $3, $4, 'AI-PRI-CONVERSE-001',
          '3.0.0', 'p1', '1', repeat('e', 64),
          'withheld', 'pending_execution', NULL, NULL, now(),
          NULL, $5, 'ctx003a2b1-corrupt-run', NULL
        )
      `,
      [runId, threadId, ownerId, sourceId, fixtureNamespace],
    );
  } finally {
    await client.query(
      "ALTER TABLE private_model_runs ENABLE TRIGGER private_model_runs_guard_source_binding_immutable",
    );
  }
}

describe("[EMO-CTX-PRI-014] CTX-003A2B1 decision-ledger migration", () => {
  // Full schema replay and rollback use the existing migration-fixture budget.
  it("aborts and rolls back every 0087 artifact when Private operation lineage is invalid", async () => {
    await withScratchDatabase(async (target) => {
      const migrationFiles = await loadMigrationFiles();
      expect(
        migrationFiles
          .filter((fileName) => Number(fileName.slice(0, 4)) <= 87)
          .at(-1),
      ).toBe(decisionMigrationFile);

      for (const migrationFile of migrationFiles.filter(
        (fileName) => Number(fileName.slice(0, 4)) <= 86,
      )) {
        await applyMigration(target, migrationFile);
      }
      await seedInvalidPrivateConversationLineage(target);

      await expect(
        applyMigration(target, decisionMigrationFile),
      ).rejects.toThrow(
        /ctx003a2b1_preflight: private conversation operation .* has invalid source lineage/,
      );

      const [catalog] = (
        await target.query<{
          decision_table: string | null;
          source_scope_index: string | null;
          operation_scope_index: string | null;
        }>(`
          SELECT
            to_regclass('public.private_continuity_eligibility_decisions')::text
              AS decision_table,
            to_regclass('public.private_messages_continuity_source_scope_unique')::text
              AS source_scope_index,
            to_regclass('public.private_model_runs_continuity_operation_scope_unique')::text
              AS operation_scope_index
        `)
      ).rows;

      expect(catalog).toEqual({
        decision_table: null,
        source_scope_index: null,
        operation_scope_index: null,
      });
    });
  }, 30_000);
});
