import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

import { livingMemoryItems } from "./living-memory";
import { sharedLivingMemoryRuns } from "./living-memory-shared-run";
import { relationships } from "./relationship";

export const sharedLivingMemoryCandidateDecision = pgEnum(
  "shared_living_memory_candidate_decision",
  ["materialized", "rejected"],
);

export const sharedLivingMemoryCandidates = pgTable(
  "shared_living_memory_candidates",
  {
    runId: uuid("run_id").notNull(),
    ordinal: integer("ordinal").notNull(),
    relationshipId: uuid("relationship_id")
      .notNull()
      .references(() => relationships.id, { onDelete: "restrict" }),
    statement: text("statement").notNull(),
    supportImplication: text("support_implication").notNull(),
    sourceIds: jsonb("source_ids").$type<readonly string[]>().notNull(),
    subjectKind: text("subject_kind").notNull(),
    sensitivity: text("sensitivity").notNull(),
    stability: text("stability").notNull(),
    conflictStatus: text("conflict_status").notNull(),
    confidenceBand: text("confidence_band").notNull(),
    decision: sharedLivingMemoryCandidateDecision("decision").notNull(),
    decisionReason: text("decision_reason").notNull(),
    resultingItemId: uuid("resulting_item_id").references(
      () => livingMemoryItems.id,
      { onDelete: "restrict" },
    ),
    contentHash: text("content_hash").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.runId, table.ordinal] }),
    foreignKey({
      columns: [table.runId],
      foreignColumns: [sharedLivingMemoryRuns.id],
      name: "shared_living_memory_candidates_run_fk",
    }).onDelete("restrict"),
    check(
      "shared_living_memory_candidates_shape",
      sql`${table.ordinal} = 0
        and char_length(${table.statement}) between 1 and 1500
        and char_length(${table.supportImplication}) between 1 and 600
        and jsonb_array_length(${table.sourceIds}) between 2 and 8
        and ${table.subjectKind} in ('relationship_process', 'participant_trait')
        and ${table.sensitivity} in ('low', 'moderate', 'high', 'restricted')
        and ${table.stability} in ('stable', 'temporary', 'uncertain')
        and ${table.conflictStatus} in ('none', 'possible', 'known')
        and ${table.confidenceBand} in ('low', 'medium', 'high')
        and ${table.decisionReason} in ('materialized', 'unsupported_sources', 'participant_attributed', 'unstable', 'conflicting', 'sensitive', 'low_confidence', 'duplicate_identity')
        and ${table.contentHash} ~ '^[a-f0-9]{64}$'
        and (
          (${table.decision} = 'materialized'
            and ${table.decisionReason} = 'materialized'
            and ${table.resultingItemId} is not null)
          or (${table.decision} = 'rejected'
            and ${table.decisionReason} <> 'materialized'
            and ${table.resultingItemId} is null)
        )`,
    ),
  ],
);
