import { z } from "zod";

import { sharedMemoryTargets } from "@/shared/contracts/memory";

export const createSharedMemoryProposalRequestSchema = z
  .object({
    expectedPrivateProposalVersion: z.number().int().positive(),
    target: z.enum(sharedMemoryTargets),
  })
  .strict();

export const editSharedMemoryProposalRequestSchema = z
  .object({
    expectedProposalVersion: z.number().int().positive(),
    exactText: z.string().trim().min(1).max(1_500),
  })
  .strict();

export const decideSharedMemoryProposalRequestSchema = z
  .object({
    expectedProposalVersion: z.number().int().positive().optional(),
    decisionToken: z
      .string()
      .regex(/^sm1\.[A-Za-z0-9_-]{43}$/)
      .optional(),
    decision: z.enum([
      "source_approve",
      "source_reject",
      "acknowledge",
      "dispute",
      "dispute_and_store",
      "accept",
      "decline",
    ]),
  })
  .strict()
  .refine(
    (value) =>
      (value.expectedProposalVersion === undefined) !==
      (value.decisionToken === undefined),
  );

export const correctSharedMemoryItemRequestSchema = z
  .object({
    expectedItemVersion: z.number().int().positive(),
    exactText: z.string().trim().min(1).max(1_500),
  })
  .strict();

export const withdrawSharedMemoryItemRequestSchema = z
  .object({ expectedItemVersion: z.number().int().positive() })
  .strict();
