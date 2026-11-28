import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  foreignKey,
  index,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

import { repairCases } from "./case";
import { users } from "./identity";
import { operationReceipts } from "./relationship";

export const protocolModuleType = pgEnum("protocol_module_type", [
  "perspective_exchange",
]);

export const protocolModuleStatus = pgEnum("protocol_module_status", [
  "offered",
  "active",
  "declined",
  "left",
  "completed",
]);

export const protocolModuleStep = pgEnum("protocol_module_step", [
  "awaiting_decisions",
  "first_perspective",
  "first_restatement",
  "first_review",
  "first_restatement_correction",
  "second_perspective",
  "second_restatement",
  "second_review",
  "second_restatement_correction",
  "complete",
]);

export const protocolModuleResolutionKind = pgEnum(
  "protocol_module_resolution_kind",
  [
    "offered",
    "reoffered",
    "bilateral_activation",
    "step_advanced",
    "correction_requested",
    "declined",
    "left",
    "completed",
  ],
);

export const protocolModuleDecisionValue = pgEnum(
  "protocol_module_decision_value",
  ["accept", "decline"],
);

export const perspectiveExchangePhase = pgEnum("perspective_exchange_phase", [
  "first",
  "second",
]);

export const perspectiveExchangeEntryType = pgEnum(
  "perspective_exchange_entry_type",
  ["perspective", "restatement", "correction_request", "review_resolution"],
);

export const perspectiveExchangeReviewOutcome = pgEnum(
  "perspective_exchange_review_outcome",
  ["accurate_enough", "correction_requested", "disputed", "unknown"],
);

export const protocolModules = pgTable(
  "protocol_modules",
  {
    id: uuid("id").primaryKey(),
    caseId: uuid("case_id")
      .notNull()
      .references(() => repairCases.id, { onDelete: "restrict" }),
    moduleType: protocolModuleType("module_type").notNull(),
    rulesVersion: bigint("rules_version", { mode: "number" }).notNull(),
    proposalVersion: bigint("proposal_version", { mode: "number" }).notNull(),
    stateVersion: bigint("state_version", { mode: "number" }).notNull(),
    status: protocolModuleStatus("status").notNull(),
    currentStep: protocolModuleStep("current_step"),
    proposerUserId: uuid("proposer_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    firstSpeakerUserId: uuid("first_speaker_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    currentTurnUserId: uuid("current_turn_user_id").references(() => users.id, {
      onDelete: "restrict",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("protocol_modules_case_type_unique").on(
      table.fixtureNamespace,
      table.caseId,
      table.moduleType,
    ),
    index("protocol_modules_case_status_idx").on(
      table.fixtureNamespace,
      table.caseId,
      table.status,
    ),
    check(
      "protocol_modules_versions_positive",
      sql`${table.rulesVersion} > 0 and ${table.proposalVersion} > 0 and ${table.stateVersion} > 0`,
    ),
    check(
      "protocol_modules_state_shape",
      sql`(${table.status} = 'offered' and ${table.currentStep} = 'awaiting_decisions' and ${table.currentTurnUserId} is null)
        or (${table.status} = 'active' and ${table.currentStep} in (
          'first_perspective', 'first_restatement', 'first_review',
          'first_restatement_correction', 'second_perspective',
          'second_restatement', 'second_review', 'second_restatement_correction'
        ) and ${table.currentTurnUserId} is not null)
        or (${table.status} in ('declined', 'left') and ${table.currentStep} is null and ${table.currentTurnUserId} is null)
        or (${table.status} = 'completed' and ${table.currentStep} = 'complete' and ${table.currentTurnUserId} is null)`,
    ),
  ],
);

export const protocolModuleVersions = pgTable(
  "protocol_module_versions",
  {
    moduleId: uuid("module_id")
      .notNull()
      .references(() => protocolModules.id, { onDelete: "restrict" }),
    stateVersion: bigint("state_version", { mode: "number" }).notNull(),
    caseId: uuid("case_id")
      .notNull()
      .references(() => repairCases.id, { onDelete: "restrict" }),
    proposalVersion: bigint("proposal_version", { mode: "number" }).notNull(),
    rulesVersion: bigint("rules_version", { mode: "number" }).notNull(),
    status: protocolModuleStatus("status").notNull(),
    currentStep: protocolModuleStep("current_step"),
    proposerUserId: uuid("proposer_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    firstSpeakerUserId: uuid("first_speaker_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    currentTurnUserId: uuid("current_turn_user_id").references(() => users.id, {
      onDelete: "restrict",
    }),
    resolutionKind: protocolModuleResolutionKind("resolution_kind").notNull(),
    createdByUserId: uuid("created_by_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    operationId: uuid("operation_id")
      .notNull()
      .references(() => operationReceipts.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.moduleId, table.stateVersion] }),
    uniqueIndex("protocol_module_versions_operation_unique").on(
      table.fixtureNamespace,
      table.operationId,
    ),
    index("protocol_module_versions_case_idx").on(
      table.fixtureNamespace,
      table.caseId,
      table.proposalVersion,
      table.stateVersion,
    ),
    check(
      "protocol_module_versions_positive",
      sql`${table.rulesVersion} > 0 and ${table.proposalVersion} > 0 and ${table.stateVersion} > 0`,
    ),
    check(
      "protocol_module_versions_state_shape",
      sql`(${table.status} = 'offered' and ${table.currentStep} = 'awaiting_decisions' and ${table.currentTurnUserId} is null and ${table.resolutionKind} in ('offered', 'reoffered'))
        or (${table.status} = 'active' and ${table.currentStep} in (
          'first_perspective', 'first_restatement', 'first_review',
          'first_restatement_correction', 'second_perspective',
          'second_restatement', 'second_review', 'second_restatement_correction'
        ) and ${table.currentTurnUserId} is not null and ${table.resolutionKind} in (
          'bilateral_activation', 'step_advanced', 'correction_requested'
        ))
        or (${table.status} = 'declined' and ${table.currentStep} is null and ${table.currentTurnUserId} is null and ${table.resolutionKind} = 'declined')
        or (${table.status} = 'left' and ${table.currentStep} is null and ${table.currentTurnUserId} is null and ${table.resolutionKind} = 'left')
        or (${table.status} = 'completed' and ${table.currentStep} = 'complete' and ${table.currentTurnUserId} is null and ${table.resolutionKind} = 'completed')`,
    ),
  ],
);

export const protocolModuleDecisions = pgTable(
  "protocol_module_decisions",
  {
    id: uuid("id").primaryKey(),
    moduleId: uuid("module_id")
      .notNull()
      .references(() => protocolModules.id, { onDelete: "restrict" }),
    proposalVersion: bigint("proposal_version", { mode: "number" }).notNull(),
    participantUserId: uuid("participant_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    decision: protocolModuleDecisionValue("decision").notNull(),
    operationId: uuid("operation_id")
      .notNull()
      .references(() => operationReceipts.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("protocol_module_decisions_participant_unique").on(
      table.fixtureNamespace,
      table.moduleId,
      table.proposalVersion,
      table.participantUserId,
    ),
    uniqueIndex("protocol_module_decisions_operation_unique").on(
      table.fixtureNamespace,
      table.operationId,
    ),
    check(
      "protocol_module_decisions_version_positive",
      sql`${table.proposalVersion} > 0`,
    ),
  ],
);

export const perspectiveExchangeEntries = pgTable(
  "perspective_exchange_entries",
  {
    id: uuid("id").primaryKey(),
    moduleId: uuid("module_id")
      .notNull()
      .references(() => protocolModules.id, { onDelete: "restrict" }),
    proposalVersion: bigint("proposal_version", { mode: "number" }).notNull(),
    stateVersion: bigint("state_version", { mode: "number" }).notNull(),
    authorUserId: uuid("author_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    subjectUserId: uuid("subject_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    phase: perspectiveExchangePhase("phase").notNull(),
    entryType: perspectiveExchangeEntryType("entry_type").notNull(),
    exactText: text("exact_text"),
    reviewOutcome: perspectiveExchangeReviewOutcome("review_outcome"),
    supersedesEntryId: uuid("supersedes_entry_id"),
    operationId: uuid("operation_id")
      .notNull()
      .references(() => operationReceipts.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.moduleId, table.stateVersion],
      foreignColumns: [
        protocolModuleVersions.moduleId,
        protocolModuleVersions.stateVersion,
      ],
      name: "perspective_exchange_entries_module_state_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.supersedesEntryId],
      foreignColumns: [table.id],
      name: "perspective_exchange_entries_supersedes_fk",
    }).onDelete("restrict"),
    uniqueIndex("perspective_exchange_entries_state_unique").on(
      table.fixtureNamespace,
      table.moduleId,
      table.stateVersion,
    ),
    uniqueIndex("perspective_exchange_entries_operation_unique").on(
      table.fixtureNamespace,
      table.operationId,
    ),
    index("perspective_exchange_entries_module_idx").on(
      table.fixtureNamespace,
      table.moduleId,
      table.proposalVersion,
      table.stateVersion,
    ),
    check(
      "perspective_exchange_entries_versions_positive",
      sql`${table.proposalVersion} > 0 and ${table.stateVersion} > 0`,
    ),
    check(
      "perspective_exchange_entries_people_distinct",
      sql`${table.authorUserId} <> ${table.subjectUserId}`,
    ),
    check(
      "perspective_exchange_entries_shape",
      sql`(${table.entryType} in ('perspective', 'restatement')
          and ${table.exactText} is not null
          and char_length(${table.exactText}) between 1 and 2000
          and ${table.reviewOutcome} is null)
        or (${table.entryType} = 'correction_request'
          and ${table.exactText} is not null
          and char_length(${table.exactText}) between 1 and 2000
          and ${table.reviewOutcome} = 'correction_requested')
        or (${table.entryType} = 'review_resolution'
          and ${table.exactText} is null
          and ${table.reviewOutcome} in ('accurate_enough', 'disputed', 'unknown'))`,
    ),
  ],
);

export const perspectiveExchangeDrafts = pgTable(
  "perspective_exchange_drafts",
  {
    id: uuid("id").primaryKey(),
    moduleId: uuid("module_id")
      .notNull()
      .references(() => protocolModules.id, { onDelete: "restrict" }),
    proposalVersion: bigint("proposal_version", { mode: "number" }).notNull(),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    step: protocolModuleStep("step").notNull(),
    exactText: text("exact_text").notNull(),
    version: bigint("version", { mode: "number" }).notNull(),
    submittedEntryId: uuid("submitted_entry_id").references(
      () => perspectiveExchangeEntries.id,
      { onDelete: "restrict" },
    ),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("perspective_exchange_drafts_owner_step_unique").on(
      table.fixtureNamespace,
      table.moduleId,
      table.proposalVersion,
      table.ownerUserId,
      table.step,
    ),
    index("perspective_exchange_drafts_owner_idx").on(
      table.fixtureNamespace,
      table.ownerUserId,
      table.moduleId,
      table.proposalVersion,
    ),
    check(
      "perspective_exchange_drafts_shape",
      sql`${table.proposalVersion} > 0
        and ${table.version} > 0
        and ${table.step} not in ('awaiting_decisions', 'complete')
        and char_length(${table.exactText}) between 1 and 2000`,
    ),
  ],
);
