import { createHash } from "node:crypto";

import { and, eq } from "drizzle-orm";
import { z } from "zod";

import { approvedUsagePeriods } from "@/server/data/schema/usage-entitlements";
import { applyUsageLedgerCommandUsing } from "./ledger-storage-repository";
import type { Command } from "./ledger";
import { id } from "./observation";

type GrantCommand = Extract<Command, { type: "grant" }>;
type Transaction = Parameters<typeof applyUsageLedgerCommandUsing>[0];

const fixtureNamespaceSchema = z
  .string()
  .min(1)
  .max(128)
  .refine((value) => value.trim() === value);
const inputSchema = z
  .object({
    approvalRef: id,
    fixtureNamespace: fixtureNamespaceSchema,
    ledgerId: id,
    payerUserId: z.uuid(),
    relationshipId: z.uuid().nullable(),
    readerGeneration: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    writerGeneration: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    command: z.unknown(),
  })
  .strict();

type Period = typeof approvedUsagePeriods.$inferInsert;
type ExistingPeriod = typeof approvedUsagePeriods.$inferSelect;

function stablePeriodId(
  fixtureNamespace: string,
  ledgerId: string,
  grantId: string,
  actorUserId: string,
): string {
  return createHash("sha256")
    .update("emorapy.d7_approved_usage_period.v1\0")
    .update(
      JSON.stringify([fixtureNamespace, ledgerId, grantId, actorUserId]),
      "utf8",
    )
    .digest("hex");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasSameImmutableFields(
  existing: ExistingPeriod,
  expected: Period,
): boolean {
  return (
    existing.fixtureNamespace === expected.fixtureNamespace &&
    existing.id === expected.id &&
    existing.actorUserId === expected.actorUserId &&
    existing.payerUserId === expected.payerUserId &&
    existing.relationshipId === expected.relationshipId &&
    existing.poolKind === expected.poolKind &&
    existing.effectiveFrom.getTime() === expected.effectiveFrom.getTime() &&
    existing.effectiveUntil.getTime() === expected.effectiveUntil.getTime() &&
    existing.accountId === expected.accountId &&
    existing.cycleId === expected.cycleId &&
    existing.ledgerId === expected.ledgerId &&
    existing.grantId === expected.grantId &&
    existing.poolId === expected.poolId &&
    existing.policyVersion === expected.policyVersion &&
    existing.approvalRef === expected.approvalRef
  );
}

export async function applyApprovedUsageGrantWithin(
  transaction: Transaction,
  rawInput: Readonly<{
    approvalRef: string;
    fixtureNamespace: string;
    ledgerId: string;
    payerUserId: string;
    relationshipId: string | null;
    readerGeneration: number;
    writerGeneration: number;
    command: GrantCommand;
  }>,
): Promise<Awaited<ReturnType<typeof applyUsageLedgerCommandUsing>>> {
  const input = inputSchema.parse(structuredClone(rawInput));
  if (!isRecord(input.command) || input.command.type !== "grant") {
    throw new Error("Approved usage period requires a grant command");
  }

  const ledgerResult = await applyUsageLedgerCommandUsing(transaction, {
    ledgerId: input.ledgerId,
    readerGeneration: input.readerGeneration,
    writerGeneration: input.writerGeneration,
    command: input.command,
  });
  if (
    ledgerResult.status === "rejected" ||
    !isRecord(ledgerResult.result) ||
    ledgerResult.result.status !== "registered"
  ) {
    throw new Error("Approved usage grant was not registered");
  }

  const command = input.command as GrantCommand;
  const grant = command.grant;
  const actors = [...new Set(grant.actors)];
  if (
    actors.length !== grant.actors.length ||
    (grant.kind === "private" && actors.length !== 1) ||
    (grant.kind === "shared" &&
      (actors.length !== 2 ||
        !actors.includes(input.payerUserId) ||
        input.relationshipId === null)) ||
    (grant.kind === "private" &&
      actors[0] !== input.payerUserId &&
      input.relationshipId === null)
  ) {
    throw new Error("Approved usage grant actor scope is invalid");
  }

  const expectedPeriods: Period[] = actors.map((actorUserId) => ({
    fixtureNamespace: input.fixtureNamespace,
    id: stablePeriodId(
      input.fixtureNamespace,
      input.ledgerId,
      grant.id,
      actorUserId,
    ),
    actorUserId,
    payerUserId: input.payerUserId,
    relationshipId: input.relationshipId,
    poolKind: grant.kind,
    effectiveFrom: new Date(grant.start),
    effectiveUntil: new Date(grant.end),
    revokedAt: null,
    accountId: grant.accountId,
    cycleId: grant.cycleId,
    ledgerId: input.ledgerId,
    grantId: grant.id,
    poolId: grant.poolId,
    policyVersion: grant.policyVersion,
    approvalRef: input.approvalRef,
  }));

  const existingPeriods = await transaction
    .select()
    .from(approvedUsagePeriods)
    .where(
      and(
        eq(approvedUsagePeriods.fixtureNamespace, input.fixtureNamespace),
        eq(approvedUsagePeriods.ledgerId, input.ledgerId),
        eq(approvedUsagePeriods.grantId, grant.id),
      ),
    );
  const exactExistingSet =
    existingPeriods.length === expectedPeriods.length &&
    expectedPeriods.every((expected) => {
      const actual = existingPeriods.find(
        (period) => period.actorUserId === expected.actorUserId,
      );
      return actual !== undefined && hasSameImmutableFields(actual, expected);
    });

  if (ledgerResult.status === "replayed") {
    if (!exactExistingSet) {
      throw new Error(
        "Replayed usage grant period mapping is missing or changed",
      );
    }
    return ledgerResult;
  }

  if (existingPeriods.length !== 0) {
    throw new Error("Usage grant period mapping conflicts with approval");
  }

  await transaction.insert(approvedUsagePeriods).values(expectedPeriods);

  return ledgerResult;
}
