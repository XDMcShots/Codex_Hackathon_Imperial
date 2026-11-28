import { z } from "zod";

const proposalHash = z.string().regex(/^[a-f0-9]{64}$/);

export const sharedLongHistoryProposalRequestSchema = z
  .object({
    retrospectiveGrant: z
      .object({ id: z.string().uuid(), version: z.number().int().positive() })
      .strict()
      .nullable(),
    expiresAt: z.coerce.date(),
    reviewAt: z.coerce.date().nullable(),
  })
  .strict();

export const sharedLongHistoryDecisionRequestSchema = z
  .object({
    proposalHash,
    decision: z.enum(["approve", "reject"]),
  })
  .strict();

export const sharedLongHistoryWithdrawalRequestSchema = z
  .object({
    proposalHash,
    expectedCapabilityRevision: z.number().int().positive(),
  })
  .strict();
