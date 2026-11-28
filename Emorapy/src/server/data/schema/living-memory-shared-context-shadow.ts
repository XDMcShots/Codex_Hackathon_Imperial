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

import { livingMemoryProjections } from "./living-memory";
import { relationships } from "./relationship";
import { relationshipRooms } from "./relationship-room";
import { aiInterventions } from "./shared-ai";

export const livingMemorySharedContextShadowReceiptPhase = pgEnum(
  "living_memory_shared_context_shadow_receipt_phase",
  ["selection", "dispatch", "publication"],
);

export const livingMemorySharedContextShadowReceiptOutcome = pgEnum(
  "living_memory_shared_context_shadow_receipt_outcome",
  ["compiled", "matched", "mismatched", "unavailable"],
);

export const livingMemorySharedContextShadowDependencyLane = pgEnum(
  "living_memory_shared_context_shadow_dependency_lane",
  ["shared_evidence", "relationship_support"],
);

export const livingMemorySharedContextShadowReceipts = pgTable(
  "living_memory_shared_context_shadow_receipts",
  {
    id: uuid("id").primaryKey(),
    interventionId: uuid("intervention_id")
      .notNull()
      .references(() => aiInterventions.id, { onDelete: "restrict" }),
    attemptNumber: integer("attempt_number").notNull(),
    phase: livingMemorySharedContextShadowReceiptPhase("phase").notNull(),
    policyVersion: text("policy_version").notNull(),
    relationshipId: uuid("relationship_id")
      .notNull()
      .references(() => relationships.id, { onDelete: "restrict" }),
    caseId: uuid("case_id").notNull(),
    roomId: uuid("room_id").notNull(),
    projectionId: uuid("projection_id").references(
      () => livingMemoryProjections.id,
      { onDelete: "restrict" },
    ),
    projectionVersion: bigint("projection_version", { mode: "number" }),
    projectionContentHash: text("projection_content_hash"),
    selectionDigest: text("selection_digest"),
    requestDigest: text("request_digest").notNull(),
    evidenceIndexedCount: integer("evidence_indexed_count")
      .notNull()
      .default(0),
    evidenceSelectedCount: integer("evidence_selected_count")
      .notNull()
      .default(0),
    evidenceOmittedCount: integer("evidence_omitted_count")
      .notNull()
      .default(0),
    supportEligibleCount: integer("support_eligible_count")
      .notNull()
      .default(0),
    supportSelectedCount: integer("support_selected_count")
      .notNull()
      .default(0),
    supportOmittedCount: integer("support_omitted_count").notNull().default(0),
    supportCharacters: integer("support_characters").notNull().default(0),
    outcome: livingMemorySharedContextShadowReceiptOutcome("outcome").notNull(),
    reasonCode: text("reason_code").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("living_memory_shared_shadow_receipt_attempt_phase_unique").on(
      table.fixtureNamespace,
      table.interventionId,
      table.attemptNumber,
      table.phase,
    ),
    index("living_memory_shared_shadow_receipt_scope_idx").on(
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
      name: "living_memory_shared_shadow_receipt_room_scope_fk",
    }).onDelete("restrict"),
    check(
      "living_memory_shared_shadow_receipt_shape",
      sql`${table.attemptNumber} > 0
        and ${table.policyVersion} = 'shared_relationship_context_shadow.v1'
        and ${table.requestDigest} ~ '^[a-f0-9]{64}$'
        and ${table.evidenceIndexedCount} >= 0
        and ${table.evidenceSelectedCount} >= 0
        and ${table.evidenceOmittedCount} >= 0
        and ${table.supportEligibleCount} >= 0
        and ${table.supportSelectedCount} >= 0
        and ${table.supportOmittedCount} >= 0
        and ${table.supportCharacters} >= 0
        and (
          (${table.outcome} = 'unavailable'
            and ${table.projectionId} is null
            and ${table.projectionVersion} is null
            and ${table.projectionContentHash} is null
            and ${table.selectionDigest} is null
            and ${table.evidenceIndexedCount} = 0
            and ${table.evidenceSelectedCount} = 0
            and ${table.evidenceOmittedCount} = 0
            and ${table.supportEligibleCount} = 0
            and ${table.supportSelectedCount} = 0
            and ${table.supportOmittedCount} = 0
            and ${table.supportCharacters} = 0)
          or (${table.outcome} in ('compiled', 'matched', 'mismatched')
            and ${table.projectionId} is not null
            and ${table.projectionVersion} > 0
            and ${table.projectionContentHash} ~ '^[a-f0-9]{64}$'
            and ${table.selectionDigest} ~ '^[a-f0-9]{64}$')
        )
        and (
          (${table.phase} = 'selection' and ${table.outcome} in ('compiled', 'unavailable'))
          or (${table.phase} in ('dispatch', 'publication') and ${table.outcome} in ('matched', 'mismatched', 'unavailable'))
        )`,
    ),
  ],
);

export const livingMemorySharedContextShadowDependencies = pgTable(
  "living_memory_shared_context_shadow_dependencies",
  {
    receiptId: uuid("receipt_id")
      .notNull()
      .references(() => livingMemorySharedContextShadowReceipts.id, {
        onDelete: "restrict",
      }),
    ordinal: integer("ordinal").notNull(),
    lane: livingMemorySharedContextShadowDependencyLane("lane").notNull(),
    sourceAuthority: text("source_authority").notNull(),
    sourceId: uuid("source_id").notNull(),
    sourceVersion: bigint("source_version", { mode: "number" }).notNull(),
    sourceContentHash: text("source_content_hash").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.receiptId, table.ordinal] }),
    index("living_memory_shared_shadow_dependency_source_idx").on(
      table.sourceAuthority,
      table.sourceId,
      table.sourceVersion,
    ),
    check(
      "living_memory_shared_shadow_dependency_shape",
      sql`${table.ordinal} >= 0
        and ${table.sourceVersion} > 0
        and ${table.sourceContentHash} ~ '^[a-f0-9]{64}$'
        and (
          (${table.lane} = 'shared_evidence' and ${table.sourceAuthority} = 'legacy_shared_memory')
          or (${table.lane} = 'relationship_support' and ${table.sourceAuthority} = 'living_memory')
        )`,
    ),
  ],
);
