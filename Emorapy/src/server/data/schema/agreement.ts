import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  foreignKey,
  index,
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
import { users } from "./identity";
import { operationReceipts } from "./relationship";
import { decisionCoreManifests, sharedFrames } from "./shared-ai";

export const agreementVersionStatus = pgEnum("agreement_version_status", [
  "proposed",
  "revision_requested",
  "active",
  "rejected",
  "unresolved",
  "retired",
  "superseded",
  "invalidated",
]);
export const agreementAuthorKind = pgEnum("agreement_author_kind", [
  "participant",
  "ai_draft",
  "participant_from_ai_draft",
]);
export const agreementDecisionKind = pgEnum("agreement_decision_kind", [
  "accept",
  "request_revision",
  "reject",
]);
export const agreementResponsibilityKind = pgEnum(
  "agreement_responsibility_kind",
  ["both", "participant"],
);
export const agreementResolutionKind = pgEnum("agreement_resolution_kind", [
  "skipped",
  "revision_requested",
  "rejected",
]);

export const agreements = pgTable(
  "agreements",
  {
    id: uuid("id").primaryKey(),
    caseId: uuid("case_id")
      .notNull()
      .references(() => repairCases.id, { onDelete: "restrict" }),
    latestVersion: bigint("latest_version", { mode: "number" })
      .notNull()
      .default(0),
    pendingVersion: bigint("pending_version", { mode: "number" }),
    activeVersion: bigint("active_version", { mode: "number" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("agreements_case_unique").on(
      table.fixtureNamespace,
      table.caseId,
    ),
    check(
      "agreements_version_shape",
      sql`${table.latestVersion} >= 0
        and (${table.pendingVersion} is null or ${table.pendingVersion} between 1 and ${table.latestVersion})
        and (${table.activeVersion} is null or ${table.activeVersion} between 1 and ${table.latestVersion})
        and (${table.pendingVersion} is null or ${table.activeVersion} is null or ${table.pendingVersion} <> ${table.activeVersion})`,
    ),
  ],
);

export const agreementDraftRuns = pgTable(
  "agreement_draft_runs",
  {
    id: uuid("id").primaryKey(),
    caseId: uuid("case_id")
      .notNull()
      .references(() => repairCases.id, { onDelete: "restrict" }),
    actorUserId: uuid("actor_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    idempotencyKey: text("idempotency_key").notNull(),
    requestFingerprint: text("request_fingerprint").notNull(),
    manifestId: uuid("manifest_id")
      .notNull()
      .references(() => decisionCoreManifests.id, { onDelete: "restrict" }),
    taskVersion: text("task_version").notNull(),
    promptVersion: text("prompt_version").notNull(),
    schemaVersion: text("schema_version").notNull(),
    status: text("status").notNull(),
    failureKind: text("failure_kind"),
    output: jsonb("output").$type<Record<string, unknown>>(),
    returnedModel: text("returned_model"),
    latencyMs: bigint("latency_ms", { mode: "number" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("agreement_draft_runs_idempotency_unique").on(
      table.fixtureNamespace,
      table.actorUserId,
      table.caseId,
      table.idempotencyKey,
    ),
    index("agreement_draft_runs_case_idx").on(
      table.fixtureNamespace,
      table.caseId,
      table.createdAt,
    ),
    check(
      "agreement_draft_runs_shape",
      sql`char_length(${table.idempotencyKey}) between 8 and 128
        and ${table.requestFingerprint} ~ '^[a-f0-9]{64}$'
        and ${table.status} in ('pending', 'validated', 'withheld')
        and ((${table.status} = 'pending' and ${table.failureKind} is null and ${table.output} is null and ${table.returnedModel} is null and ${table.latencyMs} is null and ${table.completedAt} is null)
          or (${table.status} = 'validated' and ${table.failureKind} is null and ${table.output} is not null and ${table.returnedModel} is not null and ${table.latencyMs} is not null and ${table.completedAt} is not null)
          or (${table.status} = 'withheld' and ${table.failureKind} is not null and ${table.output} is null and ${table.returnedModel} is null and ${table.latencyMs} is null and ${table.completedAt} is not null))`,
    ),
  ],
);

export const agreementVersions = pgTable(
  "agreement_versions",
  {
    agreementId: uuid("agreement_id").notNull(),
    version: bigint("version", { mode: "number" }).notNull(),
    caseId: uuid("case_id")
      .notNull()
      .references(() => repairCases.id, { onDelete: "restrict" }),
    status: agreementVersionStatus("status").notNull(),
    exactText: text("exact_text").notNull(),
    purpose: text("purpose").notNull(),
    responsibilityKind: agreementResponsibilityKind(
      "responsibility_kind",
    ).notNull(),
    responsibleUserId: uuid("responsible_user_id").references(() => users.id, {
      onDelete: "restrict",
    }),
    responsibilities: jsonb("responsibilities")
      .$type<readonly string[]>()
      .notNull(),
    expectedAction: text("expected_action").notNull(),
    trigger: text("trigger").notNull(),
    exceptions: jsonb("exceptions").$type<readonly string[]>().notNull(),
    fallback: text("fallback").notNull(),
    reviewCondition: text("review_condition").notNull(),
    unresolvedItems: jsonb("unresolved_items")
      .$type<readonly string[]>()
      .notNull(),
    sourceFrameId: uuid("source_frame_id")
      .notNull()
      .references(() => sharedFrames.id, { onDelete: "restrict" }),
    sourceFrameVersion: bigint("source_frame_version", {
      mode: "number",
    }).notNull(),
    sourceManifestHash: text("source_manifest_hash").notNull(),
    authorKind: agreementAuthorKind("author_kind").notNull(),
    proposerUserId: uuid("proposer_user_id").references(() => users.id, {
      onDelete: "restrict",
    }),
    aiRunId: uuid("ai_run_id").references(() => agreementDraftRuns.id, {
      onDelete: "restrict",
    }),
    supersedesVersion: bigint("supersedes_version", { mode: "number" }),
    operationId: uuid("operation_id")
      .notNull()
      .references(() => operationReceipts.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    activatedAt: timestamp("activated_at", { withTimezone: true }),
    retiredAt: timestamp("retired_at", { withTimezone: true }),
    supersededAt: timestamp("superseded_at", { withTimezone: true }),
    invalidatedAt: timestamp("invalidated_at", { withTimezone: true }),
    invalidatedByOperationId: uuid("invalidated_by_operation_id").references(
      () => operationReceipts.id,
      { onDelete: "restrict" },
    ),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.agreementId, table.version] }),
    foreignKey({
      columns: [table.agreementId],
      foreignColumns: [agreements.id],
      name: "agreement_versions_agreement_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.agreementId, table.supersedesVersion],
      foreignColumns: [table.agreementId, table.version],
      name: "agreement_versions_supersedes_fk",
    }).onDelete("restrict"),
    index("agreement_versions_case_idx").on(
      table.fixtureNamespace,
      table.caseId,
      table.version,
    ),
    index("agreement_versions_source_frame_idx").on(
      table.fixtureNamespace,
      table.sourceFrameId,
      table.status,
    ),
    check(
      "agreement_versions_shape",
      sql`${table.version} > 0
        and ${table.sourceFrameVersion} > 0
        and (${table.supersedesVersion} is null or ${table.supersedesVersion} < ${table.version})
        and ${table.sourceManifestHash} ~ '^[a-f0-9]{64}$'
        and char_length(${table.exactText}) between 1 and 1500
        and char_length(${table.purpose}) between 1 and 500
        and char_length(${table.expectedAction}) between 1 and 500
        and char_length(${table.trigger}) between 1 and 500
        and char_length(${table.fallback}) between 1 and 500
        and char_length(${table.reviewCondition}) between 1 and 500
        and ((${table.responsibilityKind} = 'both' and ${table.responsibleUserId} is null) or (${table.responsibilityKind} = 'participant' and ${table.responsibleUserId} is not null))
        and ((${table.authorKind} = 'participant' and ${table.proposerUserId} is not null and ${table.aiRunId} is null)
          or (${table.authorKind} = 'ai_draft' and ${table.proposerUserId} is null and ${table.aiRunId} is not null)
          or (${table.authorKind} = 'participant_from_ai_draft' and ${table.proposerUserId} is not null and ${table.aiRunId} is not null))
        and (
          (${table.status} = 'proposed' and ${table.resolvedAt} is null and ${table.activatedAt} is null and ${table.retiredAt} is null and ${table.supersededAt} is null and ${table.invalidatedAt} is null and ${table.invalidatedByOperationId} is null)
          or (${table.status} in ('revision_requested', 'rejected', 'unresolved') and ${table.resolvedAt} is not null and ${table.activatedAt} is null and ${table.retiredAt} is null and ${table.supersededAt} is null and ${table.invalidatedAt} is null and ${table.invalidatedByOperationId} is null)
          or (${table.status} = 'active' and ${table.resolvedAt} is not null and ${table.activatedAt} is not null and ${table.retiredAt} is null and ${table.supersededAt} is null and ${table.invalidatedAt} is null and ${table.invalidatedByOperationId} is null)
          or (${table.status} = 'retired' and ${table.resolvedAt} is not null and ${table.activatedAt} is not null and ${table.retiredAt} is not null and ${table.supersededAt} is null and ${table.invalidatedAt} is null and ${table.invalidatedByOperationId} is null)
          or (${table.status} = 'superseded' and ${table.resolvedAt} is not null and ${table.retiredAt} is null and ${table.supersededAt} is not null and ${table.invalidatedAt} is null and ${table.invalidatedByOperationId} is null)
          or (${table.status} = 'invalidated' and ${table.resolvedAt} is not null and ${table.activatedAt} is null and ${table.retiredAt} is null and ${table.supersededAt} is null and ${table.invalidatedAt} is not null and ${table.invalidatedByOperationId} is not null)
        )`,
    ),
  ],
);

export const agreementDecisions = pgTable(
  "agreement_decisions",
  {
    id: uuid("id").primaryKey(),
    agreementId: uuid("agreement_id").notNull(),
    agreementVersion: bigint("agreement_version", { mode: "number" }).notNull(),
    participantUserId: uuid("participant_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    decision: agreementDecisionKind("decision").notNull(),
    operationId: uuid("operation_id")
      .notNull()
      .references(() => operationReceipts.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    supersededAt: timestamp("superseded_at", { withTimezone: true }),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.agreementId, table.agreementVersion],
      foreignColumns: [
        agreementVersions.agreementId,
        agreementVersions.version,
      ],
      name: "agreement_decisions_version_fk",
    }).onDelete("restrict"),
    uniqueIndex("agreement_decisions_one_current_actor_version_unique")
      .on(
        table.fixtureNamespace,
        table.agreementId,
        table.agreementVersion,
        table.participantUserId,
      )
      .where(sql`${table.supersededAt} is null`),
    check(
      "agreement_decisions_time_shape",
      sql`${table.supersededAt} is null or ${table.supersededAt} >= ${table.createdAt}`,
    ),
  ],
);

export const agreementUnresolvedRecords = pgTable(
  "agreement_unresolved_records",
  {
    id: uuid("id").primaryKey(),
    caseId: uuid("case_id")
      .notNull()
      .references(() => repairCases.id, { onDelete: "restrict" }),
    agreementId: uuid("agreement_id").references(() => agreements.id, {
      onDelete: "restrict",
    }),
    agreementVersion: bigint("agreement_version", { mode: "number" }),
    sourceAgreementLatestVersion: bigint("source_agreement_latest_version", {
      mode: "number",
    }),
    issueText: text("issue_text").notNull(),
    resolutionKind: agreementResolutionKind("resolution_kind").notNull(),
    sourceFrameId: uuid("source_frame_id")
      .notNull()
      .references(() => sharedFrames.id, { onDelete: "restrict" }),
    sourceFrameVersion: bigint("source_frame_version", {
      mode: "number",
    }).notNull(),
    sourceManifestHash: text("source_manifest_hash").notNull(),
    unresolvedItems: jsonb("unresolved_items")
      .$type<readonly string[]>()
      .notNull(),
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
      columns: [table.agreementId, table.agreementVersion],
      foreignColumns: [
        agreementVersions.agreementId,
        agreementVersions.version,
      ],
      name: "agreement_unresolved_version_fk",
    }).onDelete("restrict"),
    index("agreement_unresolved_case_idx").on(
      table.fixtureNamespace,
      table.caseId,
      table.createdAt,
    ),
    check(
      "agreement_unresolved_shape",
      sql`char_length(${table.issueText}) between 1 and 1500
        and ${table.sourceFrameVersion} > 0
        and ${table.sourceManifestHash} ~ '^[a-f0-9]{64}$'
        and ((${table.agreementVersion} is null and ${table.resolutionKind} = 'skipped')
          or (${table.agreementId} is not null and ${table.agreementVersion} is not null and ${table.resolutionKind} in ('revision_requested', 'rejected')))`,
    ),
  ],
);
