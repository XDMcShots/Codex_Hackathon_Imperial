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
const authorityMigrationFile = "0074_ctx003a1_private_context_authority.sql";
const authorityMessageColumns = [
  "context_authority_provenance",
  "context_authority_recorded_at",
  "context_segment_id",
  "continuity_epoch",
  "future_model_use_state",
  "future_model_use_version",
  "reply_to_trigger_ordinal",
  "trigger_ordinal",
] as const;
const authorityTriggerNames = [
  "private_context_segments_guard_immutable",
  "private_messages_assign_context_authority_before_insert",
  "private_messages_guard_context_authority_immutable",
  "private_model_runs_guard_source_binding_immutable",
  "private_thread_context_authorities_guard_a1",
  "private_threads_create_context_authority_after_insert",
] as const;

const positiveFixture = {
  namespace: "ctx003a1-migration-positive",
  ownerId: "00000000-0000-4000-8000-00000000a001",
  threadId: "00000000-0000-4000-8000-00000000a010",
  firstHumanId: "00000000-0000-4000-8000-00000000a021",
  secondHumanId: "00000000-0000-4000-8000-00000000a022",
  legacyReplyRunId: "00000000-0000-4000-8000-00000000a031",
  legacyReplyId: "00000000-0000-4000-8000-00000000a041",
  oldWriterHumanId: "00000000-0000-4000-8000-00000000a023",
  oldWriterReplyRunId: "00000000-0000-4000-8000-00000000a033",
  oldWriterReplyId: "00000000-0000-4000-8000-00000000a043",
} as const;

const corruptFixture = {
  namespace: "ctx003a1-migration-corrupt",
  ownerId: "00000000-0000-4000-8000-00000000b001",
  otherOwnerId: "00000000-0000-4000-8000-00000000b002",
  threadId: "00000000-0000-4000-8000-00000000b010",
  otherThreadId: "00000000-0000-4000-8000-00000000b011",
  crossScopeSourceId: "00000000-0000-4000-8000-00000000b021",
  runId: "00000000-0000-4000-8000-00000000b031",
  replyId: "00000000-0000-4000-8000-00000000b041",
} as const;

const invertedFixture = {
  namespace: "ctx003a1-migration-inverted",
  ownerId: "00000000-0000-4000-8000-00000000c001",
  threadId: "00000000-0000-4000-8000-00000000c010",
  humanId: "00000000-0000-4000-8000-00000000c021",
  runId: "00000000-0000-4000-8000-00000000c031",
  replyId: "00000000-0000-4000-8000-00000000c041",
} as const;

const duplicateFixture = {
  namespace: "ctx003a1-migration-duplicate",
  ownerId: "00000000-0000-4000-8000-00000000d001",
  threadId: "00000000-0000-4000-8000-00000000d010",
  humanId: "00000000-0000-4000-8000-00000000d021",
  runId: "00000000-0000-4000-8000-00000000d031",
  firstReplyId: "00000000-0000-4000-8000-00000000d041",
  secondReplyId: "00000000-0000-4000-8000-00000000d042",
} as const;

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

async function loadMigrationFiles() {
  return (await readdir(migrationsFolder))
    .filter((fileName) => /^\d{4}_.+\.sql$/.test(fileName))
    .sort();
}

async function applyMigrationsThrough0073(client: Client) {
  const migrationFiles = await loadMigrationFiles();
  const legacyMigrationFiles = migrationFiles.filter(
    (fileName) => Number(fileName.slice(0, 4)) <= 73,
  );

  expect(legacyMigrationFiles).toHaveLength(74);
  expect(legacyMigrationFiles.at(-1)).toBe(
    "0073_ctx004a_manifest_seal_ledger.sql",
  );
  expect(migrationFiles).toContain(authorityMigrationFile);

  for (const migrationFile of legacyMigrationFiles) {
    await applyMigration(client, migrationFile);
  }
}

async function withScratchDatabase(
  testBody: (target: Client) => Promise<void>,
) {
  const environment = parseDemoSessionEnvironment(process.env);
  const databaseName = `emorapy_ctx003a1_migration_${randomUUID().replaceAll("-", "")}`;
  const databaseNamePattern = /^emorapy_ctx003a1_migration_[0-9a-f]{32}$/;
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

async function seedSameScopeLegacyHistory(client: Client) {
  await client.query(
    `
      INSERT INTO users (
        id, fixture_key, display_name, avatar_key, fixture_namespace
      ) VALUES ($1, 'ctx003a1-owner', 'CTX-003A1 Owner', 'owner', $2)
    `,
    [positiveFixture.ownerId, positiveFixture.namespace],
  );
  await client.query(
    `
      INSERT INTO private_threads (
        id, owner_user_id, purpose, status, created_at, updated_at, version,
        fixture_namespace
      ) VALUES (
        $1, $2, 'daily_reflection', 'active',
        '2026-07-20T10:00:00Z', '2026-07-20T10:03:00Z', 4, $3
      )
    `,
    [
      positiveFixture.threadId,
      positiveFixture.ownerId,
      positiveFixture.namespace,
    ],
  );
  await client.query(
    `
      INSERT INTO private_messages (
        id, thread_id, owner_user_id, author_type, content,
        client_message_id, model_run_id, status, created_at, version,
        fixture_namespace, thread_sequence
      ) VALUES
        ($1, $3, $4, 'human', 'Legacy human trigger one',
          'ctx003a1-legacy-human-001', NULL, 'committed',
          '2026-07-20T10:00:00Z', 1, $5, 1),
        ($2, $3, $4, 'human', 'Legacy human trigger two',
          'ctx003a1-legacy-human-002', NULL, 'committed',
          '2026-07-20T10:01:00Z', 1, $5, 2)
    `,
    [
      positiveFixture.firstHumanId,
      positiveFixture.secondHumanId,
      positiveFixture.threadId,
      positiveFixture.ownerId,
      positiveFixture.namespace,
    ],
  );
  await client.query(
    `
      INSERT INTO private_model_runs (
        id, thread_id, owner_user_id, source_message_id, task_id,
        task_version, prompt_version, schema_version, input_manifest_hash,
        status, failure_kind, returned_model, latency_ms, created_at,
        completed_at, fixture_namespace, idempotency_key, started_at
      ) VALUES (
        $1, $2, $3, $4, 'AI-PRI-CONVERSE-001',
        '3.0.0', 'p1', '1', repeat('a', 64),
        'validated', NULL, 'migration-fixture-model', 7,
        '2026-07-20T10:02:00Z', '2026-07-20T10:02:01Z', $5,
        'ctx003a1-legacy-run-h1', '2026-07-20T10:02:00Z'
      )
    `,
    [
      positiveFixture.legacyReplyRunId,
      positiveFixture.threadId,
      positiveFixture.ownerId,
      positiveFixture.firstHumanId,
      positiveFixture.namespace,
    ],
  );
  await client.query(
    `
      INSERT INTO private_messages (
        id, thread_id, owner_user_id, author_type, content,
        client_message_id, model_run_id, status, created_at, version,
        fixture_namespace, thread_sequence
      ) VALUES (
        $1, $2, $3, 'private_ai', 'Legacy reply to the first trigger',
        NULL, $4, 'committed', '2026-07-20T10:03:00Z', 1, $5, 3
      )
    `,
    [
      positiveFixture.legacyReplyId,
      positiveFixture.threadId,
      positiveFixture.ownerId,
      positiveFixture.legacyReplyRunId,
      positiveFixture.namespace,
    ],
  );
}

async function appendThroughOldWriterShape(client: Client) {
  await client.query("begin");
  try {
    await client.query(
      `
        INSERT INTO private_messages (
          id, thread_id, owner_user_id, author_type, content,
          client_message_id, model_run_id, status, created_at, version,
          fixture_namespace, thread_sequence
        ) VALUES (
          $1, $2, $3, 'human', 'Old writer human trigger',
          'ctx003a1-old-writer-human-003', NULL, 'committed',
          '2026-07-20T10:04:00Z', 1, $4, 4
        )
      `,
      [
        positiveFixture.oldWriterHumanId,
        positiveFixture.threadId,
        positiveFixture.ownerId,
        positiveFixture.namespace,
      ],
    );
    await client.query(
      `
        UPDATE private_threads
        SET version = 5, updated_at = '2026-07-20T10:04:00Z'
        WHERE id = $1 AND owner_user_id = $2 AND fixture_namespace = $3
      `,
      [
        positiveFixture.threadId,
        positiveFixture.ownerId,
        positiveFixture.namespace,
      ],
    );
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  }

  await client.query(
    `
      INSERT INTO private_model_runs (
        id, thread_id, owner_user_id, source_message_id, task_id,
        task_version, prompt_version, schema_version, input_manifest_hash,
        status, failure_kind, returned_model, latency_ms, created_at,
        completed_at, fixture_namespace, idempotency_key, started_at
      ) VALUES (
        $1, $2, $3, $4, 'AI-PRI-CONVERSE-001',
        '3.0.0', 'p1', '1', repeat('b', 64),
        'validated', NULL, 'migration-fixture-model', 9,
        '2026-07-20T10:05:00Z', '2026-07-20T10:05:01Z', $5,
        'ctx003a1-old-writer-run-h3', '2026-07-20T10:05:00Z'
      )
    `,
    [
      positiveFixture.oldWriterReplyRunId,
      positiveFixture.threadId,
      positiveFixture.ownerId,
      positiveFixture.oldWriterHumanId,
      positiveFixture.namespace,
    ],
  );

  await client.query("begin");
  try {
    await client.query(
      `
        INSERT INTO private_messages (
          id, thread_id, owner_user_id, author_type, content,
          client_message_id, model_run_id, status, created_at, version,
          fixture_namespace, thread_sequence
        ) VALUES (
          $1, $2, $3, 'private_ai', 'Old writer reply to trigger three',
          NULL, $4, 'committed', '2026-07-20T10:06:00Z', 1, $5, 5
        )
      `,
      [
        positiveFixture.oldWriterReplyId,
        positiveFixture.threadId,
        positiveFixture.ownerId,
        positiveFixture.oldWriterReplyRunId,
        positiveFixture.namespace,
      ],
    );
    await client.query(
      `
        UPDATE private_threads
        SET version = 6, updated_at = '2026-07-20T10:06:00Z'
        WHERE id = $1 AND owner_user_id = $2 AND fixture_namespace = $3
      `,
      [
        positiveFixture.threadId,
        positiveFixture.ownerId,
        positiveFixture.namespace,
      ],
    );
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  }
}

async function readAuthorityCatalog(client: Client) {
  const [identity] = (
    await client.query<{
      has_segments_table: boolean;
      has_authority_table: boolean;
      has_ai_run_unique_index: boolean;
      has_segment_id_function: boolean;
      has_provenance_enum: boolean;
      has_future_use_enum: boolean;
    }>(`
      SELECT
        to_regclass('public.private_context_segments') IS NOT NULL
          AS has_segments_table,
        to_regclass('public.private_thread_context_authorities') IS NOT NULL
          AS has_authority_table,
        to_regclass('public.private_messages_ai_model_run_unique') IS NOT NULL
          AS has_ai_run_unique_index,
        to_regprocedure('public.private_context_segment_id_v1(text,uuid,bigint)')
          IS NOT NULL AS has_segment_id_function,
        to_regtype('public.private_context_authority_provenance') IS NOT NULL
          AS has_provenance_enum,
        to_regtype('public.private_message_future_model_use_state') IS NOT NULL
          AS has_future_use_enum
    `)
  ).rows;
  const columns = (
    await client.query<{ column_name: string }>(
      `
        SELECT column_name
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'private_messages'
          AND column_name = ANY($1::text[])
        ORDER BY column_name
      `,
      [authorityMessageColumns],
    )
  ).rows.map((row) => row.column_name);
  const triggers = (
    await client.query<{ trigger_name: string }>(
      `
        SELECT tgname AS trigger_name
        FROM pg_trigger
        WHERE NOT tgisinternal
          AND tgname = ANY($1::text[])
        ORDER BY tgname
      `,
      [authorityTriggerNames],
    )
  ).rows.map((row) => row.trigger_name);
  const enums = (
    await client.query<{ type_name: string; labels: string[] }>(`
      SELECT type.typname AS type_name,
        array_agg(enum.enumlabel::text ORDER BY enum.enumsortorder) AS labels
      FROM pg_type AS type
      JOIN pg_enum AS enum ON enum.enumtypid = type.oid
      WHERE type.typname IN (
        'private_context_authority_provenance',
        'private_message_future_model_use_state'
      )
      GROUP BY type.typname
      ORDER BY type.typname
    `)
  ).rows;

  return { identity, columns, triggers, enums };
}

async function readContentFreeReconciliation(client: Client) {
  const [row] = (
    await client.query<{
      segment_count: string;
      authority_count: string;
      message_count: string;
      human_count: string;
      ai_count: string;
      authority_mismatch_count: string;
      ai_anchor_mismatch_count: string;
      incomplete_message_count: string;
    }>(
      `
        SELECT
          (SELECT count(*) FROM private_context_segments AS segment
            WHERE segment.fixture_namespace = $1
              AND segment.thread_id = $2) AS segment_count,
          (SELECT count(*) FROM private_thread_context_authorities AS authority
            WHERE authority.fixture_namespace = $1
              AND authority.thread_id = $2) AS authority_count,
          (SELECT count(*) FROM private_messages AS message
            WHERE message.fixture_namespace = $1
              AND message.thread_id = $2) AS message_count,
          (SELECT count(*) FROM private_messages AS message
            WHERE message.fixture_namespace = $1
              AND message.thread_id = $2
              AND message.author_type = 'human') AS human_count,
          (SELECT count(*) FROM private_messages AS message
            WHERE message.fixture_namespace = $1
              AND message.thread_id = $2
              AND message.author_type = 'private_ai') AS ai_count,
          (SELECT count(*)
            FROM private_thread_context_authorities AS authority
            WHERE authority.fixture_namespace = $1
              AND authority.thread_id = $2
              AND authority.last_trigger_ordinal IS DISTINCT FROM (
                SELECT count(*)
                FROM private_messages AS human
                WHERE human.fixture_namespace = authority.fixture_namespace
                  AND human.thread_id = authority.thread_id
                  AND human.author_type = 'human'
                  AND human.continuity_epoch = authority.continuity_epoch
              )) AS authority_mismatch_count,
          (SELECT count(*)
            FROM private_messages AS ai
            JOIN private_model_runs AS run ON run.id = ai.model_run_id
            JOIN private_messages AS source ON source.id = run.source_message_id
            WHERE ai.fixture_namespace = $1
              AND ai.thread_id = $2
              AND ai.author_type = 'private_ai'
              AND (
                run.status <> 'validated'
                OR source.author_type <> 'human'
                OR ai.reply_to_trigger_ordinal IS DISTINCT FROM source.trigger_ordinal
                OR ai.context_segment_id IS DISTINCT FROM source.context_segment_id
                OR ai.continuity_epoch IS DISTINCT FROM source.continuity_epoch
                OR ai.thread_id IS DISTINCT FROM source.thread_id
                OR ai.owner_user_id IS DISTINCT FROM source.owner_user_id
                OR ai.fixture_namespace IS DISTINCT FROM source.fixture_namespace
              )) AS ai_anchor_mismatch_count,
          (SELECT count(*)
            FROM private_messages AS message
            WHERE message.fixture_namespace = $1
              AND message.thread_id = $2
              AND (
                message.context_segment_id IS NULL
                OR message.continuity_epoch IS NULL
                OR message.future_model_use_state IS NULL
                OR message.future_model_use_version IS NULL
                OR message.context_authority_provenance IS NULL
                OR message.context_authority_recorded_at IS NULL
                OR (message.author_type = 'human' AND (
                  message.trigger_ordinal IS NULL
                  OR message.reply_to_trigger_ordinal IS NOT NULL
                ))
                OR (message.author_type = 'private_ai' AND (
                  message.trigger_ordinal IS NOT NULL
                  OR message.reply_to_trigger_ordinal IS NULL
                ))
              )) AS incomplete_message_count
      `,
      [positiveFixture.namespace, positiveFixture.threadId],
    )
  ).rows;

  return row;
}

async function seedCrossScopeLegacyLineage(client: Client) {
  await client.query(
    `
      INSERT INTO users (
        id, fixture_key, display_name, avatar_key, fixture_namespace
      ) VALUES
        ($1, 'ctx003a1-corrupt-owner', 'Corrupt Scope Owner', 'owner', $3),
        ($2, 'ctx003a1-corrupt-other', 'Other Scope Owner', 'other', $3)
    `,
    [
      corruptFixture.ownerId,
      corruptFixture.otherOwnerId,
      corruptFixture.namespace,
    ],
  );
  await client.query(
    `
      INSERT INTO private_threads (
        id, owner_user_id, purpose, status, created_at, updated_at, version,
        fixture_namespace
      ) VALUES
        ($1, $3, 'daily_reflection', 'active',
          '2026-07-20T11:00:00Z', '2026-07-20T11:01:00Z', 2, $5),
        ($2, $4, 'daily_reflection', 'active',
          '2026-07-20T11:00:00Z', '2026-07-20T11:01:00Z', 2, $5)
    `,
    [
      corruptFixture.threadId,
      corruptFixture.otherThreadId,
      corruptFixture.ownerId,
      corruptFixture.otherOwnerId,
      corruptFixture.namespace,
    ],
  );
  await client.query(
    `
      INSERT INTO private_messages (
        id, thread_id, owner_user_id, author_type, content,
        client_message_id, model_run_id, status, created_at, version,
        fixture_namespace, thread_sequence
      ) VALUES (
        $1, $2, $3, 'human', 'Cross-scope legacy source',
        'ctx003a1-cross-scope-source', NULL, 'committed',
        '2026-07-20T11:00:00Z', 1, $4, 1
      )
    `,
    [
      corruptFixture.crossScopeSourceId,
      corruptFixture.otherThreadId,
      corruptFixture.otherOwnerId,
      corruptFixture.namespace,
    ],
  );
  await client.query(
    `
      INSERT INTO private_model_runs (
        id, thread_id, owner_user_id, source_message_id, task_id,
        task_version, prompt_version, schema_version, input_manifest_hash,
        status, failure_kind, returned_model, latency_ms, created_at,
        completed_at, fixture_namespace, idempotency_key, started_at
      ) VALUES (
        $1, $2, $3, $4, 'AI-PRI-CONVERSE-001',
        '3.0.0', 'p1', '1', repeat('c', 64),
        'validated', NULL, 'migration-fixture-model', 11,
        '2026-07-20T11:01:00Z', '2026-07-20T11:01:01Z', $5,
        'ctx003a1-corrupt-run', '2026-07-20T11:01:00Z'
      )
    `,
    [
      corruptFixture.runId,
      corruptFixture.threadId,
      corruptFixture.ownerId,
      corruptFixture.crossScopeSourceId,
      corruptFixture.namespace,
    ],
  );
  await client.query(
    `
      INSERT INTO private_messages (
        id, thread_id, owner_user_id, author_type, content,
        client_message_id, model_run_id, status, created_at, version,
        fixture_namespace, thread_sequence
      ) VALUES (
        $1, $2, $3, 'private_ai', 'Reply with corrupt legacy lineage',
        NULL, $4, 'committed', '2026-07-20T11:02:00Z', 1, $5, 1
      )
    `,
    [
      corruptFixture.replyId,
      corruptFixture.threadId,
      corruptFixture.ownerId,
      corruptFixture.runId,
      corruptFixture.namespace,
    ],
  );
}

async function seedCausallyInvertedLegacyLineage(client: Client) {
  await client.query(
    `
      INSERT INTO users (
        id, fixture_key, display_name, avatar_key, fixture_namespace
      ) VALUES ($1, 'ctx003a1-inverted-owner', 'Inverted Owner', 'owner', $2)
    `,
    [invertedFixture.ownerId, invertedFixture.namespace],
  );
  await client.query(
    `
      INSERT INTO private_threads (
        id, owner_user_id, purpose, status, created_at, updated_at, version,
        fixture_namespace
      ) VALUES (
        $1, $2, 'daily_reflection', 'active',
        '2026-07-20T12:00:00Z', '2026-07-20T12:02:00Z', 3, $3
      )
    `,
    [
      invertedFixture.threadId,
      invertedFixture.ownerId,
      invertedFixture.namespace,
    ],
  );
  await client.query(
    `
      INSERT INTO private_messages (
        id, thread_id, owner_user_id, author_type, content,
        client_message_id, model_run_id, status, created_at, version,
        fixture_namespace, thread_sequence
      ) VALUES (
        $1, $2, $3, 'human', 'Human source committed physically second',
        'ctx003a1-inverted-human', NULL, 'committed',
        '2026-07-20T12:01:00Z', 1, $4, 2
      )
    `,
    [
      invertedFixture.humanId,
      invertedFixture.threadId,
      invertedFixture.ownerId,
      invertedFixture.namespace,
    ],
  );
  await client.query(
    `
      INSERT INTO private_model_runs (
        id, thread_id, owner_user_id, source_message_id, task_id,
        task_version, prompt_version, schema_version, input_manifest_hash,
        status, failure_kind, returned_model, latency_ms, created_at,
        completed_at, fixture_namespace, idempotency_key, started_at
      ) VALUES (
        $1, $2, $3, $4, 'AI-PRI-CONVERSE-001',
        '3.0.0', 'p1', '1', repeat('d', 64),
        'validated', NULL, 'migration-fixture-model', 13,
        '2026-07-20T12:02:00Z', '2026-07-20T12:02:01Z', $5,
        'ctx003a1-inverted-run', '2026-07-20T12:02:00Z'
      )
    `,
    [
      invertedFixture.runId,
      invertedFixture.threadId,
      invertedFixture.ownerId,
      invertedFixture.humanId,
      invertedFixture.namespace,
    ],
  );
  await client.query(
    `
      INSERT INTO private_messages (
        id, thread_id, owner_user_id, author_type, content,
        client_message_id, model_run_id, status, created_at, version,
        fixture_namespace, thread_sequence
      ) VALUES (
        $1, $2, $3, 'private_ai', 'AI reply claims to precede its source',
        NULL, $4, 'committed', '2026-07-20T12:00:00Z', 1, $5, 1
      )
    `,
    [
      invertedFixture.replyId,
      invertedFixture.threadId,
      invertedFixture.ownerId,
      invertedFixture.runId,
      invertedFixture.namespace,
    ],
  );
}

async function seedDuplicateLegacyAiMaterialization(client: Client) {
  await client.query(
    `
      INSERT INTO users (
        id, fixture_key, display_name, avatar_key, fixture_namespace
      ) VALUES ($1, 'ctx003a1-duplicate-owner', 'Duplicate Owner', 'owner', $2)
    `,
    [duplicateFixture.ownerId, duplicateFixture.namespace],
  );
  await client.query(
    `
      INSERT INTO private_threads (
        id, owner_user_id, purpose, status, created_at, updated_at, version,
        fixture_namespace
      ) VALUES (
        $1, $2, 'daily_reflection', 'active',
        '2026-07-20T13:00:00Z', '2026-07-20T13:03:00Z', 4, $3
      )
    `,
    [
      duplicateFixture.threadId,
      duplicateFixture.ownerId,
      duplicateFixture.namespace,
    ],
  );
  await client.query(
    `
      INSERT INTO private_messages (
        id, thread_id, owner_user_id, author_type, content,
        client_message_id, model_run_id, status, created_at, version,
        fixture_namespace, thread_sequence
      ) VALUES (
        $1, $2, $3, 'human', 'Exact source for duplicate legacy replies',
        'ctx003a1-duplicate-human', NULL, 'committed',
        '2026-07-20T13:00:00Z', 1, $4, 1
      )
    `,
    [
      duplicateFixture.humanId,
      duplicateFixture.threadId,
      duplicateFixture.ownerId,
      duplicateFixture.namespace,
    ],
  );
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
        'validated', NULL, 'migration-fixture-model', 17,
        '2026-07-20T13:01:00Z', '2026-07-20T13:01:01Z', $5,
        'ctx003a1-duplicate-run', '2026-07-20T13:01:00Z'
      )
    `,
    [
      duplicateFixture.runId,
      duplicateFixture.threadId,
      duplicateFixture.ownerId,
      duplicateFixture.humanId,
      duplicateFixture.namespace,
    ],
  );
  await client.query(
    `
      INSERT INTO private_messages (
        id, thread_id, owner_user_id, author_type, content,
        client_message_id, model_run_id, status, created_at, version,
        fixture_namespace, thread_sequence
      ) VALUES
        ($1, $3, $4, 'private_ai', 'First legacy materialization',
          NULL, $5, 'committed', '2026-07-20T13:02:00Z', 1, $6, 2),
        ($2, $3, $4, 'private_ai', 'Duplicate legacy materialization',
          NULL, $5, 'committed', '2026-07-20T13:03:00Z', 1, $6, 3)
    `,
    [
      duplicateFixture.firstReplyId,
      duplicateFixture.secondReplyId,
      duplicateFixture.threadId,
      duplicateFixture.ownerId,
      duplicateFixture.runId,
      duplicateFixture.namespace,
    ],
  );
}

describe("[EMO-CTX-MIGRATE-002] CTX-003A1 private context authority migration", () => {
  it("[EMO-CTX-MIGRATE-002] backfills deterministic authority and preserves exact old-writer causality", async () => {
    await withScratchDatabase(async (client) => {
      await applyMigrationsThrough0073(client);
      await seedSameScopeLegacyHistory(client);
      await applyMigration(client, authorityMigrationFile);

      const messageRows = (
        await client.query<{
          id: string;
          context_segment_id: string;
          continuity_epoch: string;
          trigger_ordinal: string | null;
          reply_to_trigger_ordinal: string | null;
          future_model_use_state: string;
          future_model_use_version: string;
          context_authority_provenance: string;
        }>(
          `
              SELECT
                id, context_segment_id, continuity_epoch, trigger_ordinal,
                reply_to_trigger_ordinal, future_model_use_state,
                future_model_use_version, context_authority_provenance
              FROM private_messages
              WHERE fixture_namespace = $1 AND thread_id = $2
              ORDER BY thread_sequence, id
            `,
          [positiveFixture.namespace, positiveFixture.threadId],
        )
      ).rows;
      const [segmentIdentity] = (
        await client.query<{ id: string }>(
          "SELECT private_context_segment_id_v1($1, $2, 1) AS id",
          [positiveFixture.namespace, positiveFixture.threadId],
        )
      ).rows;
      const [authority] = (
        await client.query<{
          current_context_segment_id: string;
          continuity_epoch: string;
          eligibility_epoch: string;
          last_trigger_ordinal: string;
          provenance: string;
        }>(
          `
              SELECT current_context_segment_id, continuity_epoch,
                eligibility_epoch, last_trigger_ordinal, provenance
              FROM private_thread_context_authorities
              WHERE fixture_namespace = $1 AND thread_id = $2
            `,
          [positiveFixture.namespace, positiveFixture.threadId],
        )
      ).rows;

      expect(segmentIdentity).toBeDefined();
      expect(authority).toEqual({
        current_context_segment_id: segmentIdentity!.id,
        continuity_epoch: "1",
        eligibility_epoch: "1",
        last_trigger_ordinal: "2",
        provenance: "legacy_backfill",
      });
      expect(messageRows).toEqual([
        {
          id: positiveFixture.firstHumanId,
          context_segment_id: segmentIdentity!.id,
          continuity_epoch: "1",
          trigger_ordinal: "1",
          reply_to_trigger_ordinal: null,
          future_model_use_state: "legacy_unknown",
          future_model_use_version: "0",
          context_authority_provenance: "legacy_backfill",
        },
        {
          id: positiveFixture.secondHumanId,
          context_segment_id: segmentIdentity!.id,
          continuity_epoch: "1",
          trigger_ordinal: "2",
          reply_to_trigger_ordinal: null,
          future_model_use_state: "legacy_unknown",
          future_model_use_version: "0",
          context_authority_provenance: "legacy_backfill",
        },
        {
          id: positiveFixture.legacyReplyId,
          context_segment_id: segmentIdentity!.id,
          continuity_epoch: "1",
          trigger_ordinal: null,
          reply_to_trigger_ordinal: "1",
          future_model_use_state: "legacy_unknown",
          future_model_use_version: "0",
          context_authority_provenance: "legacy_backfill",
        },
      ]);

      await appendThroughOldWriterShape(client);

      const oldWriterRows = (
        await client.query<{
          id: string;
          context_segment_id: string;
          continuity_epoch: string;
          trigger_ordinal: string | null;
          reply_to_trigger_ordinal: string | null;
          future_model_use_state: string;
          future_model_use_version: string;
          context_authority_provenance: string;
        }>(
          `
              SELECT
                id, context_segment_id, continuity_epoch, trigger_ordinal,
                reply_to_trigger_ordinal, future_model_use_state,
                future_model_use_version, context_authority_provenance
              FROM private_messages
              WHERE id IN ($1, $2)
              ORDER BY thread_sequence, id
            `,
          [positiveFixture.oldWriterHumanId, positiveFixture.oldWriterReplyId],
        )
      ).rows;
      expect(oldWriterRows).toEqual([
        {
          id: positiveFixture.oldWriterHumanId,
          context_segment_id: segmentIdentity!.id,
          continuity_epoch: "1",
          trigger_ordinal: "3",
          reply_to_trigger_ordinal: null,
          future_model_use_state: "legacy_unknown",
          future_model_use_version: "0",
          context_authority_provenance: "legacy_writer",
        },
        {
          id: positiveFixture.oldWriterReplyId,
          context_segment_id: segmentIdentity!.id,
          continuity_epoch: "1",
          trigger_ordinal: null,
          reply_to_trigger_ordinal: "3",
          future_model_use_state: "legacy_unknown",
          future_model_use_version: "0",
          context_authority_provenance: "legacy_writer",
        },
      ]);

      const [authorityAfterOldWriter] = (
        await client.query<{ last_trigger_ordinal: string }>(
          `
              SELECT last_trigger_ordinal
              FROM private_thread_context_authorities
              WHERE fixture_namespace = $1 AND thread_id = $2
            `,
          [positiveFixture.namespace, positiveFixture.threadId],
        )
      ).rows;
      expect(authorityAfterOldWriter?.last_trigger_ordinal).toBe("3");

      const firstCatalog = await readAuthorityCatalog(client);
      const secondCatalog = await readAuthorityCatalog(client);
      expect(secondCatalog).toEqual(firstCatalog);
      expect(firstCatalog.identity).toEqual({
        has_segments_table: true,
        has_authority_table: true,
        has_ai_run_unique_index: true,
        has_segment_id_function: true,
        has_provenance_enum: true,
        has_future_use_enum: true,
      });
      expect(firstCatalog.columns).toEqual([...authorityMessageColumns].sort());
      expect(firstCatalog.triggers).toEqual([...authorityTriggerNames].sort());
      expect(firstCatalog.enums).toEqual([
        {
          type_name: "private_context_authority_provenance",
          labels: ["legacy_backfill", "legacy_writer", "new_write"],
        },
        {
          type_name: "private_message_future_model_use_state",
          labels: [
            "eligible",
            "withdrawn",
            "deleted_or_ineligible",
            "legacy_unknown",
          ],
        },
      ]);

      const firstReconciliation = await readContentFreeReconciliation(client);
      const secondReconciliation = await readContentFreeReconciliation(client);
      expect(secondReconciliation).toEqual(firstReconciliation);
      expect(firstReconciliation).toEqual({
        segment_count: "1",
        authority_count: "1",
        message_count: "5",
        human_count: "3",
        ai_count: "2",
        authority_mismatch_count: "0",
        ai_anchor_mismatch_count: "0",
        incomplete_message_count: "0",
      });
    });
  }, 180_000);

  it("[EMO-CTX-MIGRATE-002] rolls back every authority artifact when legacy source scope is corrupt", async () => {
    await withScratchDatabase(async (client) => {
      await applyMigrationsThrough0073(client);
      await seedCrossScopeLegacyLineage(client);

      await expect(
        applyMigration(client, authorityMigrationFile),
      ).rejects.toThrow(
        /ctx003a1_preflight: private model run .* invalid source lineage/,
      );

      const [identity] = (
        await client.query<{
          segments_table: string | null;
          authority_table: string | null;
          scope_index: string | null;
          ai_run_index: string | null;
          segment_id_function: string | null;
          provenance_enum: string | null;
          future_use_enum: string | null;
        }>(`
            SELECT
              to_regclass('public.private_context_segments')::text
                AS segments_table,
              to_regclass('public.private_thread_context_authorities')::text
                AS authority_table,
              to_regclass('public.private_threads_scope_unique')::text
                AS scope_index,
              to_regclass('public.private_messages_ai_model_run_unique')::text
                AS ai_run_index,
              to_regprocedure(
                'public.private_context_segment_id_v1(text,uuid,bigint)'
              )::text AS segment_id_function,
              to_regtype('public.private_context_authority_provenance')::text
                AS provenance_enum,
              to_regtype('public.private_message_future_model_use_state')::text
                AS future_use_enum
          `)
      ).rows;
      const [artifactCounts] = (
        await client.query<{
          authority_column_count: string;
          authority_trigger_count: string;
          authority_function_count: string;
        }>(
          `
              SELECT
                (SELECT count(*)
                  FROM information_schema.columns
                  WHERE table_schema = 'public'
                    AND table_name = 'private_messages'
                    AND column_name = ANY($1::text[]))
                  AS authority_column_count,
                (SELECT count(*)
                  FROM pg_trigger
                  WHERE NOT tgisinternal
                    AND tgname = ANY($2::text[]))
                  AS authority_trigger_count,
                (SELECT count(*)
                  FROM pg_proc
                  WHERE proname IN (
                    'private_context_segment_id_v1',
                    'private_threads_create_context_authority_v1',
                    'private_context_segments_guard_immutable_v1',
                    'private_thread_context_authorities_guard_a1_v1',
                    'private_messages_assign_context_authority_v1',
                    'private_messages_guard_context_authority_immutable_v1',
                    'private_model_runs_guard_source_binding_immutable_v1'
                  )) AS authority_function_count
            `,
          [authorityMessageColumns, authorityTriggerNames],
        )
      ).rows;

      expect(identity).toEqual({
        segments_table: null,
        authority_table: null,
        scope_index: null,
        ai_run_index: null,
        segment_id_function: null,
        provenance_enum: null,
        future_use_enum: null,
      });
      expect(artifactCounts).toEqual({
        authority_column_count: "0",
        authority_trigger_count: "0",
        authority_function_count: "0",
      });

      const [legacyRowsRemain] = (
        await client.query<{
          message_count: string;
          run_count: string;
        }>(
          `
              SELECT
                (SELECT count(*) FROM private_messages
                  WHERE fixture_namespace = $1) AS message_count,
                (SELECT count(*) FROM private_model_runs
                  WHERE fixture_namespace = $1) AS run_count
            `,
          [corruptFixture.namespace],
        )
      ).rows;
      expect(legacyRowsRemain).toEqual({ message_count: "2", run_count: "1" });
    });
  }, 180_000);

  it("[EMO-CTX-MIGRATE-002] rolls back every authority artifact when a legacy AI reply physically precedes its source", async () => {
    await withScratchDatabase(async (client) => {
      await applyMigrationsThrough0073(client);
      await seedCausallyInvertedLegacyLineage(client);

      await expect(
        applyMigration(client, authorityMigrationFile),
      ).rejects.toThrow(
        /ctx003a1_preflight: private AI message .* invalid producing lineage/,
      );

      const [artifacts] = (
        await client.query<{
          segment_table: string | null;
          authority_column_count: string;
          authority_function_count: string;
        }>(
          `
            SELECT
              to_regclass('public.private_context_segments')::text
                AS segment_table,
              (SELECT count(*)
                FROM information_schema.columns
                WHERE table_schema = 'public'
                  AND table_name = 'private_messages'
                  AND column_name = ANY($1::text[]))
                AS authority_column_count,
              (SELECT count(*)
                FROM pg_proc
                WHERE proname = 'private_context_segment_id_v1')
                AS authority_function_count
          `,
          [authorityMessageColumns],
        )
      ).rows;
      expect(artifacts).toEqual({
        segment_table: null,
        authority_column_count: "0",
        authority_function_count: "0",
      });

      const [legacyRowsRemain] = (
        await client.query<{ message_count: string; run_count: string }>(
          `
            SELECT
              (SELECT count(*) FROM private_messages
                WHERE fixture_namespace = $1) AS message_count,
              (SELECT count(*) FROM private_model_runs
                WHERE fixture_namespace = $1) AS run_count
          `,
          [invertedFixture.namespace],
        )
      ).rows;
      expect(legacyRowsRemain).toEqual({ message_count: "2", run_count: "1" });
    });
  }, 180_000);

  it("[EMO-CTX-MIGRATE-002] rolls back every authority artifact when one legacy run has duplicate AI materializations", async () => {
    await withScratchDatabase(async (client) => {
      await applyMigrationsThrough0073(client);
      await seedDuplicateLegacyAiMaterialization(client);

      await expect(
        applyMigration(client, authorityMigrationFile),
      ).rejects.toThrow(
        /ctx003a1_preflight: private model run has multiple AI message materializations/,
      );

      const [artifacts] = (
        await client.query<{
          segment_table: string | null;
          ai_run_index: string | null;
          authority_column_count: string;
        }>(
          `
            SELECT
              to_regclass('public.private_context_segments')::text
                AS segment_table,
              to_regclass('public.private_messages_ai_model_run_unique')::text
                AS ai_run_index,
              (SELECT count(*)
                FROM information_schema.columns
                WHERE table_schema = 'public'
                  AND table_name = 'private_messages'
                  AND column_name = ANY($1::text[]))
                AS authority_column_count
          `,
          [authorityMessageColumns],
        )
      ).rows;
      expect(artifacts).toEqual({
        segment_table: null,
        ai_run_index: null,
        authority_column_count: "0",
      });

      const [legacyRowsRemain] = (
        await client.query<{ message_count: string; run_count: string }>(
          `
            SELECT
              (SELECT count(*) FROM private_messages
                WHERE fixture_namespace = $1) AS message_count,
              (SELECT count(*) FROM private_model_runs
                WHERE fixture_namespace = $1) AS run_count
          `,
          [duplicateFixture.namespace],
        )
      ).rows;
      expect(legacyRowsRemain).toEqual({ message_count: "3", run_count: "1" });
    });
  }, 180_000);
});
