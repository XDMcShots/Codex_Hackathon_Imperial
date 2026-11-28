import { z } from "zod";

import {
  conversationRuntimeCheckpointProposalSchema,
  conversationRuntimeCheckpointSummaryDigest,
  conversationRuntimeCompactionPhaseProofSchema,
  conversationRuntimeCompactionPhaseSchema,
  conversationRuntimeCompactionPreviousCheckpointSchema,
  conversationRuntimeCompactionReadStampSchema,
  conversationRuntimeCompactionTurnSchema,
} from "@/server/ai/conversation-runtime/contracts/compaction";
import type { ConversationRuntimeAuthorizeIdentity } from "@/server/ai/conversation-runtime/contracts/attempt-admission";
import type {
  ConversationRuntimeCheckpointProposal,
  ConversationRuntimeCompactionCandidate,
  ConversationRuntimeCompactionPhase,
  ConversationRuntimeCompactionPhaseProof,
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
  conversationRuntimeCheckpointProposalSchema as sharedRuntimeCheckpointProposalSchema,
  conversationRuntimeCompactionPhaseSchema as sharedRuntimeCompactionPhaseSchema,
  conversationRuntimeCompactionPreviousCheckpointSchema as sharedRuntimeCompactionPreviousCheckpointSchema,
  conversationRuntimeCompactionReadStampSchema as sharedRuntimeCompactionReadStampSchema,
  conversationRuntimeCompactionTurnSchema as sharedRuntimeCompactionTurnSchema,
};

export const sharedRuntimeCheckpointGenerationProofSchema = z
  .object({
    schemaVersion: z.literal("ecr_shared_checkpoint_generation/1"),
    operationId: uuidSchema,
    actorId: uuidSchema,
    sourceSnapshotId: identifierSchema,
    promptFormatRevision: identifierSchema,
    sourceViewDigest: digestSchema,
    previousCheckpoint:
      conversationRuntimeCompactionPreviousCheckpointSchema.nullable(),
    phases: z
      .array(conversationRuntimeCompactionPhaseProofSchema)
      .min(1)
      .max(2),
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

export type SharedRuntimeCheckpointProposal =
  ConversationRuntimeCheckpointProposal;
export type SharedRuntimeCheckpointGenerationProof = z.infer<
  typeof sharedRuntimeCheckpointGenerationProofSchema
>;
export type SharedRuntimeCompactionPhaseProof =
  ConversationRuntimeCompactionPhaseProof;

export type SharedRuntimeCheckpointGenerationBinding = Readonly<{
  fixtureNamespace: string;
  roomId: string;
  caseId: string;
  relationshipId: string;
  epoch: string;
  runtimeRevision: string;
  policyRevision: string;
  checkpointId: string;
  revision: string;
  throughSeq: string;
  prefixDigest: string;
}>;

export function sharedRuntimeCheckpointSummaryDigest(summary: string): string {
  return conversationRuntimeCheckpointSummaryDigest(summary);
}

export function sharedRuntimeCompactionAuthorityDigest(
  input: Readonly<{
    fixtureNamespace: string;
    principalId: string;
    workerId: string;
    source: ConversationRuntimeCompactionSource;
    phase: ConversationRuntimeCompactionPhase;
    identity: ConversationRuntimeAuthorizeIdentity;
    executionFence: string;
    leaseExpiresAt: string;
    viewDigest: string;
  }>,
): string {
  return contentFreeCanonicalDigest(
    "emorapy.ecr_shared_compaction_authority.v1",
    input,
  );
}

export function sharedRuntimeCheckpointGeneratedCommitDigest(
  input: Readonly<{
    source: ConversationRuntimeCompactionSource;
    candidate: ConversationRuntimeCompactionCandidate;
    phaseProofs: readonly ConversationRuntimeCompactionPhaseProof[];
  }>,
): string {
  return contentFreeCanonicalDigest(
    "emorapy.ecr_shared_checkpoint_generated_commit.v1",
    input,
  );
}

export function sharedRuntimeCheckpointGenerationBindingDigest(
  proof: Omit<SharedRuntimeCheckpointGenerationProof, "bindingDigest">,
  binding: SharedRuntimeCheckpointGenerationBinding,
): string {
  return contentFreeCanonicalDigest(
    "emorapy.ecr_shared_checkpoint_generation.v1",
    { proof, binding },
  );
}
