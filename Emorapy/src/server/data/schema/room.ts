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
import { operationReceipts } from "./relationship";
import { relationshipRooms } from "./relationship-room";
import { users } from "./identity";

export const roomCharterMode = pgEnum("room_charter_mode", [
  "listen",
  "mention",
  "guide",
]);

export const roomCharterStatus = pgEnum("room_charter_status", [
  "effective",
  "pending",
  "superseded",
]);

export const roomCharterResolutionKind = pgEnum(
  "room_charter_resolution_kind",
  [
    "default",
    "pending_bilateral",
    "bilateral_approval",
    "unilateral_reduction",
    "rejected",
    "replaced",
  ],
);

export const roomCharterDecisionValue = pgEnum("room_charter_decision_value", [
  "approve",
  "reject",
]);

export const roomMessageAuthorType = pgEnum("room_message_author_type", [
  "human",
  "shared_facilitator",
]);

export const roomMessageStatus = pgEnum("room_message_status", ["saved"]);

export const roomMessageCreationSharedAiUseClass = pgEnum(
  "room_message_creation_shared_ai_use_class",
  ["ordinary_allowed", "ordinary_prohibited", "legacy_unknown"],
);

export const roomMessageSourceAuthorFutureUseState = pgEnum(
  "room_message_source_author_future_use_state",
  ["eligible", "withdrawn", "deleted_or_ineligible", "legacy_unknown"],
);

export const roomMessageFutureSharedAiUseStatus = pgEnum(
  "room_message_future_shared_ai_use_status",
  ["eligible", "prohibited", "legacy_unknown"],
);

export const sharedAiSourceTimeExecutionState = pgEnum(
  "shared_ai_source_time_execution_state",
  ["disabled", "enforced"],
);

export const sharedAiRetrospectiveGrantPurpose = pgEnum(
  "shared_ai_retrospective_grant_purpose",
  ["shared_conversation", "facilitator_intervention"],
);

export const sharedAiRetrospectiveGrantStatus = pgEnum(
  "shared_ai_retrospective_grant_status",
  ["pending", "effective", "rejected", "expired", "superseded"],
);

export const sharedAiRetrospectiveGrantDecisionValue = pgEnum(
  "shared_ai_retrospective_grant_decision_value",
  ["approve", "reject"],
);

export const sharedLongHistoryCharterStatus = pgEnum(
  "shared_long_history_charter_status",
  ["pending", "effective", "rejected", "expired", "withdrawn"],
);

export const sharedLongHistoryCharterDecisionValue = pgEnum(
  "shared_long_history_charter_decision_value",
  ["approve", "reject"],
);

export const sharedExactContextDependencyKind = pgEnum(
  "shared_exact_context_dependency_kind",
  ["correction", "dispute", "reply", "quote", "referent"],
);

export const sharedAiSourceTimeReceiptPhase = pgEnum(
  "shared_ai_source_time_receipt_phase",
  ["selection", "dispatch", "publication"],
);

export const sharedAiSourceTimeReceiptOutcome = pgEnum(
  "shared_ai_source_time_receipt_outcome",
  ["allowed", "denied"],
);

export const roomCharterVersions = pgTable(
  "room_charter_versions",
  {
    id: uuid("id").primaryKey(),
    caseId: uuid("case_id")
      .notNull()
      .references(() => repairCases.id, { onDelete: "restrict" }),
    roomId: uuid("room_id"),
    version: bigint("version", { mode: "number" }).notNull(),
    policyVersion: bigint("policy_version", { mode: "number" })
      .notNull()
      .default(1),
    mode: roomCharterMode("mode").notNull(),
    triggerSet: jsonb("trigger_set").$type<readonly string[]>().notNull(),
    status: roomCharterStatus("status").notNull(),
    resolutionKind: roomCharterResolutionKind("resolution_kind")
      .notNull()
      .default("default"),
    proposerUserId: uuid("proposer_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("room_charter_versions_case_version_unique").on(
      table.fixtureNamespace,
      table.caseId,
      table.version,
    ),
    foreignKey({
      columns: [table.fixtureNamespace, table.caseId, table.roomId],
      foreignColumns: [
        relationshipRooms.fixtureNamespace,
        relationshipRooms.caseId,
        relationshipRooms.id,
      ],
      name: "room_charter_versions_room_scope_fk",
    }).onDelete("restrict"),
    uniqueIndex("room_charter_versions_one_effective_unique")
      .on(table.fixtureNamespace, table.caseId)
      .where(sql`${table.status} = 'effective'`),
    uniqueIndex("room_charter_versions_one_pending_unique")
      .on(table.fixtureNamespace, table.caseId)
      .where(sql`${table.status} = 'pending'`),
    check("room_charter_versions_version_positive", sql`${table.version} > 0`),
    check(
      "room_charter_versions_mode_shape",
      sql`(
        ${table.mode} in ('listen', 'mention')
        and jsonb_array_length(${table.triggerSet}) = 0
      ) or (
        ${table.mode} = 'guide'
        and jsonb_array_length(${table.triggerSet}) between 1 and 2
      )`,
    ),
    check(
      "room_charter_versions_lifecycle_shape",
      sql`not (${table.mode} = 'listen' and ${table.status} = 'pending')
        and (${table.status} <> 'pending' or ${table.resolutionKind} = 'pending_bilateral')
        and (${table.status} <> 'effective' or ${table.resolutionKind} in ('default', 'bilateral_approval', 'unilateral_reduction'))`,
    ),
  ],
);

export const roomCharterDecisions = pgTable(
  "room_charter_decisions",
  {
    id: uuid("id").primaryKey(),
    caseId: uuid("case_id")
      .notNull()
      .references(() => repairCases.id, { onDelete: "restrict" }),
    charterVersionId: uuid("charter_version_id")
      .notNull()
      .references(() => roomCharterVersions.id, { onDelete: "restrict" }),
    charterVersion: bigint("charter_version", { mode: "number" }).notNull(),
    participantUserId: uuid("participant_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    decision: roomCharterDecisionValue("decision").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("room_charter_decisions_participant_unique").on(
      table.fixtureNamespace,
      table.caseId,
      table.charterVersion,
      table.participantUserId,
    ),
    check(
      "room_charter_decisions_version_positive",
      sql`${table.charterVersion} > 0`,
    ),
  ],
);

export const roomMessages = pgTable(
  "room_messages",
  {
    id: uuid("id").primaryKey(),
    caseId: uuid("case_id")
      .notNull()
      .references(() => repairCases.id, { onDelete: "restrict" }),
    roomId: uuid("room_id"),
    authorType: roomMessageAuthorType("author_type").notNull().default("human"),
    authorUserId: uuid("author_user_id").references(() => users.id, {
      onDelete: "restrict",
    }),
    messageType: text("message_type").notNull().default("human"),
    displayContent: text("display_content").notNull(),
    clientMessageId: uuid("client_message_id"),
    facilitatorRequested: boolean("facilitator_requested")
      .notNull()
      .default(false),
    messageSequence: bigint("message_sequence", { mode: "number" }),
    roomVersion: bigint("room_version", { mode: "number" }).notNull(),
    status: roomMessageStatus("status").notNull().default("saved"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    invalidatedAt: timestamp("invalidated_at", { withTimezone: true }),
    invalidatedByOperationId: uuid("invalidated_by_operation_id").references(
      () => operationReceipts.id,
      { onDelete: "restrict" },
    ),
    version: bigint("version", { mode: "number" }).notNull().default(1),
    charterVersionAtCreation: bigint("charter_version_at_creation", {
      mode: "number",
    }),
    creationSharedAiUseClass: roomMessageCreationSharedAiUseClass(
      "creation_shared_ai_use_class",
    ),
    sourceAuthorFutureUseVersion: bigint("source_author_future_use_version", {
      mode: "number",
    }),
    sourceAuthorFutureUseState: roomMessageSourceAuthorFutureUseState(
      "source_author_future_use_state",
    ),
    retrospectiveGrantId: uuid("retrospective_grant_id"),
    retrospectiveGrantVersion: bigint("retrospective_grant_version", {
      mode: "number",
    }),
    futureSharedAiUseStatus: roomMessageFutureSharedAiUseStatus(
      "future_shared_ai_use_status",
    ),
    sourceTimeCompatibilityRevision: bigint(
      "source_time_compatibility_revision",
      { mode: "number" },
    ),
    producingModelCompatibilityDigest: text(
      "producing_model_compatibility_digest",
    ),
    sourceTimeMigrationProvenance: text("source_time_migration_provenance"),
    sourceTimeMigratedAt: timestamp("source_time_migrated_at", {
      withTimezone: true,
    }),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("room_messages_case_author_client_unique").on(
      table.fixtureNamespace,
      table.caseId,
      table.authorUserId,
      table.clientMessageId,
    ),
    index("room_messages_case_created_idx").on(
      table.fixtureNamespace,
      table.caseId,
      table.roomVersion,
      table.id,
    ),
    uniqueIndex("room_messages_room_sequence_unique").on(
      table.fixtureNamespace,
      table.roomId,
      table.messageSequence,
    ),
    uniqueIndex("room_messages_id_version_unique").on(table.id, table.version),
    uniqueIndex("room_messages_exact_context_identity_unique").on(
      table.fixtureNamespace,
      table.caseId,
      table.roomId,
      table.id,
      table.version,
      table.messageSequence,
    ),
    index("room_messages_source_time_selection_idx").on(
      table.fixtureNamespace,
      table.roomId,
      table.futureSharedAiUseStatus,
      table.messageSequence,
    ),
    foreignKey({
      columns: [table.fixtureNamespace, table.caseId, table.roomId],
      foreignColumns: [
        relationshipRooms.fixtureNamespace,
        relationshipRooms.caseId,
        relationshipRooms.id,
      ],
      name: "room_messages_room_scope_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [
        table.fixtureNamespace,
        table.caseId,
        table.charterVersionAtCreation,
      ],
      foreignColumns: [
        roomCharterVersions.fixtureNamespace,
        roomCharterVersions.caseId,
        roomCharterVersions.version,
      ],
      name: "room_messages_creation_charter_version_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.retrospectiveGrantId, table.retrospectiveGrantVersion],
      foreignColumns: [
        roomMessageRetrospectiveGrants.id,
        roomMessageRetrospectiveGrants.version,
      ],
      name: "room_messages_retrospective_grant_version_fk",
    }).onDelete("restrict"),
    check(
      "room_messages_author_shape",
      sql`(
        ${table.authorType} = 'human'
        and ${table.authorUserId} is not null
        and ${table.messageType} = 'human'
        and ${table.clientMessageId} is not null
      ) or (
        ${table.authorType} = 'shared_facilitator'
        and ${table.authorUserId} is null
        and ${table.messageType} = 'facilitator_intervention'
        and ${table.clientMessageId} is null
        and ${table.facilitatorRequested} = false
      )`,
    ),
    check(
      "room_messages_content_length",
      sql`char_length(${table.displayContent}) between 1 and 4000`,
    ),
    check(
      "room_messages_version_positive",
      sql`${table.version} > 0
        and ${table.roomVersion} > 0
        and ((${table.roomId} is null and ${table.messageSequence} is null)
          or (${table.roomId} is not null and ${table.messageSequence} > 0))`,
    ),
    check(
      "room_messages_invalidation_shape",
      sql`(${table.invalidatedAt} is null and ${table.invalidatedByOperationId} is null)
        or (${table.authorType} = 'shared_facilitator' and ${table.invalidatedAt} is not null and ${table.invalidatedByOperationId} is not null)`,
    ),
    check(
      "room_messages_source_time_shape",
      sql`((
          ${table.charterVersionAtCreation} is null
          and ${table.creationSharedAiUseClass} is not null
          and ${table.creationSharedAiUseClass} = 'legacy_unknown'
          and ${table.sourceAuthorFutureUseVersion} is not null
          and ${table.sourceAuthorFutureUseVersion} = 0
          and ${table.sourceAuthorFutureUseState} is not null
          and ${table.sourceAuthorFutureUseState} = 'legacy_unknown'
          and ${table.retrospectiveGrantId} is null
          and ${table.retrospectiveGrantVersion} is null
          and ${table.futureSharedAiUseStatus} is not null
          and ${table.futureSharedAiUseStatus} = 'legacy_unknown'
          and ${table.sourceTimeCompatibilityRevision} is not null
          and ${table.sourceTimeCompatibilityRevision} = 0
          and ${table.producingModelCompatibilityDigest} is null
          and ${table.sourceTimeMigrationProvenance} is not null
          and ${table.sourceTimeMigrationProvenance} in ('legacy_backfill', 'legacy_writer')
          and ${table.sourceTimeMigratedAt} is not null
        ) or (
          ${table.charterVersionAtCreation} is not null
          and ${table.charterVersionAtCreation} > 0
          and ${table.creationSharedAiUseClass} is not null
          and ${table.creationSharedAiUseClass} in ('ordinary_allowed', 'ordinary_prohibited')
          and ${table.sourceAuthorFutureUseVersion} is not null
          and ${table.sourceAuthorFutureUseVersion} > 0
          and ${table.sourceAuthorFutureUseState} is not null
          and ${table.sourceAuthorFutureUseState} in ('eligible', 'withdrawn', 'deleted_or_ineligible')
          and ${table.futureSharedAiUseStatus} is not null
          and ${table.sourceTimeCompatibilityRevision} is not null
          and ${table.sourceTimeCompatibilityRevision} > 0
          and ${table.sourceTimeMigrationProvenance} is not null
          and ${table.sourceTimeMigrationProvenance} = 'new_write'
          and ${table.sourceTimeMigratedAt} is not null
          and (
            (${table.authorType} = 'human' and ${table.producingModelCompatibilityDigest} is null)
            or (${table.authorType} = 'shared_facilitator'
              and ${table.producingModelCompatibilityDigest} is not null
              and ${table.producingModelCompatibilityDigest} ~ '^[a-f0-9]{64}$')
          )
          and (
            (${table.sourceAuthorFutureUseState} <> 'eligible'
              and ${table.futureSharedAiUseStatus} = 'prohibited'
              and ${table.retrospectiveGrantId} is null
              and ${table.retrospectiveGrantVersion} is null)
            or (${table.sourceAuthorFutureUseState} = 'eligible'
              and ${table.creationSharedAiUseClass} = 'ordinary_allowed'
              and ${table.futureSharedAiUseStatus} = 'eligible'
              and ${table.retrospectiveGrantId} is null
              and ${table.retrospectiveGrantVersion} is null)
            or (${table.sourceAuthorFutureUseState} = 'eligible'
              and ${table.creationSharedAiUseClass} = 'ordinary_prohibited'
              and ${table.futureSharedAiUseStatus} = 'prohibited'
              and ${table.retrospectiveGrantId} is null
              and ${table.retrospectiveGrantVersion} is null)
            or (${table.sourceAuthorFutureUseState} = 'eligible'
              and ${table.creationSharedAiUseClass} = 'ordinary_prohibited'
              and ${table.futureSharedAiUseStatus} = 'eligible'
              and ${table.retrospectiveGrantId} is not null
              and ${table.retrospectiveGrantVersion} > 0)
          )
        )) is true`,
    ),
  ],
);

export const roomMessageExactContextDependencies = pgTable(
  "room_message_exact_context_dependencies",
  {
    fixtureNamespace: text("fixture_namespace").notNull(),
    caseId: uuid("case_id").notNull(),
    roomId: uuid("room_id").notNull(),
    dependentMessageId: uuid("dependent_message_id").notNull(),
    dependentMessageVersion: bigint("dependent_message_version", {
      mode: "number",
    }).notNull(),
    dependentMessageSequence: bigint("dependent_message_sequence", {
      mode: "number",
    }).notNull(),
    dependencyMessageId: uuid("dependency_message_id").notNull(),
    dependencyMessageVersion: bigint("dependency_message_version", {
      mode: "number",
    }).notNull(),
    dependencyMessageSequence: bigint("dependency_message_sequence", {
      mode: "number",
    }).notNull(),
    dependencyKind:
      sharedExactContextDependencyKind("dependency_kind").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({
      columns: [
        table.fixtureNamespace,
        table.dependentMessageId,
        table.dependentMessageVersion,
        table.dependencyMessageId,
        table.dependencyMessageVersion,
      ],
    }),
    index("room_message_exact_context_dependencies_dependent_idx").on(
      table.fixtureNamespace,
      table.roomId,
      table.dependentMessageSequence,
      table.dependentMessageId,
    ),
    foreignKey({
      columns: [table.fixtureNamespace, table.caseId, table.roomId],
      foreignColumns: [
        relationshipRooms.fixtureNamespace,
        relationshipRooms.caseId,
        relationshipRooms.id,
      ],
      name: "room_message_exact_context_dependencies_room_scope_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [
        table.fixtureNamespace,
        table.caseId,
        table.roomId,
        table.dependentMessageId,
        table.dependentMessageVersion,
        table.dependentMessageSequence,
      ],
      foreignColumns: [
        roomMessages.fixtureNamespace,
        roomMessages.caseId,
        roomMessages.roomId,
        roomMessages.id,
        roomMessages.version,
        roomMessages.messageSequence,
      ],
      name: "room_message_exact_context_dependencies_dependent_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [
        table.fixtureNamespace,
        table.caseId,
        table.roomId,
        table.dependencyMessageId,
        table.dependencyMessageVersion,
        table.dependencyMessageSequence,
      ],
      foreignColumns: [
        roomMessages.fixtureNamespace,
        roomMessages.caseId,
        roomMessages.roomId,
        roomMessages.id,
        roomMessages.version,
        roomMessages.messageSequence,
      ],
      name: "room_message_exact_context_dependencies_dependency_fk",
    }).onDelete("restrict"),
    check(
      "room_message_exact_context_dependencies_shape",
      sql`${table.dependentMessageVersion} > 0
        and ${table.dependencyMessageVersion} > 0
        and ${table.dependentMessageId} <> ${table.dependencyMessageId}
        and ${table.dependencyMessageSequence} > 0
        and ${table.dependencyMessageSequence} < ${table.dependentMessageSequence}`,
    ),
  ],
);

export const sharedAiSourceTimeControls = pgTable(
  "shared_ai_source_time_controls",
  {
    fixtureNamespace: text("fixture_namespace").primaryKey(),
    compatibilityRevision: bigint("compatibility_revision", {
      mode: "number",
    })
      .notNull()
      .default(1),
    selectorRevision: text("selector_revision").notNull().default("ctx004a.v1"),
    executionState: sharedAiSourceTimeExecutionState("execution_state")
      .notNull()
      .default("disabled"),
    activatedAt: timestamp("activated_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      "shared_ai_source_time_controls_revision_positive",
      sql`${table.compatibilityRevision} > 0`,
    ),
    check(
      "shared_ai_source_time_controls_selector_revision",
      sql`${table.selectorRevision} = 'ctx004a.v1'`,
    ),
    check(
      "shared_ai_source_time_controls_activation_shape",
      sql`(${table.executionState} = 'disabled' and ${table.activatedAt} is null)
        or (${table.executionState} = 'enforced' and ${table.activatedAt} is not null)`,
    ),
  ],
);

export const roomMessageRetrospectiveGrants = pgTable(
  "room_message_retrospective_grants",
  {
    id: uuid("id").primaryKey(),
    caseId: uuid("case_id")
      .notNull()
      .references(() => repairCases.id, { onDelete: "restrict" }),
    roomId: uuid("room_id").notNull(),
    version: bigint("version", { mode: "number" }).notNull().default(1),
    purpose: sharedAiRetrospectiveGrantPurpose("purpose").notNull(),
    fromSequence: bigint("from_sequence", { mode: "number" }).notNull(),
    throughSequence: bigint("through_sequence", { mode: "number" }).notNull(),
    sourceSetDigest: text("source_set_digest").notNull(),
    sourceCount: integer("source_count").notNull(),
    participantSetVersion: bigint("participant_set_version", {
      mode: "number",
    }).notNull(),
    participantSetDigest: text("participant_set_digest").notNull(),
    proposalHash: text("proposal_hash").notNull(),
    status: sharedAiRetrospectiveGrantStatus("status")
      .notNull()
      .default("pending"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdByUserId: uuid("created_by_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("room_message_retrospective_grants_room_version_unique").on(
      table.fixtureNamespace,
      table.roomId,
      table.version,
    ),
    uniqueIndex("room_message_retrospective_grants_id_version_unique").on(
      table.id,
      table.version,
    ),
    foreignKey({
      columns: [table.fixtureNamespace, table.caseId, table.roomId],
      foreignColumns: [
        relationshipRooms.fixtureNamespace,
        relationshipRooms.caseId,
        relationshipRooms.id,
      ],
      name: "room_message_retrospective_grants_room_scope_fk",
    }).onDelete("restrict"),
    index("room_message_retrospective_grants_range_idx").on(
      table.fixtureNamespace,
      table.roomId,
      table.fromSequence,
      table.throughSequence,
    ),
    check(
      "room_message_retrospective_grants_shape",
      sql`${table.version} > 0
        and ${table.fromSequence} > 0
        and ${table.throughSequence} >= ${table.fromSequence}
        and ${table.sourceCount} > 0
        and ${table.participantSetVersion} > 0
        and ${table.sourceSetDigest} ~ '^[a-f0-9]{64}$'
        and ${table.participantSetDigest} ~ '^[a-f0-9]{64}$'
        and ${table.proposalHash} ~ '^[a-f0-9]{64}$'
        and ${table.expiresAt} > ${table.createdAt}
        and ((${table.status} = 'pending' and ${table.resolvedAt} is null)
          or (${table.status} <> 'pending' and ${table.resolvedAt} is not null))`,
    ),
  ],
);

export const roomMessageRetrospectiveGrantParticipants = pgTable(
  "room_message_retrospective_grant_participants",
  {
    grantId: uuid("grant_id").notNull(),
    grantVersion: bigint("grant_version", { mode: "number" }).notNull(),
    participantUserId: uuid("participant_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    participantVersion: bigint("participant_version", {
      mode: "number",
    }).notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.grantId, table.grantVersion, table.participantUserId],
    }),
    foreignKey({
      columns: [table.grantId, table.grantVersion],
      foreignColumns: [
        roomMessageRetrospectiveGrants.id,
        roomMessageRetrospectiveGrants.version,
      ],
      name: "room_message_retrospective_grant_participants_grant_version_fk",
    }).onDelete("restrict"),
    index("room_message_retrospective_grant_participants_user_idx").on(
      table.participantUserId,
      table.grantId,
      table.grantVersion,
    ),
    check(
      "room_message_retrospective_grant_participants_shape",
      sql`${table.grantVersion} > 0 and ${table.participantVersion} > 0`,
    ),
  ],
);

export const roomMessageRetrospectiveGrantSources = pgTable(
  "room_message_retrospective_grant_sources",
  {
    grantId: uuid("grant_id").notNull(),
    grantVersion: bigint("grant_version", { mode: "number" }).notNull(),
    messageId: uuid("message_id").notNull(),
    messageVersion: bigint("message_version", { mode: "number" }).notNull(),
    messageSequence: bigint("message_sequence", { mode: "number" }).notNull(),
    sourceUserId: uuid("source_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    sourceAuthorFutureUseVersion: bigint("source_author_future_use_version", {
      mode: "number",
    }).notNull(),
    contentHash: text("content_hash").notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.grantId, table.grantVersion, table.messageId],
    }),
    uniqueIndex("room_message_retrospective_grant_sources_message_unique").on(
      table.grantId,
      table.grantVersion,
      table.messageSequence,
    ),
    foreignKey({
      columns: [table.grantId, table.grantVersion],
      foreignColumns: [
        roomMessageRetrospectiveGrants.id,
        roomMessageRetrospectiveGrants.version,
      ],
      name: "room_message_retrospective_grant_sources_grant_version_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.messageId, table.messageVersion],
      foreignColumns: [roomMessages.id, roomMessages.version],
      name: "room_message_retrospective_grant_sources_message_version_fk",
    }).onDelete("restrict"),
    check(
      "room_message_retrospective_grant_sources_shape",
      sql`${table.grantVersion} > 0
        and ${table.messageVersion} > 0
        and ${table.messageSequence} > 0
        and ${table.sourceAuthorFutureUseVersion} > 0
        and ${table.contentHash} ~ '^[a-f0-9]{64}$'`,
    ),
  ],
);

export const roomMessageRetrospectiveGrantDecisions = pgTable(
  "room_message_retrospective_grant_decisions",
  {
    id: uuid("id").primaryKey(),
    grantId: uuid("grant_id").notNull(),
    grantVersion: bigint("grant_version", { mode: "number" }).notNull(),
    participantUserId: uuid("participant_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    proposalHash: text("proposal_hash").notNull(),
    decision: sharedAiRetrospectiveGrantDecisionValue("decision").notNull(),
    operationId: uuid("operation_id")
      .notNull()
      .references(() => operationReceipts.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("room_message_retrospective_grant_decisions_actor_unique").on(
      table.grantId,
      table.grantVersion,
      table.participantUserId,
    ),
    uniqueIndex(
      "room_message_retrospective_grant_decisions_operation_unique",
    ).on(table.operationId),
    foreignKey({
      columns: [table.grantId, table.grantVersion],
      foreignColumns: [
        roomMessageRetrospectiveGrants.id,
        roomMessageRetrospectiveGrants.version,
      ],
      name: "room_message_retrospective_grant_decisions_grant_version_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.grantId, table.grantVersion, table.participantUserId],
      foreignColumns: [
        roomMessageRetrospectiveGrantParticipants.grantId,
        roomMessageRetrospectiveGrantParticipants.grantVersion,
        roomMessageRetrospectiveGrantParticipants.participantUserId,
      ],
      name: "room_message_retrospective_grant_decisions_participant_snapshot_fk",
    }).onDelete("restrict"),
    check(
      "room_message_retrospective_grant_decisions_shape",
      sql`${table.grantVersion} > 0 and ${table.proposalHash} ~ '^[a-f0-9]{64}$'`,
    ),
  ],
);

export const roomSharedLongHistoryCharters = pgTable(
  "room_shared_long_history_charters",
  {
    id: uuid("id").primaryKey(),
    caseId: uuid("case_id")
      .notNull()
      .references(() => repairCases.id, { onDelete: "restrict" }),
    roomId: uuid("room_id").notNull(),
    version: bigint("version", { mode: "number" }).notNull(),
    purpose: sharedAiRetrospectiveGrantPurpose("purpose").notNull(),
    taskId: text("task_id").notNull(),
    operationClass: text("operation_class").notNull(),
    retrospectiveGrantId: uuid("retrospective_grant_id"),
    retrospectiveGrantVersion: bigint("retrospective_grant_version", {
      mode: "number",
    }),
    retrospectiveFromSequence: bigint("retrospective_from_sequence", {
      mode: "number",
    }),
    retrospectiveThroughSequence: bigint("retrospective_through_sequence", {
      mode: "number",
    }),
    retrospectiveSourceSetDigest: text("retrospective_source_set_digest"),
    retrospectiveSourceCount: integer("retrospective_source_count"),
    participantSetVersion: bigint("participant_set_version", {
      mode: "number",
    }).notNull(),
    participantSetDigest: text("participant_set_digest").notNull(),
    proposalHash: text("proposal_hash").notNull(),
    status: sharedLongHistoryCharterStatus("status")
      .notNull()
      .default("pending"),
    prospectiveStartSequence: bigint("prospective_start_sequence", {
      mode: "number",
    }),
    capabilityRevision: bigint("capability_revision", { mode: "number" })
      .notNull()
      .default(1),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    reviewAt: timestamp("review_at", { withTimezone: true }),
    createdByUserId: uuid("created_by_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    effectiveAt: timestamp("effective_at", { withTimezone: true }),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("room_shared_long_history_charters_room_version_unique").on(
      table.fixtureNamespace,
      table.roomId,
      table.version,
    ),
    uniqueIndex("room_shared_long_history_charters_id_version_unique").on(
      table.id,
      table.version,
    ),
    uniqueIndex("room_shared_long_history_charters_open_unique")
      .on(table.fixtureNamespace, table.roomId)
      .where(sql`${table.status} in ('pending', 'effective')`),
    foreignKey({
      columns: [table.fixtureNamespace, table.caseId, table.roomId],
      foreignColumns: [
        relationshipRooms.fixtureNamespace,
        relationshipRooms.caseId,
        relationshipRooms.id,
      ],
      name: "room_shared_long_history_charters_room_scope_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.retrospectiveGrantId, table.retrospectiveGrantVersion],
      foreignColumns: [
        roomMessageRetrospectiveGrants.id,
        roomMessageRetrospectiveGrants.version,
      ],
      name: "room_shared_long_history_charters_retrospective_grant_fk",
    }).onDelete("restrict"),
    index("room_shared_long_history_charters_status_idx").on(
      table.fixtureNamespace,
      table.roomId,
      table.status,
    ),
    check(
      "room_shared_long_history_charters_shape",
      sql`${table.version} > 0
        and ${table.purpose} = 'shared_conversation'
        and ${table.taskId} = 'AI-SHR-CONVERSE-001'
        and ${table.operationClass} = 'direct_mention'
        and ${table.participantSetVersion} > 0
        and ${table.participantSetDigest} ~ '^[a-f0-9]{64}$'
        and ${table.proposalHash} ~ '^[a-f0-9]{64}$'
        and ${table.capabilityRevision} > 0
        and ${table.expiresAt} > ${table.createdAt}
        and (${table.reviewAt} is null
          or (${table.reviewAt} > ${table.createdAt}
            and ${table.reviewAt} <= ${table.expiresAt}))
        and ((
          ${table.retrospectiveGrantId} is null
          and ${table.retrospectiveGrantVersion} is null
          and ${table.retrospectiveFromSequence} is null
          and ${table.retrospectiveThroughSequence} is null
          and ${table.retrospectiveSourceSetDigest} is null
          and ${table.retrospectiveSourceCount} is null
        ) or (
          ${table.retrospectiveGrantId} is not null
          and ${table.retrospectiveGrantVersion} > 0
          and ${table.retrospectiveFromSequence} > 0
          and ${table.retrospectiveThroughSequence} >= ${table.retrospectiveFromSequence}
          and ${table.retrospectiveSourceSetDigest} ~ '^[a-f0-9]{64}$'
          and ${table.retrospectiveSourceCount} > 0
        ))
        and ((${table.status} = 'pending'
          and ${table.prospectiveStartSequence} is null
          and ${table.effectiveAt} is null
          and ${table.endedAt} is null)
        or (${table.status} = 'effective'
          and ${table.prospectiveStartSequence} > 0
          and ${table.effectiveAt} is not null
          and ${table.endedAt} is null)
        or (${table.status} = 'rejected'
          and ${table.prospectiveStartSequence} is null
          and ${table.effectiveAt} is null
          and ${table.endedAt} is not null)
        or (${table.status} = 'expired'
          and ${table.endedAt} is not null
          and ((${table.prospectiveStartSequence} is null
            and ${table.effectiveAt} is null)
          or (${table.prospectiveStartSequence} > 0
            and ${table.effectiveAt} is not null)))
        or (${table.status} = 'withdrawn'
          and ${table.prospectiveStartSequence} > 0
          and ${table.effectiveAt} is not null
          and ${table.endedAt} is not null))`,
    ),
  ],
);

export const roomSharedLongHistoryCharterParticipants = pgTable(
  "room_shared_long_history_charter_participants",
  {
    charterId: uuid("charter_id").notNull(),
    charterVersion: bigint("charter_version", { mode: "number" }).notNull(),
    participantUserId: uuid("participant_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    participantVersion: bigint("participant_version", {
      mode: "number",
    }).notNull(),
    participantSlot: text("participant_slot").notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.charterId, table.charterVersion, table.participantUserId],
    }),
    uniqueIndex("room_shared_long_history_participants_slot_unique").on(
      table.charterId,
      table.charterVersion,
      table.participantSlot,
    ),
    foreignKey({
      columns: [table.charterId, table.charterVersion],
      foreignColumns: [
        roomSharedLongHistoryCharters.id,
        roomSharedLongHistoryCharters.version,
      ],
      name: "room_shared_long_history_participants_charter_fk",
    }).onDelete("restrict"),
    check(
      "room_shared_long_history_charter_participants_shape",
      sql`${table.charterVersion} > 0
        and ${table.participantVersion} > 0
        and ${table.participantSlot} in ('participant_slot_1', 'participant_slot_2')`,
    ),
  ],
);

export const roomSharedLongHistoryCharterDecisions = pgTable(
  "room_shared_long_history_charter_decisions",
  {
    id: uuid("id").primaryKey(),
    charterId: uuid("charter_id").notNull(),
    charterVersion: bigint("charter_version", { mode: "number" }).notNull(),
    participantUserId: uuid("participant_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    proposalHash: text("proposal_hash").notNull(),
    decision: sharedLongHistoryCharterDecisionValue("decision").notNull(),
    operationId: uuid("operation_id")
      .notNull()
      .references(() => operationReceipts.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("room_shared_long_history_decisions_actor_unique").on(
      table.charterId,
      table.charterVersion,
      table.participantUserId,
    ),
    uniqueIndex("room_shared_long_history_decisions_operation_unique").on(
      table.operationId,
    ),
    foreignKey({
      columns: [table.charterId, table.charterVersion],
      foreignColumns: [
        roomSharedLongHistoryCharters.id,
        roomSharedLongHistoryCharters.version,
      ],
      name: "room_shared_long_history_decisions_charter_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.charterId, table.charterVersion, table.participantUserId],
      foreignColumns: [
        roomSharedLongHistoryCharterParticipants.charterId,
        roomSharedLongHistoryCharterParticipants.charterVersion,
        roomSharedLongHistoryCharterParticipants.participantUserId,
      ],
      name: "room_shared_long_history_decisions_participant_fk",
    }).onDelete("restrict"),
    check(
      "room_shared_long_history_charter_decisions_shape",
      sql`${table.charterVersion} > 0
        and ${table.proposalHash} ~ '^[a-f0-9]{64}$'`,
    ),
  ],
);

export const sharedAiSourceTimeReceipts = pgTable(
  "shared_ai_source_time_receipts",
  {
    id: uuid("id").primaryKey(),
    operationId: uuid("operation_id"),
    caseId: uuid("case_id").references(() => repairCases.id, {
      onDelete: "restrict",
    }),
    taskId: text("task_id").notNull(),
    purpose: text("purpose").notNull(),
    phase: sharedAiSourceTimeReceiptPhase("phase").notNull(),
    runtimeMode: text("runtime_mode").notNull(),
    compatibilityRevision: bigint("compatibility_revision", {
      mode: "number",
    }),
    selectorRevision: text("selector_revision"),
    selectedSourceCount: integer("selected_source_count").notNull().default(0),
    omittedSourceCount: integer("omitted_source_count").notNull().default(0),
    sourceSetDigest: text("source_set_digest"),
    outcome: sharedAiSourceTimeReceiptOutcome("outcome").notNull(),
    reasonCode: text("reason_code").notNull(),
    providerHandoffAllowed: boolean("provider_handoff_allowed")
      .notNull()
      .default(false),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("shared_ai_source_time_receipts_operation_phase_unique")
      .on(table.fixtureNamespace, table.operationId, table.phase)
      .where(sql`${table.operationId} is not null`),
    index("shared_ai_source_time_receipts_outcome_idx").on(
      table.fixtureNamespace,
      table.outcome,
      table.reasonCode,
      table.createdAt,
    ),
    check(
      "shared_ai_source_time_receipts_shape",
      sql`((
        ${table.runtimeMode} in ('disabled', 'shadow', 'enforced')
        and ${table.selectedSourceCount} >= 0
        and ${table.omittedSourceCount} >= 0
        and (${table.compatibilityRevision} is null or ${table.compatibilityRevision} > 0)
        and (${table.selectorRevision} is null or ${table.selectorRevision} = 'ctx004a.v1')
        and (${table.sourceSetDigest} is null or ${table.sourceSetDigest} ~ '^[a-f0-9]{64}$')
        and (
          ${table.providerHandoffAllowed} = false
          or (
            ${table.providerHandoffAllowed} = true
            and ${table.runtimeMode} = 'enforced'
            and ${table.phase} = 'dispatch'
            and ${table.outcome} = 'allowed'
            and ${table.compatibilityRevision} is not null
            and ${table.selectorRevision} = 'ctx004a.v1'
            and ${table.sourceSetDigest} is not null
          )
        )
      )) is true`,
    ),
  ],
);
