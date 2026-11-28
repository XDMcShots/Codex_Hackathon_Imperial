import { z } from "zod";

const positiveVersion = z.number().int().positive();
const exactText = z.string().trim().min(1).max(2_000);

export const perspectiveExchangeProposalRequestSchema = z
  .object({ expectedRoomVersion: positiveVersion })
  .strict();

export const perspectiveExchangeDecisionRequestSchema = z
  .object({
    decision: z.enum(["accept", "decline"]),
    expectedProposalVersion: positiveVersion,
    expectedStateVersion: positiveVersion,
  })
  .strict();

export const perspectiveExchangeDraftRequestSchema = z
  .object({
    step: z.enum([
      "first_perspective",
      "first_restatement",
      "first_review",
      "first_restatement_correction",
      "second_perspective",
      "second_restatement",
      "second_review",
      "second_restatement_correction",
    ]),
    exactText,
    expectedDraftVersion: z.number().int().nonnegative(),
    expectedProposalVersion: positiveVersion,
    expectedStateVersion: positiveVersion,
  })
  .strict();

const actionVersionBoundary = {
  expectedProposalVersion: positiveVersion,
  expectedStateVersion: positiveVersion,
} as const;

export const perspectiveExchangeActionRequestSchema = z.union([
  z
    .object({
      ...actionVersionBoundary,
      action: z.literal("submit_perspective"),
      exactText,
    })
    .strict(),
  z
    .object({
      ...actionVersionBoundary,
      action: z.literal("submit_restatement"),
      exactText,
    })
    .strict(),
  z
    .object({
      ...actionVersionBoundary,
      action: z.literal("review_restatement"),
      outcome: z.enum(["accurate_enough", "disputed", "unknown"]),
    })
    .strict(),
  z
    .object({
      ...actionVersionBoundary,
      action: z.literal("review_restatement"),
      outcome: z.literal("correction_requested"),
      correctionText: exactText,
    })
    .strict(),
  z
    .object({
      ...actionVersionBoundary,
      action: z.literal("leave"),
    })
    .strict(),
]);
