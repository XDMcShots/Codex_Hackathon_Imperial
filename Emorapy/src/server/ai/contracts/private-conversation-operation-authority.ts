import type { ModelTaskRequest } from "@/server/ai/contracts/model-task-request";
import { modelTaskRegistry } from "@/server/ai/contracts/task-registry";

type AllowedProposedAction =
  ModelTaskRequest["constraints"]["allowedProposedActions"][number];
type ProhibitedEffect =
  ModelTaskRequest["constraints"]["prohibitedEffects"][number];

const allowedProposedActions = [
  "continue_without_ai",
] as const satisfies readonly AllowedProposedAction[];
const prohibitedEffects = [
  "authorize",
  "consent",
  "share",
  "transition_state",
  "notify",
] as const satisfies readonly ProhibitedEffect[];

export const privateConversationOperationAuthorityContract = {
  taskId: "AI-PRI-CONVERSE-001",
  taskConfiguration: modelTaskRegistry["AI-PRI-CONVERSE-001"],
  operationKind: "private_conversation_generation",
  confirmationPosture: "not_applicable",
  constraintPolicy: {
    id: "private_conversation_constraints_v1",
    allowedProposedActions,
    prohibitedEffects,
  },
} as const;
