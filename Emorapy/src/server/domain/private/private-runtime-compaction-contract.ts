import { z } from "zod";

import {
  conversationRuntimeCheckpointProposalSchema as privateRuntimeCheckpointProposalSchema,
  conversationRuntimeCheckpointSummaryDigest,
  conversationRuntimeCompactionCandidateSchema as privateRuntimeCompactionCandidateSchema,
  conversationRuntimeCompactionInputManifestDigest,
  conversationRuntimeCompactionPhaseProofSchema as privateRuntimeCompactionPhaseProofSchema,
  conversationRuntimeCompactionPhaseSchema as privateRuntimeCompactionPhaseSchema,
  conversationRuntimeCompactionPreviousCheckpointSchema as privateRuntimeCompactionPreviousCheckpointSchema,
  conversationRuntimeCompactionReadStampSchema as privateRuntimeCompactionReadStampSchema,
  conversationRuntimeCompactionSourceSchema as privateRuntimeCompactionSourceSchema,
  conversationRuntimeCompactionTurnSchema as privateRuntimeCompactionTurnSchema,
} from "@/server/ai/conversation-runtime/contracts/compaction";
import type {
  ConversationRuntimeCheckpointProposal,
  ConversationRuntimeCompactionCandidate,
  ConversationRuntimeCompactionPhase,
  ConversationRuntimeCompactionSource,
} from "@/server/ai/conversation-runtime/contracts/compaction";
import { contentFreeCanonicalDigest } from "@/server/ai/provider-control/provider-execution-profile";

const identifierSchema = z
  .string()
  .min(1)
  .refine((value) => value.trim().length > 0);
const uuidSchema = z.uuid();
const digestSchema = z.string().regex(/^[a-f0-9]{64}$/);

export {
  privateRuntimeCompactionCandidateSchema,
  privateRuntimeCompactionPhaseProofSchema,
  privateRuntimeCompactionPhaseSchema,
  privateRuntimeCompactionPreviousCheckpointSchema,
  privateRuntimeCompactionReadStampSchema,
  privateRuntimeCompactionSourceSchema,
  privateRuntimeCompactionTurnSchema,
  privateRuntimeCheckpointProposalSchema,
};

export const privateRuntimeCheckpointGenerationProofSchema = z
  .object({
    schemaVersion: z.literal("ecr_private_checkpoint_generation/1"),
    operationId: uuidSchema,
    sourceSnapshotId: identifierSchema,
    promptFormatRevision: identifierSchema,
    sourceViewDigest: digestSchema,
    previousCheckpoint:
      privateRuntimeCompactionPreviousCheckpointSchema.nullable(),
    phases: z.array(privateRuntimeCompactionPhaseProofSchema).min(1).max(2),
    summaryDigest: digestSchema,
    bindingDigest: digestSchema,
  })
  .strict()
  .superRefine((proof, context) => {
    const phases = proof.phases.map(({ phase }) => phase);
    const valid =
      (phases.length === 1 &&
        (phases[0] === "history" || phases[0] === "turn_prefix")) ||
      (phases.length === 2 &&
        phases[0] === "history" &&
        phases[1] === "turn_prefix");
    if (!valid) context.addIssue({ code: "custom", path: ["phases"] });
    const nodeIds = new Set(proof.phases.map(({ nodeId }) => nodeId));
    const attemptIds = new Set(proof.phases.map(({ attemptId }) => attemptId));
    if (
      nodeIds.size !== proof.phases.length ||
      attemptIds.size !== proof.phases.length
    ) {
      context.addIssue({ code: "custom", path: ["phases"] });
    }
  });

export type PrivateRuntimeCompactionPhase = ConversationRuntimeCompactionPhase;
export type PrivateRuntimeCheckpointProposal =
  ConversationRuntimeCheckpointProposal;
export type PrivateRuntimeCompactionSource =
  ConversationRuntimeCompactionSource;
export type PrivateRuntimeCompactionCandidate =
  ConversationRuntimeCompactionCandidate;
export type PrivateRuntimeCheckpointGenerationProof = z.infer<
  typeof privateRuntimeCheckpointGenerationProofSchema
>;

export type PrivateRuntimeCheckpointGenerationBinding = Readonly<{
  fixtureNamespace: string;
  principalId: string;
  threadId: string;
  epoch: string;
  runtimeRevision: string;
  policyRevision: string;
  checkpointId: string;
  revision: string;
  throughSeq: string;
  prefixDigest: string;
}>;

export type PrivateRuntimeCompactionAuthorityIdentity = Readonly<{
  operationId: string;
  graphId: string;
  nodeId: string;
  scopeKeyDigest: string;
  snapshotId: string;
  requestDigest: string;
  profileDigest: string;
  expectedAuthorizationRevision: number;
}>;

export function privateRuntimeCompactionAuthorityDigest(
  input: Readonly<{
    fixtureNamespace: string;
    principalId: string;
    workerId: string;
    source: PrivateRuntimeCompactionSource;
    phase: PrivateRuntimeCompactionPhase;
    identity: PrivateRuntimeCompactionAuthorityIdentity;
    executionFence: string;
    leaseExpiresAt: string;
    viewDigest: string;
  }>,
): string {
  return contentFreeCanonicalDigest(
    "emorapy.ecr_personal_compaction_authority.v1",
    input,
  );
}

export function privateRuntimeCheckpointSummaryDigest(summary: string): string {
  return conversationRuntimeCheckpointSummaryDigest(summary);
}

export function privateRuntimeCompactionInputManifestDigest(
  untrustedInput: unknown,
): string | null {
  return conversationRuntimeCompactionInputManifestDigest(untrustedInput);
}

export function privateRuntimeCheckpointGenerationBindingDigest(
  proof: Omit<PrivateRuntimeCheckpointGenerationProof, "bindingDigest">,
  binding: PrivateRuntimeCheckpointGenerationBinding,
): string {
  return contentFreeCanonicalDigest("emorapy.ecr_checkpoint_generation.v1", {
    proof,
    binding,
  });
}
