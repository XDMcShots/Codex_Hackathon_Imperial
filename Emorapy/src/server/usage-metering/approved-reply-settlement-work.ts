import { sql } from "drizzle-orm";
import { z } from "zod";

import type { ConversationRuntimeTransaction } from "@/server/runtime/conversation-runtime-authority-port";
import { id } from "./observation";

const inputSchema = z
  .object({
    workerRole: z.string().regex(/^[a-z][a-z0-9_]{0,62}$/),
    fixtureNamespace: z
      .string()
      .min(1)
      .max(128)
      .refine((value) => value.trim() === value),
    operationId: z.uuid(),
    graphId: z.uuid(),
    receiptId: z.uuid(),
    kind: z.enum(["private", "shared"]),
    ledgerId: id,
    grantId: id,
  })
  .strict();

const approvalRowSchema = z
  .object({
    caller: z.string(),
    fixture_namespace: z.string(),
    operation_id: z.uuid(),
    graph_id: z.uuid(),
    receipt_id: z.uuid(),
    kind: z.enum(["private", "shared"]),
    active: z.boolean(),
  })
  .strict();

type Input = z.infer<typeof inputSchema>;
type ApprovalRow = z.infer<typeof approvalRowSchema>;

export type ApprovedReplySettlementWorkResult = Readonly<{
  status: "recorded" | "replayed";
  workerRole: string;
  fixtureNamespace: string;
  operationId: string;
  graphId: string;
  receiptId: string;
  kind: "private" | "shared";
  ledgerId: string;
  grantId: string;
}>;

function parseInput(rawInput: unknown): Input {
  const parsed = inputSchema.safeParse(structuredClone(rawInput));
  if (!parsed.success) {
    throw new Error("Approved reply settlement work input is invalid");
  }
  return {
    ...parsed.data,
    operationId: parsed.data.operationId.toLowerCase(),
    graphId: parsed.data.graphId.toLowerCase(),
    receiptId: parsed.data.receiptId.toLowerCase(),
  };
}

async function requireWriterTransactionUsing(
  transaction: ConversationRuntimeTransaction,
): Promise<void> {
  const result = await transaction.execute<{
    transaction_isolation: unknown;
    transaction_read_only: unknown;
  }>(sql`
    select current_setting('transaction_isolation') as transaction_isolation,
           current_setting('transaction_read_only') as transaction_read_only
  `);
  const row = result.rows[0];
  if (
    row?.transaction_isolation !== "read committed" ||
    row.transaction_read_only !== "off"
  ) {
    throw new Error(
      "Approved reply settlement work requires a writable READ COMMITTED transaction",
    );
  }
}

async function requireKnownWorkerRoleUsing(
  transaction: ConversationRuntimeTransaction,
  workerRole: string,
): Promise<void> {
  const result = await transaction.execute<{ role_name: unknown }>(sql`
    select role.rolname::text as role_name
    from pg_catalog.pg_roles as role
    where role.rolname::text = ${workerRole}
  `);
  if (result.rows.length !== 1 || result.rows[0]?.role_name !== workerRole) {
    throw new Error("Approved reply settlement worker role is unavailable");
  }
}

async function readExistingApprovalUsing(
  transaction: ConversationRuntimeTransaction,
  input: Input,
): Promise<ApprovalRow | undefined> {
  const result = await transaction.execute<Record<string, unknown>>(sql`
    select caller::text as caller,
           fixture_namespace,
           operation_id::text as operation_id,
           graph_id::text as graph_id,
           receipt_id::text as receipt_id,
           kind,
           active
    from usage_product_v1.approved_operations
    where caller = ${input.workerRole}::name
      and operation_id = ${input.operationId}::uuid
  `);
  if (result.rows.length > 1) {
    throw new Error("Approved reply settlement approval is ambiguous");
  }
  const raw = result.rows[0];
  if (!raw) return undefined;
  const parsed = approvalRowSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error("Approved reply settlement approval is malformed");
  }
  return {
    ...parsed.data,
    operation_id: parsed.data.operation_id.toLowerCase(),
    graph_id: parsed.data.graph_id.toLowerCase(),
    receipt_id: parsed.data.receipt_id.toLowerCase(),
  };
}

function isExactActiveApproval(input: Input, row: ApprovalRow): boolean {
  return (
    row.caller === input.workerRole &&
    row.fixture_namespace === input.fixtureNamespace &&
    row.operation_id === input.operationId &&
    row.graph_id === input.graphId &&
    row.receipt_id === input.receiptId &&
    row.kind === input.kind &&
    row.active
  );
}

async function requirePublishedFundedReplyUsing(
  transaction: ConversationRuntimeTransaction,
  input: Input,
): Promise<void> {
  const result =
    input.kind === "private"
      ? await transaction.execute<{ operation_id: unknown }>(sql`
          select operation.operation_id::text as operation_id
          from public.private_runtime_operations as operation
          join public.private_runtime_publications as publication
            on publication.fixture_namespace = operation.fixture_namespace
            and publication.run_id = operation.operation_id
            and publication.receipt_id = ${input.receiptId}::uuid
            and publication.state = 'published'
          join public.provider_operation_graphs as graph
            on graph.fixture_namespace = operation.fixture_namespace
            and graph.operation_id = operation.operation_id
            and graph.graph_id = ${input.graphId}::uuid
          join usage_product_v1.settlement_funding as funding
            on funding.fixture_namespace = operation.fixture_namespace
            and funding.operation_id = operation.operation_id
            and funding.ledger_id = ${input.ledgerId}
            and funding.grant_id = ${input.grantId}
          where operation.fixture_namespace = ${input.fixtureNamespace}
            and operation.operation_id = ${input.operationId}::uuid
            and operation.state = 'completed'
        `)
      : await transaction.execute<{ operation_id: unknown }>(sql`
          select operation.operation_id::text as operation_id
          from public.shared_runtime_operations as operation
          join public.shared_runtime_publications as publication
            on publication.fixture_namespace = operation.fixture_namespace
            and publication.operation_id = operation.operation_id
            and publication.graph_id = ${input.graphId}::uuid
            and publication.receipt_id = ${input.receiptId}::uuid
          join public.provider_operation_graphs as graph
            on graph.fixture_namespace = operation.fixture_namespace
            and graph.operation_id = operation.operation_id
            and graph.graph_id = ${input.graphId}::uuid
          join usage_product_v1.settlement_funding as funding
            on funding.fixture_namespace = operation.fixture_namespace
            and funding.operation_id = operation.operation_id
            and funding.ledger_id = ${input.ledgerId}
            and funding.grant_id = ${input.grantId}
          where operation.fixture_namespace = ${input.fixtureNamespace}
            and operation.operation_id = ${input.operationId}::uuid
            and operation.state = 'completed'
        `);

  if (
    result.rows.length !== 1 ||
    result.rows[0]?.operation_id !== input.operationId
  ) {
    throw new Error(
      "Approved reply is not an exact published funded operation",
    );
  }
}

function toResult(
  input: Input,
  status: ApprovedReplySettlementWorkResult["status"],
): ApprovedReplySettlementWorkResult {
  return Object.freeze({
    status,
    workerRole: input.workerRole,
    fixtureNamespace: input.fixtureNamespace,
    operationId: input.operationId,
    graphId: input.graphId,
    receiptId: input.receiptId,
    kind: input.kind,
    ledgerId: input.ledgerId,
    grantId: input.grantId,
  });
}

export async function recordApprovedReplySettlementWorkWithin(
  transaction: ConversationRuntimeTransaction,
  rawInput: unknown,
): Promise<ApprovedReplySettlementWorkResult> {
  const input = parseInput(rawInput);
  await requireWriterTransactionUsing(transaction);
  await requireKnownWorkerRoleUsing(transaction, input.workerRole);

  const existing = await readExistingApprovalUsing(transaction, input);
  if (existing && !isExactActiveApproval(input, existing)) {
    throw new Error(
      "Approved reply settlement approval conflicts with existing scope",
    );
  }

  await requirePublishedFundedReplyUsing(transaction, input);
  if (existing) return toResult(input, "replayed");

  const inserted = await transaction.execute<{ operation_id: unknown }>(sql`
    insert into usage_product_v1.approved_operations (
      caller, fixture_namespace, operation_id, graph_id, receipt_id, kind, active
    ) values (
      ${input.workerRole}::name,
      ${input.fixtureNamespace},
      ${input.operationId}::uuid,
      ${input.graphId}::uuid,
      ${input.receiptId}::uuid,
      ${input.kind},
      true
    )
    on conflict (caller, operation_id) do nothing
    returning operation_id::text as operation_id
  `);
  if (inserted.rows.length === 1) {
    return toResult(input, "recorded");
  }
  if (inserted.rows.length !== 0) {
    throw new Error("Approved reply settlement approval insert is ambiguous");
  }

  const racedApproval = await readExistingApprovalUsing(transaction, input);
  if (!racedApproval || !isExactActiveApproval(input, racedApproval)) {
    throw new Error("Concurrent approved reply settlement approval conflicts");
  }
  return toResult(input, "replayed");
}
