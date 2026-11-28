import { z } from "zod";

import {
  conversationProviderOutcomeSchema,
  type ConversationProviderOutcome,
} from "@/server/ai/conversation-runtime/contracts/outcome";
import {
  sourceRefSchema,
  type SourceRef,
} from "@/server/ai/conversation-runtime/contracts/turn";
import { contentFreeCanonicalDigest } from "@/server/ai/provider-control/provider-execution-profile";

const uuidSchema = z.uuid();
const nonblankSchema = z
  .string()
  .min(1)
  .refine((value) => value.trim().length > 0);
const positiveDecimalStringSchema = z.string().regex(/^[1-9][0-9]*$/);
const digestSchema = z.string().regex(/^[a-f0-9]{64}$/);
const publicationSourceRefSchema = sourceRefSchema.superRefine(
  (source, context) => {
    for (const field of ["revision", "seq", "eligibilityRevision"] as const) {
      if (source[field] === "0") {
        context.addIssue({
          code: "custom",
          path: [field],
          message:
            "Published source identities require positive versions and sequences.",
        });
      }
    }
  },
);

const replyOutcomeSchema = conversationProviderOutcomeSchema.refine(
  (
    outcome,
  ): outcome is Extract<ConversationProviderOutcome, { kind: "reply" }> =>
    outcome.kind === "reply",
);

export const sharedRuntimePublicationReceiptSchema = z
  .object({
    schemaVersion: z.literal("shared_runtime_publication/1"),
    receiptId: uuidSchema,
    revision: z.literal("1"),
    fixtureNamespace: nonblankSchema,
    operationId: uuidSchema,
    threadId: uuidSchema,
    roomId: uuidSchema,
    caseId: uuidSchema,
    relationshipId: uuidSchema,
    actorId: uuidSchema,
    participantUserIds: z.tuple([uuidSchema, uuidSchema]),
    epoch: positiveDecimalStringSchema,
    historyPolicyRevision: z.literal("ecr_shared_history/1"),
    historyStartSequence: positiveDecimalStringSchema,
    readThroughSeq: positiveDecimalStringSchema,
    runtimeRevision: nonblankSchema,
    policyRevision: nonblankSchema,
    trigger: publicationSourceRefSchema,
    dependencies: z.array(publicationSourceRefSchema).min(1),
    sourceManifestDigest: digestSchema,
    scopeDigest: digestSchema,
    snapshotId: nonblankSchema,
    dependencyContentHashes: z.record(z.string().min(1), digestSchema),
    outputMessageId: uuidSchema,
    outputRevision: positiveDecimalStringSchema,
    outputSequence: positiveDecimalStringSchema,
    outputEligibilityRevision: positiveDecimalStringSchema,
    output: publicationSourceRefSchema,
    outputContentHash: digestSchema,
    graphId: uuidSchema,
    nodeId: uuidSchema,
    attemptId: uuidSchema,
    admissionEventDigest: digestSchema,
    resultEventDigest: digestSchema,
    resultDigest: digestSchema,
    dispatchAuthorityDigest: digestSchema,
    runId: uuidSchema,
    state: z.literal("published"),
    createdAt: z
      .string()
      .datetime({ offset: false })
      .refine((value) => value.endsWith("Z")),
  })
  .strict()
  .superRefine((receipt, context) => {
    if (
      receipt.threadId !== receipt.roomId ||
      receipt.runId !== receipt.operationId ||
      receipt.participantUserIds[0] >= receipt.participantUserIds[1] ||
      !receipt.participantUserIds.includes(receipt.actorId)
    ) {
      context.addIssue({
        code: "custom",
        path: ["threadId"],
        message:
          "Shared publication identity must match its Room and participants.",
      });
    }

    if (
      receipt.trigger.threadId !== receipt.roomId ||
      receipt.trigger.author.kind !== "human" ||
      receipt.trigger.author.actorId !== receipt.actorId ||
      receipt.output.threadId !== receipt.roomId ||
      receipt.output.author.kind !== "assistant" ||
      receipt.output.author.actorId !== null ||
      receipt.output.revision !== receipt.outputRevision ||
      receipt.output.seq !== receipt.outputSequence ||
      receipt.output.eligibilityRevision !==
        receipt.outputEligibilityRevision ||
      receipt.output.sourceId !== receipt.outputMessageId
    ) {
      context.addIssue({
        code: "custom",
        path: ["output"],
        message:
          "Shared publication source identities must match their persisted rows.",
      });
    }

    const historyStart = BigInt(receipt.historyStartSequence);
    const triggerSequence = BigInt(receipt.trigger.seq);
    const readThrough = BigInt(receipt.readThroughSeq);
    const outputSequence = BigInt(receipt.outputSequence);
    if (
      historyStart > triggerSequence ||
      triggerSequence > readThrough ||
      readThrough >= outputSequence
    ) {
      context.addIssue({
        code: "custom",
        path: ["readThroughSeq"],
        message: "Shared publication sequence watermarks must be ordered.",
      });
    }

    const sourceIds = receipt.dependencies.map(
      (dependency) => dependency.sourceId,
    );
    const sortedDependencies = [...receipt.dependencies].sort((left, right) => {
      const leftSequence = BigInt(left.seq);
      const rightSequence = BigInt(right.seq);
      return leftSequence < rightSequence
        ? -1
        : leftSequence > rightSequence
          ? 1
          : 0;
    });
    const triggerMatches = (source: SourceRef): boolean =>
      source.threadId === receipt.trigger.threadId &&
      source.sourceId === receipt.trigger.sourceId &&
      source.revision === receipt.trigger.revision &&
      source.seq === receipt.trigger.seq &&
      source.author.kind === receipt.trigger.author.kind &&
      source.author.actorId === receipt.trigger.author.actorId &&
      source.eligibilityRevision === receipt.trigger.eligibilityRevision;
    if (
      receipt.dependencies.some(
        (dependency) =>
          dependency.threadId !== receipt.roomId ||
          !["human", "assistant"].includes(dependency.author.kind) ||
          (dependency.author.kind === "human" &&
            !receipt.participantUserIds.includes(
              dependency.author.actorId ?? "",
            )) ||
          BigInt(dependency.seq) < historyStart ||
          BigInt(dependency.seq) > readThrough ||
          BigInt(dependency.seq) >= outputSequence,
      ) ||
      sortedDependencies.some(
        (dependency, index) => receipt.dependencies[index] !== dependency,
      ) ||
      receipt.dependencies.some((dependency, index) => {
        const previous = receipt.dependencies[index - 1];
        return (
          previous !== undefined &&
          BigInt(previous.seq) >= BigInt(dependency.seq)
        );
      }) ||
      new Set(sourceIds).size !== sourceIds.length ||
      receipt.dependencies.filter(triggerMatches).length !== 1 ||
      Object.keys(receipt.dependencyContentHashes).length !==
        sourceIds.length ||
      sourceIds.some(
        (sourceId) => !(sourceId in receipt.dependencyContentHashes),
      )
    ) {
      context.addIssue({
        code: "custom",
        path: ["dependencies"],
        message:
          "Shared publication dependencies must be unique and match their hashes.",
      });
    }
  });

export type SharedRuntimePublicationReceipt = z.infer<
  typeof sharedRuntimePublicationReceiptSchema
>;

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const nested of Object.values(value as Record<string, unknown>)) {
      deepFreeze(nested);
    }
    Object.freeze(value);
  }
  return value;
}

export function captureSharedRuntimePublicationReceipt(
  input: unknown,
): SharedRuntimePublicationReceipt {
  return deepFreeze(sharedRuntimePublicationReceiptSchema.parse(input));
}

export const sharedRuntimeReplyEnvelopeSchema = z
  .object({
    schemaVersion: z.literal("shared_runtime_reply/1"),
    receiptId: uuidSchema,
    outcome: replyOutcomeSchema,
  })
  .strict();

export type SharedRuntimeReplyEnvelope = z.infer<
  typeof sharedRuntimeReplyEnvelopeSchema
>;

export type SharedRuntimePublicationProducerDigestInput = Readonly<
  Pick<
    SharedRuntimePublicationReceipt,
    | "fixtureNamespace"
    | "operationId"
    | "receiptId"
    | "roomId"
    | "caseId"
    | "relationshipId"
    | "actorId"
    | "graphId"
    | "nodeId"
    | "attemptId"
    | "resultEventDigest"
    | "resultDigest"
    | "runtimeRevision"
    | "policyRevision"
    | "sourceManifestDigest"
    | "outputMessageId"
    | "outputRevision"
    | "outputContentHash"
  >
>;

export function sharedRuntimePublicationProducerDigest(
  input: SharedRuntimePublicationProducerDigestInput,
): string {
  return contentFreeCanonicalDigest(
    "emorapy.ecr_shared_publication_producer.v1",
    {
      fixtureNamespace: input.fixtureNamespace,
      receiptId: input.receiptId,
      roomId: input.roomId,
      caseId: input.caseId,
      relationshipId: input.relationshipId,
      actorId: input.actorId,
      operationId: input.operationId,
      graphId: input.graphId,
      nodeId: input.nodeId,
      attemptId: input.attemptId,
      resultEventDigest: input.resultEventDigest,
      resultDigest: input.resultDigest,
      runtimeRevision: input.runtimeRevision,
      policyRevision: input.policyRevision,
      sourceManifestDigest: input.sourceManifestDigest,
      outputMessageId: input.outputMessageId,
      outputRevision: input.outputRevision,
      outputContentHash: input.outputContentHash,
    },
  );
}

export type { SourceRef };
