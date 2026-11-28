import { and, eq, inArray } from "drizzle-orm";
import type { z } from "zod";

import {
  livingMemoryDependencies,
  livingMemoryItems,
  livingMemoryItemVersions,
  operationReceipts,
} from "@/server/data/schema";
import { ApplicationError } from "@/shared/contracts/application-error";

import {
  livingMemoryReceiptView,
  livingMemoryRequestFingerprint,
  validateLivingMemoryIdempotencyKey,
  type LivingMemoryTransaction,
} from "./living-memory-command-support";
import {
  appendLivingMemoryLifecycleVersionUsing,
  markDependentLivingMemoryProjectionsStaleUsing,
} from "./living-memory-persistence";
import { livingMemorySourceMutationSchema } from "./living-memory-request-schemas";

export type LivingMemorySourceMutationInput = z.input<
  typeof livingMemorySourceMutationSchema
> &
  Readonly<{ idempotencyKey: string }>;

type Options = Readonly<{
  fixtureNamespace: string;
  now: () => Date;
  createId: () => string;
  recordEmptyMutation: boolean;
  assertRelationshipMutationUsing?: (
    transaction: LivingMemoryTransaction,
    actorUserId: string,
    relationshipId: string,
  ) => Promise<void>;
}>;

export const livingMemorySourceMutationCommand =
  "living_memory.source.invalidate_dependents" as const;

async function replayUsing(
  transaction: LivingMemoryTransaction,
  options: Options,
  actorUserId: string,
  idempotencyKey: string,
  requestFingerprint: string,
) {
  const [receipt] = await transaction
    .select()
    .from(operationReceipts)
    .where(
      and(
        eq(operationReceipts.fixtureNamespace, options.fixtureNamespace),
        eq(operationReceipts.actorUserId, actorUserId),
        eq(operationReceipts.commandType, livingMemorySourceMutationCommand),
        eq(operationReceipts.idempotencyKey, idempotencyKey),
      ),
    )
    .limit(1);
  if (!receipt) return null;
  if (receipt.requestFingerprint !== requestFingerprint) {
    throw new ApplicationError("duplicate_mismatch");
  }
  const invalidated = await transaction
    .select({ itemId: livingMemoryItemVersions.itemId })
    .from(livingMemoryItemVersions)
    .where(eq(livingMemoryItemVersions.operationId, receipt.id));
  return {
    invalidatedItemIds: invalidated.map((item) => item.itemId),
    receipt: livingMemoryReceiptView(receipt, "replayed"),
  };
}

async function currentDependenciesUsing(
  transaction: LivingMemoryTransaction,
  options: Options,
  source: z.output<typeof livingMemorySourceMutationSchema>,
) {
  return transaction
    .select({
      itemId: livingMemoryDependencies.itemId,
      itemVersion: livingMemoryDependencies.itemVersion,
      sourceOwnerUserId: livingMemoryDependencies.sourceOwnerUserId,
      relationshipId: livingMemoryDependencies.relationshipId,
    })
    .from(livingMemoryDependencies)
    .innerJoin(
      livingMemoryItems,
      and(
        eq(livingMemoryItems.id, livingMemoryDependencies.itemId),
        eq(
          livingMemoryItems.currentVersion,
          livingMemoryDependencies.itemVersion,
        ),
      ),
    )
    .where(
      and(
        eq(livingMemoryDependencies.fixtureNamespace, options.fixtureNamespace),
        eq(livingMemoryDependencies.sourceKind, source.sourceKind),
        eq(livingMemoryDependencies.sourceId, source.sourceId),
        eq(livingMemoryDependencies.sourceVersion, source.previousVersion),
        eq(
          livingMemoryDependencies.sourceContentHash,
          source.previousContentHash,
        ),
      ),
    );
}

export async function invalidateLivingMemoryDependentsForSourceMutationUsing(
  transaction: LivingMemoryTransaction,
  options: Options,
  actorUserId: string,
  rawInput: LivingMemorySourceMutationInput,
) {
  validateLivingMemoryIdempotencyKey(rawInput.idempotencyKey);
  const { idempotencyKey, ...request } = rawInput;
  const parsed = livingMemorySourceMutationSchema.safeParse(request);
  if (!parsed.success) throw new ApplicationError("invalid_request");
  const requestFingerprint = livingMemoryRequestFingerprint(parsed.data);
  const replay = await replayUsing(
    transaction,
    options,
    actorUserId,
    idempotencyKey,
    requestFingerprint,
  );
  if (replay) return replay;

  const initialDependencies = await currentDependenciesUsing(
    transaction,
    options,
    parsed.data,
  );
  const itemIds = [
    ...new Set(initialDependencies.map(({ itemId }) => itemId)),
  ].sort();
  if (itemIds.length > 0) {
    await transaction
      .select({ id: livingMemoryItems.id })
      .from(livingMemoryItems)
      .where(
        and(
          eq(livingMemoryItems.fixtureNamespace, options.fixtureNamespace),
          inArray(livingMemoryItems.id, itemIds),
        ),
      )
      .orderBy(livingMemoryItems.id)
      .for("update");
  }
  const dependencies = await currentDependenciesUsing(
    transaction,
    options,
    parsed.data,
  );
  for (const dependency of dependencies) {
    if (dependency.sourceOwnerUserId !== null) {
      if (dependency.sourceOwnerUserId !== actorUserId) {
        throw new ApplicationError("forbidden");
      }
      continue;
    }
    if (
      dependency.relationshipId === null ||
      options.assertRelationshipMutationUsing === undefined
    ) {
      throw new ApplicationError("forbidden");
    }
    await options.assertRelationshipMutationUsing(
      transaction,
      actorUserId,
      dependency.relationshipId,
    );
  }

  if (dependencies.length === 0 && !options.recordEmptyMutation) {
    return { invalidatedItemIds: [], receipt: null };
  }

  const operationId = options.createId();
  const changedAt = options.now();
  await transaction.insert(operationReceipts).values({
    id: operationId,
    actorUserId,
    commandType: livingMemorySourceMutationCommand,
    idempotencyKey,
    requestFingerprint,
    targetId: parsed.data.sourceId,
    resultingVersion: parsed.data.previousVersion,
    committedAt: changedAt,
    fixtureNamespace: options.fixtureNamespace,
  });
  const invalidatedItemIds: string[] = [];
  for (const dependency of dependencies) {
    const result = await appendLivingMemoryLifecycleVersionUsing(transaction, {
      fixtureNamespace: options.fixtureNamespace,
      itemId: dependency.itemId,
      actorUserId,
      operationId,
      operation: "invalidate",
      nextState: "invalidated",
      changedAt,
    });
    if (!result) continue;
    invalidatedItemIds.push(result.itemId);
    await markDependentLivingMemoryProjectionsStaleUsing(transaction, {
      fixtureNamespace: options.fixtureNamespace,
      sourceAuthority: "living_memory",
      sourceId: result.itemId,
      sourceVersion: result.previousVersion,
      sourceContentHash: result.previousContentHash,
      operationId,
      changedAt,
    });
  }
  const [receipt] = await transaction
    .select()
    .from(operationReceipts)
    .where(eq(operationReceipts.id, operationId))
    .limit(1);
  if (!receipt) throw new ApplicationError("internal_failure");
  return {
    invalidatedItemIds,
    receipt: livingMemoryReceiptView(receipt, "created"),
  };
}
