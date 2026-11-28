import { createHash } from "node:crypto";

import { and, eq, inArray } from "drizzle-orm";

import type { EmorapyDatabase } from "@/server/data/database";
import {
  livingMemoryItems,
  livingMemoryItemVersions,
  livingMemoryLearningCandidates,
} from "@/server/data/schema";
import { ApplicationError } from "@/shared/contracts/application-error";
import type { LivingMemoryDependency } from "@/shared/contracts/living-memory";

import type { createLivingMemoryItemService } from "./living-memory-item-service";
import type { LivingMemoryLearningExactSource } from "./living-memory-learning-checkpoint";
import {
  classifyLivingMemoryLearningCandidate,
  livingMemoryLearningCandidateIdentity,
  type LivingMemoryLearningCandidate,
} from "./living-memory-learning-policy";

type Transaction = Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];
type Options = Readonly<{
  fixtureNamespace: string;
  items: Pick<
    ReturnType<typeof createLivingMemoryItemService>,
    "createInTransaction"
  >;
  createId: () => string;
}>;
type Input = Readonly<{
  ownerUserId: string;
  runId: string;
  candidates: readonly LivingMemoryLearningCandidate[];
  sources: readonly LivingMemoryLearningExactSource[];
  completedAt: Date;
}>;

const supportImplication =
  "Use this only as owner-private support context; preserve uncertainty and never treat it as diagnosis, fact about another person, or shared authority.";

function sha256(value: unknown) {
  return createHash("sha256")
    .update(JSON.stringify(value), "utf8")
    .digest("hex");
}

function materializationKey(runId: string, ordinal: number) {
  return `memc2_${runId.replaceAll("-", "")}_${ordinal}`;
}

async function currentItemsUsing(
  transaction: Transaction,
  fixtureNamespace: string,
  ownerUserId: string,
) {
  return transaction
    .select({
      memoryClass: livingMemoryItemVersions.memoryClass,
      statement: livingMemoryItemVersions.statement,
    })
    .from(livingMemoryItems)
    .innerJoin(
      livingMemoryItemVersions,
      and(
        eq(livingMemoryItemVersions.itemId, livingMemoryItems.id),
        eq(livingMemoryItemVersions.version, livingMemoryItems.currentVersion),
      ),
    )
    .where(
      and(
        eq(livingMemoryItems.fixtureNamespace, fixtureNamespace),
        eq(livingMemoryItems.ownerUserId, ownerUserId),
        inArray(livingMemoryItems.currentState, ["active", "provisional"]),
      ),
    );
}

export async function materializeLivingMemoryLearningCandidatesUsing(
  transaction: Transaction,
  options: Options,
  input: Input,
) {
  const sourceById = new Map(
    input.sources.map((source) => [source.id, source]),
  );
  const sourceTextById = new Map(
    input.sources.map((source) => [source.id, source.content]),
  );
  const existingItems = await currentItemsUsing(
    transaction,
    options.fixtureNamespace,
    input.ownerUserId,
  );
  const seenCandidateIdentities = new Set<string>();

  for (const [ordinal, candidate] of input.candidates.entries()) {
    const identity = livingMemoryLearningCandidateIdentity(candidate);
    const duplicateInRun = seenCandidateIdentities.has(identity);
    seenCandidateIdentities.add(identity);
    const alreadyRecorded = existingItems.some(
      (item) =>
        item.memoryClass === candidate.memoryClass &&
        item.statement === candidate.statement,
    );
    const existingClass = existingItems.some(
      (item) => item.memoryClass === candidate.memoryClass,
    );
    const decision = classifyLivingMemoryLearningCandidate({
      candidate,
      sourceTextById,
      duplicateInRun,
      alreadyRecorded,
      existingClass,
      now: input.completedAt,
    });

    let resultingItemId: string | null = null;
    if (
      decision.state &&
      decision.assertionAuthority &&
      decision.timeHorizon &&
      decision.confidencePermille !== null &&
      decision.providerExposure
    ) {
      const sources = candidate.sourceIds.map((sourceId) =>
        sourceById.get(sourceId),
      );
      if (sources.some((source) => source === undefined)) {
        throw new ApplicationError("invalid_model_output");
      }
      const dependencies: LivingMemoryDependency[] = sources.map(
        (source, index) => ({
          sourceKind: "private_message",
          sourceId: source!.id,
          sourceVersion: source!.version,
          sourceContentHash: source!.contentHash,
          sourceOwnerUserId: input.ownerUserId,
          relationshipId: null,
          role: index === 0 ? "primary_source" : "corroborating_source",
        }),
      );
      const created = await options.items.createInTransaction(
        transaction,
        input.ownerUserId,
        {
          target: {
            scope: "owner_private",
            ownerUserId: input.ownerUserId,
            subjectUserId: input.ownerUserId,
            relationshipId: null,
          },
          state: decision.state,
          versionOrigin: {
            kind: "private_model_extracted",
            privateModelRunId: input.runId,
          },
          atom: {
            statement: candidate.statement,
            supportImplication,
            memoryClass: candidate.memoryClass,
            sensitivity: candidate.sensitivity,
            assertionAuthority: decision.assertionAuthority,
            timeHorizon: decision.timeHorizon,
            confidencePermille: decision.confidencePermille,
            sourceDiversity: decision.sourceDiversity,
            purposes: ["private_support", "personal_model_maintenance"],
            consumers: ["private_support_compiler", "personal_model_compiler"],
            providerExposure: decision.providerExposure,
            reviewAt: decision.reviewAt,
            expiresAt: decision.expiresAt,
          },
          dependencies,
          idempotencyKey: materializationKey(input.runId, ordinal),
        },
      );
      resultingItemId = created.item.id;
      existingItems.push({
        memoryClass: candidate.memoryClass,
        statement: candidate.statement,
      });
    }

    await transaction.insert(livingMemoryLearningCandidates).values({
      id: options.createId(),
      runId: input.runId,
      ownerUserId: input.ownerUserId,
      ordinal,
      statement: candidate.statement,
      evidenceKind: candidate.evidenceKind,
      subjectKind: candidate.subjectKind,
      memoryClass: candidate.memoryClass,
      sensitivity: candidate.sensitivity,
      stability: candidate.stability,
      conflictStatus: candidate.conflictStatus,
      confidenceBand: candidate.confidenceBand,
      sourceIds: candidate.sourceIds,
      sourceDiversity: decision.sourceDiversity,
      decision: decision.decision,
      decisionReason: decision.decisionReason,
      resultingItemId,
      contentHash: sha256({ candidate, decision }),
      createdAt: input.completedAt,
      fixtureNamespace: options.fixtureNamespace,
    });
  }
}
