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
import {
  livingMemoryItemVersions,
  livingMemoryProjectionVersions,
} from "./living-memory";
import { relationships } from "./relationship";

export const livingMemoryEnvelopeGenerationSetState = pgEnum(
  "living_memory_envelope_generation_set_state",
  [
    "preparing",
    "complete_unpublished",
    "published",
    "terminal_failed",
    "delivery_unknown",
  ],
);

export const livingMemoryEnvelopeGenerationLaneRole = pgEnum(
  "living_memory_envelope_generation_lane_role",
  ["participant_support_input", "relationship_support_input"],
);

export const livingMemoryEnvelopeGenerationLaneState = pgEnum(
  "living_memory_envelope_generation_lane_state",
  [
    "pending",
    "neutral_complete",
    "generated_complete",
    "terminal_failed",
    "delivery_unknown",
  ],
);

export const livingMemoryEnvelopeGenerationAttemptState = pgEnum(
  "living_memory_envelope_generation_attempt_state",
  [
    "reserved",
    "dispatch_authorized",
    "dispatched",
    "completed",
    "failed_after_dispatch",
    "failed_before_dispatch",
    "delivery_unknown",
  ],
);

export const livingMemoryEnvelopeGenerationTerminalReason = pgEnum(
  "living_memory_envelope_generation_terminal_reason",
  [
    "advisor_unavailable",
    "invalid_output",
    "authority_stale",
    "dependency_stale",
    "deadline_exceeded",
    "delivery_unknown",
  ],
);

export const livingMemoryEnvelopeGenerationSets = pgTable(
  "living_memory_envelope_generation_sets",
  {
    id: uuid("id").primaryKey(),
    relationshipId: uuid("relationship_id")
      .notNull()
      .references(() => relationships.id, { onDelete: "restrict" }),
    relationshipVersion: bigint("relationship_version", {
      mode: "number",
    }).notNull(),
    authorityDigest: text("authority_digest").notNull(),
    sourcePolicyVersion: text("source_policy_version").notNull(),
    advisorContractVersion: text("advisor_contract_version").notNull(),
    envelopePolicyVersion: text("envelope_policy_version").notNull(),
    generationSetDigest: text("generation_set_digest").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    requestFingerprint: text("request_fingerprint").notNull(),
    state: livingMemoryEnvelopeGenerationSetState("state")
      .notNull()
      .default("preparing"),
    terminalReason:
      livingMemoryEnvelopeGenerationTerminalReason("terminal_reason"),
    validThrough: timestamp("valid_through", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("living_memory_envelope_sets_generation_unique").on(
      table.fixtureNamespace,
      table.relationshipId,
      table.generationSetDigest,
    ),
    uniqueIndex("living_memory_envelope_sets_idempotency_unique").on(
      table.fixtureNamespace,
      table.relationshipId,
      table.idempotencyKey,
    ),
    uniqueIndex("living_memory_envelope_sets_exact_scope_unique").on(
      table.fixtureNamespace,
      table.id,
      table.relationshipId,
    ),
    uniqueIndex("living_memory_envelope_sets_namespace_id_unique").on(
      table.fixtureNamespace,
      table.id,
    ),
    index("living_memory_envelope_sets_relationship_created_idx").on(
      table.fixtureNamespace,
      table.relationshipId,
      table.createdAt,
    ),
    check(
      "living_memory_envelope_sets_shape",
      sql`${table.relationshipVersion} > 0
        and ${table.authorityDigest} ~ '^[a-f0-9]{64}$'
        and ${table.sourcePolicyVersion} = 'living_memory_support_envelope_source.v1'
        and ${table.advisorContractVersion} = 'living_memory_support_envelope_advisor.v1'
        and ${table.envelopePolicyVersion} = 'living_memory_support_envelope.v1'
        and ${table.generationSetDigest} ~ '^[a-f0-9]{64}$'
        and ${table.idempotencyKey} ~ '^[A-Za-z0-9_-]{8,128}$'
        and ${table.requestFingerprint} ~ '^[a-f0-9]{64}$'
        and (${table.validThrough} is null or ${table.validThrough} > ${table.createdAt})
        and (
          (${table.state} = 'preparing'
            and ${table.terminalReason} is null
            and ${table.completedAt} is null)
          or (${table.state} = 'complete_unpublished'
            and ${table.terminalReason} is null
            and ${table.completedAt} is not null)
          or (${table.state} = 'published'
            and ${table.terminalReason} is null
            and ${table.completedAt} is not null)
          or (${table.state} in ('terminal_failed', 'delivery_unknown')
            and ${table.terminalReason} is not null
            and ${table.completedAt} is not null)
        )`,
    ),
  ],
);

export const livingMemoryEnvelopeGenerationLanes = pgTable(
  "living_memory_envelope_generation_lanes",
  {
    id: uuid("id").primaryKey(),
    generationSetId: uuid("generation_set_id").notNull(),
    ordinal: integer("ordinal").notNull(),
    role: livingMemoryEnvelopeGenerationLaneRole("role").notNull(),
    ownerUserId: uuid("owner_user_id").references(() => users.id, {
      onDelete: "restrict",
    }),
    projectionId: uuid("projection_id").notNull(),
    projectionVersion: bigint("projection_version", {
      mode: "number",
    }).notNull(),
    projectionContentHash: text("projection_content_hash").notNull(),
    inputDigest: text("input_digest").notNull(),
    eligibleEntryCount: integer("eligible_entry_count").notNull(),
    selectedEntryCount: integer("selected_entry_count").notNull(),
    omittedByBudgetCount: integer("omitted_by_budget_count").notNull(),
    selectedCharacters: integer("selected_characters").notNull(),
    validThrough: timestamp("valid_through", { withTimezone: true }),
    state: livingMemoryEnvelopeGenerationLaneState("state").notNull(),
    terminalReason:
      livingMemoryEnvelopeGenerationTerminalReason("terminal_reason"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("living_memory_envelope_lanes_set_ordinal_unique").on(
      table.generationSetId,
      table.ordinal,
    ),
    uniqueIndex("living_memory_envelope_lanes_set_id_unique").on(
      table.fixtureNamespace,
      table.generationSetId,
      table.id,
    ),
    uniqueIndex("living_memory_envelope_lanes_namespace_id_unique").on(
      table.fixtureNamespace,
      table.id,
    ),
    uniqueIndex("living_memory_envelope_lanes_participant_owner_unique")
      .on(table.fixtureNamespace, table.generationSetId, table.ownerUserId)
      .where(sql`${table.role} = 'participant_support_input'`),
    index("living_memory_envelope_lanes_projection_idx").on(
      table.projectionId,
      table.projectionVersion,
      table.projectionContentHash,
    ),
    foreignKey({
      columns: [table.fixtureNamespace, table.generationSetId],
      foreignColumns: [
        livingMemoryEnvelopeGenerationSets.fixtureNamespace,
        livingMemoryEnvelopeGenerationSets.id,
      ],
      name: "living_memory_envelope_lanes_set_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.projectionId, table.projectionVersion],
      foreignColumns: [
        livingMemoryProjectionVersions.projectionId,
        livingMemoryProjectionVersions.version,
      ],
      name: "living_memory_envelope_lanes_projection_version_fk",
    }).onDelete("restrict"),
    check(
      "living_memory_envelope_lanes_shape",
      sql`${table.ordinal} between 0 and 2
        and ${table.projectionVersion} > 0
        and ${table.projectionContentHash} ~ '^[a-f0-9]{64}$'
        and ${table.inputDigest} ~ '^[a-f0-9]{64}$'
        and ${table.eligibleEntryCount} between 0 and 256
        and ${table.selectedEntryCount} between 0 and 8
        and ${table.omittedByBudgetCount} = ${table.eligibleEntryCount} - ${table.selectedEntryCount}
        and ${table.selectedCharacters} between 0 and 8000
        and (${table.validThrough} is null or ${table.validThrough} > ${table.createdAt})
        and (
          (${table.ordinal} in (0, 1)
            and ${table.role} = 'participant_support_input'
            and ${table.ownerUserId} is not null)
          or (${table.ordinal} = 2
            and ${table.role} = 'relationship_support_input'
            and ${table.ownerUserId} is null)
        )
        and (
          (${table.state} = 'pending'
            and ${table.selectedEntryCount} > 0
            and ${table.selectedCharacters} > 0
            and ${table.terminalReason} is null
            and ${table.completedAt} is null)
          or (${table.state} = 'neutral_complete'
            and ${table.eligibleEntryCount} = 0
            and ${table.selectedEntryCount} = 0
            and ${table.omittedByBudgetCount} = 0
            and ${table.selectedCharacters} = 0
            and ${table.validThrough} is null
            and ${table.terminalReason} is null
            and ${table.completedAt} is not null)
          or (${table.state} = 'generated_complete'
            and ${table.selectedEntryCount} > 0
            and ${table.selectedCharacters} > 0
            and ${table.terminalReason} is null
            and ${table.completedAt} is not null)
          or (${table.state} in ('terminal_failed', 'delivery_unknown')
            and ${table.selectedEntryCount} > 0
            and ${table.terminalReason} is not null
            and ${table.completedAt} is not null)
        )`,
    ),
  ],
);

export const livingMemoryEnvelopeGenerationAttempts = pgTable(
  "living_memory_envelope_generation_attempts",
  {
    id: uuid("id").primaryKey(),
    generationSetId: uuid("generation_set_id").notNull(),
    laneId: uuid("lane_id").notNull(),
    ordinal: integer("ordinal").notNull(),
    taskId: text("task_id").notNull(),
    advisorContractVersion: text("advisor_contract_version").notNull(),
    requestDigest: text("request_digest").notNull(),
    state: livingMemoryEnvelopeGenerationAttemptState("state")
      .notNull()
      .default("reserved"),
    clientRequestIdDigest: text("client_request_id_digest"),
    outputHash: text("output_hash"),
    terminalReason:
      livingMemoryEnvelopeGenerationTerminalReason("terminal_reason"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    dispatchedAt: timestamp("dispatched_at", { withTimezone: true }),
    resolutionDeadlineAt: timestamp("resolution_deadline_at", {
      withTimezone: true,
    }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("living_memory_envelope_attempts_lane_ordinal_unique").on(
      table.laneId,
      table.ordinal,
    ),
    uniqueIndex("living_memory_envelope_attempts_exact_lane_unique").on(
      table.fixtureNamespace,
      table.generationSetId,
      table.laneId,
      table.id,
    ),
    foreignKey({
      columns: [table.fixtureNamespace, table.generationSetId, table.laneId],
      foreignColumns: [
        livingMemoryEnvelopeGenerationLanes.fixtureNamespace,
        livingMemoryEnvelopeGenerationLanes.generationSetId,
        livingMemoryEnvelopeGenerationLanes.id,
      ],
      name: "living_memory_envelope_attempts_lane_fk",
    }).onDelete("restrict"),
    check(
      "living_memory_envelope_attempts_shape",
      sql`${table.ordinal} > 0
        and ${table.taskId} in ('participant_support_envelope_advisor', 'relationship_support_envelope_advisor')
        and ${table.advisorContractVersion} = 'living_memory_support_envelope_advisor.v1'
        and ${table.requestDigest} ~ '^[a-f0-9]{64}$'
        and (${table.clientRequestIdDigest} is null or ${table.clientRequestIdDigest} ~ '^[a-f0-9]{64}$')
        and (${table.outputHash} is null or ${table.outputHash} ~ '^[a-f0-9]{64}$')
        and (
          (${table.state} in ('reserved', 'dispatch_authorized')
            and ${table.clientRequestIdDigest} is null
            and ${table.outputHash} is null
            and ${table.terminalReason} is null
            and ${table.dispatchedAt} is null
            and ${table.resolutionDeadlineAt} is null
            and ${table.completedAt} is null)
          or (${table.state} = 'dispatched'
            and ${table.clientRequestIdDigest} is not null
            and ${table.outputHash} is null
            and ${table.terminalReason} is null
            and ${table.dispatchedAt} is not null
            and ${table.resolutionDeadlineAt} > ${table.dispatchedAt}
            and ${table.completedAt} is null)
          or (${table.state} = 'completed'
            and ${table.clientRequestIdDigest} is not null
            and ${table.outputHash} is not null
            and ${table.terminalReason} is null
            and ${table.dispatchedAt} is not null
            and ${table.resolutionDeadlineAt} > ${table.dispatchedAt}
            and ${table.completedAt} is not null
            and ${table.completedAt} < ${table.resolutionDeadlineAt})
          or (${table.state} = 'failed_after_dispatch'
            and ${table.clientRequestIdDigest} is not null
            and ${table.terminalReason} is not null
            and ${table.dispatchedAt} is not null
            and ${table.resolutionDeadlineAt} > ${table.dispatchedAt}
            and ${table.completedAt} is not null
            and ${table.completedAt} < ${table.resolutionDeadlineAt})
          or (${table.state} = 'failed_before_dispatch'
            and ${table.clientRequestIdDigest} is null
            and ${table.outputHash} is null
            and ${table.terminalReason} is not null
            and ${table.dispatchedAt} is null
            and ${table.resolutionDeadlineAt} is null
            and ${table.completedAt} is not null)
          or (${table.state} = 'delivery_unknown'
            and ${table.clientRequestIdDigest} is not null
            and ${table.outputHash} is null
            and ${table.terminalReason} is not null
            and ${table.dispatchedAt} is not null
            and ${table.resolutionDeadlineAt} > ${table.dispatchedAt}
            and ${table.completedAt} is not null)
        )`,
    ),
  ],
);

export const livingMemoryEnvelopeGenerationEnvelopes = pgTable(
  "living_memory_envelope_generation_envelopes",
  {
    id: uuid("id").primaryKey(),
    generationSetId: uuid("generation_set_id").notNull(),
    laneId: uuid("lane_id").notNull(),
    policyVersion: text("policy_version").notNull(),
    role: text("role").notNull(),
    pacing: text("pacing").notNull(),
    acknowledgementOrder: text("acknowledgement_order").notNull(),
    questionLoad: text("question_load").notNull(),
    resolutionPressure: text("resolution_pressure").notNull(),
    wordingDirectness: text("wording_directness").notNull(),
    contentHash: text("content_hash").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("living_memory_envelope_generation_lane_unique").on(
      table.laneId,
    ),
    foreignKey({
      columns: [table.fixtureNamespace, table.generationSetId, table.laneId],
      foreignColumns: [
        livingMemoryEnvelopeGenerationLanes.fixtureNamespace,
        livingMemoryEnvelopeGenerationLanes.generationSetId,
        livingMemoryEnvelopeGenerationLanes.id,
      ],
      name: "living_memory_envelope_generation_envelopes_lane_fk",
    }).onDelete("restrict"),
    check(
      "living_memory_envelope_generation_envelopes_shape",
      sql`${table.policyVersion} = 'living_memory_support_envelope.v1'
        and ${table.role} = 'non_evidence_support_envelope'
        and ${table.pacing} in ('standard', 'one_step')
        and ${table.acknowledgementOrder} in ('standard', 'impact_before_explanation')
        and ${table.questionLoad} in ('standard', 'at_most_one')
        and ${table.resolutionPressure} in ('standard', 'no_immediate_resolution')
        and ${table.wordingDirectness} in ('balanced', 'gentle')
        and ${table.contentHash} ~ '^[a-f0-9]{64}$'`,
    ),
  ],
);

export const livingMemoryEnvelopeGenerationDependencies = pgTable(
  "living_memory_envelope_generation_dependencies",
  {
    laneId: uuid("lane_id").notNull(),
    ordinal: integer("ordinal").notNull(),
    sourceId: uuid("source_id").notNull(),
    sourceVersion: bigint("source_version", { mode: "number" }).notNull(),
    sourceContentHash: text("source_content_hash").notNull(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.laneId, table.ordinal] }),
    uniqueIndex("living_memory_envelope_dependencies_source_unique").on(
      table.laneId,
      table.sourceId,
      table.sourceVersion,
    ),
    index("living_memory_envelope_dependencies_source_idx").on(
      table.fixtureNamespace,
      table.sourceId,
      table.sourceVersion,
      table.sourceContentHash,
    ),
    foreignKey({
      columns: [table.fixtureNamespace, table.laneId],
      foreignColumns: [
        livingMemoryEnvelopeGenerationLanes.fixtureNamespace,
        livingMemoryEnvelopeGenerationLanes.id,
      ],
      name: "living_memory_envelope_dependencies_lane_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.sourceId, table.sourceVersion],
      foreignColumns: [
        livingMemoryItemVersions.itemId,
        livingMemoryItemVersions.version,
      ],
      name: "living_memory_envelope_dependencies_source_version_fk",
    }).onDelete("restrict"),
    check(
      "living_memory_envelope_dependencies_shape",
      sql`${table.ordinal} between 0 and 7
        and ${table.sourceVersion} > 0
        and ${table.sourceContentHash} ~ '^[a-f0-9]{64}$'`,
    ),
  ],
);
