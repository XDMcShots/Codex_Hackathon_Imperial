import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

import { repairCases } from "./case";
import { sharedMemoryItemVersions } from "./memory";
import { relationships } from "./relationship";
import { relationshipRooms } from "./relationship-room";
import { roomCharterVersions, roomMessages } from "./room";
import { aiInterventions } from "./shared-ai";

export const livingMemoryPublicResponseRunState = pgEnum(
  "living_memory_public_response_run_state",
  [
    "prepared",
    "semantic_plan_complete",
    "candidate_complete_unpublished",
    "published",
    "terminal_failed",
    "delivery_unknown",
    "invalidated",
  ],
);

export const livingMemoryPublicResponseSourceLane = pgEnum(
  "living_memory_public_response_source_lane",
  ["visible_transcript", "governed_shared"],
);

export const livingMemoryPublicResponseSourceAuthority = pgEnum(
  "living_memory_public_response_source_authority",
  [
    "shared_human_message",
    "shared_ai_message_context",
    "shared_fact",
    "shared_perspective",
    "shared_dispute",
    "shared_agreement",
    "shared_unknown",
  ],
);

export const livingMemoryPublicResponseSpeakerSlot = pgEnum(
  "living_memory_public_response_speaker_slot",
  ["participant_01", "participant_02", "joint", "shared_facilitator"],
);

export const livingMemoryPublicResponseRequiredAtomKind = pgEnum(
  "living_memory_public_response_required_atom_kind",
  [
    "current_request",
    "safety_boundary",
    "governed_state",
    "capability_boundary",
    "required_action",
  ],
);

export const livingMemoryPublicResponseStageRole = pgEnum(
  "living_memory_public_response_stage_role",
  ["semantic_plan", "public_realization"],
);

export const livingMemoryPublicResponseCandidateKind = pgEnum(
  "living_memory_public_response_candidate_kind",
  ["clarification", "reflection", "neutral_question", "wording_suggestion"],
);

export const livingMemoryPublicResponseAttemptState = pgEnum(
  "living_memory_public_response_attempt_state",
  [
    "reserved",
    "dispatch_authorized",
    "dispatched",
    "completed",
    "failed_before_dispatch",
    "failed_after_dispatch",
    "delivery_unknown",
  ],
);

export const livingMemoryPublicResponseTerminalReason = pgEnum(
  "living_memory_public_response_terminal_reason",
  [
    "executor_unavailable",
    "invalid_output",
    "authority_stale",
    "dependency_stale",
    "deadline_exceeded",
    "delivery_unknown",
  ],
);

export const livingMemoryPublicResponseRuns = pgTable(
  "living_memory_public_response_runs",
  {
    id: uuid("id").primaryKey(),
    interventionId: uuid("intervention_id")
      .notNull()
      .references(() => aiInterventions.id, { onDelete: "restrict" }),
    relationshipId: uuid("relationship_id")
      .notNull()
      .references(() => relationships.id, { onDelete: "restrict" }),
    relationshipVersion: bigint("relationship_version", {
      mode: "number",
    }).notNull(),
    caseId: uuid("case_id")
      .notNull()
      .references(() => repairCases.id, { onDelete: "restrict" }),
    caseVersionAtTarget: bigint("case_version_at_target", {
      mode: "number",
    }).notNull(),
    roomId: uuid("room_id").notNull(),
    directMentionMessageId: uuid("direct_mention_message_id").notNull(),
    directMentionMessageVersion: bigint("direct_mention_message_version", {
      mode: "number",
    }).notNull(),
    directMentionMessageSequence: bigint("direct_mention_message_sequence", {
      mode: "number",
    }).notNull(),
    directMentionContentHash: text("direct_mention_content_hash").notNull(),
    charterVersionId: uuid("charter_version_id")
      .notNull()
      .references(() => roomCharterVersions.id, { onDelete: "restrict" }),
    charterVersion: bigint("charter_version", { mode: "number" }).notNull(),
    runContractVersion: text("run_contract_version").notNull(),
    semanticPlanContractVersion: text(
      "semantic_plan_contract_version",
    ).notNull(),
    publicRealizerContractVersion: text(
      "public_realizer_contract_version",
    ).notNull(),
    semanticPreparationDigest: text("semantic_preparation_digest").notNull(),
    semanticRequestDigest: text("semantic_request_digest").notNull(),
    sourceSetDigest: text("source_set_digest").notNull(),
    requiredAtomSetDigest: text("required_atom_set_digest").notNull(),
    supportPolicyDecisionIdentity: text(
      "support_policy_decision_identity",
    ).notNull(),
    supportPolicyHash: text("support_policy_hash").notNull(),
    requestFingerprint: text("request_fingerprint").notNull(),
    semanticPlanHash: text("semantic_plan_hash"),
    semanticPlanCompletedAt: timestamp("semantic_plan_completed_at", {
      withTimezone: true,
    }),
    publicRealizerRequestDigest: text("public_realizer_request_digest"),
    publicRealizerPreparationDigest: text("public_realizer_preparation_digest"),
    publicRealizationHash: text("public_realization_hash"),
    candidateHash: text("candidate_hash"),
    candidateCompletedAt: timestamp("candidate_completed_at", {
      withTimezone: true,
    }),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    state: livingMemoryPublicResponseRunState("state")
      .notNull()
      .default("prepared"),
    terminalReason: text("terminal_reason"),
    terminalAt: timestamp("terminal_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    invalidatedAt: timestamp("invalidated_at", { withTimezone: true }),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("living_memory_public_response_runs_intervention_unique").on(
      table.interventionId,
    ),
    uniqueIndex("living_memory_public_response_runs_namespace_id_unique").on(
      table.fixtureNamespace,
      table.id,
    ),
    uniqueIndex("living_memory_public_response_runs_exact_scope_unique").on(
      table.fixtureNamespace,
      table.id,
      table.relationshipId,
      table.caseId,
      table.roomId,
    ),
    index("living_memory_public_response_runs_relationship_created_idx").on(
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
      name: "living_memory_public_response_runs_room_scope_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [
        table.directMentionMessageId,
        table.directMentionMessageVersion,
      ],
      foreignColumns: [roomMessages.id, roomMessages.version],
      name: "living_memory_public_response_runs_target_version_fk",
    }).onDelete("restrict"),
    check(
      "living_memory_public_response_runs_shape",
      sql`${table.relationshipVersion} > 0
        and ${table.caseVersionAtTarget} > 0
        and ${table.directMentionMessageVersion} > 0
        and ${table.directMentionMessageSequence} > 0
        and ${table.charterVersion} > 0
        and ${table.runContractVersion} = 'living_memory_public_response_run.v1'
        and ${table.semanticPlanContractVersion} = 'living_memory_shared_semantic_plan.v1'
        and ${table.publicRealizerContractVersion} = 'living_memory_public_realizer.v1'
        and ${table.directMentionContentHash} ~ '^[a-f0-9]{64}$'
        and ${table.semanticPreparationDigest} ~ '^[a-f0-9]{64}$'
        and ${table.semanticRequestDigest} ~ '^[a-f0-9]{64}$'
        and ${table.sourceSetDigest} ~ '^[a-f0-9]{64}$'
        and ${table.requiredAtomSetDigest} ~ '^[a-f0-9]{64}$'
        and ${table.supportPolicyDecisionIdentity} ~ '^[a-f0-9]{64}$'
        and ${table.supportPolicyHash} ~ '^[a-f0-9]{64}$'
        and ${table.requestFingerprint} ~ '^[a-f0-9]{64}$'
        and ((${table.semanticPlanHash} is null and ${table.semanticPlanCompletedAt} is null)
          or (${table.semanticPlanHash} ~ '^[a-f0-9]{64}$' and ${table.semanticPlanCompletedAt} is not null))
        and ((${table.publicRealizerRequestDigest} is null
            and ${table.publicRealizerPreparationDigest} is null
            and ${table.publicRealizationHash} is null
            and ${table.candidateHash} is null
            and ${table.candidateCompletedAt} is null)
          or (${table.publicRealizerRequestDigest} ~ '^[a-f0-9]{64}$'
            and ${table.publicRealizerPreparationDigest} ~ '^[a-f0-9]{64}$'
            and ${table.publicRealizationHash} ~ '^[a-f0-9]{64}$'
            and ${table.candidateHash} ~ '^[a-f0-9]{64}$'
            and ${table.candidateCompletedAt} is not null))
        and (${table.publishedAt} is null
          or (${table.candidateCompletedAt} is not null
            and ${table.publishedAt} >= ${table.candidateCompletedAt}))
        and ((${table.state} = 'prepared'
            and ${table.semanticPlanHash} is null
            and ${table.publicRealizerRequestDigest} is null
            and ${table.terminalReason} is null
            and ${table.terminalAt} is null
            and ${table.publishedAt} is null
            and ${table.invalidatedAt} is null)
          or (${table.state} = 'semantic_plan_complete'
            and ${table.semanticPlanHash} is not null
            and ${table.publicRealizerRequestDigest} is null
            and ${table.terminalReason} is null
            and ${table.terminalAt} is null
            and ${table.publishedAt} is null
            and ${table.invalidatedAt} is null)
          or (${table.state} = 'candidate_complete_unpublished'
            and ${table.semanticPlanHash} is not null
            and ${table.publicRealizerRequestDigest} is not null
            and ${table.terminalReason} is null
            and ${table.terminalAt} is null
            and ${table.publishedAt} is null
            and ${table.invalidatedAt} is null)
          or (${table.state} = 'published'
            and ${table.semanticPlanHash} is not null
            and ${table.publicRealizerRequestDigest} is not null
            and ${table.terminalReason} is null
            and ${table.terminalAt} is null
            and ${table.publishedAt} is not null
            and ${table.invalidatedAt} is null)
          or (${table.state} in ('terminal_failed', 'delivery_unknown')
            and ${table.publicRealizerRequestDigest} is null
            and ${table.terminalReason} in ('executor_unavailable', 'invalid_output', 'deadline_exceeded', 'delivery_unknown')
            and ${table.terminalAt} is not null
            and ${table.publishedAt} is null
            and ${table.invalidatedAt} is null)
          or (${table.state} = 'invalidated'
            and ${table.terminalReason} = 'dependency_or_authority_stale'
            and ${table.terminalAt} is null
            and (${table.publishedAt} is null
              or (${table.semanticPlanHash} is not null
                and ${table.publicRealizerRequestDigest} is not null))
            and ${table.invalidatedAt} is not null))`,
    ),
  ],
);

export const livingMemoryPublicResponseStageAttempts = pgTable(
  "living_memory_public_response_stage_attempts",
  {
    id: uuid("id").primaryKey(),
    runId: uuid("run_id")
      .notNull()
      .references(() => livingMemoryPublicResponseRuns.id, {
        onDelete: "restrict",
      }),
    stageRole: livingMemoryPublicResponseStageRole("stage_role").notNull(),
    taskId: text("task_id").notNull(),
    contractVersion: text("contract_version").notNull(),
    requestDigest: text("request_digest").notNull(),
    state: livingMemoryPublicResponseAttemptState("state")
      .notNull()
      .default("reserved"),
    clientRequestIdDigest: text("client_request_id_digest"),
    outputHash: text("output_hash"),
    terminalReason: livingMemoryPublicResponseTerminalReason("terminal_reason"),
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
    uniqueIndex("living_memory_public_response_attempts_run_role_unique").on(
      table.runId,
      table.stageRole,
    ),
    uniqueIndex("living_memory_public_response_attempts_exact_run_unique").on(
      table.id,
      table.runId,
    ),
    index("living_memory_public_response_attempts_state_deadline_idx").on(
      table.fixtureNamespace,
      table.state,
      table.resolutionDeadlineAt,
    ),
    check(
      "living_memory_public_response_attempts_shape",
      sql`${table.requestDigest} ~ '^[a-f0-9]{64}$'
        and ((${table.stageRole} = 'semantic_plan'
            and ${table.taskId} = 'shared_only_semantic_planner'
            and ${table.contractVersion} = 'living_memory_shared_semantic_plan.v1')
          or (${table.stageRole} = 'public_realization'
            and ${table.taskId} = 'actor_free_public_realizer'
            and ${table.contractVersion} = 'living_memory_public_realizer.v1'))
        and (${table.clientRequestIdDigest} is null or ${table.clientRequestIdDigest} ~ '^[a-f0-9]{64}$')
        and (${table.outputHash} is null or ${table.outputHash} ~ '^[a-f0-9]{64}$')
        and ((${table.state} in ('reserved', 'dispatch_authorized')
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
          or (${table.state} = 'failed_before_dispatch'
            and ${table.clientRequestIdDigest} is null
            and ${table.outputHash} is null
            and ${table.terminalReason} in ('authority_stale', 'dependency_stale')
            and ${table.dispatchedAt} is null
            and ${table.resolutionDeadlineAt} is null
            and ${table.completedAt} is not null)
          or (${table.state} = 'failed_after_dispatch'
            and ${table.clientRequestIdDigest} is not null
            and ${table.outputHash} is null
            and ${table.terminalReason} in ('executor_unavailable', 'invalid_output', 'authority_stale', 'dependency_stale', 'deadline_exceeded')
            and ${table.dispatchedAt} is not null
            and ${table.resolutionDeadlineAt} > ${table.dispatchedAt}
            and ${table.completedAt} is not null
            and ${table.completedAt} < ${table.resolutionDeadlineAt})
          or (${table.state} = 'delivery_unknown'
            and ${table.clientRequestIdDigest} is not null
            and ${table.outputHash} is null
            and ${table.terminalReason} = 'delivery_unknown'
            and ${table.dispatchedAt} is not null
            and ${table.resolutionDeadlineAt} > ${table.dispatchedAt}
            and ${table.completedAt} is not null))`,
    ),
  ],
);

export const livingMemoryPublicResponseSemanticPlans = pgTable(
  "living_memory_public_response_semantic_plans",
  {
    attemptId: uuid("attempt_id").primaryKey(),
    runId: uuid("run_id").notNull(),
    contractVersion: text("contract_version").notNull(),
    output: jsonb("output").notNull(),
    outputHash: text("output_hash").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("living_memory_public_response_semantic_plans_run_unique").on(
      table.runId,
    ),
    foreignKey({
      columns: [table.attemptId, table.runId],
      foreignColumns: [
        livingMemoryPublicResponseStageAttempts.id,
        livingMemoryPublicResponseStageAttempts.runId,
      ],
      name: "living_memory_public_response_semantic_plans_attempt_fk",
    }).onDelete("restrict"),
    check(
      "living_memory_public_response_semantic_plans_shape",
      sql`${table.contractVersion} = 'living_memory_shared_semantic_plan.v1'
        and ${table.outputHash} ~ '^[a-f0-9]{64}$'`,
    ),
  ],
);

export const livingMemoryPublicResponseRealizations = pgTable(
  "living_memory_public_response_realizations",
  {
    attemptId: uuid("attempt_id").primaryKey(),
    runId: uuid("run_id").notNull(),
    contractVersion: text("contract_version").notNull(),
    output: jsonb("output").notNull(),
    outputHash: text("output_hash").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("living_memory_public_response_realizations_run_unique").on(
      table.runId,
    ),
    foreignKey({
      columns: [table.attemptId, table.runId],
      foreignColumns: [
        livingMemoryPublicResponseStageAttempts.id,
        livingMemoryPublicResponseStageAttempts.runId,
      ],
      name: "living_memory_public_response_realizations_attempt_fk",
    }).onDelete("restrict"),
    check(
      "living_memory_public_response_realizations_shape",
      sql`${table.contractVersion} = 'living_memory_public_realizer.v1'
        and ${table.outputHash} ~ '^[a-f0-9]{64}$'`,
    ),
  ],
);

export const livingMemoryPublicResponseSources = pgTable(
  "living_memory_public_response_sources",
  {
    runId: uuid("run_id")
      .notNull()
      .references(() => livingMemoryPublicResponseRuns.id, {
        onDelete: "restrict",
      }),
    ordinal: integer("ordinal").notNull(),
    sourceAlias: text("source_alias").notNull(),
    sourceId: text("source_id").notNull(),
    sourceVersion: bigint("source_version", { mode: "number" }).notNull(),
    sourceContentHash: text("source_content_hash").notNull(),
    lane: livingMemoryPublicResponseSourceLane("lane").notNull(),
    speakerSlot:
      livingMemoryPublicResponseSpeakerSlot("speaker_slot").notNull(),
    authority: livingMemoryPublicResponseSourceAuthority("authority").notNull(),
    sourceOrder: integer("source_order").notNull(),
    currentReplyTarget: boolean("current_reply_target")
      .notNull()
      .default(false),
    roomMessageId: uuid("room_message_id"),
    sharedMemoryItemId: uuid("shared_memory_item_id"),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.runId, table.ordinal] }),
    uniqueIndex("living_memory_public_response_sources_alias_unique").on(
      table.runId,
      table.sourceAlias,
    ),
    uniqueIndex("living_memory_public_response_sources_identity_unique").on(
      table.runId,
      table.sourceId,
    ),
    foreignKey({
      columns: [table.roomMessageId, table.sourceVersion],
      foreignColumns: [roomMessages.id, roomMessages.version],
      name: "living_memory_public_response_sources_message_version_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.sharedMemoryItemId, table.sourceVersion],
      foreignColumns: [
        sharedMemoryItemVersions.itemId,
        sharedMemoryItemVersions.version,
      ],
      name: "living_memory_public_response_sources_memory_version_fk",
    }).onDelete("restrict"),
    check(
      "living_memory_public_response_sources_shape",
      sql`${table.ordinal} >= 0
        and ${table.sourceOrder} >= 0
        and ${table.sourceVersion} > 0
        and ${table.sourceAlias} ~ '^shared_source_(0[1-9]|1[0-9]|2[0-4])$'
        and ${table.sourceContentHash} ~ '^[a-f0-9]{64}$'
        and ((${table.lane} = 'visible_transcript'
            and ${table.authority} in ('shared_human_message', 'shared_ai_message_context')
            and ${table.roomMessageId} is not null
            and ${table.sharedMemoryItemId} is null)
          or (${table.lane} = 'governed_shared'
            and ${table.authority} not in ('shared_human_message', 'shared_ai_message_context')
            and ${table.roomMessageId} is null
            and ${table.sharedMemoryItemId} is not null))
        and (not ${table.currentReplyTarget}
          or (${table.lane} = 'visible_transcript'
            and ${table.authority} = 'shared_human_message'))`,
    ),
  ],
);

export const livingMemoryPublicResponseCandidates = pgTable(
  "living_memory_public_response_candidates",
  {
    runId: uuid("run_id").primaryKey(),
    realizationAttemptId: uuid("realization_attempt_id").notNull(),
    contractVersion: text("contract_version").notNull(),
    outputType: text("output_type").notNull(),
    responseKind:
      livingMemoryPublicResponseCandidateKind("response_kind").notNull(),
    userVisibleText: text("user_visible_text").notNull(),
    replyTargetSourceOrdinal: integer("reply_target_source_ordinal").notNull(),
    semanticPreparationDigest: text("semantic_preparation_digest").notNull(),
    semanticPlanDigest: text("semantic_plan_digest").notNull(),
    supportPolicyDecisionIdentity: text(
      "support_policy_decision_identity",
    ).notNull(),
    realizationPreparationDigest: text(
      "realization_preparation_digest",
    ).notNull(),
    publicRealizerRequestDigest: text(
      "public_realizer_request_digest",
    ).notNull(),
    publicRealizationHash: text("public_realization_hash").notNull(),
    candidateHash: text("candidate_hash").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("living_memory_public_response_candidates_attempt_unique").on(
      table.realizationAttemptId,
    ),
    foreignKey({
      columns: [table.realizationAttemptId, table.runId],
      foreignColumns: [
        livingMemoryPublicResponseStageAttempts.id,
        livingMemoryPublicResponseStageAttempts.runId,
      ],
      name: "living_memory_public_response_candidates_attempt_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.runId, table.replyTargetSourceOrdinal],
      foreignColumns: [
        livingMemoryPublicResponseSources.runId,
        livingMemoryPublicResponseSources.ordinal,
      ],
      name: "living_memory_public_response_candidates_reply_target_fk",
    }).onDelete("restrict"),
    check(
      "living_memory_public_response_candidates_shape",
      sql`${table.contractVersion} = 'living_memory_public_realizer.v1'
        and ${table.outputType} = 'shared_public_response_candidate'
        and char_length(${table.userVisibleText}) between 1 and 1500
        and ${table.replyTargetSourceOrdinal} >= 0
        and ${table.semanticPreparationDigest} ~ '^[a-f0-9]{64}$'
        and ${table.semanticPlanDigest} ~ '^[a-f0-9]{64}$'
        and ${table.supportPolicyDecisionIdentity} ~ '^[a-f0-9]{64}$'
        and ${table.realizationPreparationDigest} ~ '^[a-f0-9]{64}$'
        and ${table.publicRealizerRequestDigest} ~ '^[a-f0-9]{64}$'
        and ${table.publicRealizationHash} ~ '^[a-f0-9]{64}$'
        and ${table.candidateHash} ~ '^[a-f0-9]{64}$'`,
    ),
  ],
);

export const livingMemoryPublicResponseCandidateSources = pgTable(
  "living_memory_public_response_candidate_sources",
  {
    runId: uuid("run_id").notNull(),
    ordinal: integer("ordinal").notNull(),
    sourceOrdinal: integer("source_ordinal").notNull(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.runId, table.ordinal] }),
    uniqueIndex(
      "living_memory_public_response_candidate_sources_source_unique",
    ).on(table.runId, table.sourceOrdinal),
    foreignKey({
      columns: [table.runId],
      foreignColumns: [livingMemoryPublicResponseCandidates.runId],
      name: "living_memory_public_response_candidate_sources_candidate_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.runId, table.sourceOrdinal],
      foreignColumns: [
        livingMemoryPublicResponseSources.runId,
        livingMemoryPublicResponseSources.ordinal,
      ],
      name: "living_memory_public_response_candidate_sources_source_fk",
    }).onDelete("restrict"),
    check(
      "living_memory_public_response_candidate_sources_shape",
      sql`${table.ordinal} >= 0 and ${table.sourceOrdinal} >= 0`,
    ),
  ],
);

export const livingMemoryPublicResponseRequiredAtoms = pgTable(
  "living_memory_public_response_required_atoms",
  {
    runId: uuid("run_id")
      .notNull()
      .references(() => livingMemoryPublicResponseRuns.id, {
        onDelete: "restrict",
      }),
    ordinal: integer("ordinal").notNull(),
    atomAlias: text("atom_alias").notNull(),
    atomId: text("atom_id").notNull(),
    atomVersion: bigint("atom_version", { mode: "number" }).notNull(),
    atomContentHash: text("atom_content_hash").notNull(),
    kind: livingMemoryPublicResponseRequiredAtomKind("kind").notNull(),
    atomOrder: integer("atom_order").notNull(),
    sourceSetDigest: text("source_set_digest").notNull(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.runId, table.ordinal] }),
    uniqueIndex("living_memory_public_response_atoms_alias_unique").on(
      table.runId,
      table.atomAlias,
    ),
    uniqueIndex("living_memory_public_response_atoms_identity_unique").on(
      table.runId,
      table.atomId,
    ),
    check(
      "living_memory_public_response_atoms_shape",
      sql`${table.ordinal} >= 0
        and ${table.atomOrder} >= 0
        and ${table.atomVersion} > 0
        and ${table.atomAlias} ~ '^required_atom_0[1-8]$'
        and char_length(${table.atomId}) between 1 and 96
        and ${table.atomContentHash} ~ '^[a-f0-9]{64}$'
        and ${table.sourceSetDigest} ~ '^[a-f0-9]{64}$'`,
    ),
  ],
);

export const livingMemoryPublicResponseRequiredAtomSources = pgTable(
  "living_memory_public_response_required_atom_sources",
  {
    runId: uuid("run_id").notNull(),
    atomOrdinal: integer("atom_ordinal").notNull(),
    sourceOrdinal: integer("source_ordinal").notNull(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.runId, table.atomOrdinal, table.sourceOrdinal],
    }),
    foreignKey({
      columns: [table.runId, table.atomOrdinal],
      foreignColumns: [
        livingMemoryPublicResponseRequiredAtoms.runId,
        livingMemoryPublicResponseRequiredAtoms.ordinal,
      ],
      name: "living_memory_public_response_atom_sources_atom_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.runId, table.sourceOrdinal],
      foreignColumns: [
        livingMemoryPublicResponseSources.runId,
        livingMemoryPublicResponseSources.ordinal,
      ],
      name: "living_memory_public_response_atom_sources_source_fk",
    }).onDelete("restrict"),
    check(
      "living_memory_public_response_atom_sources_shape",
      sql`${table.atomOrdinal} >= 0 and ${table.sourceOrdinal} >= 0`,
    ),
  ],
);
