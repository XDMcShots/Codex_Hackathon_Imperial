import { and, eq, inArray } from "drizzle-orm";

import {
  livingMemoryDependencies,
  livingMemoryItems,
  livingMemoryItemVersions,
  livingMemoryProjectionDependencies,
  livingMemoryProjections,
  livingMemoryProjectionVersions,
} from "@/server/data/schema";
import { ApplicationError } from "@/shared/contracts/application-error";
import type { LivingMemoryState } from "@/shared/contracts/living-memory";

import type { LivingMemoryTransaction } from "./living-memory-command-support";
import { hashLivingMemoryContent } from "./living-memory-policy";
import { invalidateLivingMemoryEnvelopePublicationsForProjectionUsing } from "./living-memory-support-envelope-publication-invalidation";

type LifecycleOperation = "reject" | "withdraw" | "invalidate" | "expire";

function lifecycleTimestamps(state: LivingMemoryState, changedAt: Date) {
  return {
    withdrawnAt: state === "withdrawn" ? changedAt : null,
    invalidatedAt: state === "invalidated" ? changedAt : null,
    expiredAt: state === "expired" ? changedAt : null,
  };
}

export async function appendLivingMemoryPromotionVersionUsing(
  transaction: LivingMemoryTransaction,
  input: Readonly<{
    fixtureNamespace: string;
    itemId: string;
    expectedVersion: number;
    actorUserId: string;
    operationId: string;
    changedAt: Date;
  }>,
) {
  const [item] = await transaction
    .select()
    .from(livingMemoryItems)
    .where(
      and(
        eq(livingMemoryItems.fixtureNamespace, input.fixtureNamespace),
        eq(livingMemoryItems.id, input.itemId),
      ),
    )
    .limit(1);
  if (!item) throw new ApplicationError("not_found");
  if (
    item.currentVersion !== input.expectedVersion ||
    item.currentState !== "provisional"
  ) {
    throw new ApplicationError("stale_version", {
      currentVersion: item.currentVersion,
      currentState: item.currentState,
    });
  }
  const [current] = await transaction
    .select()
    .from(livingMemoryItemVersions)
    .where(
      and(
        eq(livingMemoryItemVersions.itemId, item.id),
        eq(livingMemoryItemVersions.version, item.currentVersion),
      ),
    )
    .limit(1);
  if (!current) throw new ApplicationError("internal_failure");
  const dependencies = await transaction
    .select()
    .from(livingMemoryDependencies)
    .where(
      and(
        eq(livingMemoryDependencies.itemId, item.id),
        eq(livingMemoryDependencies.itemVersion, item.currentVersion),
      ),
    );
  const nextVersion = item.currentVersion + 1;
  const canonicalAtom = {
    statement: current.statement,
    supportImplication: current.supportImplication,
    memoryClass: current.memoryClass,
    sensitivity: current.sensitivity,
    assertionAuthority: current.assertionAuthority,
    timeHorizon: current.timeHorizon,
    confidencePermille: current.confidencePermille,
    sourceDiversity: current.sourceDiversity,
    purposes: current.purposes,
    consumers: current.consumers,
    providerExposure: current.providerExposure,
    reviewAt: current.reviewAt?.toISOString() ?? null,
    expiresAt: current.expiresAt?.toISOString() ?? null,
  };
  await transaction.insert(livingMemoryItemVersions).values({
    itemId: item.id,
    version: nextVersion,
    scope: current.scope,
    ownerUserId: current.ownerUserId,
    subjectUserId: current.subjectUserId,
    relationshipId: current.relationshipId,
    state: "active",
    ...canonicalAtom,
    reviewAt: current.reviewAt,
    expiresAt: current.expiresAt,
    contentHash: hashLivingMemoryContent({
      scope: current.scope,
      ownerUserId: current.ownerUserId,
      subjectUserId: current.subjectUserId,
      relationshipId: current.relationshipId,
      state: "active",
      atom: canonicalAtom,
    }),
    operation: "promote",
    operationId: input.operationId,
    versionOriginKind: "owner_direct",
    originPrivateModelRunId: null,
    createdByUserId: input.actorUserId,
    createdAt: input.changedAt,
    fixtureNamespace: input.fixtureNamespace,
  });
  if (dependencies.length > 0) {
    await transaction.insert(livingMemoryDependencies).values(
      dependencies.map((dependency) => ({
        itemId: item.id,
        itemVersion: nextVersion,
        sourceKind: dependency.sourceKind,
        sourceId: dependency.sourceId,
        sourceVersion: dependency.sourceVersion,
        sourceContentHash: dependency.sourceContentHash,
        sourceOwnerUserId: dependency.sourceOwnerUserId,
        relationshipId: dependency.relationshipId,
        role: dependency.role,
        fixtureNamespace: input.fixtureNamespace,
      })),
    );
  }
  await transaction
    .update(livingMemoryItems)
    .set({
      currentVersion: nextVersion,
      currentState: "active",
      updatedAt: input.changedAt,
    })
    .where(
      and(
        eq(livingMemoryItems.id, item.id),
        eq(livingMemoryItems.currentVersion, item.currentVersion),
      ),
    );
  return {
    itemId: item.id,
    previousVersion: item.currentVersion,
    previousContentHash: current.contentHash,
    nextVersion,
  };
}

export async function appendLivingMemoryLifecycleVersionUsing(
  transaction: LivingMemoryTransaction,
  input: Readonly<{
    fixtureNamespace: string;
    itemId: string;
    actorUserId: string;
    operationId: string;
    operation: LifecycleOperation;
    nextState: Extract<
      LivingMemoryState,
      "rejected" | "withdrawn" | "invalidated" | "expired"
    >;
    changedAt: Date;
  }>,
) {
  const [item] = await transaction
    .select()
    .from(livingMemoryItems)
    .where(
      and(
        eq(livingMemoryItems.fixtureNamespace, input.fixtureNamespace),
        eq(livingMemoryItems.id, input.itemId),
      ),
    )
    .limit(1);
  if (!item) throw new ApplicationError("not_found");
  if (item.currentState !== "active" && item.currentState !== "provisional") {
    return null;
  }

  const [current] = await transaction
    .select()
    .from(livingMemoryItemVersions)
    .where(
      and(
        eq(livingMemoryItemVersions.itemId, item.id),
        eq(livingMemoryItemVersions.version, item.currentVersion),
      ),
    )
    .limit(1);
  if (!current) throw new ApplicationError("internal_failure");
  const dependencies = await transaction
    .select()
    .from(livingMemoryDependencies)
    .where(
      and(
        eq(livingMemoryDependencies.itemId, item.id),
        eq(livingMemoryDependencies.itemVersion, item.currentVersion),
      ),
    );
  const nextVersion = item.currentVersion + 1;
  const nextSnapshot = {
    scope: current.scope,
    ownerUserId: current.ownerUserId,
    subjectUserId: current.subjectUserId,
    relationshipId: current.relationshipId,
    state: input.nextState,
    statement: current.statement,
    supportImplication: current.supportImplication,
    memoryClass: current.memoryClass,
    sensitivity: current.sensitivity,
    assertionAuthority: current.assertionAuthority,
    timeHorizon: current.timeHorizon,
    confidencePermille: current.confidencePermille,
    sourceDiversity: current.sourceDiversity,
    purposes: current.purposes,
    consumers: current.consumers,
    providerExposure: current.providerExposure,
    reviewAt: current.reviewAt,
    expiresAt: current.expiresAt,
  };
  const canonicalAtom = {
    statement: current.statement,
    supportImplication: current.supportImplication,
    memoryClass: current.memoryClass,
    sensitivity: current.sensitivity,
    assertionAuthority: current.assertionAuthority,
    timeHorizon: current.timeHorizon,
    confidencePermille: current.confidencePermille,
    sourceDiversity: current.sourceDiversity,
    purposes: current.purposes,
    consumers: current.consumers,
    providerExposure: current.providerExposure,
    reviewAt: current.reviewAt?.toISOString() ?? null,
    expiresAt: current.expiresAt?.toISOString() ?? null,
  };
  await transaction.insert(livingMemoryItemVersions).values({
    itemId: item.id,
    version: nextVersion,
    ...nextSnapshot,
    contentHash: hashLivingMemoryContent({
      scope: current.scope,
      ownerUserId: current.ownerUserId,
      subjectUserId: current.subjectUserId,
      relationshipId: current.relationshipId,
      state: input.nextState,
      atom: canonicalAtom,
    }),
    operation: input.operation,
    operationId: input.operationId,
    versionOriginKind: "owner_direct",
    originPrivateModelRunId: null,
    createdByUserId: input.actorUserId,
    createdAt: input.changedAt,
    fixtureNamespace: input.fixtureNamespace,
  });
  if (dependencies.length > 0) {
    await transaction.insert(livingMemoryDependencies).values(
      dependencies.map((dependency) => ({
        itemId: item.id,
        itemVersion: nextVersion,
        sourceKind: dependency.sourceKind,
        sourceId: dependency.sourceId,
        sourceVersion: dependency.sourceVersion,
        sourceContentHash: dependency.sourceContentHash,
        sourceOwnerUserId: dependency.sourceOwnerUserId,
        relationshipId: dependency.relationshipId,
        role: dependency.role,
        fixtureNamespace: input.fixtureNamespace,
      })),
    );
  }
  await transaction
    .update(livingMemoryItems)
    .set({
      currentVersion: nextVersion,
      currentState: input.nextState,
      updatedAt: input.changedAt,
      ...lifecycleTimestamps(input.nextState, input.changedAt),
    })
    .where(
      and(
        eq(livingMemoryItems.id, item.id),
        eq(livingMemoryItems.currentVersion, item.currentVersion),
      ),
    );
  return {
    itemId: item.id,
    previousVersion: item.currentVersion,
    previousContentHash: current.contentHash,
    nextVersion,
  };
}

export async function markDependentLivingMemoryProjectionsStaleUsing(
  transaction: LivingMemoryTransaction,
  input: Readonly<{
    fixtureNamespace: string;
    sourceAuthority:
      | "living_memory"
      | "legacy_personal_context"
      | "legacy_private_memory"
      | "legacy_shared_memory";
    sourceId: string;
    sourceVersion: number;
    sourceContentHash: string;
    operationId: string;
    changedAt: Date;
  }>,
) {
  const dependencyRows = await transaction
    .select({ projectionId: livingMemoryProjectionDependencies.projectionId })
    .from(livingMemoryProjectionDependencies)
    .innerJoin(
      livingMemoryProjections,
      and(
        eq(
          livingMemoryProjections.id,
          livingMemoryProjectionDependencies.projectionId,
        ),
        eq(
          livingMemoryProjections.currentVersion,
          livingMemoryProjectionDependencies.projectionVersion,
        ),
        eq(livingMemoryProjections.currentState, "current"),
      ),
    )
    .where(
      and(
        eq(
          livingMemoryProjectionDependencies.fixtureNamespace,
          input.fixtureNamespace,
        ),
        eq(
          livingMemoryProjectionDependencies.sourceAuthority,
          input.sourceAuthority,
        ),
        eq(livingMemoryProjectionDependencies.sourceId, input.sourceId),
        eq(
          livingMemoryProjectionDependencies.sourceVersion,
          input.sourceVersion,
        ),
        eq(
          livingMemoryProjectionDependencies.sourceContentHash,
          input.sourceContentHash,
        ),
      ),
    );
  const projectionIds = [
    ...new Set(dependencyRows.map((row) => row.projectionId)),
  ];
  if (projectionIds.length === 0) return 0;

  const projections = await transaction
    .select()
    .from(livingMemoryProjections)
    .where(
      and(
        eq(livingMemoryProjections.fixtureNamespace, input.fixtureNamespace),
        inArray(livingMemoryProjections.id, projectionIds),
        eq(livingMemoryProjections.currentState, "current"),
      ),
    );
  for (const projection of projections) {
    await markLivingMemoryProjectionStaleUsing(transaction, {
      fixtureNamespace: input.fixtureNamespace,
      projectionId: projection.id,
      operationId: input.operationId,
      changedAt: input.changedAt,
    });
  }
  return projections.length;
}

export async function markLivingMemoryProjectionStaleUsing(
  transaction: LivingMemoryTransaction,
  input: Readonly<{
    fixtureNamespace: string;
    projectionId: string;
    operationId: string;
    changedAt: Date;
  }>,
) {
  const [projection] = await transaction
    .select()
    .from(livingMemoryProjections)
    .where(
      and(
        eq(livingMemoryProjections.fixtureNamespace, input.fixtureNamespace),
        eq(livingMemoryProjections.id, input.projectionId),
      ),
    )
    .limit(1);
  if (!projection || projection.currentState === "stale") return false;
  const [current] = await transaction
    .select()
    .from(livingMemoryProjectionVersions)
    .where(
      and(
        eq(livingMemoryProjectionVersions.projectionId, projection.id),
        eq(livingMemoryProjectionVersions.version, projection.currentVersion),
      ),
    )
    .limit(1);
  if (!current) throw new ApplicationError("internal_failure");
  const nextVersion = projection.currentVersion + 1;
  await transaction.insert(livingMemoryProjectionVersions).values({
    projectionId: projection.id,
    version: nextVersion,
    state: "stale",
    snapshot: current.snapshot,
    contentHash: current.contentHash,
    operation: "mark_stale",
    operationId: input.operationId,
    createdAt: input.changedAt,
    fixtureNamespace: input.fixtureNamespace,
  });
  const updated = await transaction
    .update(livingMemoryProjections)
    .set({
      currentVersion: nextVersion,
      currentState: "stale",
      updatedAt: input.changedAt,
    })
    .where(
      and(
        eq(livingMemoryProjections.id, projection.id),
        eq(livingMemoryProjections.currentVersion, projection.currentVersion),
      ),
    )
    .returning({ id: livingMemoryProjections.id });
  if (updated.length !== 1) return false;
  await invalidateLivingMemoryEnvelopePublicationsForProjectionUsing(
    transaction,
    {
      fixtureNamespace: input.fixtureNamespace,
      projectionId: projection.id,
      projectionVersion: projection.currentVersion,
      projectionContentHash: current.contentHash,
      changedAt: input.changedAt,
    },
  );
  return true;
}

export async function markTargetLivingMemoryProjectionStaleUsing(
  transaction: LivingMemoryTransaction,
  input: Readonly<{
    fixtureNamespace: string;
    ownerUserId: string | null;
    relationshipId: string | null;
    operationId: string;
    changedAt: Date;
  }>,
) {
  const target = input.ownerUserId
    ? and(
        eq(livingMemoryProjections.kind, "personal_model"),
        eq(livingMemoryProjections.ownerUserId, input.ownerUserId),
      )
    : input.relationshipId
      ? and(
          eq(livingMemoryProjections.kind, "relationship_model"),
          eq(livingMemoryProjections.relationshipId, input.relationshipId),
        )
      : null;
  if (!target) throw new ApplicationError("invalid_request");
  const [projection] = await transaction
    .select({ id: livingMemoryProjections.id })
    .from(livingMemoryProjections)
    .where(
      and(
        eq(livingMemoryProjections.fixtureNamespace, input.fixtureNamespace),
        eq(livingMemoryProjections.currentState, "current"),
        target,
      ),
    )
    .limit(1);
  if (!projection) return false;
  await markLivingMemoryProjectionStaleUsing(transaction, {
    fixtureNamespace: input.fixtureNamespace,
    projectionId: projection.id,
    operationId: input.operationId,
    changedAt: input.changedAt,
  });
  return true;
}
