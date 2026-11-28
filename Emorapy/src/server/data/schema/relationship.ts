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

export const relationshipProposalStatus = pgEnum(
  "relationship_proposal_status",
  [
    "proposed",
    "accepted_by_one",
    "confirmed",
    "rejected",
    "expired",
    "superseded",
  ],
);

export const relationshipDecisionValue = pgEnum("relationship_decision_value", [
  "accept",
  "decline",
]);

export const relationshipResumeProposalStatus = pgEnum(
  "relationship_resume_proposal_status",
  [
    "proposed",
    "accepted_by_one",
    "confirmed",
    "rejected",
    "expired",
    "withdrawn",
    "superseded",
  ],
);

export const relationshipLifecycleAction = pgEnum(
  "relationship_lifecycle_action",
  ["pause", "resume", "unlink"],
);

export const relationshipStatus = pgEnum("relationship_status", [
  "linked",
  "paused",
  "unlinked",
]);

export const relationshipProposals = pgTable(
  "relationship_proposals",
  {
    id: uuid("id").primaryKey(),
    initiatorUserId: uuid("initiator_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    inviteeUserId: uuid("invitee_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    participantPairKey: text("participant_pair_key").notNull(),
    currentVersion: bigint("current_version", { mode: "number" })
      .notNull()
      .default(1),
    status: relationshipProposalStatus("status").notNull().default("proposed"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("relationship_proposals_active_pair_unique")
      .on(table.fixtureNamespace, table.participantPairKey)
      .where(sql`${table.status} in ('proposed', 'accepted_by_one')`),
    index("relationship_proposals_initiator_idx").on(
      table.fixtureNamespace,
      table.initiatorUserId,
    ),
    index("relationship_proposals_invitee_idx").on(
      table.fixtureNamespace,
      table.inviteeUserId,
    ),
    check(
      "relationship_proposals_distinct_participants",
      sql`${table.initiatorUserId} <> ${table.inviteeUserId}`,
    ),
    check(
      "relationship_proposals_version_positive",
      sql`${table.currentVersion} > 0`,
    ),
  ],
);

export const relationshipProposalVersions = pgTable(
  "relationship_proposal_versions",
  {
    proposalId: uuid("proposal_id")
      .notNull()
      .references(() => relationshipProposals.id, { onDelete: "restrict" }),
    version: bigint("version", { mode: "number" }).notNull(),
    neutralLabel: text("neutral_label").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdByUserId: uuid("created_by_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.proposalId, table.version] }),
    check(
      "relationship_proposal_versions_version_positive",
      sql`${table.version} > 0`,
    ),
    check(
      "relationship_proposal_versions_label_length",
      sql`char_length(${table.neutralLabel}) between 1 and 80`,
    ),
    check(
      "relationship_proposal_versions_expiry_after_creation",
      sql`${table.expiresAt} > ${table.createdAt}`,
    ),
  ],
);

export const relationshipProposalDecisions = pgTable(
  "relationship_proposal_decisions",
  {
    id: uuid("id").primaryKey(),
    proposalId: uuid("proposal_id")
      .notNull()
      .references(() => relationshipProposals.id, { onDelete: "restrict" }),
    proposalVersion: bigint("proposal_version", { mode: "number" }).notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    decision: relationshipDecisionValue("decision").notNull(),
    operationId: uuid("operation_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("relationship_proposal_decision_user_unique").on(
      table.proposalId,
      table.proposalVersion,
      table.userId,
    ),
    index("relationship_proposal_decisions_version_idx").on(
      table.proposalId,
      table.proposalVersion,
    ),
    check(
      "relationship_proposal_decisions_version_positive",
      sql`${table.proposalVersion} > 0`,
    ),
  ],
);

export const relationships = pgTable(
  "relationships",
  {
    id: uuid("id").primaryKey(),
    status: relationshipStatus("status").notNull().default("linked"),
    establishedByProposalId: uuid("established_by_proposal_id")
      .notNull()
      .references(() => relationshipProposals.id, { onDelete: "restrict" }),
    establishedByProposalVersion: bigint("established_by_proposal_version", {
      mode: "number",
    }).notNull(),
    pausedAt: timestamp("paused_at", { withTimezone: true }),
    unlinkedAt: timestamp("unlinked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    version: bigint("version", { mode: "number" }).notNull().default(1),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("relationships_established_proposal_unique").on(
      table.establishedByProposalId,
    ),
    check("relationships_version_positive", sql`${table.version} > 0`),
    check(
      "relationships_established_version_positive",
      sql`${table.establishedByProposalVersion} > 0`,
    ),
  ],
);

export const relationshipParticipants = pgTable(
  "relationship_participants",
  {
    relationshipId: uuid("relationship_id")
      .notNull()
      .references(() => relationships.id, { onDelete: "restrict" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    joinedAt: timestamp("joined_at", { withTimezone: true }).notNull(),
    accessEndedAt: timestamp("access_ended_at", { withTimezone: true }),
    version: bigint("version", { mode: "number" }).notNull().default(1),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.relationshipId, table.userId] }),
    uniqueIndex("relationship_participants_active_user_unique")
      .on(table.fixtureNamespace, table.userId)
      .where(sql`${table.accessEndedAt} is null`),
    check(
      "relationship_participants_version_positive",
      sql`${table.version} > 0`,
    ),
  ],
);

export const relationshipResumeProposals = pgTable(
  "relationship_resume_proposals",
  {
    id: uuid("id").primaryKey(),
    relationshipId: uuid("relationship_id")
      .notNull()
      .references(() => relationships.id, { onDelete: "restrict" }),
    currentVersion: bigint("current_version", { mode: "number" })
      .notNull()
      .default(1),
    status: relationshipResumeProposalStatus("status")
      .notNull()
      .default("proposed"),
    createdByUserId: uuid("created_by_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("relationship_resume_proposals_one_current_unique")
      .on(table.fixtureNamespace, table.relationshipId)
      .where(sql`${table.status} in ('proposed', 'accepted_by_one')`),
    index("relationship_resume_proposals_relationship_idx").on(
      table.fixtureNamespace,
      table.relationshipId,
      table.updatedAt,
    ),
    check(
      "relationship_resume_proposals_version_positive",
      sql`${table.currentVersion} > 0`,
    ),
    check(
      "relationship_resume_proposals_resolution_shape",
      sql`(${table.status} in ('proposed', 'accepted_by_one') and ${table.resolvedAt} is null)
        or (${table.status} in ('confirmed', 'rejected', 'expired', 'withdrawn', 'superseded') and ${table.resolvedAt} is not null)`,
    ),
  ],
);

export const relationshipResumeProposalVersions = pgTable(
  "relationship_resume_proposal_versions",
  {
    proposalId: uuid("proposal_id")
      .notNull()
      .references(() => relationshipResumeProposals.id, {
        onDelete: "restrict",
      }),
    version: bigint("version", { mode: "number" }).notNull(),
    relationshipVersion: bigint("relationship_version", {
      mode: "number",
    }).notNull(),
    effectCopy: text("effect_copy").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdByUserId: uuid("created_by_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.proposalId, table.version] }),
    check(
      "relationship_resume_proposal_versions_shape",
      sql`${table.version} > 0
        and ${table.relationshipVersion} > 0
        and char_length(${table.effectCopy}) between 1 and 300
        and ${table.expiresAt} > ${table.createdAt}`,
    ),
  ],
);

export const relationshipResumeProposalDecisions = pgTable(
  "relationship_resume_proposal_decisions",
  {
    id: uuid("id").primaryKey(),
    proposalId: uuid("proposal_id").notNull(),
    proposalVersion: bigint("proposal_version", { mode: "number" }).notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    decision: relationshipDecisionValue("decision").notNull(),
    operationId: uuid("operation_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.proposalId, table.proposalVersion],
      foreignColumns: [
        relationshipResumeProposalVersions.proposalId,
        relationshipResumeProposalVersions.version,
      ],
      name: "relationship_resume_decisions_proposal_version_fk",
    }).onDelete("restrict"),
    uniqueIndex("relationship_resume_decisions_user_unique").on(
      table.fixtureNamespace,
      table.proposalId,
      table.proposalVersion,
      table.userId,
    ),
    check(
      "relationship_resume_decisions_version_positive",
      sql`${table.proposalVersion} > 0`,
    ),
  ],
);

export const operationReceipts = pgTable(
  "operation_receipts",
  {
    id: uuid("id").primaryKey(),
    actorUserId: uuid("actor_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    commandType: text("command_type").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    requestFingerprint: text("request_fingerprint").notNull(),
    targetId: uuid("target_id").notNull(),
    resultingVersion: bigint("resulting_version", { mode: "number" }).notNull(),
    committedAt: timestamp("committed_at", { withTimezone: true }).notNull(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("operation_receipts_actor_command_key_unique").on(
      table.fixtureNamespace,
      table.actorUserId,
      table.commandType,
      table.idempotencyKey,
    ),
    check(
      "operation_receipts_resulting_version_positive",
      sql`${table.resultingVersion} > 0`,
    ),
    check(
      "operation_receipts_key_length",
      sql`char_length(${table.idempotencyKey}) between 8 and 128`,
    ),
    check(
      "operation_receipts_fingerprint_shape",
      sql`${table.requestFingerprint} ~ '^[a-f0-9]{64}$'`,
    ),
  ],
);

export const relationshipLifecycleTransitions = pgTable(
  "relationship_lifecycle_transitions",
  {
    operationId: uuid("operation_id")
      .primaryKey()
      .references(() => operationReceipts.id, { onDelete: "restrict" }),
    relationshipId: uuid("relationship_id")
      .notNull()
      .references(() => relationships.id, { onDelete: "restrict" }),
    actorUserId: uuid("actor_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    action: relationshipLifecycleAction("action").notNull(),
    fromStatus: relationshipStatus("from_status").notNull(),
    toStatus: relationshipStatus("to_status").notNull(),
    fromVersion: bigint("from_version", { mode: "number" }).notNull(),
    toVersion: bigint("to_version", { mode: "number" }).notNull(),
    invalidatedFrameCount: integer("invalidated_frame_count")
      .notNull()
      .default(0),
    invalidatedInterventionCount: integer("invalidated_intervention_count")
      .notNull()
      .default(0),
    invalidatedMemoryCount: integer("invalidated_memory_count")
      .notNull()
      .default(0),
    suppressedNotificationCount: integer("suppressed_notification_count")
      .notNull()
      .default(0),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    index("relationship_lifecycle_transitions_relationship_idx").on(
      table.fixtureNamespace,
      table.relationshipId,
      table.createdAt,
    ),
    check(
      "relationship_lifecycle_transitions_shape",
      sql`${table.fromVersion} > 0
        and ${table.toVersion} = ${table.fromVersion} + 1
        and ${table.invalidatedFrameCount} >= 0
        and ${table.invalidatedInterventionCount} >= 0
        and ${table.invalidatedMemoryCount} >= 0
        and ${table.suppressedNotificationCount} >= 0
        and (
          (${table.action} = 'pause' and ${table.fromStatus} = 'linked' and ${table.toStatus} = 'paused')
          or (${table.action} = 'resume' and ${table.fromStatus} = 'paused' and ${table.toStatus} = 'linked')
          or (${table.action} = 'unlink' and ${table.fromStatus} in ('linked', 'paused') and ${table.toStatus} = 'unlinked')
        )`,
    ),
  ],
);
