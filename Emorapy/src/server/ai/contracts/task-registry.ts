export const modelTaskIds = [
  "AI-PRI-CONVERSE-001",
  "AI-PRI-REFLECT-001",
  "AI-PRI-CAPSULE-001",
  "AI-SHR-FRAME-001",
  "AI-SHR-INTERVENE-001",
  "AI-SHR-CONVERSE-001",
  "AI-SHR-AGREEMENT-001",
  "AI-SHR-ACTIVITY-001",
  "AI-PRI-LEARNING-001",
  "AI-PRI-MEMORY-001",
  "AI-SHR-MEMORY-001",
] as const;

export type ModelTaskId = (typeof modelTaskIds)[number];

export const proposedActionIds = [
  "ask_question",
  "review_capsule",
  "review_frame",
  "review_proposal",
  "continue_without_ai",
  "open_private_safety_check",
] as const;

export type ProposedActionId = (typeof proposedActionIds)[number];

export type ModelTaskConfiguration = Readonly<{
  taskVersion: "1.0.0" | "2.0.0" | "3.0.0";
  promptVersion: "p1" | "p2";
  schemaVersion: "1" | "2";
  purpose: string;
  timeoutMs: number;
  maxOutputTokens: number;
  outputTokenRetry: Readonly<{
    maxAttempts: 2;
    maxOutputTokens: number;
    totalTimeoutMs: number;
  }> | null;
}>;

export const modelTaskRegistry = {
  "AI-PRI-CONVERSE-001": {
    taskVersion: "3.0.0",
    promptVersion: "p1",
    schemaVersion: "1",
    purpose: "private_conversation",
    timeoutMs: 25_000,
    maxOutputTokens: 800,
    outputTokenRetry: null,
  },
  "AI-PRI-REFLECT-001": {
    taskVersion: "1.0.0",
    promptVersion: "p1",
    schemaVersion: "1",
    purpose: "private_reflection",
    timeoutMs: 30_000,
    maxOutputTokens: 1_200,
    outputTokenRetry: null,
  },
  "AI-PRI-CAPSULE-001": {
    taskVersion: "1.0.0",
    promptVersion: "p1",
    schemaVersion: "2",
    purpose: "context_capsule_draft",
    timeoutMs: 25_000,
    maxOutputTokens: 800,
    outputTokenRetry: null,
  },
  "AI-SHR-FRAME-001": {
    taskVersion: "1.0.0",
    promptVersion: "p1",
    schemaVersion: "2",
    purpose: "shared_issue_frame",
    timeoutMs: 30_000,
    maxOutputTokens: 1_400,
    outputTokenRetry: null,
  },
  "AI-SHR-INTERVENE-001": {
    taskVersion: "2.0.0",
    promptVersion: "p2",
    schemaVersion: "2",
    purpose: "facilitator_intervention",
    timeoutMs: 25_000,
    maxOutputTokens: 700,
    outputTokenRetry: null,
  },
  "AI-SHR-CONVERSE-001": {
    taskVersion: "3.0.0",
    promptVersion: "p1",
    schemaVersion: "1",
    purpose: "shared_conversation",
    timeoutMs: 25_000,
    maxOutputTokens: 800,
    outputTokenRetry: null,
  },
  "AI-SHR-AGREEMENT-001": {
    taskVersion: "1.0.0",
    promptVersion: "p1",
    schemaVersion: "1",
    purpose: "agreement_proposal",
    timeoutMs: 25_000,
    maxOutputTokens: 1_400,
    outputTokenRetry: {
      maxAttempts: 2,
      maxOutputTokens: 2_000,
      totalTimeoutMs: 45_000,
    },
  },
  "AI-SHR-ACTIVITY-001": {
    taskVersion: "1.0.0",
    promptVersion: "p1",
    schemaVersion: "1",
    purpose: "activity_candidate_set",
    timeoutMs: 25_000,
    maxOutputTokens: 900,
    outputTokenRetry: null,
  },
  "AI-PRI-LEARNING-001": {
    taskVersion: "1.0.0",
    promptVersion: "p1",
    schemaVersion: "1",
    purpose: "private_learning_proposal",
    timeoutMs: 25_000,
    maxOutputTokens: 600,
    outputTokenRetry: null,
  },
  "AI-PRI-MEMORY-001": {
    taskVersion: "1.0.0",
    promptVersion: "p1",
    schemaVersion: "1",
    purpose: "living_memory_extraction",
    timeoutMs: 25_000,
    maxOutputTokens: 1_000,
    outputTokenRetry: null,
  },
  "AI-SHR-MEMORY-001": {
    taskVersion: "1.0.0",
    promptVersion: "p1",
    schemaVersion: "1",
    purpose: "relationship_memory_extraction",
    timeoutMs: 25_000,
    maxOutputTokens: 800,
    outputTokenRetry: null,
  },
} as const satisfies Record<ModelTaskId, ModelTaskConfiguration>;

export const privateConversationPersonalSupportTaskConfiguration =
  Object.freeze({
    ...modelTaskRegistry["AI-PRI-CONVERSE-001"],
    promptVersion: "p2" as const,
  }) satisfies ModelTaskConfiguration;

export const sharedConversationRelationshipSupportTaskConfiguration =
  Object.freeze({
    ...modelTaskRegistry["AI-SHR-CONVERSE-001"],
    promptVersion: "p2" as const,
  }) satisfies ModelTaskConfiguration;

export function resolveModelTaskConfiguration(
  taskId: ModelTaskId,
  promptVersion: "p1" | "p2",
): ModelTaskConfiguration | null {
  const registered = modelTaskRegistry[taskId];
  if (registered.promptVersion === promptVersion) return registered;
  if (taskId === "AI-PRI-CONVERSE-001" && promptVersion === "p2") {
    return privateConversationPersonalSupportTaskConfiguration;
  }
  if (taskId === "AI-SHR-CONVERSE-001" && promptVersion === "p2") {
    return sharedConversationRelationshipSupportTaskConfiguration;
  }
  return null;
}
