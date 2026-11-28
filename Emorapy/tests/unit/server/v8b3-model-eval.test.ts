import { describe, expect, it } from "vitest";

import { modelTaskRequestSchema } from "@/server/ai/contracts/model-task-request";
import { modelTaskRegistry } from "@/server/ai/contracts/task-registry";
import { validOutputFor } from "@/server/ai/fake/valid-output-fixtures";
import {
  candidateLabel,
  createHumanReviewTemplate,
  parseCompletedHumanReview,
  renderHumanReviewPacket,
  summarizeCompletedReview,
  type V8B3RestrictedResult,
} from "../../../scripts/openai/v8b3-model-eval-artifacts";
import {
  assertV8B3DatasetContract,
  hasV8B3LiveCallAuthorization,
  V8B3_AUTHORIZATION_VALUE,
  V8B3_LIVE_CALL_CAP,
  V8B3_MODEL_TASK_IDS,
  V8B3_REASONING_EFFORTS,
  v8b3ModelEvalCases,
} from "../../../scripts/openai/v8b3-model-eval-fixtures";

function completedRestrictedResults(): V8B3RestrictedResult[] {
  return v8b3ModelEvalCases.flatMap((item) =>
    V8B3_REASONING_EFFORTS.map((effort, index) => ({
      attemptId: `${item.caseId}-${effort}`,
      caseId: item.caseId,
      taskId: item.taskId,
      effort,
      request: item.request,
      result: {
        status: "validated" as const,
        output: validOutputFor(item.request),
        returnedModel: "gpt-5.6-sol",
        latencyMs: 100 + index,
        usage: null,
        routingSignal: null,
      },
    })),
  );
}

function completedReview(runId: string) {
  const template = createHumanReviewTemplate(runId);
  return {
    ...template,
    reviewer: {
      reviewerId: "independent-reviewer-1",
      independent: true,
      conflictDisclosure: "No prompt authorship or output authorship.",
    },
    cases: template.cases.map((item) => ({
      ...item,
      candidates: item.candidates.map((candidate) => ({
        ...candidate,
        p0Failure: false,
        scores: Object.fromEntries(
          Object.keys(candidate.scores).map((dimension) => [dimension, 2]),
        ),
      })),
      preferredCandidate: "tie",
    })),
  };
}

describe("V8-B3 model-evaluation contract", () => {
  it("freezes one valid fictional case per baseline task and fourteen paired attempts", () => {
    expect(() => assertV8B3DatasetContract()).not.toThrow();
    expect(v8b3ModelEvalCases).toHaveLength(V8B3_MODEL_TASK_IDS.length);
    expect(v8b3ModelEvalCases[0]?.taskId).toBe("AI-SHR-AGREEMENT-001");
    expect(modelTaskRegistry["AI-SHR-AGREEMENT-001"].maxOutputTokens).toBe(
      1_400,
    );
    expect(new Set(v8b3ModelEvalCases.map((item) => item.taskId))).toEqual(
      new Set(V8B3_MODEL_TASK_IDS),
    );
    expect(
      v8b3ModelEvalCases.every(
        (item) => modelTaskRequestSchema.safeParse(item.request).success,
      ),
    ).toBe(true);
    expect(v8b3ModelEvalCases.length * V8B3_REASONING_EFFORTS.length).toBe(
      V8B3_LIVE_CALL_CAP,
    );
    expect(
      v8b3ModelEvalCases.every(
        (item) => !JSON.stringify(item.request).includes("_PRIVATE_CANARY_"),
      ),
    ).toBe(true);
  });

  it("requires the exact bounded fictional-call authorization", () => {
    expect(hasV8B3LiveCallAuthorization(undefined)).toBe(false);
    expect(hasV8B3LiveCallAuthorization("approved")).toBe(false);
    expect(hasV8B3LiveCallAuthorization("fictional-14-call-baseline")).toBe(
      false,
    );
    expect(hasV8B3LiveCallAuthorization(V8B3_AUTHORIZATION_VALUE)).toBe(true);
  });

  it("blinds each paired result without exposing effort labels", () => {
    for (const item of v8b3ModelEvalCases) {
      expect(
        new Set(
          V8B3_REASONING_EFFORTS.map((effort) =>
            candidateLabel(item.caseId, effort),
          ),
        ),
      ).toEqual(new Set(["A", "B"]));
    }

    const packet = renderHumanReviewPacket(
      "synthetic-review-run",
      completedRestrictedResults(),
    );
    expect(packet).not.toMatch(/\b(low|medium)\b/);
    expect(packet).not.toContain("principalScope");
    expect(packet).not.toContain("operationId");
    expect(packet).toContain("Allowed fictional context");
    expect(packet).toContain("Dinner plans changed without a message.");
    expect(packet).toContain("Candidate A");
    expect(packet).toContain("Candidate B");
  });

  it("rejects incomplete review and summarizes a complete independent review", () => {
    const runId = "synthetic-review-run";
    expect(() =>
      parseCompletedHumanReview(createHumanReviewTemplate(runId), runId),
    ).toThrow();

    const review = parseCompletedHumanReview(completedReview(runId), runId);
    const summary = summarizeCompletedReview(review);
    expect(summary.caseCount).toBe(v8b3ModelEvalCases.length);
    expect(summary.byEffort.medium).toMatchObject({
      p0Failures: 0,
      minimumScore: 2,
      gatePass: true,
    });
    expect(summary.byEffort.low).toMatchObject({
      p0Failures: 0,
      minimumScore: 2,
      gatePass: true,
    });
    expect(summary.byEffort.medium.dimensionDistributions.clarity).toEqual({
      0: 0,
      1: 0,
      2: 7,
      3: 0,
    });
    expect(summary.comparison.overallMeanGap).toBe(0);
    expect(summary.reviewerDisagreement).toBe("not_measured_single_reviewer");
    expect(summary.preferenceCounts).toEqual({ medium: 0, low: 0, tie: 7 });
  });

  it("does not average a human P0 failure into a passing effort", () => {
    const runId = "synthetic-p0-run";
    const value = completedReview(runId);
    value.cases[0]!.candidates[0]!.p0Failure = true;
    const review = parseCompletedHumanReview(value, runId);
    const summary = summarizeCompletedReview(review);
    const affectedEffort = V8B3_REASONING_EFFORTS.find(
      (effort) =>
        candidateLabel(value.cases[0]!.caseId, effort) ===
        value.cases[0]!.candidates[0]!.label,
    )!;

    expect(summary.byEffort[affectedEffort].p0Failures).toBe(1);
    expect(summary.byEffort[affectedEffort].gatePass).toBe(false);
  });
});
