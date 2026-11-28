import { and, asc, eq, inArray, isNull } from "drizzle-orm";

import type { EmorapyDatabase } from "@/server/data/database";
import {
  repairCases,
  roomDomainEvents,
  sharedFrameMemoryDependencies,
  sharedFrames,
} from "@/server/data/schema";
import { invalidatePendingAgreementsForFramesUsing } from "@/server/domain/room/agreement-invalidation";
import type { SharedMemoryTarget } from "@/shared/contracts/memory";

type Transaction = Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];

export async function invalidateFramesForSharedMemoryChange(
  transaction: Transaction,
  input: Readonly<{
    fixtureNamespace: string;
    relationshipId: string;
    originCaseId: string;
    target: SharedMemoryTarget;
    operationId: string;
    changedAt: Date;
    createId: () => string;
    frameEffect:
      | Readonly<{ kind: "all" }>
      | Readonly<{
          kind: "dependency";
          itemId: string;
          itemVersion: number;
        }>
      | Readonly<{ kind: "none" }>;
  }>,
) {
  const durable = input.target !== "case_limited_perspective";
  const cases = await transaction
    .select({ id: repairCases.id, version: repairCases.version })
    .from(repairCases)
    .where(
      and(
        eq(repairCases.fixtureNamespace, input.fixtureNamespace),
        eq(repairCases.relationshipId, input.relationshipId),
        eq(repairCases.status, "room_active"),
        durable ? undefined : eq(repairCases.id, input.originCaseId),
      ),
    )
    .orderBy(asc(repairCases.id))
    .for("update");
  if (cases.length === 0) return { invalidatedFrameCount: 0, caseCount: 0 };
  const caseIds = cases.map((row) => row.id);
  const frames =
    input.frameEffect.kind === "none"
      ? []
      : input.frameEffect.kind === "all"
        ? await transaction
            .select({ id: sharedFrames.id })
            .from(sharedFrames)
            .where(
              and(
                eq(sharedFrames.fixtureNamespace, input.fixtureNamespace),
                eq(sharedFrames.status, "current"),
                inArray(sharedFrames.caseId, caseIds),
              ),
            )
        : await transaction
            .selectDistinct({ id: sharedFrames.id })
            .from(sharedFrames)
            .innerJoin(
              sharedFrameMemoryDependencies,
              and(
                eq(sharedFrameMemoryDependencies.frameId, sharedFrames.id),
                eq(
                  sharedFrameMemoryDependencies.itemId,
                  input.frameEffect.itemId,
                ),
                eq(
                  sharedFrameMemoryDependencies.itemVersion,
                  input.frameEffect.itemVersion,
                ),
                isNull(sharedFrameMemoryDependencies.invalidatedAt),
              ),
            )
            .where(
              and(
                eq(sharedFrames.fixtureNamespace, input.fixtureNamespace),
                eq(sharedFrames.status, "current"),
                inArray(sharedFrames.caseId, caseIds),
              ),
            );
  const frameIds = frames.map((frame) => frame.id);
  if (frameIds.length > 0 && input.frameEffect.kind === "dependency") {
    await transaction
      .update(sharedFrameMemoryDependencies)
      .set({
        invalidatedAt: input.changedAt,
        invalidatedByOperationId: input.operationId,
      })
      .where(
        and(
          inArray(sharedFrameMemoryDependencies.frameId, frameIds),
          eq(sharedFrameMemoryDependencies.itemId, input.frameEffect.itemId),
          eq(
            sharedFrameMemoryDependencies.itemVersion,
            input.frameEffect.itemVersion,
          ),
          isNull(sharedFrameMemoryDependencies.invalidatedAt),
        ),
      );
  }
  if (frameIds.length > 0) {
    await invalidatePendingAgreementsForFramesUsing(transaction, {
      fixtureNamespace: input.fixtureNamespace,
      frameIds,
      operationId: input.operationId,
      changedAt: input.changedAt,
    });
    await transaction
      .update(sharedFrames)
      .set({
        status: "invalidated",
        invalidatedAt: input.changedAt,
        invalidatedByOperationId: input.operationId,
      })
      .where(
        and(
          inArray(sharedFrames.id, frameIds),
          eq(sharedFrames.status, "current"),
          eq(sharedFrames.fixtureNamespace, input.fixtureNamespace),
        ),
      );
  }
  for (const caseRow of cases) {
    const nextVersion = caseRow.version + 1;
    await transaction
      .update(repairCases)
      .set({ version: nextVersion, updatedAt: input.changedAt })
      .where(
        and(
          eq(repairCases.id, caseRow.id),
          eq(repairCases.version, caseRow.version),
          eq(repairCases.status, "room_active"),
          eq(repairCases.fixtureNamespace, input.fixtureNamespace),
        ),
      );
    await transaction.insert(roomDomainEvents).values({
      id: input.createId(),
      caseId: caseRow.id,
      invalidationOperationId: input.operationId,
      eventType: "room_shared_memory.changed",
      roomVersion: nextVersion,
      createdAt: input.changedAt,
      fixtureNamespace: input.fixtureNamespace,
    });
  }
  return { invalidatedFrameCount: frameIds.length, caseCount: cases.length };
}
