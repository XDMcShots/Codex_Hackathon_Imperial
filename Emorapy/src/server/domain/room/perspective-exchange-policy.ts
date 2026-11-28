import type {
  PerspectiveExchangeReviewOutcome,
  PerspectiveExchangeStep,
} from "@/shared/contracts/room";

export const perspectiveExchangeRulesVersion = 1 as const;

export const perspectiveExchangeRules = {
  moduleType: "perspective_exchange" as const,
  purpose:
    "Help each person represent the other's perspective accurately enough to continue, without requiring agreement, apology, or reconciliation.",
  sequence: [
    "The first speaker submits a perspective.",
    "The listener privately drafts and explicitly submits a restatement.",
    "The first speaker reviews the restatement and may confirm, correct, preserve a dispute, or mark an unknown.",
    "The participants reverse roles and repeat the same sequence.",
  ] as const,
  visibility:
    "Submitted perspectives, restatements, corrections, and review outcomes are shared. Drafts and pending decisions remain private to their owner.",
  exitBoundary:
    "Either person may decline before activation or leave after activation without giving a reason or losing ordinary chat.",
  effect:
    "Both exact acceptances activate temporary module turn guidance. The exchange records representation, not factual agreement or relationship repair.",
};

export const perspectiveExchangeTextSteps = [
  "first_perspective",
  "first_restatement",
  "first_restatement_correction",
  "second_perspective",
  "second_restatement",
  "second_restatement_correction",
] as const satisfies readonly PerspectiveExchangeStep[];

export function isPerspectiveExchangeTextStep(
  step: PerspectiveExchangeStep,
): step is (typeof perspectiveExchangeTextSteps)[number] {
  return perspectiveExchangeTextSteps.includes(
    step as (typeof perspectiveExchangeTextSteps)[number],
  );
}

export function isPerspectiveExchangeReviewStep(step: PerspectiveExchangeStep) {
  return step === "first_review" || step === "second_review";
}

export function perspectiveExchangeStepLabel(step: PerspectiveExchangeStep) {
  const labels: Record<PerspectiveExchangeStep, string> = {
    awaiting_decisions: "Waiting for separate decisions",
    first_perspective: "First perspective",
    first_restatement: "First restatement",
    first_review: "First source review",
    first_restatement_correction: "Corrected first restatement",
    second_perspective: "Second perspective",
    second_restatement: "Second restatement",
    second_review: "Second source review",
    second_restatement_correction: "Corrected second restatement",
    complete: "Exchange complete",
  };
  return labels[step];
}

export function nextTextStep(
  step: (typeof perspectiveExchangeTextSteps)[number],
  firstSpeakerUserId: string,
  secondSpeakerUserId: string,
) {
  switch (step) {
    case "first_perspective":
      return {
        step: "first_restatement" as const,
        currentTurnUserId: secondSpeakerUserId,
      };
    case "first_restatement":
    case "first_restatement_correction":
      return {
        step: "first_review" as const,
        currentTurnUserId: firstSpeakerUserId,
      };
    case "second_perspective":
      return {
        step: "second_restatement" as const,
        currentTurnUserId: firstSpeakerUserId,
      };
    case "second_restatement":
    case "second_restatement_correction":
      return {
        step: "second_review" as const,
        currentTurnUserId: secondSpeakerUserId,
      };
  }
}

export function nextReviewStep(
  step: "first_review" | "second_review",
  outcome: PerspectiveExchangeReviewOutcome,
  firstSpeakerUserId: string,
  secondSpeakerUserId: string,
) {
  if (outcome === "correction_requested") {
    return step === "first_review"
      ? {
          status: "active" as const,
          step: "first_restatement_correction" as const,
          currentTurnUserId: secondSpeakerUserId,
        }
      : {
          status: "active" as const,
          step: "second_restatement_correction" as const,
          currentTurnUserId: firstSpeakerUserId,
        };
  }
  return step === "first_review"
    ? {
        status: "active" as const,
        step: "second_perspective" as const,
        currentTurnUserId: secondSpeakerUserId,
      }
    : {
        status: "completed" as const,
        step: "complete" as const,
        currentTurnUserId: null,
      };
}
