import { and, asc, eq, inArray, sql } from "drizzle-orm";

import {
  livingMemoryDependencies,
  livingMemoryItems,
  livingMemoryItemVersions,
  memoryProcessingAuthorities,
  relationshipParticipants,
  relationships,
} from "@/server/data/schema";
import { ApplicationError } from "@/shared/contracts/application-error";
import type {
  LivingMemoryAtom,
  LivingMemoryDependency,
  LivingMemoryVersionOrigin,
} from "@/shared/contracts/living-memory";

import type { LivingMemoryTransaction } from "./living-memory-command-support";
import { assertLivingMemorySourceAuthorityUsing } from "./living-memory-source-authority";

function atomFromVersion(
  version: typeof livingMemoryItemVersions.$inferSelect,
): LivingMemoryAtom {
  return {
    statement: version.statement,
    supportImplication: version.supportImplication,
    memoryClass: version.memoryClass,
    sensitivity: version.sensitivity,
    assertionAuthority: version.assertionAuthority,
    timeHorizon: version.timeHorizon,
    confidencePermille: version.confidencePermille,
    sourceDiversity: version.sourceDiversity,
    purposes: version.purposes,
    consumers: version.consumers,
    providerExposure: version.providerExposure,
    reviewAt: version.reviewAt?.toISOString() ?? null,
    expiresAt: version.expiresAt?.toISOString() ?? null,
  };
}

function dependencyFromRow(
  row: typeof livingMemoryDependencies.$inferSelect,
): LivingMemoryDependency {
  return {
    sourceKind: row.sourceKind,
    sourceId: row.sourceId,
    sourceVersion: row.sourceVersion,
    sourceContentHash: row.sourceContentHash,
    sourceOwnerUserId: row.sourceOwnerUserId,
    relationshipId: row.relationshipId,
    role: row.role,
  };
}

function versionOriginFromRow(
  version: typeof livingMemoryItemVersions.$inferSelect,
): LivingMemoryVersionOrigin {
  if (
    version.versionOriginKind === "owner_direct" &&
    version.originPrivateModelRunId === null &&
    version.originSharedModelRunId === null
  ) {
    return { kind: "owner_direct", privateModelRunId: null };
  }
  if (
    version.versionOriginKind === "private_model_extracted" &&
    version.originPrivateModelRunId &&
    version.originSharedModelRunId === null
  ) {
    return {
      kind: "private_model_extracted",
      privateModelRunId: version.originPrivateModelRunId,
    };
  }
  if (
    version.versionOriginKind === "shared_model_extracted" &&
    version.originPrivateModelRunId === null &&
    version.originSharedModelRunId
  ) {
    return {
      kind: "shared_model_extracted",
      privateModelRunId: null,
      sharedModelRunId: version.originSharedModelRunId,
    };
  }
  throw new ApplicationError("internal_failure");
}

export async function lockLivingMemoryRelationshipDecisionTargetUsing(
  transaction: LivingMemoryTransaction,
  input: Readonly<{
    fixtureNamespace: string;
    itemId: string;
  }>,
) {
  const [initialItem] = await transaction
    .select({ relationshipId: livingMemoryItems.relationshipId })
    .from(livingMemoryItems)
    .where(
      and(
        eq(livingMemoryItems.fixtureNamespace, input.fixtureNamespace),
        eq(livingMemoryItems.id, input.itemId),
      ),
    )
    .limit(1);
  if (!initialItem?.relationshipId) throw new ApplicationError("not_found");
  const relationshipId = initialItem.relationshipId;
  await transaction.execute(sql`
    select id from relationships
    where fixture_namespace = ${input.fixtureNamespace}
      and id = ${relationshipId}
    for update
  `);
  await transaction.execute(sql`
    select id from living_memory_items
    where fixture_namespace = ${input.fixtureNamespace}
      and id = ${input.itemId}
    for update
  `);
  return relationshipId;
}

export async function loadLivingMemoryRelationshipDecisionAuthorityUsing(
  transaction: LivingMemoryTransaction,
  input: Readonly<{
    fixtureNamespace: string;
    actorUserId: string;
    itemId: string;
    relationshipId: string;
    decision: "accept" | "decline";
    expectedItemVersion: number;
    expectedRelationshipVersion: number;
    now: Date;
  }>,
) {
  const relationshipId = input.relationshipId;

  const [relationship] = await transaction
    .select()
    .from(relationships)
    .where(
      and(
        eq(relationships.fixtureNamespace, input.fixtureNamespace),
        eq(relationships.id, relationshipId),
      ),
    )
    .limit(1);
  if (!relationship) throw new ApplicationError("not_found");
  if (relationship.version !== input.expectedRelationshipVersion) {
    throw new ApplicationError("stale_version", {
      currentVersion: relationship.version,
      currentState: relationship.status,
    });
  }
  if (input.decision === "accept" && relationship.status !== "linked") {
    throw new ApplicationError(
      relationship.status === "paused"
        ? "relationship_paused"
        : "relationship_unlinked",
    );
  }
  if (relationship.status === "unlinked") {
    throw new ApplicationError("relationship_unlinked");
  }

  const participants = await transaction
    .select()
    .from(relationshipParticipants)
    .where(
      and(
        eq(relationshipParticipants.fixtureNamespace, input.fixtureNamespace),
        eq(relationshipParticipants.relationshipId, relationshipId),
      ),
    )
    .orderBy(asc(relationshipParticipants.userId));
  const activeParticipants = participants.filter(
    (participant) => participant.accessEndedAt === null,
  );
  const actor = activeParticipants.find(
    (participant) => participant.userId === input.actorUserId,
  );
  if (!actor) throw new ApplicationError("not_found");
  if (activeParticipants.length !== 2) {
    throw new ApplicationError("invalid_transition");
  }

  const [item] = await transaction
    .select()
    .from(livingMemoryItems)
    .where(
      and(
        eq(livingMemoryItems.fixtureNamespace, input.fixtureNamespace),
        eq(livingMemoryItems.id, input.itemId),
        eq(livingMemoryItems.relationshipId, relationshipId),
      ),
    )
    .limit(1);
  if (!item) throw new ApplicationError("not_found");
  if (
    item.currentVersion !== input.expectedItemVersion ||
    item.currentState !== "provisional"
  ) {
    throw new ApplicationError("stale_version", {
      currentVersion: item.currentVersion,
      currentState: item.currentState,
    });
  }
  const [version] = await transaction
    .select()
    .from(livingMemoryItemVersions)
    .where(
      and(
        eq(livingMemoryItemVersions.itemId, item.id),
        eq(livingMemoryItemVersions.version, item.currentVersion),
      ),
    )
    .limit(1);
  if (
    !version ||
    version.scope !== "relationship" ||
    version.relationshipId !== relationshipId ||
    version.subjectUserId !== null ||
    version.memoryClass !== "relationship_support_pattern"
  ) {
    throw new ApplicationError("invalid_request");
  }
  const dependencies = await transaction
    .select()
    .from(livingMemoryDependencies)
    .where(
      and(
        eq(livingMemoryDependencies.itemId, item.id),
        eq(livingMemoryDependencies.itemVersion, item.currentVersion),
      ),
    );
  const atom = atomFromVersion(version);
  const dependencyViews = dependencies.map(dependencyFromRow);
  if (
    atom.expiresAt !== null &&
    Date.parse(atom.expiresAt) <= input.now.getTime()
  ) {
    throw new ApplicationError("invalid_transition");
  }
  if (
    input.decision === "accept" &&
    (atom.reviewAt === null || Date.parse(atom.reviewAt) <= input.now.getTime())
  ) {
    throw new ApplicationError("invalid_transition");
  }

  const authorities = await transaction
    .select()
    .from(memoryProcessingAuthorities)
    .where(
      and(
        eq(
          memoryProcessingAuthorities.fixtureNamespace,
          input.fixtureNamespace,
        ),
        inArray(
          memoryProcessingAuthorities.ownerUserId,
          activeParticipants.map((participant) => participant.userId),
        ),
      ),
    );
  const authorityByUser = new Map(
    authorities.map((authority) => [authority.ownerUserId, authority]),
  );
  if (
    input.decision === "accept" &&
    activeParticipants.some(
      (participant) =>
        authorityByUser.get(participant.userId)?.currentState !== "granted",
    )
  ) {
    throw new ApplicationError("consent_required");
  }
  if (input.decision === "accept") {
    await assertLivingMemorySourceAuthorityUsing(transaction, {
      fixtureNamespace: input.fixtureNamespace,
      target: {
        scope: "relationship",
        ownerUserId: null,
        subjectUserId: null,
        relationshipId,
      },
      dependencies: dependencyViews,
      now: input.now,
    });
  }
  return {
    relationship,
    relationshipId,
    participants: activeParticipants,
    actor,
    item,
    versionOrigin: versionOriginFromRow(version),
    atom,
    dependencies: dependencyViews,
    authorityByUser,
    actorAuthority: authorityByUser.get(input.actorUserId) ?? null,
  } as const;
}
