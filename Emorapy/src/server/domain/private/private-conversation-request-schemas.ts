import { z } from "zod";

import {
  privateCurrentSegmentOnlyEffectPreviewVersion,
  privateFutureUseWithdrawalEffectPreviewVersion,
  privateResetContinuityPreviewVersion,
} from "@/shared/contracts/private-conversation";

export const appendPrivateMessageRequestSchema = z
  .object({
    text: z.string().min(1).max(4_000),
    clientMessageId: z.string().regex(/^[A-Za-z0-9_-]{8,128}$/),
    expectedThreadVersion: z.number().int().positive(),
  })
  .strict();

export const startPrivateConversationRequestSchema = z
  .object({
    command: z.literal("new_conversation"),
    expectedActiveThreadId: z.string().uuid(),
    expectedActiveThreadVersion: z.number().int().positive(),
  })
  .strict();

export const privateThreadLifecycleTransitionRequestSchema = z
  .object({
    expectedThreadVersion: z.number().int().positive(),
    expectedEligibilityEpoch: z.number().int().positive(),
  })
  .strict();

export const resetPrivateContinuityRequestSchema = z
  .object({
    effectPreviewVersion: z.literal(privateResetContinuityPreviewVersion),
    expectedThreadVersion: z.number().int().positive(),
    expectedContinuityEpoch: z.number().int().positive(),
    expectedEligibilityEpoch: z.number().int().positive(),
  })
  .strict();

export const enterPrivateCurrentSegmentOnlyRequestSchema = z
  .object({
    effectPreviewVersion: z.literal(
      privateCurrentSegmentOnlyEffectPreviewVersion,
    ),
    expectedThreadVersion: z.number().int().positive(),
    expectedContextSegmentId: z.string().uuid(),
    expectedContinuityEpoch: z.number().int().positive(),
    expectedEligibilityEpoch: z.number().int().positive(),
    expectedModeVersion: z.number().int().positive(),
  })
  .strict();

export const withdrawPrivateMessageFutureUseRequestSchema = z
  .object({
    effectPreviewVersion: z.literal(
      privateFutureUseWithdrawalEffectPreviewVersion,
    ),
    expectedThreadId: z.string().uuid(),
    expectedMessageVersion: z.number().int().positive(),
    expectedFutureModelUseState: z.literal("eligible"),
    expectedFutureModelUseVersion: z.number().int().positive(),
    expectedEligibilityEpoch: z.number().int().positive(),
  })
  .strict();

export const runPrivateConversationRequestSchema = z
  .object({
    sourceMessageId: z.string().uuid(),
    taskId: z
      .enum(["AI-PRI-CONVERSE-001", "AI-PRI-REFLECT-001"])
      .default("AI-PRI-CONVERSE-001"),
  })
  .strict();

export const runPrivateReflectionRequestSchema =
  runPrivateConversationRequestSchema;

export const privateThreadListQuerySchema = z
  .object({
    status: z.enum(["active", "archived", "all"]).default("all"),
    cursor: z.string().min(16).max(2_048).optional(),
  })
  .strict();

export const privateReadPageQuerySchema = z
  .object({ cursor: z.string().min(16).max(2_048).optional() })
  .strict();
