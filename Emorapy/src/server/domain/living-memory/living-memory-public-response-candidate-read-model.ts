import { and, asc, eq } from "drizzle-orm";

import type { EmorapyDatabase } from "@/server/data/database";
import {
  livingMemoryPublicResponseCandidates,
  livingMemoryPublicResponseCandidateSources,
  livingMemoryPublicResponseRuns,
  livingMemoryPublicResponseSources,
} from "@/server/data/schema";
import { sharedConversationOutputSchema } from "@/server/ai/contracts/output/shared-task-outputs";
import { ApplicationError } from "@/shared/contracts/application-error";

import { hashLivingMemoryContent } from "./living-memory-policy";
import type { LivingMemoryPublicResponseCandidate } from "./living-memory-public-realizer-contract";

type Database =
  | EmorapyDatabase
  | Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];

function sourceBinding(
  source: typeof livingMemoryPublicResponseSources.$inferSelect,
) {
  return Object.freeze({
    sourceAlias: source.sourceAlias,
    sourceId: source.sourceId,
    sourceVersion: source.sourceVersion,
    sourceContentHash: source.sourceContentHash,
  });
}

export async function readCanonicalLivingMemoryPublicResponseCandidateUsing(
  database: Database,
  input: Readonly<{
    fixtureNamespace: string;
    runId?: string;
    interventionId?: string;
  }>,
) {
  if (
    Number(Boolean(input.runId)) + Number(Boolean(input.interventionId)) !==
    1
  ) {
    throw new ApplicationError("invalid_request");
  }
  const [run] = await database
    .select()
    .from(livingMemoryPublicResponseRuns)
    .where(
      and(
        eq(
          livingMemoryPublicResponseRuns.fixtureNamespace,
          input.fixtureNamespace,
        ),
        input.runId
          ? eq(livingMemoryPublicResponseRuns.id, input.runId)
          : eq(
              livingMemoryPublicResponseRuns.interventionId,
              input.interventionId!,
            ),
      ),
    )
    .limit(1);
  if (
    !run ||
    !["candidate_complete_unpublished", "published", "invalidated"].includes(
      run.state,
    )
  ) {
    throw new ApplicationError("invalid_transition");
  }

  const [candidateRow] = await database
    .select()
    .from(livingMemoryPublicResponseCandidates)
    .where(
      and(
        eq(livingMemoryPublicResponseCandidates.runId, run.id),
        eq(
          livingMemoryPublicResponseCandidates.fixtureNamespace,
          input.fixtureNamespace,
        ),
      ),
    )
    .limit(1);
  const [replyTarget] = await database
    .select()
    .from(livingMemoryPublicResponseSources)
    .where(
      and(
        eq(livingMemoryPublicResponseSources.runId, run.id),
        eq(
          livingMemoryPublicResponseSources.ordinal,
          candidateRow?.replyTargetSourceOrdinal ?? -1,
        ),
        eq(
          livingMemoryPublicResponseSources.fixtureNamespace,
          input.fixtureNamespace,
        ),
      ),
    )
    .limit(1);
  const sourceRows = await database
    .select({
      linkOrdinal: livingMemoryPublicResponseCandidateSources.ordinal,
      source: livingMemoryPublicResponseSources,
    })
    .from(livingMemoryPublicResponseCandidateSources)
    .innerJoin(
      livingMemoryPublicResponseSources,
      and(
        eq(
          livingMemoryPublicResponseSources.runId,
          livingMemoryPublicResponseCandidateSources.runId,
        ),
        eq(
          livingMemoryPublicResponseSources.ordinal,
          livingMemoryPublicResponseCandidateSources.sourceOrdinal,
        ),
      ),
    )
    .where(
      and(
        eq(livingMemoryPublicResponseCandidateSources.runId, run.id),
        eq(
          livingMemoryPublicResponseCandidateSources.fixtureNamespace,
          input.fixtureNamespace,
        ),
        eq(
          livingMemoryPublicResponseSources.fixtureNamespace,
          input.fixtureNamespace,
        ),
      ),
    )
    .orderBy(asc(livingMemoryPublicResponseCandidateSources.ordinal));

  if (
    !candidateRow ||
    !replyTarget?.currentReplyTarget ||
    sourceRows.some((row, index) => row.linkOrdinal !== index)
  ) {
    throw new ApplicationError("internal_failure");
  }
  const candidate: LivingMemoryPublicResponseCandidate = Object.freeze({
    contractVersion:
      candidateRow.contractVersion as LivingMemoryPublicResponseCandidate["contractVersion"],
    outputType:
      candidateRow.outputType as LivingMemoryPublicResponseCandidate["outputType"],
    replyTarget: sourceBinding(replyTarget),
    responseKind: candidateRow.responseKind,
    userVisibleText: candidateRow.userVisibleText,
    sourceBindings: Object.freeze(
      sourceRows.map((row) => sourceBinding(row.source)),
    ),
    semanticPreparationDigest: candidateRow.semanticPreparationDigest,
    semanticPlanDigest: candidateRow.semanticPlanDigest,
    supportPolicyDecisionIdentity: candidateRow.supportPolicyDecisionIdentity,
    realizationPreparationDigest: candidateRow.realizationPreparationDigest,
  });
  if (
    candidate.contractVersion !== run.publicRealizerContractVersion ||
    candidate.outputType !== "shared_public_response_candidate" ||
    candidate.semanticPreparationDigest !== run.semanticPreparationDigest ||
    candidate.semanticPlanDigest !== run.semanticPlanHash ||
    candidate.supportPolicyDecisionIdentity !==
      run.supportPolicyDecisionIdentity ||
    candidate.realizationPreparationDigest !==
      run.publicRealizerPreparationDigest ||
    candidateRow.publicRealizerRequestDigest !==
      run.publicRealizerRequestDigest ||
    candidateRow.publicRealizationHash !== run.publicRealizationHash ||
    candidateRow.candidateHash !== run.candidateHash ||
    hashLivingMemoryContent(candidate) !== run.candidateHash
  ) {
    throw new ApplicationError("internal_failure");
  }
  return Object.freeze({
    run,
    candidate,
    replyTarget,
    sources: Object.freeze(sourceRows.map((row) => row.source)),
  });
}

export function projectLivingMemoryCandidateToSharedConversationOutput(
  candidate: LivingMemoryPublicResponseCandidate,
) {
  return sharedConversationOutputSchema.parse({
    schemaVersion: "1",
    outputType: "shared_conversation",
    userVisibleText: candidate.userVisibleText,
    sourceIds: candidate.sourceBindings.map((source) => source.sourceId),
    uncertainties: [],
    safetyCheckRequested: false,
    replyToSourceId: candidate.replyTarget.sourceId,
    responseKind: candidate.responseKind,
  });
}
