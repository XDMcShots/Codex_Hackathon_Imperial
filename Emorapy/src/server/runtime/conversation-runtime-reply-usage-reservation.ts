import { sql } from "drizzle-orm";
import { z } from "zod";

import type { ConversationRuntimeTransaction } from "@/server/runtime/conversation-runtime-authority-port";
import type { ConversationRuntimeOperationUsageScope } from "@/server/runtime/conversation-runtime-product-usage";
import type { Command } from "@/server/usage-metering/ledger";
import {
  applyUsageLedgerCommandUsing,
  readUsageLedgerActiveReservationForUpdateUsing,
} from "@/server/usage-metering/ledger-storage-repository";
import { id } from "@/server/usage-metering/observation";

export type ConversationRuntimeReplyUsageDispatchScope = Readonly<{
  fixtureNamespace: string;
  operationId: string;
  threadId: string;
  actorId: string;
  kind: "private" | "shared";
}>;

export type ConversationRuntimeReplyUsageDispatchPort = (
  transaction: ConversationRuntimeTransaction,
  scope: ConversationRuntimeReplyUsageDispatchScope,
) => Promise<Readonly<{ status: "reserved" | "unmetered" | "denied" }>>;

type ApprovedReplyUsageReservation = Readonly<{
  binding: Parameters<
    typeof readUsageLedgerActiveReservationForUpdateUsing
  >[1]["binding"];
  command: Extract<Command, { type: "reserve" }>;
  readerGeneration: number;
  writerGeneration: number;
}>;

export type ResolveApprovedReplyUsageReservationWithin = (
  transaction: ConversationRuntimeTransaction,
  scope: ConversationRuntimeReplyUsageDispatchScope,
) => Promise<ApprovedReplyUsageReservation | null>;

type ReserveReplyUsageInput = Readonly<{
  scope: ConversationRuntimeOperationUsageScope;
  ledgerId: string;
  readerGeneration: number;
  writerGeneration: number;
  command: Extract<Command, { type: "reserve" }>;
}>;

type ReserveReplyUsageResult =
  | Awaited<ReturnType<typeof applyUsageLedgerCommandUsing>>
  | Readonly<{ status: "invalid_input" | "unavailable" }>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isApprovedReplyUsageReservation(
  value: unknown,
  scope: ConversationRuntimeReplyUsageDispatchScope,
): value is ApprovedReplyUsageReservation {
  if (
    !isRecord(value) ||
    !isRecord(value.binding) ||
    !isRecord(value.command)
  ) {
    return false;
  }
  const { binding, command } = value;
  const bindingStrings = [
    binding.ledgerId,
    binding.grantId,
    binding.accountId,
    binding.cycleId,
    binding.poolId,
    binding.policyVersion,
    binding.actorId,
  ];
  return (
    bindingStrings.every(
      (entry) => typeof entry === "string" && entry.trim().length > 0,
    ) &&
    binding.actorId === scope.actorId &&
    binding.kind === scope.kind &&
    command.type === "reserve" &&
    command.operationId === scope.operationId &&
    command.actorId === scope.actorId &&
    command.grantId === binding.grantId &&
    Number.isSafeInteger(value.readerGeneration) &&
    Number(value.readerGeneration) > 0 &&
    Number.isSafeInteger(value.writerGeneration) &&
    Number(value.writerGeneration) > 0
  );
}

export function createConversationRuntimeReplyUsageDispatchPort(
  resolveApprovedReservationWithin: ResolveApprovedReplyUsageReservationWithin,
): ConversationRuntimeReplyUsageDispatchPort {
  return async (transaction, untrustedScope) => {
    let scope: ConversationRuntimeReplyUsageDispatchScope;
    try {
      scope = Object.freeze(structuredClone(untrustedScope));
    } catch {
      return { status: "denied" };
    }

    const untrustedPlan = await resolveApprovedReservationWithin(
      transaction,
      scope,
    );
    if (untrustedPlan === null) return { status: "denied" };

    let plan: unknown;
    try {
      plan = structuredClone(untrustedPlan);
    } catch {
      return { status: "denied" };
    }
    if (!isApprovedReplyUsageReservation(plan, scope)) {
      return { status: "denied" };
    }

    const reservation = await reserveConversationRuntimeReplyUsageUsing(
      transaction,
      {
        scope: {
          fixtureNamespace: scope.fixtureNamespace,
          operationId: scope.operationId,
        },
        ledgerId: plan.binding.ledgerId,
        readerGeneration: plan.readerGeneration,
        writerGeneration: plan.writerGeneration,
        command: plan.command,
      },
    );
    if (
      (reservation.status !== "applied" && reservation.status !== "replayed") ||
      !isRecord(reservation.result) ||
      reservation.result.status !== "reserved"
    ) {
      return { status: "denied" };
    }

    const active = await readUsageLedgerActiveReservationForUpdateUsing(
      transaction,
      {
        readerGeneration: plan.readerGeneration,
        writerGeneration: plan.writerGeneration,
        operationId: scope.operationId,
        binding: plan.binding,
      },
    );
    return active.status === "available"
      ? { status: "reserved" }
      : { status: "denied" };
  };
}

const reservationIdentitySchema = z.object({
  scope: z
    .object({
      fixtureNamespace: z
        .string()
        .min(1)
        .max(128)
        .refine((value) => value.trim().length > 0),
      operationId: z.uuid().refine((value) => value === value.toLowerCase()),
    })
    .strict(),
  ledgerId: id,
  command: z.object({
    type: z.literal("reserve"),
    operationId: id,
    grantId: id,
  }),
});

export async function reserveConversationRuntimeReplyUsageUsing(
  transaction: ConversationRuntimeTransaction,
  untrustedInput: ReserveReplyUsageInput,
): Promise<ReserveReplyUsageResult> {
  let input: ReserveReplyUsageInput;
  try {
    input = structuredClone(untrustedInput);
  } catch {
    return { status: "invalid_input" };
  }
  const identity = reservationIdentitySchema.safeParse(input);
  if (
    !identity.success ||
    identity.data.command.operationId !== identity.data.scope.operationId
  ) {
    return { status: "invalid_input" };
  }

  const { fixtureNamespace, operationId } = identity.data.scope;
  const { ledgerId, command } = identity.data;
  const operationLock = `usage_product_v1.settlement_funding:${JSON.stringify([fixtureNamespace, operationId])}`;
  return transaction.transaction(async (savepoint) => {
    const mode = await savepoint.execute<{ allowed: boolean }>(sql`
      select pg_catalog.current_setting('transaction_isolation') = 'read committed'
        and pg_catalog.current_setting('transaction_read_only') = 'off' as allowed
    `);
    if (mode.rows[0]?.allowed !== true) return { status: "unavailable" };

    // Serialize competing reservations before either locks an account ledger.
    await savepoint.execute(sql`
      select pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(${operationLock}, 0))
    `);
    const funding = await savepoint.execute<{
      ledger_id: string;
      grant_id: string;
    }>(sql`
      select ledger_id, grant_id
      from usage_product_v1.settlement_funding
      where fixture_namespace = ${fixtureNamespace} and operation_id = ${operationId}::uuid
    `);
    const existing = funding.rows[0];
    if (
      existing &&
      (existing.ledger_id !== ledgerId || existing.grant_id !== command.grantId)
    ) {
      return { status: "unavailable" };
    }

    const reserved = await applyUsageLedgerCommandUsing(savepoint, input);
    const result = reserved.result;
    if (
      existing ||
      !result ||
      typeof result !== "object" ||
      !("status" in result) ||
      result.status !== "reserved"
    ) {
      return reserved;
    }
    if (reserved.status !== "applied") {
      return { status: "unavailable" };
    }

    await savepoint.execute(sql`
      insert into usage_product_v1.settlement_funding (
        fixture_namespace, operation_id, ledger_id, grant_id
      ) values (${fixtureNamespace}, ${operationId}::uuid, ${ledgerId}, ${command.grantId})
    `);
    return reserved;
  });
}
