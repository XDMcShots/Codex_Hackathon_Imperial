import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  foreignKey,
  index,
  integer,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

import { users } from "./identity";
import { relationshipParticipants, relationships } from "./relationship";
import { relationshipRooms } from "./relationship-room";
import { roomMessages } from "./room";

export const sharedLivingMemoryRunStatus = pgEnum(
  "shared_living_memory_run_status",
  ["pending", "validated", "withheld"],
);

export const sharedLivingMemoryRuns = pgTable(
  "shared_living_memory_runs",
  {
    id: uuid("id").primaryKey(),
    relationshipId: uuid("relationship_id")
      .notNull()
      .references(() => relationships.id, { onDelete: "restrict" }),
    caseId: uuid("case_id").notNull(),
    roomId: uuid("room_id").notNull(),
    actorUserId: uuid("actor_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    checkpointMessageId: uuid("checkpoint_message_id").notNull(),
    checkpointMessageVersion: bigint("checkpoint_message_version", {
      mode: "number",
    }).notNull(),
    checkpointMessageSequence: bigint("checkpoint_message_sequence", {
      mode: "number",
    }).notNull(),
    relationshipVersion: bigint("relationship_version", {
      mode: "number",
    }).notNull(),
    participantSetDigest: text("participant_set_digest").notNull(),
    memoryAuthoritySetDigest: text("memory_authority_set_digest").notNull(),
    taskId: text("task_id").notNull(),
    taskVersion: text("task_version").notNull(),
    promptVersion: text("prompt_version").notNull(),
    schemaVersion: text("schema_version").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    requestFingerprint: text("request_fingerprint").notNull(),
    inputManifestHash: text("input_manifest_hash").notNull(),
    status: sharedLivingMemoryRunStatus("status").notNull().default("pending"),
    failureKind: text("failure_kind"),
    returnedModel: text("returned_model"),
    latencyMs: bigint("latency_ms", { mode: "number" }),
    outputHash: text("output_hash"),
    candidateCount: integer("candidate_count"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("shared_living_memory_runs_operation_unique").on(
      table.fixtureNamespace,
      table.relationshipId,
      table.idempotencyKey,
    ),
    uniqueIndex("shared_living_memory_runs_exact_origin_unique").on(
      table.fixtureNamespace,
      table.id,
      table.relationshipId,
    ),
    index("shared_living_memory_runs_relationship_created_idx").on(
      table.fixtureNamespace,
      table.relationshipId,
      table.createdAt,
    ),
    foreignKey({
      columns: [
        table.fixtureNamespace,
        table.caseId,
        table.relationshipId,
        table.roomId,
      ],
      foreignColumns: [
        relationshipRooms.fixtureNamespace,
        relationshipRooms.caseId,
        relationshipRooms.relationshipId,
        relationshipRooms.id,
      ],
      name: "shared_living_memory_runs_room_scope_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.relationshipId, table.actorUserId],
      foreignColumns: [
        relationshipParticipants.relationshipId,
        relationshipParticipants.userId,
      ],
      name: "shared_living_memory_runs_actor_participant_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [
        table.fixtureNamespace,
        table.caseId,
        table.roomId,
        table.checkpointMessageId,
        table.checkpointMessageVersion,
        table.checkpointMessageSequence,
      ],
      foreignColumns: [
        roomMessages.fixtureNamespace,
        roomMessages.caseId,
        roomMessages.roomId,
        roomMessages.id,
        roomMessages.version,
        roomMessages.messageSequence,
      ],
      name: "shared_living_memory_runs_checkpoint_fk",
    }).onDelete("restrict"),
    check(
      "shared_living_memory_runs_shape",
      sql`${table.checkpointMessageVersion} > 0
        and ${table.checkpointMessageSequence} > 0
        and ${table.relationshipVersion} > 0
        and ${table.taskId} = 'AI-SHR-MEMORY-001'
        and ${table.taskVersion} = '1.0.0'
        and ${table.promptVersion} = 'p1'
        and ${table.schemaVersion} = '1'
        and ${table.idempotencyKey} ~ '^[A-Za-z0-9_-]{8,128}$'
        and ${table.requestFingerprint} ~ '^[a-f0-9]{64}$'
        and ${table.inputManifestHash} ~ '^[a-f0-9]{64}$'
        and ${table.participantSetDigest} ~ '^[a-f0-9]{64}$'
        and ${table.memoryAuthoritySetDigest} ~ '^[a-f0-9]{64}$'
        and (
          (${table.status} = 'pending'
            and ${table.failureKind} = 'pending_execution'
            and ${table.returnedModel} is null
            and ${table.latencyMs} is null
            and ${table.outputHash} is null
            and ${table.candidateCount} is null
            and ${table.completedAt} is null)
          or (${table.status} = 'validated'
            and ${table.failureKind} is null
            and ${table.returnedModel} is not null
            and ${table.latencyMs} >= 0
            and ${table.outputHash} ~ '^[a-f0-9]{64}$'
            and ${table.candidateCount} between 0 and 1
            and ${table.completedAt} is not null)
          or (${table.status} = 'withheld'
            and ${table.failureKind} is not null
            and ${table.failureKind} <> 'pending_execution'
            and ${table.returnedModel} is null
            and ${table.latencyMs} is null
            and ${table.outputHash} ~ '^[a-f0-9]{64}$'
            and ${table.candidateCount} = 0
            and ${table.completedAt} is not null)
        )`,
    ),
  ],
);

export const sharedLivingMemoryRunSources = pgTable(
  "shared_living_memory_run_sources",
  {
    runId: uuid("run_id").notNull(),
    ordinal: integer("ordinal").notNull(),
    messageId: uuid("message_id").notNull(),
    messageVersion: bigint("message_version", { mode: "number" }).notNull(),
    messageSequence: bigint("message_sequence", {
      mode: "number",
    }).notNull(),
    sourceUserId: uuid("source_user_id").notNull(),
    sourceAuthorFutureUseVersion: bigint("source_author_future_use_version", {
      mode: "number",
    }).notNull(),
    contentHash: text("content_hash").notNull(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.runId, table.ordinal] }),
    uniqueIndex("shared_living_memory_run_sources_message_unique").on(
      table.runId,
      table.messageId,
    ),
    foreignKey({
      columns: [table.runId],
      foreignColumns: [sharedLivingMemoryRuns.id],
      name: "shared_living_memory_run_sources_run_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.messageId, table.messageVersion],
      foreignColumns: [roomMessages.id, roomMessages.version],
      name: "shared_living_memory_run_sources_message_fk",
    }).onDelete("restrict"),
    check(
      "shared_living_memory_run_sources_shape",
      sql`${table.ordinal} between 0 and 7
        and ${table.messageVersion} > 0
        and ${table.messageSequence} > 0
        and ${table.sourceAuthorFutureUseVersion} > 0
        and ${table.contentHash} ~ '^[a-f0-9]{64}$'`,
    ),
  ],
);
