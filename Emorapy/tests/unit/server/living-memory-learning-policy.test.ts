import { describe, expect, it } from "vitest";

import {
  classifyLivingMemoryLearningCandidate,
  type LivingMemoryLearningCandidate,
} from "@/server/domain/living-memory/living-memory-learning-policy";

const now = new Date("2026-08-10T12:00:00.000Z");
const sourceTextById = new Map([
  [
    "00000000-0000-4000-8000-000000000101",
    "Please listen before offering options.",
  ],
  [
    "00000000-0000-4000-8000-000000000102",
    "I need a little time before deciding.",
  ],
]);

function candidate(
  overrides: Partial<LivingMemoryLearningCandidate> = {},
): LivingMemoryLearningCandidate {
  return {
    sourceIds: ["00000000-0000-4000-8000-000000000101"],
    statement: "Please listen before offering options.",
    evidenceKind: "exact_owner_statement",
    subjectKind: "owner_self",
    memoryClass: "support_preference",
    sensitivity: "low",
    stability: "stable",
    conflictStatus: "none",
    confidenceBand: "high",
    limitations: [],
    ...overrides,
  };
}

function decide(
  value: LivingMemoryLearningCandidate,
  overrides: Partial<
    Parameters<typeof classifyLivingMemoryLearningCandidate>[0]
  > = {},
) {
  return classifyLivingMemoryLearningCandidate({
    candidate: value,
    sourceTextById,
    duplicateInRun: false,
    alreadyRecorded: false,
    existingClass: false,
    now,
    ...overrides,
  });
}

describe("MEM-001C2 living-memory learning policy", () => {
  it("admits only one exact low-risk stable owner statement automatically", () => {
    expect(decide(candidate())).toMatchObject({
      decision: "auto_active",
      decisionReason: "exact_low_risk",
      state: "active",
      assertionAuthority: "owner_self_statement",
      confidencePermille: 1_000,
      sourceDiversity: 1,
    });
  });

  it("keeps multi-source inference and existing-class candidates provisional", () => {
    const inferred = candidate({
      sourceIds: [...sourceTextById.keys()],
      statement: "I may need time before practical suggestions.",
      evidenceKind: "inferred_pattern",
      stability: "uncertain",
      confidenceBand: "medium",
    });
    expect(decide(inferred)).toMatchObject({
      decision: "provisional",
      decisionReason: "owner_review_required",
      assertionAuthority: "provisional_inference",
      confidencePermille: 650,
      sourceDiversity: 2,
    });
    expect(decide(candidate(), { existingClass: true })).toMatchObject({
      decision: "provisional",
      decisionReason: "existing_class_requires_review",
    });
  });

  it.each([
    [
      candidate({ subjectKind: "partner_attributed" }),
      "partner_or_relationship_directed",
    ],
    [candidate({ conflictStatus: "known" }), "known_conflict"],
    [candidate({ sensitivity: "high" }), "sensitive_candidate"],
    [
      candidate({ statement: "A rewritten statement." }),
      "unsupported_evidence_shape",
    ],
  ] as const)("rejects disallowed candidate with %s", (value, reason) => {
    expect(decide(value)).toMatchObject({
      decision: "rejected",
      decisionReason: reason,
      state: null,
    });
  });

  it("rejects duplicate and already-recorded candidates deterministically", () => {
    expect(decide(candidate(), { duplicateInRun: true })).toMatchObject({
      decisionReason: "duplicate_candidate",
    });
    expect(decide(candidate(), { alreadyRecorded: true })).toMatchObject({
      decisionReason: "already_recorded",
    });
  });
});
