import { z } from "zod";

import { personalTodoCandidateSchema } from "@/shared/contracts/personal-chat-todo";

import { caseDeltaSchema } from "@/server/ai/conversation-runtime/contracts/case";
import { toolCallSchema } from "@/server/ai/conversation-runtime/contracts/context";
import { sourceRefSchema } from "@/server/ai/conversation-runtime/contracts/turn";

const idSchema = z.string().min(1);
const safeNonnegativeIntegerSchema = z
  .number()
  .int()
  .nonnegative()
  .refine(Number.isSafeInteger);

const utcRfc3339Schema = z.string().datetime({ offset: false });

const attemptObservationUsageV1Schema = z
  .object({
    inputTokens: safeNonnegativeIntegerSchema.nullable(),
    cachedInputTokens: safeNonnegativeIntegerSchema.nullable(),
    outputTokens: safeNonnegativeIntegerSchema.nullable(),
    reasoningTokens: safeNonnegativeIntegerSchema.nullable(),
    totalTokens: safeNonnegativeIntegerSchema.nullable(),
    final: z.boolean(),
    tokenSemanticsRevision: z.literal("openai_responses_tokens/1"),
    rateRevision: z.null(),
  })
  .strict();

const attemptObservationUsageV2Schema = z
  .object({
    inputTokens: safeNonnegativeIntegerSchema.nullable(),
    cachedInputTokens: safeNonnegativeIntegerSchema.nullable(),
    outputTokens: safeNonnegativeIntegerSchema.nullable(),
    reasoningTokens: safeNonnegativeIntegerSchema.nullable(),
    totalTokens: safeNonnegativeIntegerSchema.nullable(),
    cacheWriteTokens: safeNonnegativeIntegerSchema.nullable(),
    cacheWrite30mTokens: safeNonnegativeIntegerSchema.nullable(),
    cacheWrite12hTokens: safeNonnegativeIntegerSchema.nullable(),
    final: z.boolean(),
    tokenSemanticsRevision: z.literal("openai_responses_tokens/2"),
    rateRevision: z.null(),
  })
  .strict();

export const attemptObservationUsageSchema = z.union([
  attemptObservationUsageV1Schema,
  attemptObservationUsageV2Schema,
]);

const attemptObservationFieldsSchema = z.object({
  operationId: idSchema,
  attemptId: idSchema,
  purpose: z.enum([
    "reply",
    "tool_continuation",
    "compaction",
    "case_maintenance",
  ]),
  ordinal: z.number().int().positive().refine(Number.isSafeInteger),
  snapshotId: idSchema,
  provider: z.literal("openai"),
  modelProfileRevision: idSchema,
  returnedModel: idSchema.nullable(),
  providerRequestId: idSchema.nullable(),
  httpStatus: z.number().int().min(100).max(599).nullable(),
  sendState: z.enum(["intent_recorded", "sent", "not_sent", "unknown"]),
  outcome: z.enum(["completed", "failed_known", "outcome_unknown"]),
  observedAt: utcRfc3339Schema,
});

const attemptObservationV1Schema = attemptObservationFieldsSchema
  .extend({
    schemaVersion: z.literal("attempt/1"),
    usage: attemptObservationUsageV1Schema,
  })
  .strict();

export const attemptObservationV2Schema = attemptObservationFieldsSchema
  .extend({
    schemaVersion: z.literal("attempt/2"),
    effectiveServiceTier: z
      .string()
      .refine((value) => value.trim().length > 0)
      .nullable(),
    usage: attemptObservationUsageV2Schema,
  })
  .strict();

export const attemptObservationSchema = z.discriminatedUnion("schemaVersion", [
  attemptObservationV1Schema,
  attemptObservationV2Schema,
]);

export type AttemptObservation = z.infer<typeof attemptObservationSchema>;
export type AttemptObservationV2 = z.infer<typeof attemptObservationV2Schema>;
export type AttemptObservationUsageV2 = z.infer<
  typeof attemptObservationUsageV2Schema
>;
export type AttemptObservationUsage = z.infer<
  typeof attemptObservationUsageSchema
>;
export type ConversationRuntimeToolCall = z.infer<typeof toolCallSchema>;

export const replyCandidateSchema = z
  .object({
    schemaVersion: z.literal("reply/1"),
    operationId: idSchema,
    attemptId: idSchema,
    snapshotId: idSchema,
    replyToTriggerId: idSchema,
    text: z.string().min(1),
    citedSourceRefs: z.array(sourceRefSchema),
    proposedCaseDelta: caseDeltaSchema.nullable(),
    offerHumanSupport: z.boolean().optional(),
    todoAction: personalTodoCandidateSchema.nullable().optional(),
  })
  .strict();

export const providerFailureReasonSchema = z.enum([
  "invalid_contract",
  "pre_aborted",
  "provider_configuration",
  "provider_authentication",
  "provider_permission",
  "provider_credit_or_spend",
  "provider_rate_limit",
  "provider_overload",
  "provider_refusal",
  "provider_incomplete",
  "provider_invalid_response",
  "provider_abort",
  "provider_deadline",
  "provider_transport",
  "provider_delivery_unknown",
  "provider_failed",
  "provider_cancelled",
  "provider_nonterminal",
  "model_not_allowed",
  "empty_output",
]);

export type ProviderFailureReason = z.infer<typeof providerFailureReasonSchema>;

const outcomeBaseSchema = z.object({
  observation: attemptObservationSchema,
});

export const conversationProviderOutcomeSchema = z.discriminatedUnion("kind", [
  outcomeBaseSchema
    .extend({
      kind: z.literal("reply"),
      observation: attemptObservationSchema,
      reply: replyCandidateSchema,
    })
    .strict(),
  outcomeBaseSchema
    .extend({
      kind: z.literal("safety_signal"),
      observation: attemptObservationSchema,
      signal: z.literal("private_safety_check_requested"),
    })
    .strict()
    .superRefine((outcome, context) => {
      if (
        outcome.observation.purpose !== "reply" &&
        outcome.observation.purpose !== "tool_continuation"
      ) {
        context.addIssue({
          code: "custom",
          path: ["observation", "purpose"],
          message: "Safety signals are only valid for conversation replies.",
        });
      }
    }),
  outcomeBaseSchema
    .extend({
      kind: z.literal("tool_continuation"),
      observation: attemptObservationSchema,
      calls: z.array(toolCallSchema),
    })
    .strict(),
  outcomeBaseSchema
    .extend({
      kind: z.literal("failed_known"),
      observation: attemptObservationSchema,
      reason: providerFailureReasonSchema,
    })
    .strict(),
  outcomeBaseSchema
    .extend({
      kind: z.literal("outcome_unknown"),
      observation: attemptObservationSchema,
      reason: providerFailureReasonSchema,
    })
    .strict(),
  outcomeBaseSchema
    .extend({
      kind: z.literal("not_sent"),
      observation: attemptObservationSchema,
      reason: z.enum([
        "invalid_contract",
        "pre_aborted",
        "provider_configuration",
      ]),
    })
    .strict(),
]);

const caseMaintenanceOutcomeBaseSchema = z.object({
  observation: attemptObservationV2Schema,
});

export const caseMaintenanceProviderOutcomeSchema = z
  .discriminatedUnion("kind", [
    caseMaintenanceOutcomeBaseSchema
      .extend({
        kind: z.literal("proposal"),
        delta: caseDeltaSchema,
      })
      .strict(),
    caseMaintenanceOutcomeBaseSchema
      .extend({ kind: z.literal("no_change") })
      .strict(),
  ])
  .superRefine((outcome, context) => {
    if (outcome.observation.purpose !== "case_maintenance") {
      context.addIssue({
        code: "custom",
        path: ["observation", "purpose"],
        message: "Case maintenance outcomes require maintenance purpose.",
      });
    }
  });

export type CaseMaintenanceProviderOutcome = z.infer<
  typeof caseMaintenanceProviderOutcomeSchema
>;

export type ReplyCandidate = z.infer<typeof replyCandidateSchema>;
export type ConversationProviderOutcome = z.infer<
  typeof conversationProviderOutcomeSchema
>;

const summaryOutcomeBaseSchema = z.object({
  observation: attemptObservationSchema,
});

export const summaryProviderOutcomeSchema = z.discriminatedUnion("kind", [
  summaryOutcomeBaseSchema
    .extend({
      kind: z.literal("summary"),
      text: z.string().min(1),
    })
    .strict(),
  summaryOutcomeBaseSchema
    .extend({
      kind: z.literal("failed_known"),
      reason: providerFailureReasonSchema,
    })
    .strict(),
  summaryOutcomeBaseSchema
    .extend({
      kind: z.literal("outcome_unknown"),
      reason: providerFailureReasonSchema,
    })
    .strict(),
  summaryOutcomeBaseSchema
    .extend({
      kind: z.literal("not_sent"),
      reason: z.enum([
        "invalid_contract",
        "pre_aborted",
        "provider_configuration",
      ]),
    })
    .strict(),
]);

export type SummaryProviderOutcome = z.infer<
  typeof summaryProviderOutcomeSchema
>;

export type ConversationRuntimeProviderOutcome =
  | ConversationProviderOutcome
  | SummaryProviderOutcome
  | CaseMaintenanceProviderOutcome;
