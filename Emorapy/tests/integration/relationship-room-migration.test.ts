import { randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { Client } from "pg";
import { expect, it } from "vitest";

import { parseDemoSessionEnvironment } from "@/server/config/demo-session-environment";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);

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

async function withScratchDatabase(
  testBody: (target: Client) => Promise<void>,
) {
  const environment = parseDemoSessionEnvironment(process.env);
  const databaseName = `emorapy_phaseb_red_${randomUUID().replaceAll("-", "")}`;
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

async function applyLegacyMigrations(client: Client) {
  const migrationFiles = await loadMigrationFiles();
  const legacyMigrations = migrationFiles.filter(
    (fileName) => Number(fileName.slice(0, 4)) <= 51,
  );

  expect(legacyMigrations).toHaveLength(52);
  for (const migrationFile of legacyMigrations) {
    await applyMigration(client, migrationFile);
  }

  return migrationFiles;
}

async function applyPhaseBRoomMigrations(client: Client) {
  const migrationFiles = await applyLegacyMigrations(client);
  await client.query(legacyFixtureSql);
  const phaseBRoomMigration = migrationFiles.find((fileName) =>
    fileName.startsWith("0052_"),
  );
  const phaseBPrincipalScopeMigration = migrationFiles.find((fileName) =>
    fileName.startsWith("0053_"),
  );
  const phaseBIdentityGuardMigration = migrationFiles.find((fileName) =>
    fileName.startsWith("0054_"),
  );

  expect(phaseBRoomMigration).toBeDefined();
  expect(phaseBPrincipalScopeMigration).toBeDefined();
  expect(phaseBIdentityGuardMigration).toBeDefined();
  await applyMigration(client, phaseBRoomMigration!);
  await applyMigration(client, phaseBPrincipalScopeMigration!);
  await applyMigration(client, phaseBIdentityGuardMigration!);
}

async function readRoomCounters(client: Client) {
  const result = await client.query<{
    case_id: string;
    message_sequence: string;
    event_sequence: string;
  }>(`
      SELECT case_id, message_sequence, event_sequence
      FROM relationship_rooms
      WHERE fixture_namespace = 'phaseb-migration'
        AND case_id IN (
          '00000000-0000-4000-8000-000000000030',
          '00000000-0000-4000-8000-000000000031'
        )
      ORDER BY case_id
    `);

  return result.rows;
}

const legacyFixtureSql = `
  INSERT INTO users (id, fixture_key, display_name, avatar_key, fixture_namespace) VALUES
    ('00000000-0000-4000-8000-000000000001', 'maya', 'Maya', 'maya', 'phaseb-migration'),
    ('00000000-0000-4000-8000-000000000002', 'daniel', 'Daniel', 'daniel', 'phaseb-migration');
  INSERT INTO relationship_proposals (
    id, initiator_user_id, invitee_user_id, participant_pair_key,
    current_version, status, created_at, updated_at, fixture_namespace
  ) VALUES (
    '00000000-0000-4000-8000-000000000010',
    '00000000-0000-4000-8000-000000000001',
    '00000000-0000-4000-8000-000000000002',
    '00000000-0000-4000-8000-000000000001:00000000-0000-4000-8000-000000000002',
    1, 'confirmed', '2026-07-21T10:00:00Z', '2026-07-21T10:00:00Z',
    'phaseb-migration'
  );
  INSERT INTO relationship_proposal_versions (
    proposal_id, version, neutral_label, expires_at, created_by_user_id,
    created_at
  ) VALUES (
    '00000000-0000-4000-8000-000000000010', 1, 'Legacy relationship',
    '2026-07-28T10:00:00Z', '00000000-0000-4000-8000-000000000001',
    '2026-07-21T10:00:00Z'
  );
  INSERT INTO relationships (
    id, status, established_by_proposal_id, established_by_proposal_version,
    created_at, updated_at, fixture_namespace
  ) VALUES (
    '00000000-0000-4000-8000-000000000020', 'linked',
    '00000000-0000-4000-8000-000000000010', 1,
    '2026-07-21T10:01:00Z', '2026-07-21T10:01:00Z', 'phaseb-migration'
  );
  INSERT INTO relationship_participants (
    relationship_id, user_id, joined_at, fixture_namespace
  ) VALUES
    ('00000000-0000-4000-8000-000000000020', '00000000-0000-4000-8000-000000000001', '2026-07-21T10:01:00Z', 'phaseb-migration'),
    ('00000000-0000-4000-8000-000000000020', '00000000-0000-4000-8000-000000000002', '2026-07-21T10:01:00Z', 'phaseb-migration');
  INSERT INTO repair_cases (
    id, relationship_id, created_by_user_id, neutral_topic, private_title,
    incident_prompt_private, desired_outcome_private, readiness, status,
    created_at, updated_at, version, fixture_namespace
  ) VALUES (
    '00000000-0000-4000-8000-000000000030',
    '00000000-0000-4000-8000-000000000020',
    '00000000-0000-4000-8000-000000000001', 'A plan that changed',
    'Legacy private title', 'Legacy private incident', 'Legacy private outcome',
    'ready_for_structure', 'room_active', '2026-07-21T10:02:00Z',
    '2026-07-21T10:06:00Z', 6, 'phaseb-migration'
  );
  INSERT INTO case_participants (
    case_id, user_id, status, joined_at, ready_at, next_action_code,
    fixture_namespace
  ) VALUES
    ('00000000-0000-4000-8000-000000000030', '00000000-0000-4000-8000-000000000001', 'ready', '2026-07-21T10:02:00Z', '2026-07-21T10:03:00Z', 'enter_room', 'phaseb-migration'),
    ('00000000-0000-4000-8000-000000000030', '00000000-0000-4000-8000-000000000002', 'ready', '2026-07-21T10:03:00Z', '2026-07-21T10:04:00Z', 'enter_room', 'phaseb-migration');
  INSERT INTO case_private_preparations (
    case_id, owner_user_id, private_title, incident_prompt_private,
    desired_outcome_private, readiness, started_at, created_at, updated_at,
    fixture_namespace
  ) VALUES (
    '00000000-0000-4000-8000-000000000030',
    '00000000-0000-4000-8000-000000000001', 'Legacy private title',
    'Legacy private incident', 'Legacy private outcome', 'ready_for_structure',
    '2026-07-21T10:02:00Z', '2026-07-21T10:02:00Z',
    '2026-07-21T10:03:00Z', 'phaseb-migration'
  );
  INSERT INTO room_charter_versions (
    id, case_id, version, policy_version, mode, trigger_set, status,
    resolution_kind, proposer_user_id, created_at, fixture_namespace
  ) VALUES (
    '00000000-0000-4000-8000-000000000040',
    '00000000-0000-4000-8000-000000000030', 1, 1, 'listen', '[]'::jsonb,
    'effective', 'default', '00000000-0000-4000-8000-000000000001',
    '2026-07-21T10:03:00Z', 'phaseb-migration'
  );
  INSERT INTO room_messages (
    id, case_id, author_user_id, message_type, display_content,
    client_message_id, status, created_at, version, fixture_namespace,
    room_version, author_type, facilitator_requested
  ) VALUES
    ('00000000-0000-4000-8000-000000000051', '00000000-0000-4000-8000-000000000030', '00000000-0000-4000-8000-000000000001', 'human', 'Legacy message one', '00000000-0000-4000-8000-000000000061', 'saved', '2026-07-21T10:04:00Z', 1, 'phaseb-migration', 2, 'human', false),
    ('00000000-0000-4000-8000-000000000052', '00000000-0000-4000-8000-000000000030', '00000000-0000-4000-8000-000000000002', 'human', 'Legacy message two', '00000000-0000-4000-8000-000000000062', 'saved', '2026-07-21T10:05:00Z', 1, 'phaseb-migration', 4, 'human', false);
  INSERT INTO room_domain_events (
    id, case_id, message_id, event_type, room_version, created_at,
    fixture_namespace
  ) VALUES
    ('00000000-0000-4000-8000-000000000071', '00000000-0000-4000-8000-000000000030', '00000000-0000-4000-8000-000000000051', 'room_message.saved', 2, '2026-07-21T10:04:00Z', 'phaseb-migration'),
    ('00000000-0000-4000-8000-000000000072', '00000000-0000-4000-8000-000000000030', '00000000-0000-4000-8000-000000000052', 'room_message.saved', 4, '2026-07-21T10:05:00Z', 'phaseb-migration');
`;

const oldWriterSql = `
  INSERT INTO repair_cases (
    id, relationship_id, created_by_user_id, neutral_topic, private_title,
    incident_prompt_private, desired_outcome_private, readiness, status,
    created_at, updated_at, version, fixture_namespace
  ) VALUES (
    '00000000-0000-4000-8000-000000000031',
    '00000000-0000-4000-8000-000000000020',
    '00000000-0000-4000-8000-000000000001', 'A second legacy topic',
    'Second legacy title', 'Second legacy incident', 'Second legacy outcome',
    'ready_for_structure', 'room_active', '2026-07-21T11:00:00Z',
    '2026-07-21T11:00:00Z', 1, 'phaseb-migration'
  );
  INSERT INTO room_charter_versions (
    id, case_id, version, policy_version, mode, trigger_set, status,
    resolution_kind, proposer_user_id, created_at, fixture_namespace
  ) VALUES (
    '00000000-0000-4000-8000-000000000041',
    '00000000-0000-4000-8000-000000000031', 1, 1, 'listen', '[]'::jsonb,
    'effective', 'default', '00000000-0000-4000-8000-000000000001',
    '2026-07-21T11:01:00Z', 'phaseb-migration'
  );
  INSERT INTO room_messages (
    id, case_id, author_user_id, message_type, display_content,
    client_message_id, status, created_at, version, fixture_namespace,
    room_version, author_type, facilitator_requested
  ) VALUES (
    '00000000-0000-4000-8000-000000000053',
    '00000000-0000-4000-8000-000000000031',
    '00000000-0000-4000-8000-000000000001', 'human',
    'Old writer message', '00000000-0000-4000-8000-000000000063', 'saved',
    '2026-07-21T11:02:00Z', 1, 'phaseb-migration', 2, 'human', false
  );
  INSERT INTO room_domain_events (
    id, case_id, message_id, event_type, room_version, created_at,
    fixture_namespace
  ) VALUES (
    '00000000-0000-4000-8000-000000000073',
    '00000000-0000-4000-8000-000000000031',
    '00000000-0000-4000-8000-000000000053', 'room_message.saved', 2,
    '2026-07-21T11:02:00Z', 'phaseb-migration'
  );
`;

it("upgrades legacy Room data deterministically and preserves old-writer compatibility", async () => {
  const environment = parseDemoSessionEnvironment(process.env);
  const databaseName = `emorapy_phaseb_migration_${randomUUID().replaceAll("-", "")}`;
  const databaseNamePattern = /^emorapy_phaseb_migration_[0-9a-f]{32}$/;
  const adminUrl = new URL(environment.DATABASE_URL);
  adminUrl.pathname = "/postgres";
  const targetUrl = new URL(environment.DATABASE_URL);
  targetUrl.pathname = `/${databaseName}`;
  const admin = new Client({ connectionString: adminUrl.toString() });
  let target: Client | undefined;
  let databaseCreated = false;

  expect(databaseName).toMatch(databaseNamePattern);
  await admin.connect();

  try {
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    databaseCreated = true;
    target = new Client({ connectionString: targetUrl.toString() });
    await target.connect();

    const migrationFiles = (await readdir(migrationsFolder))
      .filter((fileName) => /^\d{4}_.+\.sql$/.test(fileName))
      .sort();
    const legacyMigrations = migrationFiles.filter(
      (fileName) => Number(fileName.slice(0, 4)) <= 51,
    );
    const phaseBRoomMigration = migrationFiles.find((fileName) =>
      fileName.startsWith("0052_"),
    );
    const phaseBPrincipalScopeMigration = migrationFiles.find((fileName) =>
      fileName.startsWith("0053_"),
    );
    const phaseBIdentityGuardMigration = migrationFiles.find((fileName) =>
      fileName.startsWith("0054_"),
    );
    expect(legacyMigrations).toHaveLength(52);
    expect(phaseBRoomMigration).toBeDefined();
    expect(phaseBPrincipalScopeMigration).toBeDefined();
    expect(phaseBIdentityGuardMigration).toBeDefined();

    for (const migrationFile of legacyMigrations) {
      await applyMigration(target, migrationFile);
    }
    await target.query(legacyFixtureSql);
    await applyMigration(target, phaseBRoomMigration!);
    await applyMigration(target, phaseBPrincipalScopeMigration!);
    await applyMigration(target, phaseBIdentityGuardMigration!);

    const roomResult = await target.query<{
      id: string;
      expected_id: string;
      message_sequence: string;
      event_sequence: string;
    }>(`
        SELECT
          id,
          relationship_rooms_derive_id(fixture_namespace, case_id) AS expected_id,
          message_sequence,
          event_sequence
        FROM relationship_rooms
        WHERE fixture_namespace = 'phaseb-migration'
          AND case_id = '00000000-0000-4000-8000-000000000030'
      `);
    expect(roomResult.rows).toHaveLength(1);
    expect(roomResult.rows[0]).toMatchObject({
      id: roomResult.rows[0]?.expected_id,
      message_sequence: "2",
      event_sequence: "2",
    });

    const messageResult = await target.query<{
      id: string;
      display_content: string;
      room_id: string;
      message_sequence: string;
    }>(`
        SELECT id, display_content, room_id, message_sequence
        FROM room_messages
        WHERE fixture_namespace = 'phaseb-migration'
        ORDER BY message_sequence
      `);
    expect(messageResult.rows).toEqual([
      {
        id: "00000000-0000-4000-8000-000000000051",
        display_content: "Legacy message one",
        room_id: roomResult.rows[0]?.id,
        message_sequence: "1",
      },
      {
        id: "00000000-0000-4000-8000-000000000052",
        display_content: "Legacy message two",
        room_id: roomResult.rows[0]?.id,
        message_sequence: "2",
      },
    ]);

    const eventResult = await target.query<{
      id: string;
      room_id: string;
      event_sequence: string;
    }>(`
        SELECT id, room_id, event_sequence
        FROM room_domain_events
        WHERE fixture_namespace = 'phaseb-migration'
        ORDER BY event_sequence
      `);
    expect(eventResult.rows).toEqual([
      {
        id: "00000000-0000-4000-8000-000000000071",
        room_id: roomResult.rows[0]?.id,
        event_sequence: "1",
      },
      {
        id: "00000000-0000-4000-8000-000000000072",
        room_id: roomResult.rows[0]?.id,
        event_sequence: "2",
      },
    ]);

    const preservationResult = await target.query<{
      charter_room_id: string;
      private_title: string;
      incident_prompt_private: string;
      desired_outcome_private: string;
      nullable_root_count: string;
    }>(`
        SELECT
          (SELECT room_id FROM room_charter_versions WHERE id = '00000000-0000-4000-8000-000000000040') AS charter_room_id,
          private_title,
          incident_prompt_private,
          desired_outcome_private,
          (SELECT count(*) FROM information_schema.columns
            WHERE table_schema = 'public'
              AND table_name = 'repair_cases'
              AND column_name IN ('private_title', 'incident_prompt_private', 'desired_outcome_private')
              AND is_nullable = 'YES') AS nullable_root_count
        FROM repair_cases
        WHERE id = '00000000-0000-4000-8000-000000000030'
      `);
    expect(preservationResult.rows[0]).toEqual({
      charter_room_id: roomResult.rows[0]?.id,
      private_title: "Legacy private title",
      incident_prompt_private: "Legacy private incident",
      desired_outcome_private: "Legacy private outcome",
      nullable_root_count: "3",
    });

    await target.query(oldWriterSql);
    const compatibilityResult = await target.query<{
      room_id: string;
      expected_id: string;
      message_room_id: string;
      message_sequence: string;
      event_room_id: string;
      event_sequence: string;
      charter_room_id: string;
      room_message_sequence: string;
      room_event_sequence: string;
    }>(`
        SELECT
          room.id AS room_id,
          relationship_rooms_derive_id(room.fixture_namespace, room.case_id) AS expected_id,
          message.room_id AS message_room_id,
          message.message_sequence,
          event.room_id AS event_room_id,
          event.event_sequence,
          charter.room_id AS charter_room_id,
          room.message_sequence AS room_message_sequence,
          room.event_sequence AS room_event_sequence
        FROM relationship_rooms AS room
        JOIN room_messages AS message
          ON message.fixture_namespace = room.fixture_namespace
          AND message.case_id = room.case_id
        JOIN room_domain_events AS event
          ON event.fixture_namespace = room.fixture_namespace
          AND event.case_id = room.case_id
        JOIN room_charter_versions AS charter
          ON charter.fixture_namespace = room.fixture_namespace
          AND charter.case_id = room.case_id
        WHERE room.case_id = '00000000-0000-4000-8000-000000000031'
      `);
    expect(compatibilityResult.rows).toHaveLength(1);
    expect(compatibilityResult.rows[0]).toEqual({
      room_id: compatibilityResult.rows[0]?.expected_id,
      expected_id: compatibilityResult.rows[0]?.expected_id,
      message_room_id: compatibilityResult.rows[0]?.expected_id,
      message_sequence: "1",
      event_room_id: compatibilityResult.rows[0]?.expected_id,
      event_sequence: "1",
      charter_room_id: compatibilityResult.rows[0]?.expected_id,
      room_message_sequence: "1",
      room_event_sequence: "1",
    });

    await target.query(`
        INSERT INTO room_charter_versions (
          id, case_id, version, policy_version, mode, trigger_set, status,
          resolution_kind, proposer_user_id, created_at, fixture_namespace
        ) VALUES (
          '00000000-0000-4000-8000-000000000042',
          '00000000-0000-4000-8000-000000000030', 2, 1, 'mention',
          '[]'::jsonb, 'pending', 'pending_bilateral',
          '00000000-0000-4000-8000-000000000001',
          '2026-07-21T11:03:00Z', 'phaseb-migration'
        );
        INSERT INTO case_invitations (
          id, case_id, inviter_user_id, intended_user_id, current_version,
          status, sent_at, updated_at, fixture_namespace
        ) VALUES
          ('00000000-0000-4000-8000-000000000080', '00000000-0000-4000-8000-000000000030', '00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002', 1, 'sent', '2026-07-21T11:04:00Z', '2026-07-21T11:04:00Z', 'phaseb-migration'),
          ('00000000-0000-4000-8000-000000000081', '00000000-0000-4000-8000-000000000031', '00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002', 1, 'sent', '2026-07-21T11:04:00Z', '2026-07-21T11:04:00Z', 'phaseb-migration');
      `);
    await expect(
      target.query(`
          INSERT INTO case_invitation_versions (
            invitation_id, version, neutral_topic, process_copy_version,
            privacy_copy_version, bound_charter_version_id, expires_at,
            created_by_user_id, created_at
          ) VALUES (
            '00000000-0000-4000-8000-000000000080', 1,
            'A plan that changed', 'process-v2', 'privacy-v2',
            '00000000-0000-4000-8000-000000000042',
            '2026-07-28T11:04:00Z',
            '00000000-0000-4000-8000-000000000001',
            '2026-07-21T11:04:00Z'
          )
        `),
    ).resolves.toBeDefined();
    await expect(
      target.query(`
          INSERT INTO case_invitation_versions (
            invitation_id, version, neutral_topic, process_copy_version,
            privacy_copy_version, bound_charter_version_id, expires_at,
            created_by_user_id, created_at
          ) VALUES (
            '00000000-0000-4000-8000-000000000081', 1,
            'A second legacy topic', 'process-v2', 'privacy-v2',
            '00000000-0000-4000-8000-000000000042',
            '2026-07-28T11:04:00Z',
            '00000000-0000-4000-8000-000000000001',
            '2026-07-21T11:04:00Z'
          )
        `),
    ).rejects.toThrow(
      /bound invitation charter is outside the invitation Case scope/,
    );
    const bindingResult = await target.query<{
      accepted_count: string;
      rejected_count: string;
    }>(`
        SELECT
          (SELECT count(*) FROM case_invitation_versions
            WHERE invitation_id = '00000000-0000-4000-8000-000000000080'
              AND bound_charter_version_id = '00000000-0000-4000-8000-000000000042') AS accepted_count,
          (SELECT count(*) FROM case_invitation_versions
            WHERE invitation_id = '00000000-0000-4000-8000-000000000081') AS rejected_count
      `);
    expect(bindingResult.rows[0]).toEqual({
      accepted_count: "1",
      rejected_count: "0",
    });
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
}, 30_000);

it("rejects a caller-supplied message Room that mismatches its Case without advancing counters", async () => {
  await withScratchDatabase(async (target) => {
    await applyPhaseBRoomMigrations(target);
    await target.query(oldWriterSql);
    const beforeCounters = await readRoomCounters(target);
    const roomResult = await target.query<{ id: string }>(`
        SELECT id
        FROM relationship_rooms
        WHERE fixture_namespace = 'phaseb-migration'
          AND case_id = '00000000-0000-4000-8000-000000000031'
    `);
    let insertError: unknown;

    expect(roomResult.rows).toHaveLength(1);
    try {
      await target.query(
        `
          INSERT INTO room_messages (
            id, case_id, author_user_id, message_type, display_content,
            client_message_id, status, created_at, version, fixture_namespace,
            room_version, author_type, facilitator_requested, room_id
          ) VALUES (
            '00000000-0000-4000-8000-000000000054',
            '00000000-0000-4000-8000-000000000030',
            '00000000-0000-4000-8000-000000000001', 'human',
            'Mismatched Room message',
            '00000000-0000-4000-8000-000000000064', 'saved',
            '2026-07-21T11:05:00Z', 1, 'phaseb-migration', 5, 'human', false,
            $1
          )
        `,
        [roomResult.rows[0]?.id],
      );
    } catch (error) {
      insertError = error;
    }

    const afterCounters = await readRoomCounters(target);
    const insertedResult = await target.query<{ count: string }>(`
        SELECT count(*)
        FROM room_messages
        WHERE id = '00000000-0000-4000-8000-000000000054'
      `);

    expect
      .soft(String(insertError))
      .toMatch(
        /relationship Room identity is missing or mismatched for message Case/,
      );
    expect.soft(afterCounters).toEqual(beforeCounters);
    expect(insertedResult.rows[0]?.count).toBe("0");
  });
}, 30_000);

it("rejects a caller-supplied event Room that mismatches its Case without advancing counters", async () => {
  await withScratchDatabase(async (target) => {
    await applyPhaseBRoomMigrations(target);
    await target.query(oldWriterSql);
    const beforeCounters = await readRoomCounters(target);
    const roomResult = await target.query<{ id: string }>(`
        SELECT id
        FROM relationship_rooms
        WHERE fixture_namespace = 'phaseb-migration'
          AND case_id = '00000000-0000-4000-8000-000000000031'
      `);
    let insertError: unknown;

    expect(roomResult.rows).toHaveLength(1);
    try {
      await target.query(
        `
          INSERT INTO room_domain_events (
            id, case_id, charter_version_id, event_type, room_version,
            created_at, fixture_namespace, room_id
          ) VALUES (
            '00000000-0000-4000-8000-000000000074',
            '00000000-0000-4000-8000-000000000030',
            '00000000-0000-4000-8000-000000000040',
            'room_charter.changed', 5, '2026-07-21T11:05:00Z',
            'phaseb-migration', $1
          )
        `,
        [roomResult.rows[0]?.id],
      );
    } catch (error) {
      insertError = error;
    }

    const afterCounters = await readRoomCounters(target);
    const insertedResult = await target.query<{ count: string }>(`
        SELECT count(*)
        FROM room_domain_events
        WHERE id = '00000000-0000-4000-8000-000000000074'
      `);

    expect
      .soft(String(insertError))
      .toMatch(
        /relationship Room identity is missing or mismatched for event Case/,
      );
    expect.soft(afterCounters).toEqual(beforeCounters);
    expect(insertedResult.rows[0]?.count).toBe("0");
  });
}, 30_000);

it("[EMO-CTX-MIGRATE-001] backfills source-time authority fail closed, fences rolling writers, and rolls back by disablement", async () => {
  await withScratchDatabase(async (target) => {
    await applyPhaseBRoomMigrations(target);
    const migrationFiles = await loadMigrationFiles();
    for (const migrationFile of migrationFiles.filter((fileName) => {
      const migrationNumber = Number(fileName.slice(0, 4));
      return migrationNumber >= 55 && migrationNumber <= 63;
    })) {
      await applyMigration(target, migrationFile);
    }
    const sourceTimeMigrations = migrationFiles.filter((fileName) => {
      const migrationNumber = Number(fileName.slice(0, 4));
      return migrationNumber >= 64 && migrationNumber <= 73;
    });
    expect(sourceTimeMigrations).toHaveLength(10);
    for (const migrationFile of sourceTimeMigrations) {
      await applyMigration(target, migrationFile);
    }

    const backfilled = await target.query<{
      creation_class: string;
      future_state: string;
      future_status: string;
      compatibility_revision: string;
      provenance: string;
    }>(`
      select
        creation_shared_ai_use_class as creation_class,
        source_author_future_use_state as future_state,
        future_shared_ai_use_status as future_status,
        source_time_compatibility_revision as compatibility_revision,
        source_time_migration_provenance as provenance
      from room_messages
      where fixture_namespace = 'phaseb-migration'
      order by message_sequence
    `);
    expect(backfilled.rows).toEqual([
      {
        creation_class: "legacy_unknown",
        future_state: "legacy_unknown",
        future_status: "legacy_unknown",
        compatibility_revision: "0",
        provenance: "legacy_backfill",
      },
      {
        creation_class: "legacy_unknown",
        future_state: "legacy_unknown",
        future_status: "legacy_unknown",
        compatibility_revision: "0",
        provenance: "legacy_backfill",
      },
    ]);

    await target.query(oldWriterSql);
    const legacyWriter = await target.query<{
      future_status: string;
      provenance: string;
    }>(`
      select
        future_shared_ai_use_status as future_status,
        source_time_migration_provenance as provenance
      from room_messages
      where id = '00000000-0000-4000-8000-000000000053'
    `);
    expect(legacyWriter.rows[0]).toEqual({
      future_status: "legacy_unknown",
      provenance: "legacy_writer",
    });

    await target.query(`
      insert into room_messages (
        id, case_id, author_user_id, message_type, display_content,
        client_message_id, status, created_at, version, fixture_namespace,
        room_version, author_type, facilitator_requested,
        charter_version_at_creation, creation_shared_ai_use_class,
        source_author_future_use_version, source_author_future_use_state,
        future_shared_ai_use_status, source_time_compatibility_revision,
        source_time_migration_provenance, source_time_migrated_at
      ) values (
        '00000000-0000-4000-8000-000000000055',
        '00000000-0000-4000-8000-000000000030',
        '00000000-0000-4000-8000-000000000001', 'human',
        'Exact new writer message',
        '00000000-0000-4000-8000-000000000065', 'saved',
        '2026-07-21T12:00:00Z', 1, 'phaseb-migration', 7, 'human', false,
        1, 'ordinary_prohibited', 1, 'eligible', 'prohibited', 1,
        'new_write', '2026-07-21T12:00:00Z'
      )
    `);
    const newWriter = await target.query<{
      charter_version: string;
      creation_class: string;
      future_status: string;
      provenance: string;
    }>(`
      select
        charter_version_at_creation as charter_version,
        creation_shared_ai_use_class as creation_class,
        future_shared_ai_use_status as future_status,
        source_time_migration_provenance as provenance
      from room_messages
      where id = '00000000-0000-4000-8000-000000000055'
    `);
    expect(newWriter.rows[0]).toEqual({
      charter_version: "1",
      creation_class: "ordinary_prohibited",
      future_status: "prohibited",
      provenance: "new_write",
    });

    await expect(
      target.query(`
        update room_messages
        set display_content = 'Mutated exact text'
        where id = '00000000-0000-4000-8000-000000000055'
      `),
    ).rejects.toThrow(/Room message source-time snapshot is immutable/);

    await expect(
      target.query(`
        update room_messages
        set source_author_future_use_state = null
        where id = '00000000-0000-4000-8000-000000000055'
      `),
    ).rejects.toThrow(/Room message future-use transition is invalid/);

    const exactConstraints = await target.query<{ count: string }>(`
      select count(*)::text as count
      from pg_constraint
      where conname in (
        'decision_core_manifest_items_room_message_version_fk',
        'room_message_retrospective_grant_decisions_grant_version_fk',
        'room_message_retrospective_grant_decisions_participant_snapshot_fk',
        'room_message_retrospective_grant_participants_grant_version_fk',
        'room_message_retrospective_grant_sources_grant_version_fk',
        'room_message_retrospective_grant_sources_message_version_fk',
        'room_message_retrospective_grants_room_scope_fk',
        'room_messages_retrospective_grant_version_fk'
      )
    `);
    expect(exactConstraints.rows[0]?.count).toBe("8");

    const decisionOperationIndex = await target.query<{
      indexdef: string;
    }>(`
      select indexdef
      from pg_indexes
      where schemaname = 'public'
        and tablename = 'room_message_retrospective_grant_decisions'
        and indexname = 'room_message_retrospective_grant_decisions_operation_unique'
    `);
    expect(decisionOperationIndex.rows).toHaveLength(1);
    expect(decisionOperationIndex.rows[0]?.indexdef).toMatch(
      /CREATE UNIQUE INDEX .* \(operation_id\)/i,
    );

    const sourceGuardDefinition = await target.query<{ definition: string }>(`
      select pg_get_functiondef(
        'public.room_message_retrospective_grant_sources_guard()'::regprocedure
      ) as definition
    `);
    expect(sourceGuardDefinition.rows[0]?.definition).toMatch(
      /FOR UPDATE OF grant_record/i,
    );

    const manifestSealTriggers = await target.query<{ count: string }>(`
      select count(*)::text as count
      from pg_trigger
      where not tgisinternal
        and tgname in (
          'decision_core_manifests_guard_immutable',
          'decision_core_manifest_items_guard_sealed',
          'decision_core_memory_manifest_items_guard_sealed',
          'shared_frame_runs_guard_manifest_seal',
          'shared_frames_guard_manifest_seal',
          'ai_interventions_guard_manifest_seal',
          'agreement_draft_runs_guard_manifest_seal'
        )
    `);
    expect(manifestSealTriggers.rows[0]?.count).toBe("7");

    const permanentSealCatalog = await target.query<{
      table_name: string | null;
      check_count: string;
      foreign_key_count: string;
      guard_trigger_count: string;
    }>(`
      select
        to_regclass('public.decision_core_manifest_seals')::text as table_name,
        (select count(*)::text
          from pg_constraint
          where conrelid = 'public.decision_core_manifest_seals'::regclass
            and conname = 'decision_core_manifest_seals_item_count_positive'
            and contype = 'c') as check_count,
        (select count(*)::text
          from pg_constraint
          where conrelid = 'public.decision_core_manifest_seals'::regclass
            and conname = 'decision_core_manifest_seals_manifest_id_decision_core_manifests_id_fk'
            and contype = 'f') as foreign_key_count,
        (select count(*)::text
          from pg_trigger
          where tgrelid = 'public.decision_core_manifest_seals'::regclass
            and tgname = 'decision_core_manifest_seals_guard_append_only'
            and not tgisinternal) as guard_trigger_count
    `);
    expect(permanentSealCatalog.rows[0]).toEqual({
      table_name: "decision_core_manifest_seals",
      check_count: "1",
      foreign_key_count: "1",
      guard_trigger_count: "1",
    });

    const permanentSealGuardDefinition = await target.query<{
      definition: string;
    }>(`
      select pg_get_functiondef(
        'public.ctx004a_decision_core_manifest_seals_guard_append_only()'::regprocedure
      ) as definition
    `);
    expect(permanentSealGuardDefinition.rows[0]?.definition).toMatch(
      /Decision Core manifest seals are append-only/i,
    );

    const consumerSealDefinition = await target.query<{
      definition: string;
    }>(`
      select pg_get_functiondef(
        'public.ctx004a_decision_core_consumer_guard_manifest_seal()'::regprocedure
      ) as definition
    `);
    expect(consumerSealDefinition.rows[0]?.definition).toMatch(
      /Decision Core consumer manifest binding is immutable/i,
    );
    expect(consumerSealDefinition.rows[0]?.definition).toMatch(
      /ON CONFLICT \(manifest_id\) DO NOTHING/i,
    );
    expect(consumerSealDefinition.rows[0]?.definition).toMatch(
      /FOR UPDATE OF seal/i,
    );
    expect(consumerSealDefinition.rows[0]?.definition).toMatch(
      /sealed item count does not match the current item set/i,
    );

    const recursiveLineageDefinition = await target.query<{
      definition: string;
    }>(`
      select pg_get_functiondef(
        'public.ctx004a_manifest_depends_on_room_message(uuid,uuid,bigint,text,uuid)'::regprocedure
      ) as definition
    `);
    expect(recursiveLineageDefinition.rows[0]?.definition).toMatch(
      /WITH RECURSIVE manifest_closure/i,
    );
    expect(recursiveLineageDefinition.rows[0]?.definition).toMatch(
      /closure\.depth < 8/i,
    );
    expect(recursiveLineageDefinition.rows[0]?.definition).toMatch(
      /\bUNION\b/i,
    );
    expect(recursiveLineageDefinition.rows[0]?.definition).not.toMatch(
      /\bUNION ALL\b/i,
    );
    expect(recursiveLineageDefinition.rows[0]?.definition).not.toMatch(
      /\bpath\b/i,
    );

    const causalWithdrawalDefinition = await target.query<{
      definition: string;
    }>(`
      select pg_get_functiondef(
        'public.ai_interventions_guard_causal_withdrawal()'::regprocedure
      ) as definition
    `);
    expect(causalWithdrawalDefinition.rows[0]?.definition).toMatch(
      /ctx004a_manifest_depends_on_room_message/i,
    );

    await expect(
      target.query(`
        update room_messages
        set
          future_shared_ai_use_status = 'eligible',
          retrospective_grant_id = '00000000-0000-4000-8000-000000000099',
          retrospective_grant_version = 1
        where id = '00000000-0000-4000-8000-000000000055'
      `),
    ).rejects.toThrow(/Room message retrospective grant source is mismatched/);

    await expect(
      target.query(`
        insert into room_messages (
          id, case_id, author_user_id, message_type, display_content,
          client_message_id, status, created_at, version, fixture_namespace,
          room_version, author_type, facilitator_requested,
          charter_version_at_creation
        ) values (
          '00000000-0000-4000-8000-000000000056',
          '00000000-0000-4000-8000-000000000030',
          '00000000-0000-4000-8000-000000000001', 'human',
          'Partial writer message',
          '00000000-0000-4000-8000-000000000066', 'saved',
          '2026-07-21T12:01:00Z', 1, 'phaseb-migration', 8, 'human', false, 1
        )
      `),
    ).rejects.toThrow(/source-time authority is partial/);

    await target.query(`
      update room_messages
      set
        source_author_future_use_version = 2,
        source_author_future_use_state = 'withdrawn',
        retrospective_grant_id = null,
        retrospective_grant_version = null,
        future_shared_ai_use_status = 'prohibited'
      where id = '00000000-0000-4000-8000-000000000055'
    `);
    await expect(
      target.query(`
        update room_messages
        set
          source_author_future_use_version = 3,
          source_author_future_use_state = 'eligible'
        where id = '00000000-0000-4000-8000-000000000055'
      `),
    ).rejects.toThrow(/Room message future-use transition is invalid/);

    await expect(
      target.query(`
        insert into shared_ai_source_time_receipts (
          id, operation_id, case_id, task_id, purpose, phase, runtime_mode,
          compatibility_revision, selector_revision, selected_source_count,
          omitted_source_count, source_set_digest, outcome, reason_code,
          provider_handoff_allowed, created_at, fixture_namespace
        ) values (
          '00000000-0000-4000-8000-000000000091', null,
          '00000000-0000-4000-8000-000000000030', 'AI-SHR-CONVERSE-001',
          'shared_conversation', 'dispatch', 'enforced', 1, null, 1, 0,
          repeat('a', 64), 'allowed', 'invalid_null_bypass', true,
          '2026-07-21T12:03:00Z', 'phaseb-migration'
        )
      `),
    ).rejects.toThrow(/shared_ai_source_time_receipts_shape/);

    await target.query(`
      insert into decision_core_manifests (
        id, case_id, operation_id, task_id, room_version,
        charter_version_id, charter_version, charter_mode, manifest_hash,
        created_by_user_id, created_at, fixture_namespace
      ) values (
        '00000000-0000-4000-8000-000000000099',
        '00000000-0000-4000-8000-000000000030',
        '00000000-0000-4000-8000-000000000092', 'AI-SHR-CONVERSE-001', 7,
        '00000000-0000-4000-8000-000000000040', 1, 'mention', repeat('c', 64),
        '00000000-0000-4000-8000-000000000001',
        '2026-07-21T12:04:00Z', 'phaseb-migration'
      );
      insert into decision_core_manifest_items (
        manifest_id, ordinal, subject_type, source_id, source_version,
        source_user_id, room_message_id, authority, content_hash
      ) values (
        '00000000-0000-4000-8000-000000000099', 0, 'room_message',
        'message:00000000-0000-4000-8000-000000000055:v1', 1,
        '00000000-0000-4000-8000-000000000001',
        '00000000-0000-4000-8000-000000000055', 'shared_human_message',
        repeat('d', 64)
      )
    `);

    await expect(
      target.query(`
        insert into ai_interventions (
          id, case_id, actor_user_id, direct_mention_message_id,
          idempotency_key, request_fingerprint, trigger_type,
          charter_version_id, charter_version, manifest_id, task_id,
          task_version, prompt_version, schema_version, status, created_at,
          fixture_namespace
        ) values (
          '00000000-0000-4000-8000-000000000092',
          '00000000-0000-4000-8000-000000000030',
          '00000000-0000-4000-8000-000000000001',
          '00000000-0000-4000-8000-000000000055',
          'missing-source-time-authority', repeat('b', 64), 'direct_mention',
          '00000000-0000-4000-8000-000000000040', 1,
          '00000000-0000-4000-8000-000000000099', 'AI-SHR-CONVERSE-001',
          '1.0.0', 'p1', '1', 'pending', '2026-07-21T12:04:00Z',
          'phaseb-migration'
        )
      `),
    ).rejects.toThrow(/New AI intervention source-time authority is required/);

    const authorityTriggers = await target.query<{ count: string }>(`
      select count(*)::text as count
      from pg_trigger
      where not tgisinternal
        and tgname in (
          'room_messages_guard_source_time_immutability',
          'room_message_retrospective_grant_sources_guard',
          'room_message_retrospective_grant_participants_guard',
          'room_message_retrospective_grants_guard',
          'room_message_retrospective_grant_decisions_guard',
          'ai_interventions_require_source_time_authority',
          'operation_receipts_guard_referenced_immutability',
          'ai_interventions_guard_causal_withdrawal',
          'shared_ai_source_time_receipts_guard_append_only'
        )
    `);
    expect(authorityTriggers.rows[0]?.count).toBe("9");

    await target.query(`
      update shared_ai_source_time_controls
      set execution_state = 'enforced', activated_at = now(), updated_at = now()
      where fixture_namespace = 'phaseb-migration'
    `);
    const rollbackSql = await readFile(
      fileURLToPath(
        new URL(
          "../../scripts/database/rollback-ctx004a-source-time.sql",
          import.meta.url,
        ),
      ),
      "utf8",
    );
    await target.query(rollbackSql);
    const rollback = await target.query<{
      execution_state: string;
      activated_at: Date | null;
      authority_column_count: string;
    }>(`
      select
        (select execution_state::text
          from shared_ai_source_time_controls
          where fixture_namespace = 'phaseb-migration') as execution_state,
        (select activated_at
          from shared_ai_source_time_controls
          where fixture_namespace = 'phaseb-migration') as activated_at,
        (select count(*)::text
          from information_schema.columns
          where table_schema = 'public'
            and table_name = 'room_messages'
            and column_name in (
              'charter_version_at_creation',
              'creation_shared_ai_use_class',
              'source_author_future_use_state',
              'future_shared_ai_use_status'
            )) as authority_column_count
    `);
    expect(rollback.rows[0]).toEqual({
      execution_state: "disabled",
      activated_at: null,
      authority_column_count: "4",
    });

    await target.query(`
      insert into room_messages (
        id, case_id, author_user_id, message_type, display_content,
        client_message_id, status, created_at, version, fixture_namespace,
        room_version, author_type, facilitator_requested
      ) values (
        '00000000-0000-4000-8000-000000000057',
        '00000000-0000-4000-8000-000000000030',
        '00000000-0000-4000-8000-000000000001', 'human',
        'Old writer remains fail closed after rollback',
        '00000000-0000-4000-8000-000000000067', 'saved',
        '2026-07-21T12:02:00Z', 1, 'phaseb-migration', 9, 'human', false
      )
    `);
    const postRollbackWriter = await target.query<{
      future_status: string;
      provenance: string;
    }>(`
      select
        future_shared_ai_use_status as future_status,
        source_time_migration_provenance as provenance
      from room_messages
      where id = '00000000-0000-4000-8000-000000000057'
    `);
    expect(postRollbackWriter.rows[0]).toEqual({
      future_status: "legacy_unknown",
      provenance: "legacy_writer",
    });
  });
}, 30_000);

it("allocates only matched server-owned sequences and rolls back failed inserts", async () => {
  await withScratchDatabase(async (target) => {
    await applyPhaseBRoomMigrations(target);
    const roomResult = await target.query<{ id: string }>(`
        SELECT id
        FROM relationship_rooms
        WHERE fixture_namespace = 'phaseb-migration'
          AND case_id = '00000000-0000-4000-8000-000000000030'
      `);
    const roomId = roomResult.rows[0]?.id;

    expect(roomId).toBeDefined();
    await target.query(
      `
        INSERT INTO room_messages (
          id, case_id, author_user_id, message_type, display_content,
          client_message_id, status, created_at, version, fixture_namespace,
          room_version, author_type, facilitator_requested, room_id
        ) VALUES (
          '00000000-0000-4000-8000-000000000055',
          '00000000-0000-4000-8000-000000000030',
          '00000000-0000-4000-8000-000000000001', 'human',
          'Matched Room message',
          '00000000-0000-4000-8000-000000000065', 'saved',
          '2026-07-21T11:06:00Z', 1, 'phaseb-migration', 5, 'human', false,
          $1
        )
      `,
      [roomId],
    );
    await target.query(
      `
        INSERT INTO room_domain_events (
          id, case_id, charter_version_id, event_type, room_version,
          created_at, fixture_namespace, room_id
        ) VALUES (
          '00000000-0000-4000-8000-000000000075',
          '00000000-0000-4000-8000-000000000030',
          '00000000-0000-4000-8000-000000000040',
          'room_charter.changed', 5, '2026-07-21T11:06:00Z',
          'phaseb-migration', $1
        )
      `,
      [roomId],
    );

    const allocatedResult = await target.query<{
      message_sequence: string;
      event_sequence: string;
    }>(`
        SELECT
          (SELECT message_sequence FROM room_messages
            WHERE id = '00000000-0000-4000-8000-000000000055') AS message_sequence,
          (SELECT event_sequence FROM room_domain_events
            WHERE id = '00000000-0000-4000-8000-000000000075') AS event_sequence
      `);
    expect(allocatedResult.rows[0]).toEqual({
      message_sequence: "3",
      event_sequence: "3",
    });

    const countersAfterAllocation = await readRoomCounters(target);
    await expect(
      target.query(
        `
          INSERT INTO room_messages (
            id, case_id, author_user_id, message_type, display_content,
            client_message_id, status, created_at, version, fixture_namespace,
            room_version, author_type, facilitator_requested, room_id,
            message_sequence
          ) VALUES (
            '00000000-0000-4000-8000-000000000056',
            '00000000-0000-4000-8000-000000000030',
            '00000000-0000-4000-8000-000000000001', 'human',
            'Caller sequenced Room message',
            '00000000-0000-4000-8000-000000000066', 'saved',
            '2026-07-21T11:07:00Z', 1, 'phaseb-migration', 6, 'human', false,
            $1, 4
          )
        `,
        [roomId],
      ),
    ).rejects.toThrow(/relationship Room message sequence is server allocated/);
    await expect(
      target.query(`
          INSERT INTO room_messages (
            id, case_id, author_user_id, message_type, display_content,
            client_message_id, status, created_at, version, fixture_namespace,
            room_version, author_type, facilitator_requested, message_sequence
          ) VALUES (
            '00000000-0000-4000-8000-000000000057',
            '00000000-0000-4000-8000-000000000030',
            '00000000-0000-4000-8000-000000000001', 'human',
            'Identity-free sequenced message',
            '00000000-0000-4000-8000-000000000067', 'saved',
            '2026-07-21T11:08:00Z', 1, 'phaseb-migration', 7, 'human', false,
            4
          )
        `),
    ).rejects.toThrow(/relationship Room message sequence is server allocated/);
    await expect(
      target.query(
        `
          INSERT INTO room_messages (
            id, case_id, author_type, message_type, display_content,
            status, created_at, version, fixture_namespace, room_version,
            facilitator_requested, room_id
          ) VALUES (
            '00000000-0000-4000-8000-000000000058',
            '00000000-0000-4000-8000-000000000030', 'human', 'human',
            'Invalid author shape', 'saved', '2026-07-21T11:09:00Z', 1,
            'phaseb-migration', 8, false, $1
          )
        `,
        [roomId],
      ),
    ).rejects.toThrow(/room_messages_author_shape/);

    await expect(
      target.query(
        `
          INSERT INTO room_domain_events (
            id, case_id, charter_version_id, event_type, room_version,
            created_at, fixture_namespace, room_id, event_sequence
          ) VALUES (
            '00000000-0000-4000-8000-000000000076',
            '00000000-0000-4000-8000-000000000030',
            '00000000-0000-4000-8000-000000000040',
            'room_charter.changed', 6, '2026-07-21T11:07:00Z',
            'phaseb-migration', $1, 4
          )
        `,
        [roomId],
      ),
    ).rejects.toThrow(/relationship Room event sequence is server allocated/);
    await expect(
      target.query(`
          INSERT INTO room_domain_events (
            id, case_id, charter_version_id, event_type, room_version,
            created_at, fixture_namespace, event_sequence
          ) VALUES (
            '00000000-0000-4000-8000-000000000077',
            '00000000-0000-4000-8000-000000000030',
            '00000000-0000-4000-8000-000000000040',
            'room_charter.changed', 7, '2026-07-21T11:08:00Z',
            'phaseb-migration', 4
          )
        `),
    ).rejects.toThrow(/relationship Room event sequence is server allocated/);
    await expect(
      target.query(
        `
          INSERT INTO room_domain_events (
            id, case_id, event_type, room_version, created_at,
            fixture_namespace, room_id
          ) VALUES (
            '00000000-0000-4000-8000-000000000078',
            '00000000-0000-4000-8000-000000000030',
            'room_charter.changed', 8, '2026-07-21T11:09:00Z',
            'phaseb-migration', $1
          )
        `,
        [roomId],
      ),
    ).rejects.toThrow(/room_domain_events_subject_check/);

    expect(await readRoomCounters(target)).toEqual(countersAfterAllocation);
  });
}, 30_000);

it("rejects participant namespaces that differ from a parent Relationship without a Case", async () => {
  await withScratchDatabase(async (target) => {
    const migrationFiles = await applyLegacyMigrations(target);
    const phaseBRoomMigration = migrationFiles.find((fileName) =>
      fileName.startsWith("0052_"),
    );
    const phaseBIdentityGuardMigration = migrationFiles.find((fileName) =>
      fileName.startsWith("0054_"),
    );

    expect(phaseBRoomMigration).toBeDefined();
    expect(phaseBIdentityGuardMigration).toBeDefined();
    await target.query(legacyFixtureSql);
    await target.query(`
        INSERT INTO relationship_proposals (
          id, initiator_user_id, invitee_user_id, participant_pair_key,
          current_version, status, created_at, updated_at, fixture_namespace
        ) VALUES (
          '00000000-0000-4000-8000-000000000011',
          '00000000-0000-4000-8000-000000000001',
          '00000000-0000-4000-8000-000000000002',
          '00000000-0000-4000-8000-000000000001:00000000-0000-4000-8000-000000000002',
          1, 'confirmed', '2026-07-21T12:00:00Z', '2026-07-21T12:00:00Z',
          'phaseb-parent'
        );
        INSERT INTO relationships (
          id, status, established_by_proposal_id, established_by_proposal_version,
          created_at, updated_at, fixture_namespace
        ) VALUES (
          '00000000-0000-4000-8000-000000000021', 'linked',
          '00000000-0000-4000-8000-000000000011', 1,
          '2026-07-21T12:01:00Z', '2026-07-21T12:01:00Z', 'phaseb-parent'
        );
        INSERT INTO relationship_participants (
          relationship_id, user_id, joined_at, fixture_namespace
        ) VALUES
          ('00000000-0000-4000-8000-000000000021', '00000000-0000-4000-8000-000000000001', '2026-07-21T12:01:00Z', 'phaseb-foreign'),
          ('00000000-0000-4000-8000-000000000021', '00000000-0000-4000-8000-000000000002', '2026-07-21T12:01:00Z', 'phaseb-foreign');
      `);
    const caseResult = await target.query<{ count: string }>(`
        SELECT count(*)
        FROM repair_cases
        WHERE relationship_id = '00000000-0000-4000-8000-000000000021'
      `);
    let migrationError: unknown;

    expect(caseResult.rows[0]?.count).toBe("0");
    try {
      await applyMigration(target, phaseBRoomMigration!);
      await applyMigration(target, phaseBIdentityGuardMigration!);
    } catch (error) {
      migrationError = error;
    }

    expect(migrationError).toBeInstanceOf(Error);
    expect(String(migrationError)).toMatch(
      /phase_b_preflight: relationship participant namespace does not match parent Relationship/i,
    );
  });
}, 30_000);
