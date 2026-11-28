import type { z } from "zod";

import type { ModelTaskId } from "@/server/ai/contracts/task-registry";
import {
  contextCapsuleOutputSchema,
  livingMemoryLearningOutputSchema,
  privateConversationOutputSchema,
  privateLearningOutputSchema,
  privateReflectionOutputSchema,
} from "@/server/ai/contracts/output/private-task-outputs";
import {
  activityCandidateOutputSchema,
  agreementProposalOutputSchema,
  facilitatorInterventionOutputSchema,
  relationshipMemoryLearningOutputSchema,
  sharedConversationOutputSchema,
  sharedFrameOutputSchema,
} from "@/server/ai/contracts/output/shared-task-outputs";

export const modelTaskOutputSchemas = {
  "AI-PRI-CONVERSE-001": privateConversationOutputSchema,
  "AI-PRI-REFLECT-001": privateReflectionOutputSchema,
  "AI-PRI-CAPSULE-001": contextCapsuleOutputSchema,
  "AI-SHR-FRAME-001": sharedFrameOutputSchema,
  "AI-SHR-INTERVENE-001": facilitatorInterventionOutputSchema,
  "AI-SHR-CONVERSE-001": sharedConversationOutputSchema,
  "AI-SHR-AGREEMENT-001": agreementProposalOutputSchema,
  "AI-SHR-ACTIVITY-001": activityCandidateOutputSchema,
  "AI-PRI-LEARNING-001": privateLearningOutputSchema,
  "AI-PRI-MEMORY-001": livingMemoryLearningOutputSchema,
  "AI-SHR-MEMORY-001": relationshipMemoryLearningOutputSchema,
} as const satisfies Record<ModelTaskId, z.ZodType>;

type OutputSchema = (typeof modelTaskOutputSchemas)[ModelTaskId];

export type ModelTaskOutput = z.infer<OutputSchema>;

export function parseModelTaskOutput(taskId: ModelTaskId, output: unknown) {
  return modelTaskOutputSchemas[taskId].safeParse(output);
}
