import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  foreignKey,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

import {
  providerOperationGraphs,
  providerOperationNodes,
  providerExposureAttempts,
} from "./provider-operation";

const safeIntegerUpperBound = sql.raw("9007199254740991");

export const providerRuntimeGraphBindings = pgTable(
  "provider_runtime_graph_bindings",
  {
    fixtureNamespace: text("fixture_namespace").notNull(),
    graphId: uuid("graph_id").notNull(),
    registrationDigest: text("registration_digest").notNull(),
    runtimeRevision: text("runtime_revision").notNull(),
    runPolicy: jsonb("run_policy").$type<Record<string, unknown>>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({
      columns: [table.fixtureNamespace, table.graphId],
      name: "provider_runtime_graph_bindings_pk",
    }),
    foreignKey({
      columns: [table.fixtureNamespace, table.graphId],
      foreignColumns: [
        providerOperationGraphs.fixtureNamespace,
        providerOperationGraphs.graphId,
      ],
      name: "provider_runtime_graph_bindings_graph_fk",
    }).onDelete("restrict"),
    check(
      "provider_runtime_graph_bindings_identity_check",
      sql`length(${table.fixtureNamespace}) between 1 and 128
        and length(${table.runtimeRevision}) > 0
        and ${table.registrationDigest} ~ '^[a-f0-9]{64}$'
        and jsonb_typeof(${table.runPolicy}) = 'object'
        and coalesce(${table.runPolicy} ->> 'schemaVersion' = 'ecr_runtime_run_policy/1', false)`,
    ),
  ],
);

export const providerRuntimeNodeBindings = pgTable(
  "provider_runtime_node_bindings",
  {
    fixtureNamespace: text("fixture_namespace").notNull(),
    graphId: uuid("graph_id").notNull(),
    nodeId: uuid("node_id").notNull(),
    ordinal: bigint("ordinal", { mode: "number" }).notNull(),
    snapshotId: text("snapshot_id").notNull(),
    purpose: text("purpose").notNull(),
    profile: jsonb("profile").$type<Record<string, unknown>>().notNull(),
    requestBinding: jsonb("request_binding")
      .$type<Record<string, unknown>>()
      .notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({
      columns: [table.fixtureNamespace, table.graphId, table.nodeId],
      name: "provider_runtime_node_bindings_pk",
    }),
    uniqueIndex("provider_runtime_node_bindings_ordinal_unique").on(
      table.fixtureNamespace,
      table.graphId,
      table.ordinal,
    ),
    foreignKey({
      columns: [table.fixtureNamespace, table.graphId, table.nodeId],
      foreignColumns: [
        providerOperationNodes.fixtureNamespace,
        providerOperationNodes.graphId,
        providerOperationNodes.nodeId,
      ],
      name: "provider_runtime_node_bindings_node_fk",
    }).onDelete("restrict"),
    check(
      "provider_runtime_node_bindings_identity_check",
      sql`length(${table.fixtureNamespace}) between 1 and 128
        and ${table.ordinal} > 0 and ${table.ordinal} <= ${safeIntegerUpperBound}
        and length(${table.snapshotId}) > 0
        and ${table.purpose} in ('reply', 'tool_continuation', 'compaction', 'case_maintenance')
        and jsonb_typeof(${table.profile}) = 'object'
        and jsonb_typeof(${table.profile} -> 'profile') = 'object'
        and coalesce(${table.profile} -> 'profile' ->> 'schemaVersion' = 'ecr_provider_profile/1', false)
        and jsonb_typeof(${table.requestBinding}) = 'object'
        and coalesce(${table.requestBinding} ->> 'schemaVersion' = 'ecr_provider_request_binding/1', false)`,
    ),
  ],
);

export const providerRuntimeAttemptEvents = pgTable(
  "provider_runtime_attempt_events",
  {
    fixtureNamespace: text("fixture_namespace").notNull(),
    attemptId: uuid("attempt_id").notNull(),
    sequence: bigint("sequence", { mode: "number" }).notNull(),
    kind: text("kind").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    eventDigest: text("event_digest").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({
      columns: [table.fixtureNamespace, table.attemptId, table.sequence],
      name: "provider_runtime_attempt_events_pk",
    }),
    foreignKey({
      columns: [table.attemptId],
      foreignColumns: [providerExposureAttempts.attemptId],
      name: "provider_runtime_attempt_events_attempt_fk",
    }).onDelete("restrict"),
    uniqueIndex("provider_runtime_attempt_events_digest_unique").on(
      table.fixtureNamespace,
      table.attemptId,
      table.eventDigest,
    ),
    check(
      "provider_runtime_attempt_events_identity_check",
      sql`length(${table.fixtureNamespace}) between 1 and 128
        and ${table.sequence} >= 0 and ${table.sequence} <= ${safeIntegerUpperBound}
        and ${table.eventDigest} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      "provider_runtime_attempt_events_shape_check",
      sql`jsonb_typeof(${table.payload}) = 'object'
        and ((${table.sequence} = 0 and ${table.kind} = 'admission'
          and coalesce(${table.payload} ->> 'schemaVersion' in ('ecr_runtime_admission/1', 'ecr_runtime_admission/2'), false))
        or (${table.sequence} = 1 and ${table.kind} = 'result'
          and coalesce(${table.payload} ->> 'schemaVersion' = 'ecr_runtime_result/1', false))
        or (${table.sequence} >= 2 and ${table.kind} = 'observation'
          and coalesce(${table.payload} ->> 'schemaVersion' = 'ecr_runtime_result/1', false)))`,
    ),
  ],
);

export const providerRuntimePublicationBindings = pgTable(
  "provider_runtime_publication_bindings",
  {
    fixtureNamespace: text("fixture_namespace").notNull(),
    attemptId: uuid("attempt_id").notNull(),
    publicationKind: text("publication_kind").notNull(),
    publicationReceiptId: uuid("publication_receipt_id").notNull(),
    resultEventDigest: text("result_event_digest").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({
      columns: [table.fixtureNamespace, table.attemptId],
      name: "provider_runtime_publication_bindings_pk",
    }),
    uniqueIndex("provider_runtime_publication_bindings_receipt_unique").on(
      table.fixtureNamespace,
      table.publicationKind,
      table.publicationReceiptId,
    ),
    foreignKey({
      columns: [table.attemptId],
      foreignColumns: [providerExposureAttempts.attemptId],
      name: "provider_runtime_publication_bindings_attempt_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [
        table.fixtureNamespace,
        table.attemptId,
        table.resultEventDigest,
      ],
      foreignColumns: [
        providerRuntimeAttemptEvents.fixtureNamespace,
        providerRuntimeAttemptEvents.attemptId,
        providerRuntimeAttemptEvents.eventDigest,
      ],
      name: "provider_runtime_publication_bindings_result_event_fk",
    }).onDelete("restrict"),
    check(
      "provider_runtime_publication_bindings_identity_check",
      sql`length(${table.fixtureNamespace}) between 1 and 128
        and ${table.publicationKind} in ('personal_reply', 'shared_reply')
        and ${table.resultEventDigest} ~ '^[a-f0-9]{64}$'`,
    ),
  ],
);
