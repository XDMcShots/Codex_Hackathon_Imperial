import { createHash } from "node:crypto";
import { z } from "zod";

import { approvedReplyUsagePilotApprovalSchema } from "../../src/server/runtime/conversation-runtime-approved-usage-pilot";

const targets = {
  test: {
    database: "emorapy_test",
    application: "fixture_pilot_app",
    worker: "fixture_shared_settler",
  },
  production: {
    database: "emorapy_production",
    application: "emorapy_production_runtime",
    worker: "emorapy_production_usage_runtime",
  },
} as const;
const namespace = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(64);
const ledgerTables = ["scopes", "facts", "receipts", "projection_heads"] as const;

// The remote settlement-role preflight independently checks this permission set.
const evidenceViews = [
  "provider_budget_reservations",
  "provider_exposure_attempts",
  "provider_operation_authorization_fences",
  "provider_operation_graphs",
  "provider_operation_nodes",
  "provider_runtime_attempt_events",
  "provider_runtime_graph_bindings",
  "provider_runtime_node_bindings",
  "provider_runtime_publication_bindings",
  "private_runtime_operations",
  "private_runtime_publications",
  "shared_runtime_operations",
  "shared_runtime_publications",
] as const;

function rowPolicies(table: string, name: string, roles: string, predicate: string) {
  return `
ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY;
CREATE POLICY ${name}_allow ON ${table} TO ${roles}
  USING (${predicate}) WITH CHECK (${predicate});
CREATE POLICY ${name}_limit ON ${table} AS RESTRICTIVE TO ${roles}
  USING (${predicate}) WITH CHECK (${predicate});`;
}

/** One approved pilot on a prepared database, to be applied by the existing owner. */
export function d7UsagePilotRolePolicy(target: keyof typeof targets, rawApproval: unknown): string {
  const { database, application, worker } = targets[target];
  const approval = approvedReplyUsagePilotApprovalSchema.parse(rawApproval);
  const fixtureNamespace = namespace.parse(approval.fixtureNamespace);
  const pools = [...approval.privatePools, approval.sharedPool];
  const ledgerScope = `ledger_id IN (${pools.map(({ ledgerId }) => `'${ledgerId}'`).join(", ")})`;
  const fundingScope = `fixture_namespace = '${fixtureNamespace}' AND (ledger_id, grant_id) IN (${pools.map(({ ledgerId, grantId }) => `('${ledgerId}', '${grantId}')`).join(", ")})`;
  const approvalRef = `d7-pilot:${createHash("sha256").update(JSON.stringify(approval)).digest("hex")}`;
  const periodScope = `${fundingScope} AND approval_ref = '${approvalRef}'`;
  const both = `"${application}", "${worker}"`;
  const app = `"${application}"`;
  const settler = `"${worker}"`;

  return `BEGIN;
DO $guard$
BEGIN
  IF current_database() <> '${database}'
    OR (SELECT count(*) FROM pg_catalog.pg_roles WHERE rolname IN ('${application}', '${worker}')
      AND rolcanlogin AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)) <> 2
    OR EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members WHERE member IN
      (SELECT oid FROM pg_catalog.pg_roles WHERE rolname IN ('${application}', '${worker}')))
    OR pg_catalog.has_schema_privilege('${worker}', 'public', 'USAGE')
  THEN RAISE EXCEPTION 'D7 requires the prepared database and two limited roles'; END IF;
END
$guard$;
GRANT CONNECT ON DATABASE "${database}" TO ${both};
GRANT USAGE ON SCHEMA usage_ledger, usage_product_v1 TO ${both};
GRANT USAGE ON SCHEMA usage_entitlements TO ${app};
GRANT SELECT ON usage_ledger.storage_authority TO ${both};
GRANT SELECT ON usage_entitlements.approved_periods TO ${app};
GRANT SELECT, INSERT ON usage_product_v1.settlement_funding TO ${app};
GRANT SELECT ON ${evidenceViews.map((name) => `usage_product_v1.${name}`).join(", ")} TO ${settler};
GRANT UPDATE (attempt_id) ON usage_product_v1.provider_exposure_attempts TO ${settler};
GRANT UPDATE (graph_id) ON usage_product_v1.provider_operation_graphs TO ${settler};
GRANT UPDATE (operation_id) ON usage_product_v1.private_runtime_operations, usage_product_v1.shared_runtime_operations TO ${settler};
GRANT UPDATE (receipt_id) ON usage_product_v1.private_runtime_publications, usage_product_v1.shared_runtime_publications TO ${settler};
GRANT EXECUTE ON FUNCTION usage_product_v1.bind_settlement_operation(text, uuid, text, text),
  usage_product_v1.read_approved(), usage_product_v1.list_reply_settlement_work(text, uuid, integer) TO ${settler};
GRANT UPDATE (revision) ON usage_ledger.scopes TO ${both};
GRANT UPDATE (revision, valuation_count) ON usage_ledger.projection_heads TO ${both};
GRANT INSERT (ledger_id, kind, fact_id, association, ordinal, expires_at_ms, payload), UPDATE (expires_at_ms, payload)
  ON usage_ledger.facts TO ${both};
GRANT INSERT ON usage_ledger.receipts TO ${both};
${ledgerTables.map((table) =>
  `GRANT SELECT ON usage_ledger.${table} TO ${both};\n${rowPolicies(`usage_ledger.${table}`, "d7_pilot", both, ledgerScope)}`
).join("\n")}
${rowPolicies("usage_entitlements.approved_periods", "d7_pilot", app, periodScope)}
${rowPolicies("usage_product_v1.settlement_funding", "d7_pilot", app, fundingScope)}
COMMIT;`;
}
