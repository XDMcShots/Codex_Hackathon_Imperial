import { z } from "zod";

const versionSchema = z.number().int().positive();
const proposalFields = {
  neutralLabel: z.string().min(1).max(80),
  expiresAt: z.string().min(1).max(64),
} as const;

export const createRelationshipProposalRequestSchema = z
  .object({
    inviteeUserId: z.string().uuid(),
    ...proposalFields,
  })
  .strict();

export const editRelationshipProposalRequestSchema = z
  .object({
    expectedVersion: versionSchema,
    ...proposalFields,
  })
  .strict();

export const decideRelationshipProposalRequestSchema = z
  .object({
    proposalVersion: versionSchema,
    expectedVersion: versionSchema,
    decision: z.enum(["accept", "decline"]),
  })
  .strict();

export const relationshipLifecycleCommandRequestSchema = z
  .object({ expectedVersion: versionSchema })
  .strict();

export const createRelationshipResumeProposalRequestSchema = z
  .object({
    expectedRelationshipVersion: versionSchema,
    expiresAt: z.string().min(1).max(64),
  })
  .strict();

export const decideRelationshipResumeProposalRequestSchema = z
  .object({
    proposalVersion: versionSchema,
    expectedRelationshipVersion: versionSchema,
    decision: z.enum(["accept", "decline"]),
  })
  .strict();

export const withdrawRelationshipResumeProposalRequestSchema = z
  .object({
    proposalVersion: versionSchema,
    expectedRelationshipVersion: versionSchema,
  })
  .strict();
