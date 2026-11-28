import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

import { repairCases } from "./case";
import { livingMemoryItems, livingMemoryItemVersions } from "./living-memory";
import { livingMemoryPublicResponseRuns } from "./living-memory-public-response";
import { relationships } from "./relationship";
import { relationshipRooms } from "./relationship-room";
import { roomMessages } from "./room";
import { users } from "./identity";

export const livingMemoryOwnerPrivateSidecarCandidates = pgTable(
  "living_memory_owner_private_sidecar_candidates",
  {
    id: uuid("id").primaryKey(),
    publicRunId: uuid("public_run_id").notNull(),
    relationshipId: uuid("relationship_id")
      .notNull()
      .references(() => relationships.id, { onDelete: "restrict" }),
    caseId: uuid("case_id")
      .notNull()
      .references(() => repairCases.id, { onDelete: "restrict" }),
    roomId: uuid("room_id").notNull(),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    directMentionMessageId: uuid("direct_mention_message_id").notNull(),
    directMentionMessageVersion: bigint("direct_mention_message_version", {
      mode: "number",
    }).notNull(),
    directMentionContentHash: text("direct_mention_content_hash").notNull(),
    displayMessageId: uuid("display_message_id").notNull(),
    displayMessageVersion: bigint("display_message_version", {
      mode: "number",
    }).notNull(),
    displayContentHash: text("display_content_hash").notNull(),
    sharedAuthorityDigest: text("shared_authority_digest").notNull(),
    contractVersion: text("contract_version").notNull(),
    outputType: text("output_type").notNull(),
    sourceSetDigest: text("source_set_digest").notNull(),
    requestDigest: text("request_digest").notNull(),
    outputHash: text("output_hash").notNull(),
    output: jsonb("output").$type<Record<string, unknown>>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("living_memory_sidecars_run_owner_unique").on(
      table.fixtureNamespace,
      table.publicRunId,
      table.ownerUserId,
    ),
    uniqueIndex("living_memory_sidecars_namespace_id_unique").on(
      table.fixtureNamespace,
      table.id,
    ),
    uniqueIndex("living_memory_sidecars_exact_owner_unique").on(
      table.fixtureNamespace,
      table.id,
      table.ownerUserId,
    ),
    index("living_memory_sidecars_owner_created_idx").on(
      table.fixtureNamespace,
      table.ownerUserId,
      table.createdAt,
    ),
    foreignKey({
      columns: [
        table.fixtureNamespace,
        table.publicRunId,
        table.relationshipId,
        table.caseId,
        table.roomId,
      ],
      foreignColumns: [
        livingMemoryPublicResponseRuns.fixtureNamespace,
        livingMemoryPublicResponseRuns.id,
        livingMemoryPublicResponseRuns.relationshipId,
        livingMemoryPublicResponseRuns.caseId,
        livingMemoryPublicResponseRuns.roomId,
      ],
      name: "living_memory_sidecars_public_run_scope_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [
        table.directMentionMessageId,
        table.directMentionMessageVersion,
      ],
      foreignColumns: [roomMessages.id, roomMessages.version],
      name: "living_memory_sidecars_direct_message_version_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.displayMessageId, table.displayMessageVersion],
      foreignColumns: [roomMessages.id, roomMessages.version],
      name: "living_memory_sidecars_display_message_version_fk",
    }).onDelete("restrict"),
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
      name: "living_memory_sidecars_room_scope_fk",
    }).onDelete("restrict"),
    check(
      "living_memory_sidecars_shape",
      sql`${table.directMentionMessageVersion} > 0
        and ${table.displayMessageVersion} > 0
        and ${table.directMentionContentHash} ~ '^[a-f0-9]{64}$'
        and ${table.displayContentHash} ~ '^[a-f0-9]{64}$'
        and ${table.sharedAuthorityDigest} ~ '^[a-f0-9]{64}$'
        and ${table.contractVersion} = 'living_memory_owner_private_sidecar.v1'
        and ${table.outputType} = 'owner_private_shared_sidecar'
        and ${table.sourceSetDigest} ~ '^[a-f0-9]{64}$'
        and ${table.requestDigest} ~ '^[a-f0-9]{64}$'
        and ${table.outputHash} ~ '^[a-f0-9]{64}$'`,
    ),
  ],
);

export const livingMemoryOwnerPrivateSidecarSources = pgTable(
  "living_memory_owner_private_sidecar_sources",
  {
    candidateId: uuid("candidate_id").notNull(),
    ordinal: integer("ordinal").notNull(),
    itemId: uuid("item_id").notNull(),
    itemVersion: bigint("item_version", { mode: "number" }).notNull(),
    sourceContentHash: text("source_content_hash").notNull(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.candidateId, table.ordinal] }),
    uniqueIndex("living_memory_sidecar_sources_item_unique").on(
      table.candidateId,
      table.itemId,
      table.itemVersion,
    ),
    foreignKey({
      columns: [table.candidateId],
      foreignColumns: [livingMemoryOwnerPrivateSidecarCandidates.id],
      name: "living_memory_sidecar_sources_candidate_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.itemId, table.itemVersion],
      foreignColumns: [
        livingMemoryItemVersions.itemId,
        livingMemoryItemVersions.version,
      ],
      name: "living_memory_sidecar_sources_item_version_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.itemId],
      foreignColumns: [livingMemoryItems.id],
      name: "living_memory_sidecar_sources_item_fk",
    }).onDelete("restrict"),
    check(
      "living_memory_sidecar_sources_shape",
      sql`${table.ordinal} between 0 and 7
        and ${table.itemVersion} > 0
        and ${table.sourceContentHash} ~ '^[a-f0-9]{64}$'`,
    ),
  ],
);
