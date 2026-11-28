import { sql } from "drizzle-orm";
import { z } from "zod";

import type { EmorapyDatabase } from "@/server/data/database";
import type { ConversationRuntimeTransaction } from "@/server/runtime/conversation-runtime-authority-port";
import {
  settleConversationRuntimeReplyUsageUsing,
  type ConversationRuntimeReplyUsageSettlementInput,
  type ConversationRuntimeReplyUsageSettlementResult,
} from "@/server/runtime/conversation-runtime-reply-usage-settlement";

const evidenceSchemaName = "usage_product_v1";

const commonEvidenceViews = [
  "provider_budget_reservations",
  "provider_exposure_attempts",
  "provider_operation_authorization_fences",
  "provider_operation_graphs",
  "provider_operation_nodes",
  "provider_runtime_attempt_events",
  "provider_runtime_graph_bindings",
  "provider_runtime_node_bindings",
  "provider_runtime_publication_bindings",
] as const;

const productEvidenceViews = {
  private: ["private_runtime_operations", "private_runtime_publications"],
  shared: ["shared_runtime_operations", "shared_runtime_publications"],
} as const;

const recognizedEvidenceSetupErrorCodes = new Set([
  "3F000", // invalid schema name
  "42P01", // undefined table or view
  "42704", // undefined object
  "42809", // wrong object type
  "42883", // undefined function
  "42501", // insufficient privilege
  "55P03", // lock not available
]);

const scopeSchema = z
  .object({
    fixtureNamespace: z.string().min(1).max(128),
    operationId: z.uuid(),
  })
  .strict();

type EvidenceViewRow = Readonly<{
  schema_name: unknown;
  relation_name: unknown;
  relation_kind: unknown;
  security_barrier: unknown;
  caller_owns_schema: unknown;
  caller_can_create: unknown;
  caller_owns_view: unknown;
  caller_member_of_view_owner: unknown;
}>;

type BindOperationRow = Readonly<{ allowed: unknown }>;

class ScopedEvidenceUnavailableError extends Error {
  constructor() {
    super("Scoped usage evidence is unavailable");
    this.name = "ScopedEvidenceUnavailableError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function postgresErrorCode(error: unknown): string | undefined {
  let current = error;
  for (let depth = 0; depth < 4; depth += 1) {
    if (!isRecord(current)) return undefined;
    if (typeof current.code === "string") return current.code;
    current = current.cause;
  }
  return undefined;
}

function isRecognizedEvidenceSetupError(error: unknown): boolean {
  const code = postgresErrorCode(error);
  return code !== undefined && recognizedEvidenceSetupErrorCodes.has(code);
}

async function establishScopedEvidenceUsing(
  transaction: ConversationRuntimeTransaction,
  input: ConversationRuntimeReplyUsageSettlementInput,
): Promise<void> {
  await transaction.execute(sql`
    set local search_path to pg_catalog, usage_product_v1, pg_temp
  `);

  const relationNames = [
    ...commonEvidenceViews,
    ...productEvidenceViews[input.binding.kind],
  ];
  const qualifiedRelations = relationNames
    .map((name) => `${evidenceSchemaName}.${name}`)
    .join(", ");
  await transaction.execute(
    sql.raw(`lock table ${qualifiedRelations} in access share mode nowait`),
  );

  const nameParameters = sql.join(
    relationNames.map((name) => sql`${name}`),
    sql`, `,
  );
  const catalog = await transaction.execute<EvidenceViewRow>(sql`
    select namespace.nspname as schema_name,
           relation.relname as relation_name,
           relation.relkind as relation_kind,
           coalesce(
             relation.reloptions @> array['security_barrier=true']::text[],
             false
           ) as security_barrier,
           namespace.nspowner = role.oid as caller_owns_schema,
           relation.relowner = role.oid as caller_owns_view,
           pg_catalog.pg_has_role(
             current_user,
             relation.relowner,
             'MEMBER'
           ) as caller_member_of_view_owner,
           pg_catalog.has_schema_privilege(
             current_user,
             namespace.oid,
             'CREATE'
           ) as caller_can_create
    from pg_catalog.pg_class as relation
    join pg_catalog.pg_namespace as namespace
      on namespace.oid = relation.relnamespace
    join pg_catalog.pg_roles as role
      on role.rolname = current_user
    where namespace.nspname = ${evidenceSchemaName}
      and relation.relname in (${nameParameters})
  `);

  const expectedNames = new Set<string>(relationNames);
  if (catalog.rows.length !== relationNames.length) {
    throw new ScopedEvidenceUnavailableError();
  }
  for (const row of catalog.rows) {
    if (
      row.schema_name !== evidenceSchemaName ||
      typeof row.relation_name !== "string" ||
      !expectedNames.delete(row.relation_name) ||
      row.relation_kind !== "v" ||
      row.security_barrier !== true ||
      row.caller_owns_schema !== false ||
      row.caller_owns_view !== false ||
      row.caller_member_of_view_owner !== false ||
      row.caller_can_create !== false
    ) {
      throw new ScopedEvidenceUnavailableError();
    }
  }
  const binding = await transaction.execute<BindOperationRow>(sql`
    select usage_product_v1.bind_settlement_operation(
      ${input.scope.fixtureNamespace},
      ${input.scope.operationId}::uuid,
      ${input.binding.ledgerId},
      ${input.binding.grantId}
    ) as allowed
  `);
  if (binding.rows.length !== 1 || binding.rows[0]?.allowed !== true) {
    throw new ScopedEvidenceUnavailableError();
  }
}

export async function settleConversationRuntimeReplyUsageInScopedEvidenceTransaction(
  database: Pick<EmorapyDatabase, "transaction">,
  untrustedInput: ConversationRuntimeReplyUsageSettlementInput &
    Readonly<{ settleBefore?: string }>,
): Promise<ConversationRuntimeReplyUsageSettlementResult> {
  let snapshot: unknown;
  try {
    snapshot = structuredClone(untrustedInput);
  } catch {
    return { status: "invalid_input" };
  }
  if (!isRecord(snapshot)) return { status: "invalid_input" };

  const scope = scopeSchema.safeParse(snapshot.scope);
  const binding = snapshot.binding;
  const command = snapshot.command;
  if (
    !scope.success ||
    !isRecord(binding) ||
    (binding.kind !== "private" && binding.kind !== "shared") ||
    !isRecord(command) ||
    (snapshot.settleBefore !== undefined &&
      !z.iso.datetime().safeParse(snapshot.settleBefore).success) ||
    command.operationId !== scope.data.operationId
  ) {
    return { status: "invalid_input" };
  }
  const input = snapshot as ConversationRuntimeReplyUsageSettlementInput;
  const deadline =
    typeof snapshot.settleBefore === "string"
      ? snapshot.settleBefore
      : undefined;

  try {
    return await database.transaction(
      async (transaction) => {
        try {
          await establishScopedEvidenceUsing(transaction, input);
        } catch (error) {
          if (error instanceof ScopedEvidenceUnavailableError) throw error;
          if (isRecognizedEvidenceSetupError(error)) {
            throw new ScopedEvidenceUnavailableError();
          }
          throw error;
        }
        async function requireTimeRemaining() {
          if (deadline === undefined) return;
          const {
            rows: [row],
          } = await transaction.execute<{ allowed: boolean }>(sql`
            select pg_catalog.clock_timestamp() < ${deadline}::timestamptz as allowed
          `);
          if (row?.allowed !== true) throw new ScopedEvidenceUnavailableError();
        }
        await requireTimeRemaining();
        const result = await settleConversationRuntimeReplyUsageUsing(
          transaction,
          input,
          {
            backfillMissingObservations: true,
          },
        );
        await requireTimeRemaining();
        return result;
      },
      { isolationLevel: "read committed", accessMode: "read write" },
    );
  } catch (error) {
    if (error instanceof ScopedEvidenceUnavailableError) {
      return { status: "unavailable" };
    }
    throw error;
  }
}
