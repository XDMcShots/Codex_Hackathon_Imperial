import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgSchema,
  primaryKey,
  text,
  unique,
} from "drizzle-orm/pg-core";

const safeIntegerUpperBound = sql.raw("9007199254740991");

export const usageLedgerSchema = pgSchema("usage_ledger");

export const usageLedgerStorageAuthority = usageLedgerSchema.table(
  "storage_authority",
  {
    singleton: boolean("singleton").notNull().default(true),
    paused: boolean("paused").notNull().default(true),
    writerGeneration: integer("writer_generation").notNull().default(1),
    minimumReaderGeneration: integer("minimum_reader_generation")
      .notNull()
      .default(1),
  },
  (table) => [
    primaryKey({
      columns: [table.singleton],
      name: "usage_ledger_storage_authority_pk",
    }),
    check(
      "usage_ledger_storage_authority_singleton_true",
      sql`${table.singleton} = true`,
    ),
    check(
      "usage_ledger_storage_authority_writer_generation_positive",
      sql`${table.writerGeneration} > 0`,
    ),
    check(
      "usage_ledger_storage_authority_reader_generation_positive",
      sql`${table.minimumReaderGeneration} > 0`,
    ),
    check(
      "usage_ledger_storage_authority_active_reader_floor",
      sql`${table.paused} = true or ${table.minimumReaderGeneration} >= 2`,
    ),
  ],
);

export const usageLedgerScopes = usageLedgerSchema.table(
  "scopes",
  {
    ledgerId: text("ledger_id").notNull(),
    revision: bigint("revision", { mode: "number" }).notNull().default(0),
  },
  (table) => [
    primaryKey({
      columns: [table.ledgerId],
      name: "usage_ledger_scopes_pk",
    }),
    check(
      "usage_ledger_scopes_identity_nonempty",
      sql`length(${table.ledgerId}) > 0`,
    ),
    check(
      "usage_ledger_scopes_revision_range",
      sql`${table.revision} >= 0 and ${table.revision} <= ${safeIntegerUpperBound}`,
    ),
  ],
);

export const usageLedgerProjectionHeads = usageLedgerSchema.table(
  "projection_heads",
  {
    ledgerId: text("ledger_id").notNull(),
    revision: bigint("revision", { mode: "number" }).notNull(),
    valuationCount: bigint("valuation_count", { mode: "number" })
      .notNull()
      .default(0),
    grantIndexReady: boolean("grant_index_ready").notNull().default(false),
  },
  (table) => [
    primaryKey({
      columns: [table.ledgerId],
      name: "usage_ledger_projection_heads_pk",
    }),
    foreignKey({
      columns: [table.ledgerId],
      foreignColumns: [usageLedgerScopes.ledgerId],
      name: "usage_ledger_projection_heads_scope_fk",
    }).onDelete("restrict"),
    check(
      "usage_ledger_projection_heads_revision_range",
      sql`${table.revision} >= 0 and ${table.revision} <= ${safeIntegerUpperBound}`,
    ),
    check(
      "usage_ledger_projection_heads_valuation_range",
      sql`${table.valuationCount} >= 0 and ${table.valuationCount} <= ${safeIntegerUpperBound}`,
    ),
  ],
);

export const usageLedgerReceipts = usageLedgerSchema.table(
  "receipts",
  {
    ledgerId: text("ledger_id").notNull(),
    ordinal: bigint("ordinal", { mode: "number" }).notNull(),
    eventId: text("event_id").notNull(),
    entry: jsonb("entry").notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.ledgerId, table.ordinal],
      name: "usage_ledger_receipts_pk",
    }),
    unique("usage_ledger_receipts_event_unique").on(
      table.ledgerId,
      table.eventId,
    ),
    foreignKey({
      columns: [table.ledgerId],
      foreignColumns: [usageLedgerScopes.ledgerId],
      name: "usage_ledger_receipts_scope_fk",
    }).onDelete("restrict"),
    check(
      "usage_ledger_receipts_ordinal_range",
      sql`${table.ordinal} > 0 and ${table.ordinal} <= ${safeIntegerUpperBound}`,
    ),
    check(
      "usage_ledger_receipts_event_nonempty",
      sql`length(${table.eventId}) > 0`,
    ),
    check(
      "usage_ledger_receipts_entry_object",
      sql`jsonb_typeof(${table.entry}) = 'object'`,
    ),
  ],
);

export const usageLedgerFacts = usageLedgerSchema.table(
  "facts",
  {
    ledgerId: text("ledger_id").notNull(),
    kind: text("kind").notNull(),
    factId: text("fact_id").notNull(),
    association: text("association").notNull().default(""),
    ordinal: bigint("ordinal", { mode: "number" }).notNull(),
    expiresAtMs: bigint("expires_at_ms", { mode: "number" }),
    grantPoolId: text("grant_pool_id"),
    grantAccountId: text("grant_account_id"),
    grantCycleId: text("grant_cycle_id"),
    payload: jsonb("payload").notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.ledgerId, table.kind, table.factId],
      name: "usage_ledger_facts_pk",
    }),
    foreignKey({
      columns: [table.ledgerId],
      foreignColumns: [usageLedgerProjectionHeads.ledgerId],
      name: "usage_ledger_facts_head_fk",
    }).onDelete("restrict"),
    check(
      "usage_ledger_facts_kind_check",
      sql`${table.kind} in ('rate', 'policy', 'grant', 'operation', 'observation_sequence', 'attempt', 'valuation', 'entry')`,
    ),
    check(
      "usage_ledger_facts_identity_nonempty",
      sql`length(${table.factId}) > 0`,
    ),
    check(
      "usage_ledger_facts_ordinal_range",
      sql`${table.ordinal} > 0 and ${table.ordinal} <= ${safeIntegerUpperBound}`,
    ),
    check(
      "usage_ledger_facts_expiry_shape",
      sql`(${table.kind} = 'operation' and ${table.expiresAtMs} is not null and ${table.expiresAtMs} between -${safeIntegerUpperBound} and ${safeIntegerUpperBound})
        or (${table.kind} <> 'operation' and ${table.expiresAtMs} is null)`,
    ),
    check(
      "usage_ledger_facts_grant_index_shape",
      sql`(${table.kind} = 'grant'
          and ((${table.grantPoolId} is null and ${table.grantAccountId} is null and ${table.grantCycleId} is null)
            or (${table.grantPoolId} is not null and ${table.grantAccountId} is not null and ${table.grantCycleId} is not null)))
        or (${table.kind} <> 'grant'
          and ${table.grantPoolId} is null and ${table.grantAccountId} is null and ${table.grantCycleId} is null)`,
    ),
    check(
      "usage_ledger_facts_payload_object",
      sql`jsonb_typeof(${table.payload}) = 'object'`,
    ),
    check(
      "usage_ledger_facts_operation_held_marker",
      sql`${table.kind} <> 'operation' or jsonb_typeof(${table.payload}->'record'->'held') is not distinct from 'boolean'`,
    ),
    index("usage_ledger_facts_scope_ordinal_idx").on(
      table.ledgerId,
      table.kind,
      table.ordinal,
    ),
    index("usage_ledger_facts_association_ordinal_idx").on(
      table.ledgerId,
      table.kind,
      table.association,
      table.ordinal,
    ),
    index("usage_ledger_facts_held_due_idx")
      .on(table.ledgerId, table.expiresAtMs, table.ordinal)
      .where(
        sql`${table.kind} = 'operation'
          and ${table.payload}->'record'->>'held' = 'true'
          and ${table.expiresAtMs} is not null`,
      ),
    index("usage_ledger_facts_grant_pool_idx")
      .on(table.ledgerId, table.grantPoolId, table.ordinal)
      .where(sql`${table.kind} = 'grant'`),
    index("usage_ledger_facts_grant_account_cycle_idx")
      .on(
        table.ledgerId,
        table.grantAccountId,
        table.grantCycleId,
        table.ordinal,
      )
      .where(sql`${table.kind} = 'grant'`),
  ],
);
