import { z } from "zod";

export const generatePrivateLearningRequestSchema = z
  .object({
    expectedOutcomeId: z.uuid().transform((id) => id.toLowerCase()),
    expectedOutcomeVersion: z.number().int().positive(),
  })
  .strict();

export const editPrivateLearningProposalRequestSchema = z
  .object({
    expectedProposalVersion: z.number().int().positive(),
    exactText: z.string().trim().min(1).max(1_500),
  })
  .strict();

export const decidePrivateLearningProposalRequestSchema = z
  .object({
    expectedProposalVersion: z.number().int().positive(),
    decision: z.enum(["approve", "reject"]),
  })
  .strict();

export const withdrawPrivateMemoryRequestSchema = z
  .object({ expectedMemoryVersion: z.number().int().positive() })
  .strict();
