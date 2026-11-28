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

import { providerExposureAttempts } from "./provider-operation";

export const runtimeApiTokenBuckets = pgTable(
  "runtime_api_token_buckets",
  {
    profileVersion: text("profile_version").notNull(),
    environmentName: text("environment_name").notNull(),
    boundary: text("boundary").notNull(),
    scopeHash: text("scope_hash").notNull(),
    availableMicrounits: bigint("available_microunits", {
      mode: "number",
    }).notNull(),
    lastRefillAt: timestamp("last_refill_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({
      name: "runtime_api_token_buckets_pk",
      columns: [
        table.profileVersion,
        table.environmentName,
        table.boundary,
        table.scopeHash,
      ],
    }),
    check(
      "runtime_api_token_buckets_boundary_check",
      sql`${table.boundary} in ('actor', 'environment')`,
    ),
    check(
      "runtime_api_token_buckets_available_check",
      sql`${table.availableMicrounits} >= 0`,
    ),
  ],
);

export const runtimeModelBudgetCounters = pgTable(
  "runtime_model_budget_counters",
  {
    profileVersion: text("profile_version").notNull(),
    environmentName: text("environment_name").notNull(),
    boundary: text("boundary").notNull(),
    scopeHash: text("scope_hash").notNull(),
    windowStart: timestamp("window_start", { withTimezone: true }).notNull(),
    usedUnits: bigint("used_units", { mode: "number" }).notNull().default(0),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({
      name: "runtime_model_budget_counters_pk",
      columns: [
        table.profileVersion,
        table.environmentName,
        table.boundary,
        table.scopeHash,
        table.windowStart,
      ],
    }),
    check(
      "runtime_model_budget_counters_boundary_check",
      sql`${table.boundary} in ('scope_hour', 'scope_day', 'environment_hour', 'environment_day', 'environment_spend_day')`,
    ),
    check(
      "runtime_model_budget_counters_used_check",
      sql`${table.usedUnits} >= 0`,
    ),
  ],
);

export const runtimeModelBudgetDecisions = pgTable(
  "runtime_model_budget_decisions",
  {
    decisionId: uuid("decision_id").defaultRandom().primaryKey(),
    profileVersion: text("profile_version").notNull(),
    environmentName: text("environment_name").notNull(),
    operationId: uuid("operation_id").notNull(),
    attemptNumber: integer("attempt_number").notNull(),
    scopeHash: text("scope_hash").notNull(),
    hourWindowStart: timestamp("hour_window_start", {
      withTimezone: true,
    }).notNull(),
    dayWindowStart: timestamp("day_window_start", {
      withTimezone: true,
    }).notNull(),
    state: text("state").notNull(),
    reservedNanoUsd: bigint("reserved_nano_usd", { mode: "number" })
      .notNull()
      .default(0),
    settledNanoUsd: bigint("settled_nano_usd", { mode: "number" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    settledAt: timestamp("settled_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("runtime_model_budget_decisions_operation_attempt_uniq").on(
      table.profileVersion,
      table.environmentName,
      table.operationId,
      table.attemptNumber,
    ),
    index("runtime_model_budget_decisions_created_idx").on(
      table.profileVersion,
      table.environmentName,
      table.createdAt,
    ),
    check(
      "runtime_model_budget_decisions_state_check",
      sql`${table.state} in ('denied', 'reserved', 'settled')`,
    ),
    check(
      "runtime_model_budget_decisions_amount_check",
      sql`${table.reservedNanoUsd} >= 0 and (${table.settledNanoUsd} is null or ${table.settledNanoUsd} >= 0)`,
    ),
    check(
      "runtime_model_budget_decisions_shape_check",
      sql`(
        ${table.state} = 'denied'
        and ${table.reservedNanoUsd} = 0
        and ${table.settledNanoUsd} is null
        and ${table.settledAt} is null
      ) or (
        ${table.state} = 'reserved'
        and ${table.reservedNanoUsd} > 0
        and ${table.settledNanoUsd} is null
        and ${table.settledAt} is null
      ) or (
        ${table.state} = 'settled'
        and ${table.reservedNanoUsd} > 0
        and ${table.settledNanoUsd} is not null
        and ${table.settledAt} is not null
      )`,
    ),
  ],
);

export const runtimeModelBudgetAttemptBindings = pgTable(
  "runtime_model_budget_attempt_bindings",
  {
    attemptId: uuid("attempt_id").primaryKey(),
    decisionId: uuid("decision_id").notNull(),
    spendScopeHash: text("spend_scope_hash").notNull(),
    settlementEvidence: jsonb("settlement_evidence"),
  },
  (table) => [
    foreignKey({
      columns: [table.attemptId],
      foreignColumns: [providerExposureAttempts.attemptId],
      name: "runtime_budget_attempt_binding_attempt_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.decisionId],
      foreignColumns: [runtimeModelBudgetDecisions.decisionId],
      name: "runtime_budget_attempt_binding_decision_fk",
    }).onDelete("restrict"),
    uniqueIndex("runtime_model_budget_attempt_bindings_decision_uniq").on(
      table.decisionId,
    ),
    check(
      "runtime_model_budget_attempt_bindings_spend_scope_hash_check",
      sql`${table.spendScopeHash} ~ '^[a-f0-9]{64}$'`,
    ),
  ],
);

export const runtimeModelBudgetSettlementCheckpoints = pgTable(
  "runtime_model_budget_settlement_checkpoints",
  {
    fixtureNamespace: text("fixture_namespace").notNull(),
    profileVersion: text("profile_version").notNull(),
    environmentName: text("environment_name").notNull(),
    catalogDigest: text("catalog_digest").notNull(),
    afterAttemptId: uuid("after_attempt_id"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({
      name: "runtime_model_budget_settlement_checkpoints_pk",
      columns: [
        table.fixtureNamespace,
        table.profileVersion,
        table.environmentName,
      ],
    }),
    check(
      "runtime_model_budget_settlement_checkpoints_catalog_digest_check",
      sql`${table.catalogDigest} ~ '^[a-f0-9]{64}$'`,
    ),
  ],
);

export const runtimeEventStreamLeases = pgTable(
  "runtime_event_stream_leases",
  {
    leaseId: uuid("lease_id").defaultRandom().primaryKey(),
    profileVersion: text("profile_version").notNull(),
    environmentName: text("environment_name").notNull(),
    actorScopeHash: text("actor_scope_hash").notNull(),
    roomScopeHash: text("room_scope_hash").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("runtime_event_stream_leases_actor_expiry_idx").on(
      table.profileVersion,
      table.environmentName,
      table.actorScopeHash,
      table.expiresAt,
    ),
    index("runtime_event_stream_leases_room_expiry_idx").on(
      table.profileVersion,
      table.environmentName,
      table.roomScopeHash,
      table.expiresAt,
    ),
    index("runtime_event_stream_leases_expiry_idx").on(
      table.profileVersion,
      table.environmentName,
      table.expiresAt,
    ),
    check(
      "runtime_event_stream_leases_actor_hash_check",
      sql`char_length(${table.actorScopeHash}) = 64`,
    ),
    check(
      "runtime_event_stream_leases_room_hash_check",
      sql`char_length(${table.roomScopeHash}) = 64`,
    ),
    check(
      "runtime_event_stream_leases_expiry_check",
      sql`${table.expiresAt} > ${table.createdAt}`,
    ),
  ],
);
