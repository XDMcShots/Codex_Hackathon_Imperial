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

import { users } from "./identity";
import {
  memoryProcessingAuthorities,
  memoryProcessingAuthorityVersions,
} from "./living-memory";
import {
  operationReceipts,
  relationshipParticipants,
  relationships,
} from "./relationship";

export const sharedPersonalizationAuthorityState = pgEnum(
  "shared_personalization_authority_state",
  ["granted", "withdrawn"],
);
export const sharedPersonalizationAuthorityDecision = pgEnum(
  "shared_personalization_authority_decision",
  ["grant", "withdraw", "regrant"],
);

export const sharedPersonalizationAuthorities = pgTable(
  "shared_personalization_authorities",
  {
    id: uuid("id").primaryKey(),
    relationshipId: uuid("relationship_id")
      .notNull()
      .references(() => relationships.id, { onDelete: "restrict" }),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    currentVersion: bigint("current_version", { mode: "number" })
      .notNull()
      .default(1),
    currentState: sharedPersonalizationAuthorityState("current_state")
      .notNull()
      .default("granted"),
    contractVersion: text("contract_version").notNull(),
    purpose: text("purpose").notNull(),
    dataClassPolicyVersion: text("data_class_policy_version").notNull(),
    providerPolicyVersion: text("provider_policy_version").notNull(),
    relationshipVersion: bigint("relationship_version", {
      mode: "number",
    }).notNull(),
    participantVersion: bigint("participant_version", {
      mode: "number",
    }).notNull(),
    memoryAuthorityId: uuid("memory_authority_id").notNull(),
    memoryAuthorityVersion: bigint("memory_authority_version", {
      mode: "number",
    }).notNull(),
    grantedAt: timestamp("granted_at", { withTimezone: true }).notNull(),
    withdrawnAt: timestamp("withdrawn_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("shared_personalization_authorities_owner_unique").on(
      table.fixtureNamespace,
      table.relationshipId,
      table.ownerUserId,
    ),
    uniqueIndex("shared_personalization_authorities_exact_owner_unique").on(
      table.fixtureNamespace,
      table.id,
      table.ownerUserId,
    ),
    foreignKey({
      columns: [table.relationshipId, table.ownerUserId],
      foreignColumns: [
        relationshipParticipants.relationshipId,
        relationshipParticipants.userId,
      ],
      name: "shared_personalization_authorities_participant_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [
        table.fixtureNamespace,
        table.memoryAuthorityId,
        table.ownerUserId,
      ],
      foreignColumns: [
        memoryProcessingAuthorities.fixtureNamespace,
        memoryProcessingAuthorities.id,
        memoryProcessingAuthorities.ownerUserId,
      ],
      name: "shared_personalization_authorities_memory_owner_fk",
    }).onDelete("restrict"),
    check(
      "shared_personalization_authorities_shape",
      sql`${table.currentVersion} > 0
        and ${table.relationshipVersion} > 0
        and ${table.participantVersion} > 0
        and ${table.memoryAuthorityVersion} > 0
        and ${table.contractVersion} = 'shared_personalization.v1'
        and ${table.purpose} = 'shared_support_adaptation'
        and ${table.dataClassPolicyVersion} = 'shared_personalization_data_classes.v1'
        and ${table.providerPolicyVersion} = 'shared_personalization_provider_policy.v1'
        and (
          (${table.currentState} = 'granted' and ${table.withdrawnAt} is null)
          or (${table.currentState} = 'withdrawn' and ${table.withdrawnAt} is not null)
        )`,
    ),
  ],
);

export const sharedPersonalizationAuthorityVersions = pgTable(
  "shared_personalization_authority_versions",
  {
    authorityId: uuid("authority_id").notNull(),
    version: bigint("version", { mode: "number" }).notNull(),
    relationshipId: uuid("relationship_id").notNull(),
    ownerUserId: uuid("owner_user_id").notNull(),
    decision: sharedPersonalizationAuthorityDecision("decision").notNull(),
    contractVersion: text("contract_version").notNull(),
    purpose: text("purpose").notNull(),
    dataClassPolicyVersion: text("data_class_policy_version").notNull(),
    providerPolicyVersion: text("provider_policy_version").notNull(),
    relationshipVersion: bigint("relationship_version", {
      mode: "number",
    }).notNull(),
    participantVersion: bigint("participant_version", {
      mode: "number",
    }).notNull(),
    memoryAuthorityId: uuid("memory_authority_id").notNull(),
    memoryAuthorityVersion: bigint("memory_authority_version", {
      mode: "number",
    }).notNull(),
    operationId: uuid("operation_id")
      .notNull()
      .references(() => operationReceipts.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.authorityId, table.version] }),
    uniqueIndex(
      "shared_personalization_authority_versions_operation_unique",
    ).on(table.operationId),
    index("shared_personalization_authority_versions_relationship_idx").on(
      table.fixtureNamespace,
      table.relationshipId,
      table.ownerUserId,
      table.version,
    ),
    foreignKey({
      columns: [table.fixtureNamespace, table.authorityId, table.ownerUserId],
      foreignColumns: [
        sharedPersonalizationAuthorities.fixtureNamespace,
        sharedPersonalizationAuthorities.id,
        sharedPersonalizationAuthorities.ownerUserId,
      ],
      name: "shared_personalization_authority_versions_owner_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.relationshipId, table.ownerUserId],
      foreignColumns: [
        relationshipParticipants.relationshipId,
        relationshipParticipants.userId,
      ],
      name: "shared_personalization_authority_versions_participant_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.memoryAuthorityId, table.memoryAuthorityVersion],
      foreignColumns: [
        memoryProcessingAuthorityVersions.authorityId,
        memoryProcessingAuthorityVersions.version,
      ],
      name: "shared_personalization_authority_versions_memory_version_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [
        table.fixtureNamespace,
        table.memoryAuthorityId,
        table.ownerUserId,
      ],
      foreignColumns: [
        memoryProcessingAuthorities.fixtureNamespace,
        memoryProcessingAuthorities.id,
        memoryProcessingAuthorities.ownerUserId,
      ],
      name: "shared_personalization_authority_versions_memory_owner_fk",
    }).onDelete("restrict"),
    check(
      "shared_personalization_authority_versions_shape",
      sql`${table.version} > 0
        and ${table.relationshipVersion} > 0
        and ${table.participantVersion} > 0
        and ${table.memoryAuthorityVersion} > 0
        and ${table.contractVersion} = 'shared_personalization.v1'
        and ${table.purpose} = 'shared_support_adaptation'
        and ${table.dataClassPolicyVersion} = 'shared_personalization_data_classes.v1'
        and ${table.providerPolicyVersion} = 'shared_personalization_provider_policy.v1'
        and (
          (${table.version} = 1 and ${table.decision} = 'grant')
          or (${table.version} > 1 and ${table.decision} in ('withdraw', 'regrant'))
        )`,
    ),
  ],
);
