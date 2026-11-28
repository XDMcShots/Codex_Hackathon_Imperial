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

import { relationships } from "./relationship";
import { relationshipRooms } from "./relationship-room";
import { roomDomainEvents } from "./room-event";
import { roomMessages } from "./room";

export const sharedLivingMemoryCadenceStates = pgTable(
  "shared_living_memory_cadence_states",
  {
    roomId: uuid("room_id").notNull(),
    caseId: uuid("case_id").notNull(),
    relationshipId: uuid("relationship_id")
      .notNull()
      .references(() => relationships.id, { onDelete: "restrict" }),
    lastEvaluatedEventSequence: bigint("last_evaluated_event_sequence", {
      mode: "number",
    })
      .notNull()
      .default(0),
    lastEvaluatedEventId: uuid("last_evaluated_event_id").references(
      () => roomDomainEvents.id,
      { onDelete: "restrict" },
    ),
    lastDecisionReason: text("last_decision_reason"),
    version: bigint("version", { mode: "number" }).notNull().default(1),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.fixtureNamespace, table.roomId] }),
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
      name: "shared_living_memory_cadence_states_room_scope_fk",
    }).onDelete("restrict"),
    check(
      "shared_living_memory_cadence_states_shape",
      sql`${table.lastEvaluatedEventSequence} >= 0
        and ${table.version} > 0
        and (
          (${table.lastEvaluatedEventSequence} = 0
            and ${table.lastEvaluatedEventId} is null
            and ${table.lastDecisionReason} is null)
          or (${table.lastEvaluatedEventSequence} > 0
            and ${table.lastEvaluatedEventId} is not null
            and ${table.lastDecisionReason} in (
              'event_not_message',
              'trigger_not_eligible',
              'relationship_inactive',
              'memory_authority_missing',
              'pending_intent',
              'open_proposal',
              'cooldown_active',
              'daily_limit_reached',
              'insufficient_balanced_context',
              'planned'
            ))
        )`,
    ),
  ],
);

export const sharedLivingMemoryCadenceIntents = pgTable(
  "shared_living_memory_cadence_intents",
  {
    id: uuid("id").primaryKey(),
    relationshipId: uuid("relationship_id")
      .notNull()
      .references(() => relationships.id, { onDelete: "restrict" }),
    caseId: uuid("case_id").notNull(),
    roomId: uuid("room_id").notNull(),
    triggerEventId: uuid("trigger_event_id")
      .notNull()
      .references(() => roomDomainEvents.id, { onDelete: "restrict" }),
    triggerEventSequence: bigint("trigger_event_sequence", {
      mode: "number",
    }).notNull(),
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
    policyVersion: text("policy_version").notNull(),
    inputManifestHash: text("input_manifest_hash").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("shared_living_memory_cadence_intents_event_unique").on(
      table.fixtureNamespace,
      table.triggerEventId,
    ),
    uniqueIndex("shared_living_memory_cadence_intents_checkpoint_unique").on(
      table.fixtureNamespace,
      table.relationshipId,
      table.checkpointMessageId,
      table.checkpointMessageVersion,
    ),
    index("shared_living_memory_cadence_intents_relationship_created_idx").on(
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
      name: "shared_living_memory_cadence_intents_room_scope_fk",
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
      name: "shared_living_memory_cadence_intents_checkpoint_fk",
    }).onDelete("restrict"),
    check(
      "shared_living_memory_cadence_intents_shape",
      sql`${table.triggerEventSequence} > 0
        and ${table.checkpointMessageVersion} > 0
        and ${table.checkpointMessageSequence} > 0
        and ${table.relationshipVersion} > 0
        and ${table.policyVersion} = 'room_event_watermark_cadence_v1'
        and ${table.participantSetDigest} ~ '^[a-f0-9]{64}$'
        and ${table.memoryAuthoritySetDigest} ~ '^[a-f0-9]{64}$'
        and ${table.inputManifestHash} ~ '^[a-f0-9]{64}$'`,
    ),
  ],
);

export const sharedLivingMemoryCadenceIntentSources = pgTable(
  "shared_living_memory_cadence_intent_sources",
  {
    intentId: uuid("intent_id")
      .notNull()
      .references(() => sharedLivingMemoryCadenceIntents.id, {
        onDelete: "restrict",
      }),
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
    primaryKey({ columns: [table.intentId, table.ordinal] }),
    uniqueIndex(
      "shared_living_memory_cadence_intent_sources_message_unique",
    ).on(table.intentId, table.messageId),
    foreignKey({
      columns: [table.messageId, table.messageVersion],
      foreignColumns: [roomMessages.id, roomMessages.version],
      name: "shared_living_memory_cadence_intent_sources_message_fk",
    }).onDelete("restrict"),
    check(
      "shared_living_memory_cadence_intent_sources_shape",
      sql`${table.ordinal} between 0 and 7
        and ${table.messageVersion} > 0
        and ${table.messageSequence} > 0
        and ${table.sourceAuthorFutureUseVersion} > 0
        and ${table.contentHash} ~ '^[a-f0-9]{64}$'`,
    ),
  ],
);

export const sharedLivingMemoryCadenceIntentStatus = pgEnum(
  "shared_living_memory_cadence_intent_status",
  ["pending", "claimed", "stale"],
);

export const sharedLivingMemoryCadenceIntentStates = pgTable(
  "shared_living_memory_cadence_intent_states",
  {
    intentId: uuid("intent_id")
      .primaryKey()
      .references(() => sharedLivingMemoryCadenceIntents.id, {
        onDelete: "restrict",
      }),
    status: sharedLivingMemoryCadenceIntentStatus("status")
      .notNull()
      .default("pending"),
    version: bigint("version", { mode: "number" }).notNull().default(1),
    claimTokenHash: text("claim_token_hash"),
    lastClaimedAt: timestamp("last_claimed_at", { withTimezone: true }),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    terminalReason: text("terminal_reason"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("shared_living_memory_cadence_intent_states_scope_unique").on(
      table.fixtureNamespace,
      table.intentId,
    ),
    index("shared_living_memory_cadence_intent_states_claimable_idx").on(
      table.fixtureNamespace,
      table.status,
      table.leaseExpiresAt,
    ),
    check(
      "shared_living_memory_cadence_intent_states_shape",
      sql`${table.version} > 0 and (
        (${table.status} = 'pending'
          and ${table.claimTokenHash} is null
          and ${table.leaseExpiresAt} is null
          and ${table.terminalReason} is null)
        or (${table.status} = 'claimed'
          and ${table.claimTokenHash} ~ '^[a-f0-9]{64}$'
          and ${table.lastClaimedAt} is not null
          and ${table.leaseExpiresAt} > ${table.lastClaimedAt}
          and ${table.terminalReason} is null)
        or (${table.status} = 'stale'
          and ${table.claimTokenHash} is null
          and ${table.leaseExpiresAt} is null
          and ${table.terminalReason} in (
            'authority_not_current',
            'proposal_already_open'
          ))
      )`,
    ),
  ],
);
