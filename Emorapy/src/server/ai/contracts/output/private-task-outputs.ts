import { z } from "zod";

import {
  claimTypeSchema,
  commonOutputShape,
  effectFieldsShape,
  outputSourceIdSchema,
} from "@/server/ai/contracts/output/common-output";
import {
  livingMemoryClasses,
  livingMemorySensitivities,
} from "@/shared/contracts/living-memory";

export const privateReflectionOutputSchema = z
  .object({
    ...commonOutputShape,
    outputType: z.literal("private_reflection"),
    distinctions: z
      .array(
        z
          .object({
            type: claimTypeSchema,
            sourceId: outputSourceIdSchema,
            text: z.string().min(1).max(1_000),
            confidenceLabel: z.enum(["direct", "tentative", "unknown"]),
          })
          .strict(),
      )
      .min(1)
      .max(16),
    questions: z.array(z.string().min(1).max(500)).max(6),
    capsuleCandidate: z
      .object({
        sourceIds: z.array(outputSourceIdSchema).min(1).max(12),
        minimumText: z.string().min(1).max(1_500),
        claimType: claimTypeSchema,
        purpose: z.string().min(1).max(96),
      })
      .strict()
      .optional(),
  })
  .strict();

export const privateConversationOutputSchema = z
  .object({
    ...commonOutputShape,
    outputType: z.literal("private_conversation"),
    userVisibleText: z.string().min(1).max(1_500),
    responseKind: z.enum(["acknowledge", "clarify", "explore", "draft"]),
  })
  .strict();

export const contextCapsuleOutputSchema = z
  .object({
    ...commonOutputShape,
    outputType: z.literal("context_capsule_draft"),
    capsuleDrafts: z
      .array(
        z
          .object({
            sourceIds: z.array(outputSourceIdSchema).min(1).max(12),
            exactText: z.string().min(1).max(1_500),
            claimType: z.enum([
              "observation",
              "perspective",
              "feeling",
              "need",
              "boundary",
              "request",
              "constraint",
              "unknown",
            ]),
            ...effectFieldsShape,
          })
          .strict(),
      )
      .min(1)
      .max(6),
    omittedSourceIds: z
      .array(
        z
          .object({
            sourceId: outputSourceIdSchema,
            reasonClass: z.enum(["not_needed", "unsupported", "too_private"]),
          })
          .strict(),
      )
      .max(12),
  })
  .extend({ schemaVersion: z.literal("2") })
  .strict();

export const privateLearningOutputSchema = z
  .object({
    ...commonOutputShape,
    outputType: z.literal("private_learning_proposal"),
    proposal: z
      .object({
        sourceIds: z.array(outputSourceIdSchema).min(1).max(12),
        exactText: z.string().min(1).max(1_500),
        claimType: claimTypeSchema,
        proposedTarget: z.enum([
          "private_profile",
          "private_case_context",
          "shared_memory_proposal",
        ]),
        ...effectFieldsShape,
      })
      .strict(),
    limitations: z.array(z.string().min(1).max(500)).max(8),
  })
  .strict();

export const livingMemoryLearningOutputSchema = z
  .object({
    ...commonOutputShape,
    outputType: z.literal("living_memory_learning_candidates"),
    candidates: z
      .array(
        z
          .object({
            sourceIds: z.array(outputSourceIdSchema).min(1).max(8),
            statement: z.string().trim().min(1).max(1_500),
            evidenceKind: z.enum(["exact_owner_statement", "inferred_pattern"]),
            subjectKind: z.enum([
              "owner_self",
              "partner_attributed",
              "relationship_dynamic",
            ]),
            memoryClass: z.enum(livingMemoryClasses),
            sensitivity: z.enum(livingMemorySensitivities),
            stability: z.enum(["stable", "temporary", "uncertain"]),
            conflictStatus: z.enum(["none", "possible", "known"]),
            confidenceBand: z.enum(["low", "medium", "high"]),
            limitations: z.array(z.string().trim().min(1).max(300)).max(4),
          })
          .strict(),
      )
      .max(4),
    limitations: z.array(z.string().trim().min(1).max(500)).max(8),
  })
  .strict();
