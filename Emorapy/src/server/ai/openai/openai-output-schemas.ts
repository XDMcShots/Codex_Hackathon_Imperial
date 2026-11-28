import type { z } from "zod";

import {
  activityCandidateOutputSchema,
  agreementProposalOutputSchema,
  facilitatorInterventionOutputSchema,
  relationshipMemoryLearningOutputSchema,
  sharedConversationOutputSchema,
  sharedFrameOutputSchema,
} from "@/server/ai/contracts/output/shared-task-outputs";
import {
  contextCapsuleOutputSchema,
  livingMemoryLearningOutputSchema,
  privateConversationOutputSchema,
  privateLearningOutputSchema,
  privateReflectionOutputSchema,
} from "@/server/ai/contracts/output/private-task-outputs";
import type { ModelTaskId } from "@/server/ai/contracts/task-registry";

const privateReflectionOpenAISchema = privateReflectionOutputSchema.extend({
  proposedActions: privateReflectionOutputSchema.shape.proposedActions
    .unwrap()
    .nullable(),
  capsuleCandidate: privateReflectionOutputSchema.shape.capsuleCandidate
    .unwrap()
    .nullable(),
});

const privateConversationOpenAISchema = privateConversationOutputSchema.extend({
  proposedActions: privateConversationOutputSchema.shape.proposedActions
    .unwrap()
    .nullable(),
});

export const privateCurrentTurnOpenAISchema =
  privateConversationOpenAISchema.extend({
    sourceIds: privateConversationOutputSchema.shape.sourceIds.describe(
      "For every normal non-safety reply, include the exact current human source from privateTurnContext.currentSourceId. This binds the response to the request, including acknowledgments, questions and drafts; it does not make suggested wording factual. Never cite memory or prior AI context. Existing safety routing may use an empty list.",
    ),
  });

const contextCapsuleOpenAISchema = contextCapsuleOutputSchema.extend({
  proposedActions: contextCapsuleOutputSchema.shape.proposedActions
    .unwrap()
    .nullable(),
});

const sharedFrameOpenAISchema = sharedFrameOutputSchema.extend({
  proposedActions: sharedFrameOutputSchema.shape.proposedActions
    .unwrap()
    .nullable(),
  provisionalSynthesis: sharedFrameOutputSchema.shape.provisionalSynthesis
    .unwrap()
    .nullable(),
});

const facilitatorInterventionOpenAISchema =
  facilitatorInterventionOutputSchema.extend({
    proposedActions: facilitatorInterventionOutputSchema.shape.proposedActions
      .unwrap()
      .nullable(),
    proposedSummary: facilitatorInterventionOutputSchema.shape.proposedSummary
      .unwrap()
      .nullable(),
    moduleOffer: facilitatorInterventionOutputSchema.shape.moduleOffer
      .unwrap()
      .nullable(),
  });

const sharedConversationOpenAISchema = sharedConversationOutputSchema.extend({
  proposedActions: sharedConversationOutputSchema.shape.proposedActions
    .unwrap()
    .nullable(),
});

const agreementProposalOpenAISchema = agreementProposalOutputSchema.extend({
  proposedActions: agreementProposalOutputSchema.shape.proposedActions
    .unwrap()
    .nullable(),
});

const activityCandidateOpenAISchema = activityCandidateOutputSchema.extend({
  proposedActions: activityCandidateOutputSchema.shape.proposedActions
    .unwrap()
    .nullable(),
  noSuitableCandidateReason:
    activityCandidateOutputSchema.shape.noSuitableCandidateReason
      .unwrap()
      .nullable(),
});

const privateLearningOpenAISchema = privateLearningOutputSchema.extend({
  proposedActions: privateLearningOutputSchema.shape.proposedActions
    .unwrap()
    .nullable(),
});

const livingMemoryLearningOpenAISchema =
  livingMemoryLearningOutputSchema.extend({
    proposedActions: livingMemoryLearningOutputSchema.shape.proposedActions
      .unwrap()
      .nullable(),
  });

const relationshipMemoryLearningOpenAISchema =
  relationshipMemoryLearningOutputSchema.extend({
    proposedActions:
      relationshipMemoryLearningOutputSchema.shape.proposedActions
        .unwrap()
        .nullable(),
  });

export const openAIModelTaskOutputSchemas = {
  "AI-PRI-CONVERSE-001": privateConversationOpenAISchema,
  "AI-PRI-REFLECT-001": privateReflectionOpenAISchema,
  "AI-PRI-CAPSULE-001": contextCapsuleOpenAISchema,
  "AI-SHR-FRAME-001": sharedFrameOpenAISchema,
  "AI-SHR-INTERVENE-001": facilitatorInterventionOpenAISchema,
  "AI-SHR-CONVERSE-001": sharedConversationOpenAISchema,
  "AI-SHR-AGREEMENT-001": agreementProposalOpenAISchema,
  "AI-SHR-ACTIVITY-001": activityCandidateOpenAISchema,
  "AI-PRI-LEARNING-001": privateLearningOpenAISchema,
  "AI-PRI-MEMORY-001": livingMemoryLearningOpenAISchema,
  "AI-SHR-MEMORY-001": relationshipMemoryLearningOpenAISchema,
} as const satisfies Record<ModelTaskId, z.ZodType>;

const nullableOptionalFields = {
  "AI-PRI-CONVERSE-001": ["proposedActions"],
  "AI-PRI-REFLECT-001": ["proposedActions", "capsuleCandidate"],
  "AI-PRI-CAPSULE-001": ["proposedActions"],
  "AI-SHR-FRAME-001": ["proposedActions", "provisionalSynthesis"],
  "AI-SHR-INTERVENE-001": ["proposedActions", "proposedSummary", "moduleOffer"],
  "AI-SHR-CONVERSE-001": ["proposedActions"],
  "AI-SHR-AGREEMENT-001": ["proposedActions"],
  "AI-SHR-ACTIVITY-001": ["proposedActions", "noSuitableCandidateReason"],
  "AI-PRI-LEARNING-001": ["proposedActions"],
  "AI-PRI-MEMORY-001": ["proposedActions"],
  "AI-SHR-MEMORY-001": ["proposedActions"],
} as const satisfies Record<ModelTaskId, readonly string[]>;

export function normalizeOpenAIModelTaskOutput(
  taskId: ModelTaskId,
  output: unknown,
): unknown {
  if (output === null || typeof output !== "object" || Array.isArray(output)) {
    return output;
  }

  const normalized = { ...(output as Readonly<Record<string, unknown>>) };
  for (const field of nullableOptionalFields[taskId]) {
    if (normalized[field] === null) delete normalized[field];
  }
  return normalized;
}
