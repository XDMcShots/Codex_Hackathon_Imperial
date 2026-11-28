import { sql } from "drizzle-orm";
import {
  bigint,
  check,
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

import { repairCases, repairCaseStatus } from "./case";
import { operationReceipts, relationships } from "./relationship";

export const caseClosureReason = pgEnum("case_closure_reason", [
  "administrative_close",
  "paused_then_closed",
  "closed_for_safety",
  "declined",
  "invitation_expired",
  "withdrawn",
  "relationship_unlinked",
]);

export const caseClosureActorCategory = pgEnum("case_closure_actor_category", [
  "participant",
]);

export type ClosureReference = Readonly<{
  id: string;
  version: number;
  status: string;
}>;

export type ClosureStageManifest = Readonly<{
  room: "present" | "absent";
  sharedFrame: "present" | "absent";
  agreement: "active" | "unresolved" | "absent";
  repairPlan: "active" | "cancelled" | "absent";
  sharedMemory: "present" | "absent";
}>;

export const caseClosures = pgTable(
  "case_closures",
  {
    id: uuid("id").primaryKey(),
    caseId: uuid("case_id")
      .notNull()
      .references(() => repairCases.id, { onDelete: "restrict" }),
    relationshipId: uuid("relationship_id")
      .notNull()
      .references(() => relationships.id, { onDelete: "restrict" }),
    currentVersion: bigint("current_version", { mode: "number" })
      .notNull()
      .default(1),
    reason: caseClosureReason("reason").notNull(),
    publicCaseStatus: repairCaseStatus("public_case_status").notNull(),
    closedCaseVersion: bigint("closed_case_version", {
      mode: "number",
    }).notNull(),
    relationshipVersion: bigint("relationship_version", {
      mode: "number",
    }).notNull(),
    actorCategory: caseClosureActorCategory("actor_category").notNull(),
    viewBasisVersion: bigint("view_basis_version", { mode: "number" })
      .notNull()
      .default(1),
    operationId: uuid("operation_id")
      .notNull()
      .references(() => operationReceipts.id, { onDelete: "restrict" }),
    closedAt: timestamp("closed_at", { withTimezone: true }).notNull(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("case_closures_case_unique").on(
      table.fixtureNamespace,
      table.caseId,
    ),
    uniqueIndex("case_closures_operation_unique").on(table.operationId),
    index("case_closures_relationship_closed_idx").on(
      table.fixtureNamespace,
      table.relationshipId,
      table.closedAt,
    ),
    check(
      "case_closures_versions_positive",
      sql`${table.currentVersion} > 0
        and ${table.closedCaseVersion} > 0
        and ${table.relationshipVersion} > 0
        and ${table.viewBasisVersion} > 0`,
    ),
  ],
);

export const caseClosureVersions = pgTable(
  "case_closure_versions",
  {
    closureId: uuid("closure_id")
      .notNull()
      .references(() => caseClosures.id, { onDelete: "restrict" }),
    version: bigint("version", { mode: "number" }).notNull(),
    caseVersion: bigint("case_version", { mode: "number" }).notNull(),
    relationshipVersion: bigint("relationship_version", {
      mode: "number",
    }).notNull(),
    reason: caseClosureReason("reason").notNull(),
    publicCaseStatus: repairCaseStatus("public_case_status").notNull(),
    stageManifest: jsonb("stage_manifest")
      .$type<ClosureStageManifest>()
      .notNull(),
    sharedFrameReferences: jsonb("shared_frame_references")
      .$type<readonly ClosureReference[]>()
      .notNull(),
    agreementReferences: jsonb("agreement_references")
      .$type<readonly ClosureReference[]>()
      .notNull(),
    repairPlanReference: jsonb(
      "repair_plan_reference",
    ).$type<ClosureReference>(),
    sharedMemoryReferences: jsonb("shared_memory_references")
      .$type<readonly ClosureReference[]>()
      .notNull(),
    consentReferences: jsonb("consent_references")
      .$type<readonly ClosureReference[]>()
      .notNull(),
    unresolvedReferences: jsonb("unresolved_references")
      .$type<readonly ClosureReference[]>()
      .notNull(),
    consentManifestHash: text("consent_manifest_hash").notNull(),
    viewBasisVersion: bigint("view_basis_version", { mode: "number" })
      .notNull()
      .default(1),
    actorCategory: caseClosureActorCategory("actor_category").notNull(),
    invalidatedFrameCount: integer("invalidated_frame_count")
      .notNull()
      .default(0),
    invalidatedInterventionCount: integer("invalidated_intervention_count")
      .notNull()
      .default(0),
    suppressedNotificationCount: integer("suppressed_notification_count")
      .notNull()
      .default(0),
    operationId: uuid("operation_id")
      .notNull()
      .references(() => operationReceipts.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.closureId, table.version] }),
    uniqueIndex("case_closure_versions_operation_unique").on(table.operationId),
    check(
      "case_closure_versions_shape",
      sql`${table.version} > 0
        and ${table.caseVersion} > 0
        and ${table.relationshipVersion} > 0
        and ${table.viewBasisVersion} > 0
        and ${table.consentManifestHash} ~ '^[a-f0-9]{64}$'
        and ${table.invalidatedFrameCount} >= 0
        and ${table.invalidatedInterventionCount} >= 0
        and ${table.suppressedNotificationCount} >= 0`,
    ),
  ],
);
