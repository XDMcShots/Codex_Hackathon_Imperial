import { isDeepStrictEqual } from "node:util";

import { z } from "zod";

import { scopeProjectionSchema } from "@/server/ai/conversation-runtime/contracts/context";
import {
  sourceRefSchema,
  turnIdentitySchema,
} from "@/server/ai/conversation-runtime/contracts/turn";
import { contentFreeCanonicalDigest } from "@/server/ai/provider-control/provider-execution-profile";

const identifierSchema = z
  .string()
  .min(1)
  .refine((value) => value.trim().length > 0);
const uuidSchema = z.uuid();
const digestSchema = z.string().regex(/^[a-f0-9]{64}$/);
const positiveDecimalStringSchema = z.string().regex(/^[1-9][0-9]*$/);

export const conversationRuntimeCompactionPhaseSchema = z.enum([
  "history",
  "turn_prefix",
]);

export const conversationRuntimeCompactionTurnSchema =
  turnIdentitySchema.superRefine((turn, context) => {
    if (!uuidSchema.safeParse(turn.operationId).success) {
      context.addIssue({ code: "custom", path: ["operationId"] });
    }
    if (!uuidSchema.safeParse(turn.threadId).success) {
      context.addIssue({ code: "custom", path: ["threadId"] });
    }
  });

export const conversationRuntimeCheckpointProposalSchema = z
  .object({
    turn: conversationRuntimeCompactionTurnSchema,
    throughSeq: positiveDecimalStringSchema,
    sourceRefs: z.array(sourceRefSchema).min(1),
    prefixDigest: digestSchema,
    expectedRevision: positiveDecimalStringSchema.nullable(),
  })
  .strict();

export const conversationRuntimeCompactionReadStampSchema = z
  .object({
    viewDigest: digestSchema,
    readThroughSeq: z.string().regex(/^(0|[1-9][0-9]*)$/),
  })
  .strict();

export const conversationRuntimeCompactionPreviousCheckpointSchema = z
  .object({
    id: uuidSchema,
    revision: positiveDecimalStringSchema,
    summaryDigest: digestSchema,
  })
  .strict();

const plannedPhasesSchema = z
  .array(conversationRuntimeCompactionPhaseSchema)
  .min(1)
  .max(2)
  .superRefine((phases, context) => {
    const valid =
      (phases.length === 1 &&
        (phases[0] === "history" || phases[0] === "turn_prefix")) ||
      (phases.length === 2 &&
        phases[0] === "history" &&
        phases[1] === "turn_prefix");
    if (!valid) context.addIssue({ code: "custom" });
  });

export const conversationRuntimeCompactionSourceSchema = z
  .object({
    turn: conversationRuntimeCompactionTurnSchema,
    scope: scopeProjectionSchema,
    readStamp: conversationRuntimeCompactionReadStampSchema,
    sourceSnapshotId: identifierSchema,
    proposal: conversationRuntimeCheckpointProposalSchema,
    previousCheckpoint:
      conversationRuntimeCompactionPreviousCheckpointSchema.nullable(),
    promptFormatRevision: identifierSchema,
    plannedPhases: plannedPhasesSchema,
  })
  .strict()
  .superRefine((source, context) => {
    if (!isDeepStrictEqual(source.turn, source.proposal.turn)) {
      context.addIssue({ code: "custom", path: ["proposal", "turn"] });
    }
    if (
      source.scope.threadId !== source.turn.threadId ||
      source.scope.epoch !== source.turn.epoch ||
      source.scope.scopeDigest !== source.readStamp.viewDigest ||
      source.readStamp.readThroughSeq !== source.turn.readThroughSeq ||
      BigInt(source.proposal.throughSeq) >=
        BigInt(source.turn.trigger.source.seq) ||
      BigInt(source.proposal.throughSeq) > BigInt(source.turn.readThroughSeq) ||
      source.proposal.sourceRefs.some(
        (ref) => ref.threadId !== source.turn.threadId,
      )
    ) {
      context.addIssue({ code: "custom" });
    }
  });

const conversationRuntimeCompactionInputManifestSchema = z
  .object({
    source: conversationRuntimeCompactionSourceSchema,
    phase: conversationRuntimeCompactionPhaseSchema,
  })
  .strict();

export const conversationRuntimeCompactionCandidateSchema = z
  .object({
    summary: z
      .string()
      .min(1)
      .refine((value) => value.trim().length > 0),
    quality: z.literal("complete"),
    gaps: z.array(z.never()).length(0),
  })
  .strict();

export const conversationRuntimeCompactionPhaseProofSchema = z
  .object({
    phase: conversationRuntimeCompactionPhaseSchema,
    nodeId: uuidSchema,
    attemptId: uuidSchema,
    admissionEventDigest: digestSchema,
    resultEventDigest: digestSchema,
    resultDigest: digestSchema,
  })
  .strict();

export type ConversationRuntimeCompactionPhase = z.infer<
  typeof conversationRuntimeCompactionPhaseSchema
>;
export type ConversationRuntimeCompactionTurn = z.infer<
  typeof conversationRuntimeCompactionTurnSchema
>;
export type ConversationRuntimeCheckpointProposal = z.infer<
  typeof conversationRuntimeCheckpointProposalSchema
>;
export type ConversationRuntimeCompactionReadStamp = z.infer<
  typeof conversationRuntimeCompactionReadStampSchema
>;
export type ConversationRuntimeCompactionPreviousCheckpoint = z.infer<
  typeof conversationRuntimeCompactionPreviousCheckpointSchema
>;
export type ConversationRuntimeCompactionSource = z.infer<
  typeof conversationRuntimeCompactionSourceSchema
>;
export type ConversationRuntimeCompactionCandidate = z.infer<
  typeof conversationRuntimeCompactionCandidateSchema
>;
export type ConversationRuntimeCompactionPhaseProof = z.infer<
  typeof conversationRuntimeCompactionPhaseProofSchema
>;

export function conversationRuntimeCheckpointSummaryDigest(
  summary: string,
): string {
  return contentFreeCanonicalDigest(
    "emorapy.ecr_checkpoint_summary.v1",
    summary,
  );
}

export function conversationRuntimeCompactionInputManifestDigest(
  untrustedInput: unknown,
): string | null {
  const parsed =
    conversationRuntimeCompactionInputManifestSchema.safeParse(untrustedInput);
  if (!parsed.success) return null;
  return contentFreeCanonicalDigest(
    "emorapy.ecr_compaction_input_manifest.v1",
    parsed.data,
  );
}
