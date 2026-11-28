import type { PoolClient } from "pg";

type SettlementTarget = "development" | "production";
type LedgerGenerations = Readonly<{
  readerGeneration: number;
  writerGeneration: number;
}>;
export type UsageSettlementRolePreflightMode =
  | "single-operation"
  | "reply-worker";
type SettlementStorageState = Readonly<{
  paused: boolean;
  writerGeneration: number;
  minimumReaderGeneration: number;
}>;

type RelationPolicy = Readonly<{
  kind: "r" | "v";
  select: boolean;
  insert?: "table" | readonly string[];
  update?: readonly string[];
  guard?: "before_update";
}>;

const readView = { kind: "v", select: true } as const;
const readLedgerTable = { kind: "r", select: true } as const;
const relationPolicies: Readonly<Record<string, RelationPolicy>> = {
  "usage_product_v1.approved_operations": { kind: "r", select: false },
  "usage_product_v1.settlement_funding": { kind: "r", select: false, guard: "before_update" },
  "usage_product_v1.provider_budget_reservations": readView,
  "usage_product_v1.provider_exposure_attempts": {
    ...readView,
    update: ["attempt_id"],
  },
  "usage_product_v1.provider_operation_authorization_fences": readView,
  "usage_product_v1.provider_operation_graphs": {
    ...readView,
    update: ["graph_id"],
  },
  "usage_product_v1.provider_operation_nodes": readView,
  "usage_product_v1.provider_runtime_attempt_events": readView,
  "usage_product_v1.provider_runtime_graph_bindings": readView,
  "usage_product_v1.provider_runtime_node_bindings": readView,
  "usage_product_v1.provider_runtime_publication_bindings": readView,
  "usage_product_v1.private_runtime_operations": {
    ...readView,
    update: ["operation_id"],
  },
  "usage_product_v1.private_runtime_publications": {
    ...readView,
    update: ["receipt_id"],
  },
  "usage_product_v1.shared_runtime_operations": {
    ...readView,
    update: ["operation_id"],
  },
  "usage_product_v1.shared_runtime_publications": {
    ...readView,
    update: ["receipt_id"],
  },
  "usage_ledger.scopes": { ...readLedgerTable, update: ["revision"] },
  "usage_ledger.projection_heads": {
    ...readLedgerTable,
    update: ["revision", "valuation_count"],
  },
  "usage_ledger.facts": {
    ...readLedgerTable,
    insert: [
      "ledger_id",
      "kind",
      "fact_id",
      "association",
      "ordinal",
      "expires_at_ms",
      "payload",
    ],
    update: ["expires_at_ms", "payload"],
  },
  "usage_ledger.receipts": { ...readLedgerTable, insert: "table" },
  "usage_ledger.storage_authority": readLedgerTable,
};

type RelationPrivileges = Readonly<{
  name: string;
  kind: unknown;
  owner: unknown;
  view_safe: unknown;
  guard_trigger: unknown;
  select_table: unknown;
  select_any: unknown;
  insert_table: unknown;
  insert_columns: unknown;
  update_columns: unknown;
  forbidden: unknown;
}>;

export class UsageSettlementRolePreflightError extends Error {
  constructor() {
    super("Usage settlement role preflight failed");
    this.name = "UsageSettlementRolePreflightError";
  }
}

function matchesColumns(actual: unknown, expected: readonly string[]): boolean {
  return (
    Array.isArray(actual) &&
    actual.length === expected.length &&
    expected.every((column) => actual.includes(column))
  );
}

async function assertRelationPrivileges(
  client: Pick<PoolClient, "query">,
  owner: string,
): Promise<void> {
  const { rows } = await client.query<RelationPrivileges>(`
    SELECT namespace.nspname || '.' || relation.relname AS name,
      relation.relkind AS kind,
      pg_catalog.pg_get_userbyid(relation.relowner) AS owner,
      COALESCE(relation.reloptions @> ARRAY['security_barrier=true'], false)
        AND NOT COALESCE(relation.reloptions @> ARRAY['security_invoker=true'], false)
        AS view_safe,
      (SELECT CASE trigger.tgtype WHEN 19 THEN 'before_update' WHEN 81 THEN 'instead_of_update' END
        FROM pg_catalog.pg_trigger AS trigger
        WHERE trigger.tgrelid = relation.oid AND NOT trigger.tgisinternal
          AND trigger.tgenabled IN ('O', 'A')
          AND ((trigger.tgtype = 81 AND trigger.tgfoid = pg_catalog.to_regprocedure('usage_product_v1.reject_projection_update()'))
            OR (trigger.tgtype = 19 AND trigger.tgfoid = pg_catalog.to_regprocedure('usage_product_v1.reject_settlement_funding_update()')))
        LIMIT 1
      ) AS guard_trigger,
      pg_catalog.has_table_privilege(relation.oid, 'SELECT') AS select_table,
      pg_catalog.has_any_column_privilege(relation.oid, 'SELECT') AS select_any,
      pg_catalog.has_table_privilege(relation.oid, 'INSERT') AS insert_table,
      ARRAY(
        SELECT attribute.attname::text FROM pg_catalog.pg_attribute AS attribute
        WHERE attribute.attrelid = relation.oid AND attribute.attnum > 0
          AND NOT attribute.attisdropped
          AND pg_catalog.has_column_privilege(relation.oid, attribute.attnum, 'INSERT')
      ) AS insert_columns,
      ARRAY(
        SELECT attribute.attname::text FROM pg_catalog.pg_attribute AS attribute
        WHERE attribute.attrelid = relation.oid AND attribute.attnum > 0
          AND NOT attribute.attisdropped
          AND pg_catalog.has_column_privilege(relation.oid, attribute.attnum, 'UPDATE')
      ) AS update_columns,
      pg_catalog.has_table_privilege(
        relation.oid,
        'UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN,DELETE WITH GRANT OPTION,TRUNCATE WITH GRANT OPTION,TRIGGER WITH GRANT OPTION,MAINTAIN WITH GRANT OPTION'
      ) OR pg_catalog.has_any_column_privilege(
        relation.oid,
        'REFERENCES,SELECT WITH GRANT OPTION,INSERT WITH GRANT OPTION,UPDATE WITH GRANT OPTION,REFERENCES WITH GRANT OPTION'
      ) AS forbidden
    FROM pg_catalog.pg_class AS relation
    JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = relation.relnamespace
    WHERE namespace.nspname IN ('usage_product_v1', 'usage_ledger')
      AND relation.relkind IN ('r', 'v', 'p', 'm', 'f')
  `);
  if (
    rows.length !== Object.keys(relationPolicies).length ||
    rows.some((row) => {
      const policy = relationPolicies[row.name];
      const update = policy?.update ?? [];
      const insertAtTable = policy?.insert === "table";
      const insertColumns = policy?.insert === "table" ? [] : (policy?.insert ?? []);
      return (
        !policy ||
        row.kind !== policy.kind ||
        row.owner !== owner ||
        row.forbidden !== false ||
        (policy.kind === "v" &&
          (row.view_safe !== true ||
            (update.length > 0 && row.guard_trigger !== "instead_of_update"))) ||
        (policy.guard !== undefined && row.guard_trigger !== policy.guard) ||
        row.select_table !== policy.select ||
        row.select_any !== policy.select ||
        row.insert_table !== insertAtTable ||
        (!insertAtTable && !matchesColumns(row.insert_columns, insertColumns)) ||
        !matchesColumns(row.update_columns, update)
      );
    })
  ) {
    throw new UsageSettlementRolePreflightError();
  }
}

/** Uses a dedicated idle connection and reports readiness without activating the writer. */
export async function assertUsageSettlementRoleDatabase(
  client: Pick<PoolClient, "query">,
  target: SettlementTarget,
  generations: LedgerGenerations,
  mode: UsageSettlementRolePreflightMode = "single-operation",
): Promise<SettlementStorageState> {
  if (
    (target !== "development" && target !== "production") ||
    (mode !== "single-operation" && mode !== "reply-worker") ||
    !Number.isSafeInteger(generations.readerGeneration) ||
    generations.readerGeneration < 1 ||
    !Number.isSafeInteger(generations.writerGeneration) ||
    generations.writerGeneration < 1
  ) {
    throw new UsageSettlementRolePreflightError();
  }
  const database = `emorapy_${target}`;
  const role = `${database}_usage_runtime`;
  const owner = `${database}_migrator`;
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await client.query("SET LOCAL search_path TO pg_catalog, pg_temp");
    const identity = await client.query<{ safe: boolean }>(
      `SELECT
        session_user = $2 AND current_user = $2 AND current_database() = $1
        AND pg_catalog.current_setting('server_version_num')::int / 10000 = 18
        AND role.rolcanlogin AND NOT (role.rolsuper OR role.rolcreatedb
          OR role.rolcreaterole OR role.rolreplication OR role.rolbypassrls)
        AND NOT EXISTS (
          SELECT 1 FROM pg_catalog.pg_auth_members
          WHERE member = role.oid OR roleid = role.oid
        )
        AND pg_catalog.pg_get_userbyid(database.datdba) = $3
        AND NOT pg_catalog.has_database_privilege(database.oid, 'CREATE,TEMP,CONNECT WITH GRANT OPTION')
        AND EXISTS (
          SELECT 1 FROM pg_catalog.pg_stat_ssl
          WHERE pid = pg_catalog.pg_backend_pid() AND ssl
            AND version IN ('TLSv1.2', 'TLSv1.3')
        )
        AND NOT EXISTS (
          SELECT 1 FROM pg_catalog.pg_namespace AS namespace
          WHERE pg_catalog.has_schema_privilege(namespace.oid, 'CREATE')
            OR (namespace.nspname IN ('public', 'drizzle')
              AND pg_catalog.has_schema_privilege(namespace.oid, 'USAGE'))
        )
        AND (
          SELECT count(*) FROM pg_catalog.pg_namespace AS namespace
          WHERE namespace.nspname IN ('usage_product_v1', 'usage_ledger')
            AND pg_catalog.pg_get_userbyid(namespace.nspowner) = $3
            AND pg_catalog.has_schema_privilege(namespace.oid, 'USAGE')
            AND NOT pg_catalog.has_schema_privilege(namespace.oid, 'USAGE WITH GRANT OPTION')
        ) = 2 AS safe
      FROM pg_catalog.pg_roles AS role
      JOIN pg_catalog.pg_database AS database ON database.datname = current_database()
      WHERE role.rolname = current_user`,
      [database, role, owner],
    );
    if (identity.rows.length !== 1 || identity.rows[0]?.safe !== true) {
      throw new UsageSettlementRolePreflightError();
    }
    await assertRelationPrivileges(client, owner);
    const functions = await client.query<{ safe: boolean }>(
      `SELECT count(*) = 5 + CASE WHEN pg_catalog.to_regprocedure(
          'usage_product_v1.list_reply_settlement_work(text,uuid,integer)'
        ) IS NOT NULL THEN 1 ELSE 0 END
        AND ($2::boolean IS NOT TRUE OR pg_catalog.to_regprocedure(
          'usage_product_v1.list_reply_settlement_work(text,uuid,integer)'
        ) IS NOT NULL)
        AND COALESCE(bool_and(CASE
        WHEN procedure.oid IN (
          pg_catalog.to_regprocedure('usage_product_v1.bind_settlement_operation(text,uuid,text,text)'),
          pg_catalog.to_regprocedure('usage_product_v1.read_approved()')
        ) THEN procedure.prosecdef
          AND pg_catalog.has_function_privilege(procedure.oid, 'EXECUTE')
          AND NOT pg_catalog.has_function_privilege(procedure.oid, 'EXECUTE WITH GRANT OPTION')
        WHEN procedure.oid = pg_catalog.to_regprocedure('usage_product_v1.bind_operation(text,uuid)')
          THEN procedure.prosecdef
            AND NOT pg_catalog.has_function_privilege(procedure.oid, 'EXECUTE')
        WHEN procedure.oid IN (
          pg_catalog.to_regprocedure('usage_product_v1.reject_projection_update()'),
          pg_catalog.to_regprocedure('usage_product_v1.reject_settlement_funding_update()')
        )
          THEN NOT procedure.prosecdef
            AND NOT pg_catalog.has_function_privilege(procedure.oid, 'EXECUTE')
        WHEN procedure.oid = pg_catalog.to_regprocedure(
          'usage_product_v1.list_reply_settlement_work(text,uuid,integer)'
        ) THEN procedure.prosecdef
          AND procedure.provolatile = 's'
          AND ($2::boolean IS NOT TRUE OR (
            pg_catalog.has_function_privilege(procedure.oid, 'EXECUTE')
            AND NOT pg_catalog.has_function_privilege(
              procedure.oid,
              'EXECUTE WITH GRANT OPTION'
            )
          ))
          AND NOT EXISTS (
            SELECT 1
            FROM pg_catalog.aclexplode(COALESCE(
              procedure.proacl,
              pg_catalog.acldefault('f', procedure.proowner)
            )) AS privilege
            WHERE (privilege.grantee = 0 AND privilege.privilege_type = 'EXECUTE')
              OR (privilege.grantee <> procedure.proowner AND privilege.is_grantable)
          )
        ELSE false END
        AND pg_catalog.pg_get_userbyid(procedure.proowner) = $1
        AND procedure.proconfig @> ARRAY['search_path=pg_catalog, pg_temp']), false) AS safe
      FROM pg_catalog.pg_proc AS procedure
      JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = procedure.pronamespace
      WHERE namespace.nspname = 'usage_product_v1'`,
      [owner, mode === "reply-worker"],
    );
    if (functions.rows.length !== 1 || functions.rows[0]?.safe !== true) {
      throw new UsageSettlementRolePreflightError();
    }
    const { rows } = await client.query<SettlementStorageState>(`
      SELECT paused, writer_generation AS "writerGeneration",
        minimum_reader_generation AS "minimumReaderGeneration"
      FROM usage_ledger.storage_authority WHERE singleton
    `);
    const state = rows[0];
    if (
      rows.length !== 1 ||
      !state ||
      typeof state.paused !== "boolean" ||
      state.writerGeneration !== generations.writerGeneration ||
      !Number.isSafeInteger(state.minimumReaderGeneration) ||
      state.minimumReaderGeneration < 1 ||
      state.minimumReaderGeneration > generations.readerGeneration
    ) {
      throw new UsageSettlementRolePreflightError();
    }
    await client.query("COMMIT");
    return state;
  } catch {
    await client.query("ROLLBACK").catch(() => {});
    throw new UsageSettlementRolePreflightError();
  }
}
