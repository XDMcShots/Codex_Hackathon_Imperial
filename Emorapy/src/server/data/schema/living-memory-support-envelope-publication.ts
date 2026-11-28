import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  foreignKey,
  index,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

import { relationships } from "./relationship";
import { livingMemoryEnvelopeGenerationSets } from "./living-memory-support-envelope-generation";

export const livingMemoryEnvelopePublicationVersionKind = pgEnum(
  "living_memory_envelope_publication_version_kind",
  ["published", "invalidated"],
);

export const livingMemoryEnvelopePublicationInvalidationReason = pgEnum(
  "living_memory_envelope_publication_invalidation_reason",
  [
    "projection_replaced",
    "authority_stale",
    "relationship_unavailable",
    "validity_expired",
    "current_drift",
  ],
);

export const livingMemoryEnvelopePublicationPointerState = pgEnum(
  "living_memory_envelope_publication_pointer_state",
  ["current", "invalidated"],
);

export const livingMemoryEnvelopePublicationVersions = pgTable(
  "living_memory_envelope_publication_versions",
  {
    id: uuid("id").primaryKey(),
    relationshipId: uuid("relationship_id")
      .notNull()
      .references(() => relationships.id, { onDelete: "restrict" }),
    version: bigint("version", { mode: "number" }).notNull(),
    previousVersionId: uuid("previous_version_id"),
    generationSetId: uuid("generation_set_id").notNull(),
    kind: livingMemoryEnvelopePublicationVersionKind("kind").notNull(),
    invalidationReason: livingMemoryEnvelopePublicationInvalidationReason(
      "invalidation_reason",
    ),
    idempotencyKey: text("idempotency_key"),
    requestFingerprint: text("request_fingerprint"),
    policyVersion: text("policy_version"),
    role: text("role"),
    pacing: text("pacing"),
    acknowledgementOrder: text("acknowledgement_order"),
    questionLoad: text("question_load"),
    resolutionPressure: text("resolution_pressure"),
    wordingDirectness: text("wording_directness"),
    policyHash: text("policy_hash"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("living_memory_envelope_publication_version_unique").on(
      table.fixtureNamespace,
      table.relationshipId,
      table.version,
    ),
    uniqueIndex("living_memory_envelope_publication_namespace_id_unique").on(
      table.fixtureNamespace,
      table.id,
      table.relationshipId,
    ),
    uniqueIndex("living_memory_envelope_publication_set_unique")
      .on(table.fixtureNamespace, table.generationSetId)
      .where(sql`${table.kind} = 'published'`),
    uniqueIndex("living_memory_envelope_publication_idempotency_unique")
      .on(table.fixtureNamespace, table.relationshipId, table.idempotencyKey)
      .where(sql`${table.kind} = 'published'`),
    index("living_memory_envelope_publication_generation_idx").on(
      table.fixtureNamespace,
      table.generationSetId,
      table.kind,
    ),
    foreignKey({
      columns: [
        table.fixtureNamespace,
        table.generationSetId,
        table.relationshipId,
      ],
      foreignColumns: [
        livingMemoryEnvelopeGenerationSets.fixtureNamespace,
        livingMemoryEnvelopeGenerationSets.id,
        livingMemoryEnvelopeGenerationSets.relationshipId,
      ],
      name: "living_memory_envelope_publication_generation_fk",
    }).onDelete("restrict"),
    check(
      "living_memory_envelope_publication_version_shape",
      sql`${table.version} > 0
        and (${table.previousVersionId} is null or ${table.previousVersionId} <> ${table.id})
        and (
          (${table.version} = 1 and ${table.previousVersionId} is null)
          or (${table.version} > 1 and ${table.previousVersionId} is not null)
        )
        and (
          (${table.kind} = 'published'
            and ${table.invalidationReason} is null
            and ${table.idempotencyKey} ~ '^[A-Za-z0-9_-]{8,128}$'
            and ${table.requestFingerprint} ~ '^[a-f0-9]{64}$'
            and ${table.policyVersion} = 'living_memory_room_support_policy.v1'
            and ${table.role} = 'actor_free_non_evidence_room_policy'
            and ${table.pacing} in ('standard', 'one_step')
            and ${table.acknowledgementOrder} in ('standard', 'impact_before_explanation')
            and ${table.questionLoad} in ('standard', 'at_most_one')
            and ${table.resolutionPressure} in ('standard', 'no_immediate_resolution')
            and ${table.wordingDirectness} in ('balanced', 'gentle')
            and ${table.policyHash} ~ '^[a-f0-9]{64}$')
          or (${table.kind} = 'invalidated'
            and ${table.invalidationReason} is not null
            and ${table.idempotencyKey} is null
            and ${table.requestFingerprint} is null
            and ${table.policyVersion} is null
            and ${table.role} is null
            and ${table.pacing} is null
            and ${table.acknowledgementOrder} is null
            and ${table.questionLoad} is null
            and ${table.resolutionPressure} is null
            and ${table.wordingDirectness} is null
            and ${table.policyHash} is null)
        )`,
    ),
  ],
);

export const livingMemoryEnvelopePublicationPointers = pgTable(
  "living_memory_envelope_publication_pointers",
  {
    relationshipId: uuid("relationship_id")
      .primaryKey()
      .references(() => relationships.id, { onDelete: "restrict" }),
    publicationVersionId: uuid("publication_version_id").notNull(),
    publicationVersion: bigint("publication_version", {
      mode: "number",
    }).notNull(),
    generationSetId: uuid("generation_set_id").notNull(),
    state: livingMemoryEnvelopePublicationPointerState("state").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex(
      "living_memory_envelope_pointer_namespace_relationship_unique",
    ).on(table.fixtureNamespace, table.relationshipId),
    foreignKey({
      columns: [
        table.fixtureNamespace,
        table.publicationVersionId,
        table.relationshipId,
      ],
      foreignColumns: [
        livingMemoryEnvelopePublicationVersions.fixtureNamespace,
        livingMemoryEnvelopePublicationVersions.id,
        livingMemoryEnvelopePublicationVersions.relationshipId,
      ],
      name: "living_memory_envelope_pointer_publication_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [
        table.fixtureNamespace,
        table.generationSetId,
        table.relationshipId,
      ],
      foreignColumns: [
        livingMemoryEnvelopeGenerationSets.fixtureNamespace,
        livingMemoryEnvelopeGenerationSets.id,
        livingMemoryEnvelopeGenerationSets.relationshipId,
      ],
      name: "living_memory_envelope_pointer_generation_fk",
    }).onDelete("restrict"),
    check(
      "living_memory_envelope_pointer_shape",
      sql`${table.publicationVersion} > 0`,
    ),
  ],
);
