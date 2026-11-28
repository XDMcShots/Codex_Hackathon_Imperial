import type { z } from "zod";

import type { relationshipMemoryLearningOutputSchema } from "@/server/ai/contracts/output/shared-task-outputs";

import type { SharedLivingMemoryCheckpointSource } from "./living-memory-shared-learning-checkpoint";

export const relationshipMemoryExtractionPolicyVersion =
  "relationship_memory_extraction.v1" as const;

type Output = z.infer<typeof relationshipMemoryLearningOutputSchema>;
export type RelationshipMemoryLearningCandidate = Output["candidates"][number];
export type RelationshipMemoryCandidateDecisionReason =
  | "materialized"
  | "unsupported_sources"
  | "participant_attributed"
  | "unstable"
  | "conflicting"
  | "sensitive"
  | "low_confidence"
  | "duplicate_identity";

export type RelationshipMemoryCandidateDecision = Readonly<{
  decision: "materialized" | "rejected";
  reason: RelationshipMemoryCandidateDecisionReason;
  confidencePermille: number | null;
  reviewAt: string | null;
}>;

const participantReference =
  /\b(i|me|my|mine|you|your|yours|he|him|his|she|her|hers|they|them|their|theirs|one partner|the other partner|either partner|either person)\b/i;

function normalizedText(value: string) {
  return value
    .normalize("NFKC")
    .toLocaleLowerCase("en")
    .replaceAll(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

export function relationshipMemoryCandidateIdentity(
  candidate: Pick<
    RelationshipMemoryLearningCandidate,
    "statement" | "supportImplication"
  >,
) {
  return `${normalizedText(candidate.statement)}\0${normalizedText(candidate.supportImplication)}`;
}

function participantAttributed(
  candidate: RelationshipMemoryLearningCandidate,
  participantDisplayNames: readonly string[],
) {
  const text = `${candidate.statement}\n${candidate.supportImplication}`;
  if (
    candidate.subjectKind !== "relationship_process" ||
    participantReference.test(text)
  ) {
    return true;
  }
  const normalizedCandidate = normalizedText(text);
  const participantNameTokens = participantDisplayNames.flatMap((name) => {
    const normalizedName = normalizedText(name);
    return [normalizedName, normalizedName.split(" ")[0] ?? ""].filter(
      (token, index, values) =>
        token.length >= 3 && values.indexOf(token) === index,
    );
  });
  const candidateTokens = new Set(normalizedCandidate.split(" "));
  return participantNameTokens.some((token) =>
    token.includes(" ")
      ? normalizedCandidate.includes(token)
      : candidateTokens.has(token),
  );
}

function rejected(
  reason: Exclude<RelationshipMemoryCandidateDecisionReason, "materialized">,
): RelationshipMemoryCandidateDecision {
  return {
    decision: "rejected",
    reason,
    confidencePermille: null,
    reviewAt: null,
  };
}

export function classifyRelationshipMemoryCandidate(
  input: Readonly<{
    candidate: RelationshipMemoryLearningCandidate;
    sources: readonly SharedLivingMemoryCheckpointSource[];
    participantUserIds: readonly string[];
    participantDisplayNames: readonly string[];
    duplicateIdentity: boolean;
    now: Date;
  }>,
): RelationshipMemoryCandidateDecision {
  const sourceByProviderId = new Map(
    input.sources.map((source) => [source.providerSourceId, source]),
  );
  const uniqueSourceIds = [...new Set(input.candidate.sourceIds)];
  const sources = uniqueSourceIds.map((sourceId) =>
    sourceByProviderId.get(sourceId),
  );
  if (
    uniqueSourceIds.length !== input.candidate.sourceIds.length ||
    sources.some((source) => source === undefined) ||
    new Set(sources.map((source) => source!.authorUserId)).size !== 2 ||
    input.participantUserIds.some(
      (participantUserId) =>
        !sources.some((source) => source!.authorUserId === participantUserId),
    )
  ) {
    return rejected("unsupported_sources");
  }
  if (participantAttributed(input.candidate, input.participantDisplayNames)) {
    return rejected("participant_attributed");
  }
  if (input.candidate.stability !== "stable") return rejected("unstable");
  if (input.candidate.conflictStatus !== "none") {
    return rejected("conflicting");
  }
  if (
    input.candidate.sensitivity === "high" ||
    input.candidate.sensitivity === "restricted"
  ) {
    return rejected("sensitive");
  }
  if (input.candidate.confidenceBand === "low") {
    return rejected("low_confidence");
  }
  if (input.duplicateIdentity) return rejected("duplicate_identity");
  return {
    decision: "materialized",
    reason: "materialized",
    confidencePermille: input.candidate.confidenceBand === "high" ? 850 : 650,
    reviewAt: new Date(
      input.now.getTime() + 30 * 24 * 60 * 60 * 1_000,
    ).toISOString(),
  };
}
