import { z } from "zod";

import type { ProviderRequestPreview } from "@/server/ai/conversation-runtime/openai-conversation-replay";
import type {
  ConversationRuntimeRequestKind,
  FrozenConversationRuntimeProviderProfile,
} from "@/server/ai/conversation-runtime/provider-request-binding";
import type { HardenedOpenAIResponsesRawBoundary } from "@/server/ai/openai/hardened-openai-responses-boundary";
import {
  conversationRuntimeRequestBindingSchema,
  frozenConversationRuntimeProviderProfileSchema,
} from "@/server/ai/conversation-runtime/provider-request-binding";

export const conversationRuntimeTaskId = "AI-CHAT-RUNTIME-001" as const;
export const conversationRuntimeInputProfileId =
  "conversation_runtime_v1" as const;

const identifierSchema = z
  .string()
  .min(1)
  .refine((value) => value.trim().length > 0);
const digestSchema = z.string().regex(/^[a-f0-9]{64}$/);
const safeNonnegativeIntegerSchema = z
  .number()
  .int()
  .nonnegative()
  .refine(Number.isSafeInteger);
const positiveSafeIntegerSchema = z
  .number()
  .int()
  .positive()
  .refine(Number.isSafeInteger);

export const conversationRuntimeRunPolicySchema = z
  .object({
    schemaVersion: z.literal("ecr_runtime_run_policy/1"),
    revision: identifierSchema,
    maxProviderAttempts: positiveSafeIntegerSchema,
    deadlineAt: z.string().datetime({ offset: false }),
    approvedProfileDigests: z
      .array(digestSchema)
      .min(1)
      .superRefine((digests, context) => {
        for (let index = 1; index < digests.length; index += 1) {
          const previous = digests[index - 1];
          const current = digests[index];
          if (
            previous === undefined ||
            current === undefined ||
            previous >= current
          ) {
            context.addIssue({
              code: "custom",
              path: [index],
              message: "Approved profile digests must be unique and sorted.",
            });
          }
        }
      }),
  })
  .strict();

export type ConversationRuntimeRunPolicy = z.infer<
  typeof conversationRuntimeRunPolicySchema
>;

export const conversationRuntimeOperationPurposeSchema = z.enum([
  "reply",
  "compaction",
  "case_maintenance",
]);
export type ConversationRuntimeOperationPurpose = z.infer<
  typeof conversationRuntimeOperationPurposeSchema
>;

export const conversationRuntimeAuthorizationSchema = z
  .object({
    state: z.literal("authorized"),
    revision: positiveSafeIntegerSchema,
    decisionDigest: digestSchema,
  })
  .strict();

export const conversationRuntimeReservationSchema = z
  .object({
    inputTokens: safeNonnegativeIntegerSchema,
    outputTokens: safeNonnegativeIntegerSchema,
    nanoUsd: positiveSafeIntegerSchema,
  })
  .strict();

export const conversationRuntimeWorstCaseSchema =
  conversationRuntimeReservationSchema;

export const conversationRuntimeOperationRegistrationSerializableSchema = z
  .object({
    operationId: z.uuid(),
    scopeKeyDigest: digestSchema,
    runtimeRevision: identifierSchema,
    authorization: conversationRuntimeAuthorizationSchema,
    runPolicy: conversationRuntimeRunPolicySchema,
    reservation: conversationRuntimeReservationSchema,
    firstNode: z
      .object({
        logicalNodeKey: identifierSchema.max(128),
        snapshotId: identifierSchema,
        purpose: conversationRuntimeOperationPurposeSchema,
        profile: frozenConversationRuntimeProviderProfileSchema,
        requestKind: conversationRuntimeRequestBindingSchema.shape.requestKind,
        preview: z.unknown(),
        worstCase: conversationRuntimeWorstCaseSchema,
      })
      .strict(),
  })
  .strict();

export type ConversationRuntimeOperationRegistrationSerializable = z.infer<
  typeof conversationRuntimeOperationRegistrationSerializableSchema
>;

export type ConversationRuntimeOperationRegistrationInput = Readonly<{
  operationId: string;
  scopeKeyDigest: string;
  runtimeRevision: string;
  authorization: z.infer<typeof conversationRuntimeAuthorizationSchema>;
  runPolicy: ConversationRuntimeRunPolicy;
  reservation: z.infer<typeof conversationRuntimeReservationSchema>;
  firstNode: Readonly<{
    logicalNodeKey: string;
    snapshotId: string;
    purpose: ConversationRuntimeOperationPurpose;
    profile: FrozenConversationRuntimeProviderProfile;
    requestKind: ConversationRuntimeRequestKind;
    preview: ProviderRequestPreview;
    boundary: HardenedOpenAIResponsesRawBoundary;
    worstCase: z.infer<typeof conversationRuntimeWorstCaseSchema>;
  }>;
}>;

export function parseConversationRuntimeOperationRegistrationSerializable(
  input: unknown,
): ConversationRuntimeOperationRegistrationSerializable | null {
  const parsed =
    conversationRuntimeOperationRegistrationSerializableSchema.safeParse(input);
  return parsed.success ? parsed.data : null;
}
