import { and, asc, eq } from "drizzle-orm";

import {
  livingMemoryPublicResponseCandidates,
  livingMemoryPublicResponseCandidateSources,
  livingMemoryPublicResponseRealizations,
  livingMemoryPublicResponseRuns,
  livingMemoryPublicResponseSources,
  livingMemoryPublicResponseStageAttempts,
} from "@/server/data/schema/living-memory-public-response";
import { ApplicationError } from "@/shared/contracts/application-error";

import type { LivingMemoryTransaction } from "./living-memory-command-support";
import { hashLivingMemoryContent } from "./living-memory-policy";
import {
  livingMemoryPublicRealizerContractVersion,
  livingMemoryPublicRealizerTaskId,
  parseLivingMemoryPublicRealizerOutput,
  type LivingMemoryPublicRealizerPreparation,
} from "./living-memory-public-realizer-contract";
import { composeLivingMemoryPublicResponse } from "./living-memory-public-response-composer";
import { completeLivingMemoryPublicResponseAttemptUsing } from "./living-memory-public-response-stage-attempt-lifecycle";

type Attempt = typeof livingMemoryPublicResponseStageAttempts.$inferSelect;
type Run = typeof livingMemoryPublicResponseRuns.$inferSelect;
type Candidate = Extract<
  ReturnType<typeof composeLivingMemoryPublicResponse>,
  { kind: "valid" }
>["candidate"];

async function normalizeCandidateSources(
  transaction: LivingMemoryTransaction,
  input: Readonly<{
    fixtureNamespace: string;
    runId: string;
    candidate: Candidate;
  }>,
) {
  const sources = await transaction
    .select()
    .from(livingMemoryPublicResponseSources)
    .where(
      and(
        eq(livingMemoryPublicResponseSources.runId, input.runId),
        eq(
          livingMemoryPublicResponseSources.fixtureNamespace,
          input.fixtureNamespace,
        ),
      ),
    )
    .orderBy(asc(livingMemoryPublicResponseSources.ordinal));
  const match = (binding: Candidate["sourceBindings"][number]) =>
    sources.find(
      (source) =>
        source.sourceAlias === binding.sourceAlias &&
        source.sourceId === binding.sourceId &&
        source.sourceVersion === binding.sourceVersion &&
        source.sourceContentHash === binding.sourceContentHash,
    );
  const replyTarget = match(input.candidate.replyTarget);
  const candidateSources = input.candidate.sourceBindings.map(match);
  if (
    !replyTarget?.currentReplyTarget ||
    candidateSources.some((source) => source === undefined) ||
    new Set(candidateSources.map((source) => source?.ordinal)).size !==
      candidateSources.length
  ) {
    throw new ApplicationError("internal_failure");
  }
  return {
    replyTargetSourceOrdinal: replyTarget.ordinal,
    sourceOrdinals: candidateSources.map((source) => {
      if (!source) throw new ApplicationError("internal_failure");
      return source.ordinal;
    }),
  };
}

export async function acceptLivingMemoryPublicResponseCandidateUsing(
  transaction: LivingMemoryTransaction,
  input: Readonly<{
    fixtureNamespace: string;
    run: Run;
    attempt: Attempt;
    requestDigest: string;
    preparation: LivingMemoryPublicRealizerPreparation;
    rawOutput: unknown;
    changedAt: Date;
  }>,
) {
  if (
    input.run.state !== "semantic_plan_complete" ||
    input.run.fixtureNamespace !== input.fixtureNamespace ||
    input.attempt.runId !== input.run.id ||
    input.attempt.fixtureNamespace !== input.fixtureNamespace ||
    input.attempt.stageRole !== "public_realization" ||
    input.attempt.taskId !== livingMemoryPublicRealizerTaskId ||
    input.attempt.contractVersion !==
      livingMemoryPublicRealizerContractVersion ||
    input.attempt.state !== "dispatched" ||
    input.attempt.requestDigest !== input.requestDigest ||
    hashLivingMemoryContent(input.preparation.request) !== input.requestDigest
  ) {
    throw new ApplicationError("stale_version");
  }
  const parsed = parseLivingMemoryPublicRealizerOutput(
    input.preparation.request,
    input.rawOutput,
  );
  if (parsed.kind !== "valid") {
    return Object.freeze({ kind: "invalid" as const });
  }
  const composed = composeLivingMemoryPublicResponse(
    input.preparation,
    parsed.output,
  );
  if (composed.kind !== "valid") {
    return Object.freeze({ kind: "invalid" as const });
  }

  const sourceProjection = await normalizeCandidateSources(transaction, {
    fixtureNamespace: input.fixtureNamespace,
    runId: input.run.id,
    candidate: composed.candidate,
  });
  const outputHash = hashLivingMemoryContent(parsed.output);
  const candidateHash = hashLivingMemoryContent(composed.candidate);

  await transaction.insert(livingMemoryPublicResponseRealizations).values({
    attemptId: input.attempt.id,
    runId: input.run.id,
    contractVersion: livingMemoryPublicRealizerContractVersion,
    output: parsed.output,
    outputHash,
    createdAt: input.changedAt,
    fixtureNamespace: input.fixtureNamespace,
  });
  await transaction.insert(livingMemoryPublicResponseCandidates).values({
    runId: input.run.id,
    realizationAttemptId: input.attempt.id,
    contractVersion: composed.candidate.contractVersion,
    outputType: composed.candidate.outputType,
    responseKind: composed.candidate.responseKind,
    userVisibleText: composed.candidate.userVisibleText,
    replyTargetSourceOrdinal: sourceProjection.replyTargetSourceOrdinal,
    semanticPreparationDigest: composed.candidate.semanticPreparationDigest,
    semanticPlanDigest: composed.candidate.semanticPlanDigest,
    supportPolicyDecisionIdentity:
      composed.candidate.supportPolicyDecisionIdentity,
    realizationPreparationDigest:
      composed.candidate.realizationPreparationDigest,
    publicRealizerRequestDigest: input.requestDigest,
    publicRealizationHash: outputHash,
    candidateHash,
    createdAt: input.changedAt,
    fixtureNamespace: input.fixtureNamespace,
  });
  if (sourceProjection.sourceOrdinals.length > 0) {
    await transaction.insert(livingMemoryPublicResponseCandidateSources).values(
      sourceProjection.sourceOrdinals.map((sourceOrdinal, ordinal) => ({
        runId: input.run.id,
        ordinal,
        sourceOrdinal,
        fixtureNamespace: input.fixtureNamespace,
      })),
    );
  }

  await completeLivingMemoryPublicResponseAttemptUsing(
    transaction,
    input.attempt,
    outputHash,
    input.changedAt,
  );
  const [advanced] = await transaction
    .update(livingMemoryPublicResponseRuns)
    .set({
      state: "candidate_complete_unpublished",
      publicRealizerRequestDigest: input.requestDigest,
      publicRealizerPreparationDigest: input.preparation.preparationDigest,
      publicRealizationHash: outputHash,
      candidateHash,
      candidateCompletedAt: input.changedAt,
      updatedAt: input.changedAt,
    })
    .where(
      and(
        eq(livingMemoryPublicResponseRuns.id, input.run.id),
        eq(livingMemoryPublicResponseRuns.state, "semantic_plan_complete"),
      ),
    )
    .returning({ id: livingMemoryPublicResponseRuns.id });
  if (!advanced) throw new ApplicationError("stale_version");

  return Object.freeze({
    kind: "accepted" as const,
    outputHash,
    candidateHash,
  });
}
