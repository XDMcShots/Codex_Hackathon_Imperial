import { createHash } from "node:crypto";

import { and, eq } from "drizzle-orm";

import type { EmorapyDatabase } from "@/server/data/database";
import {
  livingMemoryItems,
  livingMemoryItemVersions,
  sharedLivingMemoryCandidates,
} from "@/server/data/schema";
import type { LivingMemoryDependency } from "@/shared/contracts/living-memory";

import type { createLivingMemoryItemService } from "./living-memory-item-service";
import type { SharedLivingMemoryCheckpointSource } from "./living-memory-shared-learning-checkpoint";
import {
  classifyRelationshipMemoryCandidate,
  relationshipMemoryCandidateIdentity,
  type RelationshipMemoryLearningCandidate,
} from "./living-memory-shared-learning-policy";

type Transaction = Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];
type Options = Readonly<{
  fixtureNamespace: string;
  items: Pick<
    ReturnType<typeof createLivingMemoryItemService>,
    "createInTransaction"
  >;
  createId: () => string;
}>;

function sha256(value: unknown) {
  return createHash("sha256")
    .update(JSON.stringify(value), "utf8")
    .digest("hex");
}

function materializationKey(runId: string) {
  return `memd1b_${runId.replaceAll("-", "")}`;
}

async function knownRelationshipIdentitiesUsing(
  transaction: Transaction,
  fixtureNamespace: string,
  relationshipId: string,
) {
  const rows = await transaction
    .select({
      statement: livingMemoryItemVersions.statement,
      supportImplication: livingMemoryItemVersions.supportImplication,
    })
    .from(livingMemoryItemVersions)
    .innerJoin(
      livingMemoryItems,
      eq(livingMemoryItems.id, livingMemoryItemVersions.itemId),
    )
    .where(
      and(
        eq(livingMemoryItems.fixtureNamespace, fixtureNamespace),
        eq(livingMemoryItems.relationshipId, relationshipId),
        eq(
          livingMemoryItemVersions.memoryClass,
          "relationship_support_pattern",
        ),
      ),
    );
  return new Set(rows.map((row) => relationshipMemoryCandidateIdentity(row)));
}

export async function materializeRelationshipMemoryCandidateUsing(
  transaction: Transaction,
  options: Options,
  input: Readonly<{
    actorUserId: string;
    relationshipId: string;
    runId: string;
    candidate: RelationshipMemoryLearningCandidate;
    sources: readonly SharedLivingMemoryCheckpointSource[];
    participantUserIds: readonly string[];
    participantDisplayNames: readonly string[];
    completedAt: Date;
  }>,
) {
  const knownIdentities = await knownRelationshipIdentitiesUsing(
    transaction,
    options.fixtureNamespace,
    input.relationshipId,
  );
  const decision = classifyRelationshipMemoryCandidate({
    candidate: input.candidate,
    sources: input.sources,
    participantUserIds: input.participantUserIds,
    participantDisplayNames: input.participantDisplayNames,
    duplicateIdentity: knownIdentities.has(
      relationshipMemoryCandidateIdentity(input.candidate),
    ),
    now: input.completedAt,
  });
  const sourceByProviderId = new Map(
    input.sources.map((source) => [source.providerSourceId, source]),
  );
  let resultingItemId: string | null = null;

  if (
    decision.decision === "materialized" &&
    decision.confidencePermille !== null &&
    decision.reviewAt !== null
  ) {
    const dependencies: LivingMemoryDependency[] =
      input.candidate.sourceIds.map((sourceId, index) => {
        const source = sourceByProviderId.get(sourceId)!;
        return {
          sourceKind: "room_message",
          sourceId: source.id,
          sourceVersion: source.version,
          sourceContentHash: source.contentHash,
          sourceOwnerUserId: source.authorUserId,
          relationshipId: input.relationshipId,
          role: index === 0 ? "primary_source" : "corroborating_source",
        };
      });
    const created = await options.items.createInTransaction(
      transaction,
      input.actorUserId,
      {
        target: {
          scope: "relationship",
          ownerUserId: null,
          subjectUserId: null,
          relationshipId: input.relationshipId,
        },
        state: "provisional",
        versionOrigin: {
          kind: "shared_model_extracted",
          privateModelRunId: null,
          sharedModelRunId: input.runId,
        },
        atom: {
          statement: input.candidate.statement,
          supportImplication: input.candidate.supportImplication,
          memoryClass: "relationship_support_pattern",
          sensitivity: input.candidate.sensitivity,
          assertionAuthority: "provisional_inference",
          timeHorizon: "semantic",
          confidencePermille: decision.confidencePermille,
          sourceDiversity: dependencies.length,
          purposes: [
            "relationship_model_maintenance",
            "shared_support_adaptation",
          ],
          consumers: [
            "relationship_model_compiler",
            "shared_relationship_support_compiler",
            "relationship_support_advisor",
          ],
          providerExposure: "eligible",
          reviewAt: decision.reviewAt,
          expiresAt: null,
        },
        dependencies,
        idempotencyKey: materializationKey(input.runId),
      },
    );
    resultingItemId = created.item.id;
  }

  await transaction.insert(sharedLivingMemoryCandidates).values({
    runId: input.runId,
    ordinal: 0,
    relationshipId: input.relationshipId,
    statement: input.candidate.statement,
    supportImplication: input.candidate.supportImplication,
    sourceIds: input.candidate.sourceIds,
    subjectKind: input.candidate.subjectKind,
    sensitivity: input.candidate.sensitivity,
    stability: input.candidate.stability,
    conflictStatus: input.candidate.conflictStatus,
    confidenceBand: input.candidate.confidenceBand,
    decision: decision.decision,
    decisionReason: decision.reason,
    resultingItemId,
    contentHash: sha256({ candidate: input.candidate, decision }),
    createdAt: input.completedAt,
    fixtureNamespace: options.fixtureNamespace,
  });
  return { decision, resultingItemId } as const;
}
