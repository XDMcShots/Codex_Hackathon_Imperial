export const privateOutcomePromptSchemaVersion = "private_outcome_v1" as const;

export const privateOutcomeAnswers = [
  "yes",
  "partly",
  "no",
  "not_applicable",
  "prefer_not_to_answer",
] as const;

export const privateOutcomeEffects = [
  "helped",
  "no_effect",
  "added_stress",
  "mixed",
  "not_applicable",
  "prefer_not_to_answer",
] as const;

export const repairPlanCompletionValues = [
  "completed",
  "not_completed",
  "uncertain",
  "prefer_not_to_answer",
] as const;

export type PrivateOutcomeAnswer = (typeof privateOutcomeAnswers)[number];
export type PrivateOutcomeEffect = (typeof privateOutcomeEffects)[number];
export type RepairPlanCompletionValue =
  (typeof repairPlanCompletionValues)[number];

export type PrivateOutcomeAnswers = Readonly<{
  feltHeard: PrivateOutcomeAnswer;
  accurateRepresentation: PrivateOutcomeAnswer;
  agreementRealistic: PrivateOutcomeAnswer;
  activityEffect: PrivateOutcomeEffect;
  communicationBehavior: PrivateOutcomeAnswer;
  privateReflection: string | null;
  shareableInsightDraft: string | null;
  privateSupportRequested: boolean;
}>;

export type PrivateOutcomeReadModel = Readonly<{
  caseId: string;
  neutralTopic: string;
  promptSchemaVersion: typeof privateOutcomePromptSchemaVersion;
  outcomeId: string | null;
  version: number;
  status:
    | "unavailable"
    | "awaiting_completion_report"
    | "available"
    | "draft"
    | "submitted"
    | "skipped";
  source: Readonly<{
    roundId: string | null;
    roundVersion: number | null;
    planId: string | null;
    planVersion: number | null;
    activityTitle: string | null;
  }> | null;
  completionReport: Readonly<{
    version: number;
    value: RepairPlanCompletionValue;
    updatedAt: string;
  }> | null;
  answers: PrivateOutcomeAnswers | null;
  submittedAt: string | null;
  skippedAt: string | null;
  privacyBoundary: string;
  availableActions: readonly (
    | "submit_completion_report"
    | "save_outcome"
    | "submit_outcome"
    | "skip_outcome"
    | "request_private_support"
  )[];
}>;
