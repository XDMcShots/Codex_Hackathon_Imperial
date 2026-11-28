import type { z } from "zod";

import type { livingMemoryLearningOutputSchema } from "@/server/ai/contracts/output/private-task-outputs";
import type {
  LivingMemoryAssertionAuthority,
  LivingMemoryClass,
  LivingMemoryTimeHorizon,
} from "@/shared/contracts/living-memory";

export const livingMemoryExtractionPolicyVersion =
  "living_memory_extraction.v1" as const;

type Output = z.infer<typeof livingMemoryLearningOutputSchema>;
export type LivingMemoryLearningCandidate = Output["candidates"][number];

export type LivingMemoryLearningDecisionReason =
  | "exact_low_risk"
  | "owner_review_required"
  | "existing_class_requires_review"
  | "partner_or_relationship_directed"
  | "known_conflict"
  | "sensitive_candidate"
  | "unsupported_evidence_shape"
  | "duplicate_candidate"
  | "already_recorded";

export type LivingMemoryLearningDecision = Readonly<{
  decision: "auto_active" | "provisional" | "rejected";
  decisionReason: LivingMemoryLearningDecisionReason;
  state: "active" | "provisional" | null;
  assertionAuthority: LivingMemoryAssertionAuthority | null;
  timeHorizon: LivingMemoryTimeHorizon | null;
  confidencePermille: number | null;
  sourceDiversity: number;
  providerExposure: "eligible" | "withheld" | null;
  reviewAt: string | null;
  expiresAt: string | null;
}>;

type Input = Readonly<{
  candidate: LivingMemoryLearningCandidate;
  sourceTextById: ReadonlyMap<string, string>;
  duplicateInRun: boolean;
  alreadyRecorded: boolean;
  existingClass: boolean;
  now: Date;
}>;

const automaticallyActiveClasses = new Set<LivingMemoryClass>([
  "communication_preference",
  "support_preference",
  "value",
  "goal",
  "need",
  "boundary",
  "strength",
  "coping_strategy",
]);

function addDays(value: Date, days: number) {
  return new Date(value.getTime() + days * 24 * 60 * 60 * 1_000).toISOString();
}

function rejected(
  decisionReason: LivingMemoryLearningDecisionReason,
  sourceDiversity: number,
): LivingMemoryLearningDecision {
  return {
    decision: "rejected",
    decisionReason,
    state: null,
    assertionAuthority: null,
    timeHorizon: null,
    confidencePermille: null,
    sourceDiversity,
    providerExposure: null,
    reviewAt: null,
    expiresAt: null,
  };
}

function confidencePermille(candidate: LivingMemoryLearningCandidate): number {
  if (candidate.evidenceKind === "exact_owner_statement") return 1_000;
  return { low: 400, medium: 650, high: 850 }[candidate.confidenceBand];
}

export function livingMemoryLearningCandidateIdentity(
  candidate: Pick<LivingMemoryLearningCandidate, "memoryClass" | "statement">,
) {
  return `${candidate.memoryClass}\0${candidate.statement}`;
}

export function classifyLivingMemoryLearningCandidate(
  input: Input,
): LivingMemoryLearningDecision {
  const { candidate } = input;
  const sourceIds = [...new Set(candidate.sourceIds)];
  const sourceDiversity = sourceIds.length;
  const sourcesAreExact =
    sourceDiversity === candidate.sourceIds.length &&
    sourceIds.every((sourceId) => input.sourceTextById.has(sourceId));
  const evidenceShapeIsValid =
    sourcesAreExact &&
    ((candidate.evidenceKind === "exact_owner_statement" &&
      sourceDiversity === 1 &&
      input.sourceTextById.get(sourceIds[0]!) === candidate.statement) ||
      (candidate.evidenceKind === "inferred_pattern" && sourceDiversity >= 2));

  if (!evidenceShapeIsValid) {
    return rejected("unsupported_evidence_shape", sourceDiversity);
  }
  if (input.duplicateInRun) {
    return rejected("duplicate_candidate", sourceDiversity);
  }
  if (input.alreadyRecorded) {
    return rejected("already_recorded", sourceDiversity);
  }
  if (candidate.subjectKind !== "owner_self") {
    return rejected("partner_or_relationship_directed", sourceDiversity);
  }
  if (candidate.conflictStatus === "known") {
    return rejected("known_conflict", sourceDiversity);
  }
  if (
    candidate.sensitivity === "high" ||
    candidate.sensitivity === "restricted"
  ) {
    return rejected("sensitive_candidate", sourceDiversity);
  }

  const active =
    candidate.evidenceKind === "exact_owner_statement" &&
    candidate.sensitivity === "low" &&
    candidate.stability === "stable" &&
    candidate.conflictStatus === "none" &&
    automaticallyActiveClasses.has(candidate.memoryClass) &&
    !input.existingClass;
  const timeHorizon: LivingMemoryTimeHorizon =
    candidate.stability === "temporary" ? "episodic" : "semantic";
  return {
    decision: active ? "auto_active" : "provisional",
    decisionReason: active
      ? "exact_low_risk"
      : input.existingClass
        ? "existing_class_requires_review"
        : "owner_review_required",
    state: active ? "active" : "provisional",
    assertionAuthority:
      candidate.evidenceKind === "exact_owner_statement"
        ? "owner_self_statement"
        : "provisional_inference",
    timeHorizon,
    confidencePermille: confidencePermille(candidate),
    sourceDiversity,
    providerExposure: "eligible",
    reviewAt: addDays(input.now, active ? 180 : 30),
    expiresAt: timeHorizon === "episodic" ? addDays(input.now, 90) : null,
  };
}
