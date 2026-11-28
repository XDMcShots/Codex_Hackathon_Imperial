import { z } from "zod";

import {
  privateOutcomeAnswers,
  privateOutcomeEffects,
  privateOutcomePromptSchemaVersion,
  repairPlanCompletionValues,
} from "@/shared/contracts/outcome";

export const privateOutcomeAnswersSchema = z
  .object({
    feltHeard: z.enum(privateOutcomeAnswers),
    accurateRepresentation: z.enum(privateOutcomeAnswers),
    agreementRealistic: z.enum(privateOutcomeAnswers),
    activityEffect: z.enum(privateOutcomeEffects),
    communicationBehavior: z.enum(privateOutcomeAnswers),
    privateReflection: z.string().trim().min(1).max(2_000).nullable(),
    shareableInsightDraft: z.string().trim().min(1).max(1_000).nullable(),
    privateSupportRequested: z.boolean(),
  })
  .strict();

const outcomeWriteBoundary = {
  expectedOutcomeVersion: z.number().int().positive(),
  expectedPromptSchemaVersion: z.literal(privateOutcomePromptSchemaVersion),
  answers: privateOutcomeAnswersSchema,
} as const;

export const privateOutcomeSaveRequestSchema = z
  .object({ action: z.literal("save"), ...outcomeWriteBoundary })
  .strict();
export const privateOutcomeSubmitRequestSchema = z
  .object({ action: z.literal("submit"), ...outcomeWriteBoundary })
  .strict();
export const privateOutcomeWriteRequestSchema = z.discriminatedUnion("action", [
  privateOutcomeSaveRequestSchema,
  privateOutcomeSubmitRequestSchema,
]);

export const privateOutcomeSkipRequestSchema = z
  .object({ expectedOutcomeVersion: z.number().int().positive() })
  .strict();

export const repairPlanCompletionReportRequestSchema = z
  .object({
    expectedOutcomeVersion: z.number().int().positive(),
    expectedPlanVersion: z.number().int().positive(),
    expectedReportVersion: z.number().int().nonnegative(),
    completion: z.enum(repairPlanCompletionValues),
  })
  .strict();
