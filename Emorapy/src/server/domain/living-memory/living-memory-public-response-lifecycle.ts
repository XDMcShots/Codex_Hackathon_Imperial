import { and, asc, eq, inArray, isNull } from "drizzle-orm";

import {
  aiInterventionDependencies,
  aiInterventions,
  decisionCoreManifestItems,
  livingMemoryPublicResponseRuns,
  livingMemoryPublicResponseSources,
  roomMessageExactContextDependencies,
  roomMessages,
} from "@/server/data/schema";

import type { LivingMemoryTransaction } from "./living-memory-command-support";

export type LivingMemoryPublicResponseInvalidationResult = Readonly<{
  invalidatedRunIds: readonly string[];
  invalidatedInterventionIds: readonly string[];
  invalidatedMessageIds: readonly string[];
}>;

const emptyResult: LivingMemoryPublicResponseInvalidationResult = Object.freeze(
  {
    invalidatedRunIds: Object.freeze([]),
    invalidatedInterventionIds: Object.freeze([]),
    invalidatedMessageIds: Object.freeze([]),
  },
);

async function discoverDisplayedAiClosureUsing(
  transaction: LivingMemoryTransaction,
  input: Readonly<{
    fixtureNamespace: string;
    rootMessageIds: readonly string[];
  }>,
) {
  const affected = new Set(input.rootMessageIds);
  let frontier = [...input.rootMessageIds];

  while (frontier.length > 0) {
    const exactDependents = await transaction
      .select({ messageId: aiInterventions.displayMessageId })
      .from(roomMessageExactContextDependencies)
      .innerJoin(
        aiInterventions,
        and(
          eq(
            aiInterventions.fixtureNamespace,
            roomMessageExactContextDependencies.fixtureNamespace,
          ),
          eq(
            aiInterventions.caseId,
            roomMessageExactContextDependencies.caseId,
          ),
          eq(
            aiInterventions.displayMessageId,
            roomMessageExactContextDependencies.dependentMessageId,
          ),
        ),
      )
      .where(
        and(
          eq(
            roomMessageExactContextDependencies.fixtureNamespace,
            input.fixtureNamespace,
          ),
          inArray(
            roomMessageExactContextDependencies.dependencyMessageId,
            frontier,
          ),
          eq(aiInterventions.status, "displayed"),
          isNull(aiInterventions.invalidatedAt),
        ),
      );
    const manifestDependents = await transaction
      .select({ messageId: aiInterventions.displayMessageId })
      .from(decisionCoreManifestItems)
      .innerJoin(
        aiInterventions,
        eq(aiInterventions.manifestId, decisionCoreManifestItems.manifestId),
      )
      .where(
        and(
          eq(aiInterventions.fixtureNamespace, input.fixtureNamespace),
          inArray(decisionCoreManifestItems.roomMessageId, frontier),
          eq(aiInterventions.status, "displayed"),
          isNull(aiInterventions.invalidatedAt),
        ),
      );
    const next = [...exactDependents, ...manifestDependents]
      .flatMap((row) => (row.messageId ? [row.messageId] : []))
      .filter((messageId) => !affected.has(messageId));
    for (const messageId of next) affected.add(messageId);
    frontier = [...new Set(next)].sort();
  }

  return [...affected].sort();
}

export async function invalidateLivingMemoryPublicResponseClosureUsing(
  transaction: LivingMemoryTransaction,
  input: Readonly<{
    fixtureNamespace: string;
    rootMessageIds: readonly string[];
    operationId: string;
    changedAt: Date;
  }>,
): Promise<LivingMemoryPublicResponseInvalidationResult> {
  if (input.rootMessageIds.length === 0) return emptyResult;
  const discoveredMessageIds = await discoverDisplayedAiClosureUsing(
    transaction,
    input,
  );
  const interventions = await transaction
    .select({
      id: aiInterventions.id,
      displayMessageId: aiInterventions.displayMessageId,
    })
    .from(aiInterventions)
    .where(
      and(
        eq(aiInterventions.fixtureNamespace, input.fixtureNamespace),
        inArray(aiInterventions.displayMessageId, discoveredMessageIds),
        eq(aiInterventions.status, "displayed"),
        isNull(aiInterventions.invalidatedAt),
      ),
    )
    .orderBy(asc(aiInterventions.id))
    .for("update");
  const interventionIds = interventions.map((row) => row.id);
  const messageIds = interventions.flatMap((row) =>
    row.displayMessageId ? [row.displayMessageId] : [],
  );
  if (interventionIds.length === 0) return emptyResult;

  const runs = await transaction
    .select({ id: livingMemoryPublicResponseRuns.id })
    .from(livingMemoryPublicResponseRuns)
    .where(
      and(
        eq(
          livingMemoryPublicResponseRuns.fixtureNamespace,
          input.fixtureNamespace,
        ),
        inArray(livingMemoryPublicResponseRuns.interventionId, interventionIds),
        eq(livingMemoryPublicResponseRuns.state, "published"),
        isNull(livingMemoryPublicResponseRuns.invalidatedAt),
      ),
    )
    .orderBy(asc(livingMemoryPublicResponseRuns.id))
    .for("update");
  const runIds = runs.map((row) => row.id);

  await transaction
    .update(aiInterventionDependencies)
    .set({
      invalidatedAt: input.changedAt,
      invalidatedByOperationId: input.operationId,
    })
    .where(
      and(
        inArray(aiInterventionDependencies.interventionId, interventionIds),
        isNull(aiInterventionDependencies.invalidatedAt),
      ),
    );
  await transaction
    .update(aiInterventions)
    .set({
      status: "invalidated",
      invalidatedAt: input.changedAt,
      invalidatedByOperationId: input.operationId,
    })
    .where(
      and(
        inArray(aiInterventions.id, interventionIds),
        eq(aiInterventions.status, "displayed"),
        isNull(aiInterventions.invalidatedAt),
      ),
    );
  await transaction
    .update(roomMessages)
    .set({
      invalidatedAt: input.changedAt,
      invalidatedByOperationId: input.operationId,
    })
    .where(
      and(
        inArray(roomMessages.id, messageIds),
        isNull(roomMessages.invalidatedAt),
      ),
    );
  if (runIds.length > 0) {
    await transaction
      .update(livingMemoryPublicResponseRuns)
      .set({
        state: "invalidated",
        terminalReason: "dependency_or_authority_stale",
        updatedAt: input.changedAt,
        invalidatedAt: input.changedAt,
      })
      .where(
        and(
          inArray(livingMemoryPublicResponseRuns.id, runIds),
          eq(livingMemoryPublicResponseRuns.state, "published"),
          isNull(livingMemoryPublicResponseRuns.invalidatedAt),
        ),
      );
  }

  return Object.freeze({
    invalidatedRunIds: Object.freeze(runIds),
    invalidatedInterventionIds: Object.freeze(interventionIds),
    invalidatedMessageIds: Object.freeze(messageIds),
  });
}

export async function invalidateLivingMemoryPublicResponsesForSharedMemoryUsing(
  transaction: LivingMemoryTransaction,
  input: Readonly<{
    fixtureNamespace: string;
    relationshipId: string;
    itemId: string;
    itemVersion: number;
    operationId: string;
    changedAt: Date;
  }>,
) {
  const roots = await transaction
    .select({ displayMessageId: aiInterventions.displayMessageId })
    .from(livingMemoryPublicResponseSources)
    .innerJoin(
      livingMemoryPublicResponseRuns,
      eq(
        livingMemoryPublicResponseRuns.id,
        livingMemoryPublicResponseSources.runId,
      ),
    )
    .innerJoin(
      aiInterventions,
      eq(aiInterventions.id, livingMemoryPublicResponseRuns.interventionId),
    )
    .where(
      and(
        eq(
          livingMemoryPublicResponseSources.fixtureNamespace,
          input.fixtureNamespace,
        ),
        eq(livingMemoryPublicResponseSources.sharedMemoryItemId, input.itemId),
        eq(livingMemoryPublicResponseSources.sourceVersion, input.itemVersion),
        eq(livingMemoryPublicResponseSources.lane, "governed_shared"),
        eq(
          livingMemoryPublicResponseRuns.fixtureNamespace,
          input.fixtureNamespace,
        ),
        eq(livingMemoryPublicResponseRuns.relationshipId, input.relationshipId),
        eq(livingMemoryPublicResponseRuns.state, "published"),
        isNull(livingMemoryPublicResponseRuns.invalidatedAt),
        eq(aiInterventions.fixtureNamespace, input.fixtureNamespace),
        eq(aiInterventions.status, "displayed"),
        isNull(aiInterventions.invalidatedAt),
      ),
    );
  const rootMessageIds = roots.flatMap((root) =>
    root.displayMessageId ? [root.displayMessageId] : [],
  );
  return invalidateLivingMemoryPublicResponseClosureUsing(transaction, {
    fixtureNamespace: input.fixtureNamespace,
    rootMessageIds: [...new Set(rootMessageIds)].sort(),
    operationId: input.operationId,
    changedAt: input.changedAt,
  });
}

export async function invalidateLivingMemoryPublicResponseRunsForRelationshipUsing(
  transaction: LivingMemoryTransaction,
  input: Readonly<{
    fixtureNamespace: string;
    relationshipId: string;
    operationId: string;
    changedAt: Date;
  }>,
) {
  const runs = await transaction
    .select({ id: livingMemoryPublicResponseRuns.id })
    .from(livingMemoryPublicResponseRuns)
    .where(
      and(
        eq(
          livingMemoryPublicResponseRuns.fixtureNamespace,
          input.fixtureNamespace,
        ),
        eq(livingMemoryPublicResponseRuns.relationshipId, input.relationshipId),
        eq(livingMemoryPublicResponseRuns.state, "published"),
        isNull(livingMemoryPublicResponseRuns.invalidatedAt),
      ),
    )
    .orderBy(asc(livingMemoryPublicResponseRuns.id))
    .for("update");
  const runIds = runs.map((run) => run.id);
  if (runIds.length > 0) {
    await transaction
      .update(livingMemoryPublicResponseRuns)
      .set({
        state: "invalidated",
        terminalReason: "dependency_or_authority_stale",
        updatedAt: input.changedAt,
        invalidatedAt: input.changedAt,
      })
      .where(
        and(
          inArray(livingMemoryPublicResponseRuns.id, runIds),
          eq(livingMemoryPublicResponseRuns.state, "published"),
          isNull(livingMemoryPublicResponseRuns.invalidatedAt),
        ),
      );
  }
  return Object.freeze({ invalidatedRunIds: Object.freeze(runIds) });
}
