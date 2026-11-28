import { z } from "zod";

import { conversationRuntimeWorstCaseSchema } from "@/server/ai/conversation-runtime/contracts/operation-registration";
import { frozenConversationRuntimeProviderProfileSchema } from "@/server/ai/conversation-runtime/provider-request-binding";
import type { HardenedOpenAIResponsesRawBoundary } from "@/server/ai/openai/hardened-openai-responses-boundary";
import { conversationRuntimeCountResultSchema } from "@/server/ai/conversation-runtime/conversation-context-assembler";
import {
  conversationRuntimeAttemptResultPayloadSchema,
  conversationRuntimeFirstTerminalSchema,
  conversationRuntimeNativeAttemptStateSchema,
  conversationRuntimePublicationBindingSchema,
  type ConversationRuntimeNativeAttemptState,
} from "@/server/ai/conversation-runtime/contracts/attempt-result";
import type { ConversationRuntimeProviderOutcome } from "@/server/ai/conversation-runtime/contracts/outcome";

const idSchema = z
  .string()
  .min(1)
  .refine((value) => value.trim().length > 0);
const uuidSchema = z.uuid();
const digestSchema = z.string().regex(/^[a-f0-9]{64}$/);
const positiveSafeIntegerSchema = z
  .number()
  .int()
  .positive()
  .refine(Number.isSafeInteger);
const costPolicyRefSchema =
  frozenConversationRuntimeProviderProfileSchema.shape.profile.shape
    .costPolicyRef;

export const conversationRuntimeCountEvidenceSchema =
  conversationRuntimeCountResultSchema.options[1]
    .omit({ status: true })
    .extend({
      method: z.enum(["provider_input_tokens", "conservative_estimate"]),
    })
    .strict();

export const conversationRuntimeAuthorityProofSchema = z
  .object({
    operationId: uuidSchema,
    scopeKeyDigest: digestSchema,
    snapshotId: idSchema,
    requestDigest: digestSchema,
    executionFence: z.string().regex(/^[1-9][0-9]*$/),
    authorityDigest: digestSchema,
    leaseExpiresAt: z
      .string()
      .datetime({ offset: false })
      .refine((value) => value.endsWith("Z")),
  })
  .strict();

const conversationRuntimeAttemptAdmissionFieldsSchema = z
  .object({
    operationId: uuidSchema,
    graphId: uuidSchema,
    nodeId: uuidSchema,
    attemptId: uuidSchema,
    clientRequestId: uuidSchema,
    registrationDigest: digestSchema,
    snapshotId: idSchema,
    profileDigest: digestSchema,
    requestDigest: digestSchema,
    projectionDigest: digestSchema,
    authorizationRevision: positiveSafeIntegerSchema,
    budgetRevisionBefore: positiveSafeIntegerSchema,
    budgetRevisionAfter: positiveSafeIntegerSchema,
    availability: z
      .object({ gateId: uuidSchema, revision: positiveSafeIntegerSchema })
      .strict(),
    semantic: z
      .object({ breakerId: uuidSchema, revision: positiveSafeIntegerSchema })
      .strict(),
    authorityProof: conversationRuntimeAuthorityProofSchema,
    countEvidence: conversationRuntimeCountEvidenceSchema,
    costPolicyRef: costPolicyRefSchema,
    costBoundDigest: digestSchema,
  })
  .strict();

const conversationRuntimeAttemptAdmissionV1Schema =
  conversationRuntimeAttemptAdmissionFieldsSchema
    .extend({
      schemaVersion: z.literal("ecr_runtime_admission/1"),
      ordinal: z.literal(1),
      purpose: z.enum(["reply", "compaction", "case_maintenance"]),
    })
    .strict();

const conversationRuntimeAttemptAdmissionV2Schema =
  conversationRuntimeAttemptAdmissionFieldsSchema
    .extend({
      schemaVersion: z.literal("ecr_runtime_admission/2"),
      ordinal: z.number().int().min(2).refine(Number.isSafeInteger),
      purpose: z.enum(["reply", "tool_continuation", "compaction"]),
    })
    .strict();

export const conversationRuntimeAttemptAdmissionPayloadSchema = z
  .discriminatedUnion("schemaVersion", [
    conversationRuntimeAttemptAdmissionV1Schema,
    conversationRuntimeAttemptAdmissionV2Schema,
  ])
  .superRefine((payload, context) => {
    if (
      !Number.isSafeInteger(payload.budgetRevisionBefore + 1) ||
      payload.budgetRevisionAfter !== payload.budgetRevisionBefore + 1
    ) {
      context.addIssue({
        code: "custom",
        path: ["budgetRevisionAfter"],
        message: "Budget revision must advance exactly once.",
      });
    }
    if (payload.authorityProof.operationId !== payload.operationId) {
      context.addIssue({
        code: "custom",
        path: ["authorityProof", "operationId"],
        message: "Authority proof must bind the operation.",
      });
    }
  });

export const conversationRuntimeAttemptAdmissionEventSchema = z
  .object({
    fixtureNamespace: z.string().min(1).max(128),
    attemptId: uuidSchema,
    sequence: z.literal(0),
    kind: z.literal("admission"),
    payload: conversationRuntimeAttemptAdmissionPayloadSchema,
    eventDigest: digestSchema,
  })
  .strict();

export const conversationRuntimeAttemptAdmissionReceiptSchema = z
  .object({
    schemaVersion: z.literal("ecr_runtime_attempt_receipt/3"),
    operationId: uuidSchema,
    graphId: uuidSchema,
    nodeId: uuidSchema,
    attemptId: uuidSchema,
    clientRequestId: uuidSchema,
    registrationDigest: digestSchema,
    eventDigest: digestSchema,
    admission: conversationRuntimeAttemptAdmissionPayloadSchema,
    nativeState: conversationRuntimeNativeAttemptStateSchema,
    firstTerminal: conversationRuntimeFirstTerminalSchema.nullable(),
    publicationBinding: conversationRuntimePublicationBindingSchema.nullable(),
  })
  .strict()
  .superRefine((receipt, context) => {
    const published = receipt.nativeState.publicationOutcome === "published";
    if (!published) {
      if (receipt.publicationBinding !== null) {
        context.addIssue({
          code: "custom",
          path: ["publicationBinding"],
          message: "Unpublished attempts cannot have a publication binding.",
        });
      }
      return;
    }

    const firstTerminal = receipt.firstTerminal;
    const providerReply =
      firstTerminal?.payload.source === "provider" &&
      firstTerminal.payload.outcomeKind === "reply";
    if (
      receipt.nativeState.providerOutcome !== "runtime_known" ||
      receipt.nativeState.validationOutcome !== "validated" ||
      !providerReply ||
      receipt.publicationBinding === null ||
      receipt.publicationBinding.resultEventDigest !==
        firstTerminal?.eventDigest
    ) {
      context.addIssue({
        code: "custom",
        path: ["publicationBinding"],
        message:
          "Published attempts require a binding to their first terminal reply.",
      });
    }
  });

export const conversationRuntimeAttemptFinishEventSchema = z
  .object({
    sequence: z.number().int().positive().refine(Number.isSafeInteger),
    kind: z.enum(["result", "observation"]),
    eventDigest: digestSchema,
    payload: conversationRuntimeAttemptResultPayloadSchema,
  })
  .strict()
  .superRefine((event, context) => {
    if (
      (event.sequence === 1 && event.kind !== "result") ||
      (event.sequence >= 2 && event.kind !== "observation")
    ) {
      context.addIssue({
        code: "custom",
        path: ["sequence"],
        message: "Result event sequence and kind must agree.",
      });
    }
  });

export const conversationRuntimeAttemptFinishResultSchema =
  z.discriminatedUnion("status", [
    z
      .object({
        status: z.enum(["recorded", "replayed"]),
        disposition: z.enum(["first_terminal", "late_observation"]),
        receipt: conversationRuntimeAttemptAdmissionReceiptSchema,
        event: conversationRuntimeAttemptFinishEventSchema,
      })
      .strict(),
    z
      .object({
        status: z.enum([
          "invalid_input",
          "not_found",
          "conflict",
          "unavailable",
        ]),
      })
      .strict(),
  ]);

export type ConversationRuntimeCountEvidence = z.infer<
  typeof conversationRuntimeCountEvidenceSchema
>;
export type ConversationRuntimeAuthorityProof = z.infer<
  typeof conversationRuntimeAuthorityProofSchema
>;
export type ConversationRuntimeAttemptAdmissionPayload = z.infer<
  typeof conversationRuntimeAttemptAdmissionPayloadSchema
>;
export type ConversationRuntimeAttemptAdmissionEvent = z.infer<
  typeof conversationRuntimeAttemptAdmissionEventSchema
>;
export type ConversationRuntimeAttemptAdmissionReceipt = z.infer<
  typeof conversationRuntimeAttemptAdmissionReceiptSchema
>;
export type ConversationRuntimeAttemptFinishEvent = z.infer<
  typeof conversationRuntimeAttemptFinishEventSchema
>;
export type ConversationRuntimeAttemptFinishResult = z.infer<
  typeof conversationRuntimeAttemptFinishResultSchema
>;

export type ConversationRuntimeAuthorizeIdentity = Readonly<{
  operationId: string;
  graphId: string;
  nodeId: string;
  scopeKeyDigest: string;
  snapshotId: string;
  requestDigest: string;
  profileDigest: string;
  expectedAuthorizationRevision: number;
}>;

export type ConversationRuntimeAuthorizeWithinResult =
  | Readonly<{ status: "authorized"; proof: ConversationRuntimeAuthorityProof }>
  | Readonly<{ status: "denied" }>
  | Readonly<{ status: "unavailable" }>;

export type ConversationRuntimeCostEvidence = Readonly<{
  countEvidence: ConversationRuntimeCountEvidence;
  costPolicyRef: z.infer<typeof costPolicyRefSchema>;
  worstCase: z.infer<typeof conversationRuntimeWorstCaseSchema>;
}>;

export type ConversationRuntimeAttemptServiceResult =
  | Readonly<{
      status: "issued";
      receipt: ConversationRuntimeAttemptAdmissionReceipt;
      sendAuthorized: true;
      boundary: HardenedOpenAIResponsesRawBoundary;
      readState: () => Readonly<{ state: string; rawInvoked: boolean }>;
      finish: (
        outcome: ConversationRuntimeProviderOutcome,
      ) => Promise<ConversationRuntimeAttemptFinishResult>;
    }>
  | Readonly<{
      status: "replayed";
      receipt: ConversationRuntimeAttemptAdmissionReceipt;
      sendAuthorized: false;
    }>
  | Readonly<{
      status:
        "invalid_input" | "not_found" | "conflict" | "denied" | "unavailable";
    }>;

export type ConversationRuntimeAttemptReadResult =
  | Readonly<{
      status: "found";
      receipt: ConversationRuntimeAttemptAdmissionReceipt;
      nativeState: ConversationRuntimeNativeAttemptState;
    }>
  | Readonly<{ status: "not_found" | "invalid_input" | "unavailable" }>;
