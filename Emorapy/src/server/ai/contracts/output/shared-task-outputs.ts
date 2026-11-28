import { z } from "zod";

import {
  commonOutputShape,
  outputSourceIdSchema,
} from "@/server/ai/contracts/output/common-output";
import { livingMemorySensitivities } from "@/shared/contracts/living-memory";
import { sharedFrameRepresentationQuestionIds } from "@/shared/contracts/room";

const labeledSharedItemSchema = z
  .object({
    sourceIds: z.array(outputSourceIdSchema).min(1).max(12),
    text: z.string().min(1).max(1_500),
    attribution: z.string().min(1).max(160),
  })
  .strict();

export const sharedFrameOutputSchema = z
  .object({
    ...commonOutputShape,
    schemaVersion: z.literal("2"),
    outputType: z.literal("shared_issue_frame"),
    timelineItems: z
      .array(
        labeledSharedItemSchema.extend({
          claimType: z.enum(["fact", "perspective", "dispute", "unknown"]),
        }),
      )
      .max(16),
    facts: z.array(labeledSharedItemSchema).max(12),
    perspectives: z.array(labeledSharedItemSchema).max(12),
    disputes: z.array(labeledSharedItemSchema).max(12),
    unknowns: z.array(labeledSharedItemSchema).max(12),
    provisionalSynthesis: z
      .object({
        sourceIds: z.array(outputSourceIdSchema).min(1).max(12),
        text: z.string().min(1).max(1_500),
        limitations: z.array(z.string().min(1).max(500)).max(8),
      })
      .strict()
      .optional(),
    representationQuestions: z
      .array(z.enum(sharedFrameRepresentationQuestionIds))
      .max(6),
  })
  .strict();

export const facilitatorInterventionOutputSchema = z
  .object({
    ...commonOutputShape,
    schemaVersion: z.enum(["1", "2"]),
    outputType: z.literal("facilitator_intervention"),
    intervention: z
      .object({
        sourceIds: z.array(outputSourceIdSchema).min(1).max(12),
        triggerId: z.string().min(1).max(96),
        charterRuleId: z.string().min(1).max(96),
        outputType: z.enum([
          "reflection",
          "clarification",
          "boundary_reminder",
        ]),
        userVisibleText: z.string().min(1).max(1_500),
      })
      .strict(),
    rationale: z.string().min(1).max(500),
    proposedSummary: z
      .object({
        sourceIds: z.array(outputSourceIdSchema).min(1).max(12),
        text: z.string().min(1).max(1_500),
      })
      .strict()
      .optional(),
    moduleOffer: z
      .object({
        moduleId: z.enum(["perspective_exchange"]),
        purpose: z.string().min(1).max(300),
      })
      .strict()
      .optional(),
  })
  .strict();

export const sharedConversationOutputSchema = z
  .object({
    ...commonOutputShape,
    outputType: z.literal("shared_conversation"),
    userVisibleText: z.string().min(1).max(1_500),
    replyToSourceId: outputSourceIdSchema,
    responseKind: z.enum([
      "clarification",
      "reflection",
      "translation",
      "neutral_question",
      "wording_suggestion",
    ]),
  })
  .strict();

export const relationshipMemoryLearningOutputSchema = z
  .object({
    ...commonOutputShape,
    outputType: z.literal("relationship_memory_learning_candidates"),
    candidates: z
      .array(
        z
          .object({
            sourceIds: z.array(outputSourceIdSchema).min(2).max(8),
            statement: z.string().trim().min(1).max(1_500),
            supportImplication: z.string().trim().min(1).max(600),
            subjectKind: z.enum(["relationship_process", "participant_trait"]),
            sensitivity: z.enum(livingMemorySensitivities),
            stability: z.enum(["stable", "temporary", "uncertain"]),
            conflictStatus: z.enum(["none", "possible", "known"]),
            confidenceBand: z.enum(["low", "medium", "high"]),
            limitations: z.array(z.string().trim().min(1).max(300)).max(4),
          })
          .strict(),
      )
      .max(1),
    limitations: z.array(z.string().trim().min(1).max(500)).max(8),
  })
  .strict();

export const agreementProposalOutputSchema = z
  .object({
    ...commonOutputShape,
    outputType: z.literal("agreement_proposal"),
    proposals: z
      .array(
        z
          .object({
            sourceIds: z.array(outputSourceIdSchema).min(1).max(12),
            exactText: z.string().min(1).max(1_500),
            responsibilities: z.array(z.string().min(1).max(500)).min(1).max(8),
            trigger: z.string().min(1).max(500),
            expectedAction: z.string().min(1).max(500),
            exceptions: z.array(z.string().min(1).max(500)).max(8),
            reviewCondition: z.string().min(1).max(500),
          })
          .strict(),
      )
      .min(1)
      .max(6),
    unresolvedItems: z.array(z.string().min(1).max(500)).max(12),
    limitations: z.array(z.string().min(1).max(500)).max(8),
  })
  .strict();

export const activityCandidateOutputSchema = z
  .object({
    ...commonOutputShape,
    outputType: z.literal("activity_candidate_set"),
    candidates: z
      .array(
        z
          .object({
            sourceIds: z.array(outputSourceIdSchema).min(1).max(12),
            title: z.string().min(1).max(160),
            description: z.string().min(1).max(1_000),
            repairPurpose: z.string().min(1).max(300),
            practicalConstraints: z.array(z.string().min(1).max(300)).max(8),
            evidenceLimitation: z.string().min(1).max(500),
          })
          .strict(),
      )
      .max(6),
    noSuitableCandidateReason: z
      .enum(["constraints_conflict", "insufficient_shared_context"])
      .optional(),
    limitations: z.array(z.string().min(1).max(500)).max(8),
  })
  .strict();
