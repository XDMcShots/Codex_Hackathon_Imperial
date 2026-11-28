import { randomUUID } from "node:crypto";

import { and, asc, eq, inArray } from "drizzle-orm";

import {
  livingMemoryEnvelopeGenerationAttempts,
  livingMemoryEnvelopeGenerationLanes,
  livingMemoryEnvelopeGenerationSets,
  livingMemoryEnvelopePublicationPointers,
  livingMemoryEnvelopePublicationVersions,
} from "@/server/data/schema";
import { ApplicationError } from "@/shared/contracts/application-error";

import type { LivingMemoryTransaction } from "./living-memory-command-support";

export type LivingMemoryEnvelopePublicationInvalidationReason =
  | "projection_replaced"
  | "authority_stale"
  | "relationship_unavailable"
  | "validity_expired"
  | "current_drift";

export async function invalidateLivingMemoryEnvelopePublicationPointerUsing(
  transaction: LivingMemoryTransaction,
  input: Readonly<{
    fixtureNamespace: string;
    relationshipId: string;
    expectedPublicationVersionId: string;
    reason: LivingMemoryEnvelopePublicationInvalidationReason;
    changedAt: Date;
    createId?: () => string;
  }>,
) {
  const [pointer] = await transaction
    .select()
    .from(livingMemoryEnvelopePublicationPointers)
    .where(
      and(
        eq(
          livingMemoryEnvelopePublicationPointers.fixtureNamespace,
          input.fixtureNamespace,
        ),
        eq(
          livingMemoryEnvelopePublicationPointers.relationshipId,
          input.relationshipId,
        ),
        eq(
          livingMemoryEnvelopePublicationPointers.publicationVersionId,
          input.expectedPublicationVersionId,
        ),
        eq(livingMemoryEnvelopePublicationPointers.state, "current"),
      ),
    )
    .limit(1)
    .for("update");
  if (!pointer) return false;

  const invalidationVersionId = (input.createId ?? randomUUID)();
  const nextVersion = pointer.publicationVersion + 1;
  await transaction.insert(livingMemoryEnvelopePublicationVersions).values({
    id: invalidationVersionId,
    relationshipId: pointer.relationshipId,
    version: nextVersion,
    previousVersionId: pointer.publicationVersionId,
    generationSetId: pointer.generationSetId,
    kind: "invalidated",
    invalidationReason: input.reason,
    createdAt: input.changedAt,
    fixtureNamespace: input.fixtureNamespace,
  });
  const updated = await transaction
    .update(livingMemoryEnvelopePublicationPointers)
    .set({
      publicationVersionId: invalidationVersionId,
      publicationVersion: nextVersion,
      state: "invalidated",
      updatedAt: input.changedAt,
    })
    .where(
      and(
        eq(
          livingMemoryEnvelopePublicationPointers.fixtureNamespace,
          input.fixtureNamespace,
        ),
        eq(
          livingMemoryEnvelopePublicationPointers.relationshipId,
          pointer.relationshipId,
        ),
        eq(
          livingMemoryEnvelopePublicationPointers.publicationVersionId,
          pointer.publicationVersionId,
        ),
        eq(livingMemoryEnvelopePublicationPointers.state, "current"),
      ),
    )
    .returning({
      relationshipId: livingMemoryEnvelopePublicationPointers.relationshipId,
    });
  if (updated.length !== 1) throw new ApplicationError("stale_version");
  return true;
}

export async function invalidateLivingMemoryEnvelopePublicationsForProjectionUsing(
  transaction: LivingMemoryTransaction,
  input: Readonly<{
    fixtureNamespace: string;
    projectionId: string;
    projectionVersion: number;
    projectionContentHash: string;
    changedAt: Date;
    createId?: () => string;
  }>,
) {
  const noncurrentSets = await transaction
    .select({
      generationSetId: livingMemoryEnvelopeGenerationSets.id,
      setState: livingMemoryEnvelopeGenerationSets.state,
      matchedLaneId: livingMemoryEnvelopeGenerationLanes.id,
      matchedLaneState: livingMemoryEnvelopeGenerationLanes.state,
    })
    .from(livingMemoryEnvelopeGenerationSets)
    .innerJoin(
      livingMemoryEnvelopeGenerationLanes,
      eq(
        livingMemoryEnvelopeGenerationLanes.generationSetId,
        livingMemoryEnvelopeGenerationSets.id,
      ),
    )
    .where(
      and(
        eq(
          livingMemoryEnvelopeGenerationSets.fixtureNamespace,
          input.fixtureNamespace,
        ),
        inArray(livingMemoryEnvelopeGenerationSets.state, [
          "preparing",
          "complete_unpublished",
        ]),
        eq(
          livingMemoryEnvelopeGenerationLanes.fixtureNamespace,
          input.fixtureNamespace,
        ),
        eq(
          livingMemoryEnvelopeGenerationLanes.projectionId,
          input.projectionId,
        ),
        eq(
          livingMemoryEnvelopeGenerationLanes.projectionVersion,
          input.projectionVersion,
        ),
        eq(
          livingMemoryEnvelopeGenerationLanes.projectionContentHash,
          input.projectionContentHash,
        ),
      ),
    )
    .orderBy(asc(livingMemoryEnvelopeGenerationSets.id))
    .for("update");

  for (const candidate of noncurrentSets) {
    const attempts = await transaction
      .select()
      .from(livingMemoryEnvelopeGenerationAttempts)
      .where(
        and(
          eq(
            livingMemoryEnvelopeGenerationAttempts.fixtureNamespace,
            input.fixtureNamespace,
          ),
          eq(
            livingMemoryEnvelopeGenerationAttempts.generationSetId,
            candidate.generationSetId,
          ),
        ),
      )
      .orderBy(asc(livingMemoryEnvelopeGenerationAttempts.laneId))
      .for("update");
    const hasDispatched = attempts.some(
      (attempt) => attempt.state === "dispatched",
    );
    for (const attempt of attempts) {
      if (attempt.state === "dispatched") {
        await transaction
          .update(livingMemoryEnvelopeGenerationAttempts)
          .set({
            state: "delivery_unknown",
            terminalReason: "delivery_unknown",
            updatedAt: input.changedAt,
            completedAt: input.changedAt,
          })
          .where(eq(livingMemoryEnvelopeGenerationAttempts.id, attempt.id));
        await transaction
          .update(livingMemoryEnvelopeGenerationLanes)
          .set({
            state: "delivery_unknown",
            terminalReason: "delivery_unknown",
            updatedAt: input.changedAt,
            completedAt: input.changedAt,
          })
          .where(eq(livingMemoryEnvelopeGenerationLanes.id, attempt.laneId));
      } else if (
        attempt.state === "reserved" ||
        attempt.state === "dispatch_authorized"
      ) {
        await transaction
          .update(livingMemoryEnvelopeGenerationAttempts)
          .set({
            state: "failed_before_dispatch",
            terminalReason: "dependency_stale",
            updatedAt: input.changedAt,
            completedAt: input.changedAt,
          })
          .where(eq(livingMemoryEnvelopeGenerationAttempts.id, attempt.id));
        await transaction
          .update(livingMemoryEnvelopeGenerationLanes)
          .set({
            state: "terminal_failed",
            terminalReason: "dependency_stale",
            updatedAt: input.changedAt,
            completedAt: input.changedAt,
          })
          .where(eq(livingMemoryEnvelopeGenerationLanes.id, attempt.laneId));
      }
    }
    if (
      candidate.matchedLaneState === "pending" &&
      !attempts.some((attempt) => attempt.laneId === candidate.matchedLaneId)
    ) {
      await transaction
        .update(livingMemoryEnvelopeGenerationLanes)
        .set({
          state: "terminal_failed",
          terminalReason: "dependency_stale",
          updatedAt: input.changedAt,
          completedAt: input.changedAt,
        })
        .where(
          eq(livingMemoryEnvelopeGenerationLanes.id, candidate.matchedLaneId),
        );
    } else if (candidate.matchedLaneState === "generated_complete") {
      await transaction
        .update(livingMemoryEnvelopeGenerationLanes)
        .set({
          state: "terminal_failed",
          terminalReason: "dependency_stale",
          updatedAt: input.changedAt,
          completedAt: input.changedAt,
        })
        .where(
          eq(livingMemoryEnvelopeGenerationLanes.id, candidate.matchedLaneId),
        );
    }
    await transaction
      .update(livingMemoryEnvelopeGenerationSets)
      .set({
        state: hasDispatched ? "delivery_unknown" : "terminal_failed",
        terminalReason: hasDispatched ? "delivery_unknown" : "dependency_stale",
        updatedAt: input.changedAt,
        completedAt: input.changedAt,
      })
      .where(
        and(
          eq(livingMemoryEnvelopeGenerationSets.id, candidate.generationSetId),
          inArray(livingMemoryEnvelopeGenerationSets.state, [
            "preparing",
            "complete_unpublished",
          ]),
        ),
      );
  }

  const candidates = await transaction
    .select({
      relationshipId: livingMemoryEnvelopePublicationPointers.relationshipId,
      publicationVersionId:
        livingMemoryEnvelopePublicationPointers.publicationVersionId,
    })
    .from(livingMemoryEnvelopePublicationPointers)
    .innerJoin(
      livingMemoryEnvelopeGenerationLanes,
      eq(
        livingMemoryEnvelopeGenerationLanes.generationSetId,
        livingMemoryEnvelopePublicationPointers.generationSetId,
      ),
    )
    .where(
      and(
        eq(
          livingMemoryEnvelopePublicationPointers.fixtureNamespace,
          input.fixtureNamespace,
        ),
        eq(livingMemoryEnvelopePublicationPointers.state, "current"),
        eq(
          livingMemoryEnvelopeGenerationLanes.fixtureNamespace,
          input.fixtureNamespace,
        ),
        eq(
          livingMemoryEnvelopeGenerationLanes.projectionId,
          input.projectionId,
        ),
        eq(
          livingMemoryEnvelopeGenerationLanes.projectionVersion,
          input.projectionVersion,
        ),
        eq(
          livingMemoryEnvelopeGenerationLanes.projectionContentHash,
          input.projectionContentHash,
        ),
      ),
    )
    .orderBy(asc(livingMemoryEnvelopePublicationPointers.relationshipId));

  let invalidatedCount = 0;
  for (const candidate of candidates) {
    if (
      await invalidateLivingMemoryEnvelopePublicationPointerUsing(transaction, {
        fixtureNamespace: input.fixtureNamespace,
        relationshipId: candidate.relationshipId,
        expectedPublicationVersionId: candidate.publicationVersionId,
        reason: "projection_replaced",
        changedAt: input.changedAt,
        ...(input.createId ? { createId: input.createId } : {}),
      })
    ) {
      invalidatedCount += 1;
    }
  }
  return invalidatedCount;
}
