import { z } from "zod";
import { sharedRolloutRoomReferenceSchema } from "./shared-scoped-rollout-contract";

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const integer = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);

export const sharedSemanticQualificationInputSchema = z
  .object({
    epochId: z.uuid(),
    breakerId: z.uuid(),
    predecessorBreakerId: z.uuid(),
    expectedPredecessorRevision: integer,
    room: sharedRolloutRoomReferenceSchema,
    expectedScopeDigest: digest,
    decisionDigest: digest,
    notBefore: z.date(),
    expiresAt: z.date(),
    ceilingNanoUsd: integer,
  })
  .strict()
  .refine(
    (v) =>
      v.expiresAt > v.notBefore &&
      v.expiresAt.getTime() - v.notBefore.getTime() <= 3_600_000,
  );

export type SharedSemanticQualificationInput = z.infer<
  typeof sharedSemanticQualificationInputSchema
>;

export const qualificationClaimProofSchema = z
  .object({
    epochId: z.uuid(),
    breakerId: z.uuid(),
    projectionHash: digest,
  })
  .strict();
export type QualificationClaimProof = z.infer<
  typeof qualificationClaimProofSchema
>;
