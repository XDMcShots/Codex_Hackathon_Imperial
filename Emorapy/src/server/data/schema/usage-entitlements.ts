import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  pgSchema,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

import { relationships } from "./relationship";
import { users } from "./identity";

export const usageEntitlementsSchema = pgSchema("usage_entitlements");

export const approvedUsagePeriods = usageEntitlementsSchema.table(
  "approved_periods",
  {
    fixtureNamespace: text("fixture_namespace").notNull(),
    id: text("id").notNull(),
    actorUserId: uuid("actor_user_id").notNull(),
    payerUserId: uuid("payer_user_id").notNull(),
    relationshipId: uuid("relationship_id"),
    poolKind: text("pool_kind").notNull(),
    effectiveFrom: timestamp("effective_from", {
      withTimezone: true,
    }).notNull(),
    effectiveUntil: timestamp("effective_until", {
      withTimezone: true,
    }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    accountId: text("account_id").notNull(),
    cycleId: text("cycle_id").notNull(),
    ledgerId: text("ledger_id").notNull(),
    grantId: text("grant_id").notNull(),
    poolId: text("pool_id").notNull(),
    policyVersion: text("policy_version").notNull(),
    approvalRef: text("approval_ref").notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.fixtureNamespace, table.id],
      name: "usage_entitlements_approved_periods_pk",
    }),
    foreignKey({
      columns: [table.fixtureNamespace, table.actorUserId],
      foreignColumns: [users.fixtureNamespace, users.id],
      name: "usage_entitlements_approved_periods_actor_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.fixtureNamespace, table.payerUserId],
      foreignColumns: [users.fixtureNamespace, users.id],
      name: "usage_entitlements_approved_periods_payer_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.relationshipId],
      foreignColumns: [relationships.id],
      name: "usage_entitlements_approved_periods_relationship_fk",
    }).onDelete("restrict"),
    check(
      "usage_entitlements_approved_periods_identity_nonblank",
      sql`char_length(btrim(${table.fixtureNamespace})) between 1 and 128
        and char_length(btrim(${table.id})) between 1 and 128
        and char_length(btrim(${table.accountId})) > 0
        and char_length(btrim(${table.cycleId})) > 0
        and char_length(btrim(${table.ledgerId})) > 0
        and char_length(btrim(${table.grantId})) > 0
        and char_length(btrim(${table.poolId})) > 0
        and char_length(btrim(${table.policyVersion})) > 0
        and char_length(btrim(${table.approvalRef})) > 0`,
    ),
    check(
      "usage_entitlements_approved_periods_pool_kind",
      sql`${table.poolKind} in ('private', 'shared')`,
    ),
    check(
      "usage_entitlements_approved_periods_time_range",
      sql`${table.effectiveUntil} > ${table.effectiveFrom}`,
    ),
    check(
      "usage_entitlements_approved_periods_relationship_required",
      sql`${table.relationshipId} is not null
        or (${table.poolKind} = 'private' and ${table.actorUserId} = ${table.payerUserId})`,
    ),
    index("usage_entitlements_approved_periods_lookup_idx").on(
      table.fixtureNamespace,
      table.actorUserId,
      table.poolKind,
      table.effectiveFrom,
      table.effectiveUntil,
    ),
  ],
);
