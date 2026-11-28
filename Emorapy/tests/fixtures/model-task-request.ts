import type { ModelTaskRequest } from "@/server/ai/contracts/model-task-request";
import {
  modelTaskRegistry,
  type ModelTaskId,
} from "@/server/ai/contracts/task-registry";

export const privateConversationCurrentSourceFixture = {
  messageId: "00000000-0000-4000-8000-000000000401",
  messageVersion: 1,
} as const;

export function privateConversationRequestFixture(): ModelTaskRequest {
  const request = modelTaskRequestFixture("AI-PRI-CONVERSE-001");
  const current = privateConversationCurrentSourceFixture;
  const sourceId = `private_message:${current.messageId}:v${current.messageVersion}`;
  return {
    ...request,
    sourceManifest: [
      {
        sourceId,
        sourceVersion: current.messageVersion,
        authority: "owner_private",
      },
    ],
    content: [{ sourceId, text: "Synthetic missed-dinner fixture content." }],
  };
}

export function modelTaskRequestFixture(
  taskId: ModelTaskId,
  options: Readonly<{
    principalScope?: string;
    authorityVersion?: number;
    interventionVariant?:
      | "direct"
      | "guide_selected"
      | "legacy_guide_clarification"
      | "legacy_guide_exchange";
  }> = {},
): ModelTaskRequest {
  const configuration = modelTaskRegistry[taskId];
  const principalScope = options.principalScope ?? "owner:maya";
  const sourceId = `${principalScope}:source:1`;
  const firstMessageSourceId = `${principalScope}:message:1`;
  const secondMessageSourceId = `${principalScope}:message:2`;
  const interventionVariant = options.interventionVariant ?? "direct";
  const guideIntervention = interventionVariant !== "direct";
  const selectedMessageGuide = interventionVariant === "guide_selected";
  const sharedConversationTask = taskId === "AI-SHR-CONVERSE-001";
  const sharedMemoryTask = taskId === "AI-SHR-MEMORY-001";
  const interventionTask =
    taskId === "AI-SHR-INTERVENE-001" || sharedConversationTask;
  const humanEvidence = sharedMemoryTask
    ? [
        {
          sourceId: firstMessageSourceId,
          text: "Let us restate the visible change before proposing a solution.",
        },
        {
          sourceId: secondMessageSourceId,
          text: "A short pause would help before we decide the next step.",
        },
      ]
    : interventionTask
      ? [
          {
            sourceId: firstMessageSourceId,
            text: guideIntervention
              ? interventionVariant === "legacy_guide_exchange"
                ? "I would like a structured perspective exchange."
                : selectedMessageGuide
                  ? "I understood the silence to mean you did not want to talk, but I am not sure."
                  : "We both know you did not care about dinner."
              : "@Emorapy, help us clarify this.",
          },
          ...(guideIntervention && !selectedMessageGuide
            ? [
                {
                  sourceId: secondMessageSourceId,
                  text:
                    interventionVariant === "legacy_guide_exchange"
                      ? "I want a structured perspective exchange."
                      : "It is a fact that you did not care about dinner.",
                },
              ]
            : []),
        ]
      : [];

  return {
    taskId,
    taskVersion: configuration.taskVersion,
    promptVersion: configuration.promptVersion,
    schemaVersion: configuration.schemaVersion,
    operationId: "00000000-0000-4000-8000-000000000301",
    principalScope,
    purpose: configuration.purpose,
    locale: "en",
    sourceManifest: sharedMemoryTask
      ? humanEvidence.map((source) => ({
          sourceId: source.sourceId,
          sourceVersion: 1,
          authority: "shared_human_message" as const,
        }))
      : [
          {
            sourceId,
            sourceVersion: 1,
            authority:
              taskId === "AI-SHR-FRAME-001"
                ? "shared_fact"
                : taskId.startsWith("AI-SHR-")
                  ? "shared_perspective"
                  : "owner_private",
          },
          ...humanEvidence.map((source) => ({
            sourceId: source.sourceId,
            sourceVersion: 1,
            authority: "shared_human_message" as const,
          })),
        ],
    content: sharedMemoryTask
      ? humanEvidence
      : [
          {
            sourceId,
            text: "Synthetic missed-dinner fixture content.",
          },
          ...humanEvidence,
        ],
    ...(taskId === "AI-PRI-CONVERSE-001"
      ? {
          deliveryPolicy: {
            policyVersion: "personal_context_delivery_v1" as const,
            responseLength: "Use balanced detail.",
            directness: "Use clear, balanced phrasing.",
            pacing: "Use a standard pace.",
            questionStyle: "Mix useful question styles.",
            supportMode: "Respond to the current message.",
          },
        }
      : {}),
    ...(interventionTask
      ? {
          requestedIntervention: {
            triggerId:
              interventionVariant === "direct"
                ? ("explicit_mention" as const)
                : interventionVariant === "legacy_guide_exchange"
                  ? ("offer_perspective_exchange" as const)
                  : ("clarify_fact_perspective_boundary" as const),
            charterRuleId:
              interventionVariant === "direct"
                ? ("direct_mention_v1" as const)
                : selectedMessageGuide
                  ? ("guide_selected_message_v1" as const)
                  : ("guide_trigger_v1" as const),
            timing:
              interventionVariant === "direct"
                ? ("direct_request" as const)
                : selectedMessageGuide
                  ? ("participant_request" as const)
                  : ("conversational_boundary" as const),
            evidenceSourceIds: humanEvidence.map((source) => source.sourceId),
            allowedModuleOffer:
              interventionVariant === "legacy_guide_exchange"
                ? ("perspective_exchange" as const)
                : null,
          },
        }
      : {}),
    ...(taskId === "AI-PRI-CAPSULE-001"
      ? {
          requestedEffect: {
            audience: "case_participants" as const,
            purpose: "repair_conversation" as const,
            scope: "current_case" as const,
            duration: "until_case_closure" as const,
            expectedEffect:
              "Makes this exact source-labeled perspective available to the current case after approval.",
          },
        }
      : {}),
    ...(taskId === "AI-PRI-LEARNING-001"
      ? {
          requestedLearningEffect: {
            proposedTarget: "private_profile" as const,
            audience: "self" as const,
            purpose: "future_private_support" as const,
            scope: "private_profile" as const,
            duration: "until_owner_withdraws" as const,
            expectedEffect:
              "May inform future owner-private reflections after approval." as const,
          },
        }
      : {}),
    ...(taskId === "AI-PRI-MEMORY-001"
      ? {
          requestedLivingMemoryEffect: {
            policyVersion: "living_memory_extraction.v1" as const,
            target: "owner_private" as const,
            purpose: "personal_model_maintenance" as const,
            maxCandidates: 4 as const,
          },
        }
      : {}),
    ...(taskId === "AI-SHR-MEMORY-001"
      ? {
          requestedLivingMemoryEffect: {
            policyVersion: "relationship_memory_extraction.v1" as const,
            target: "relationship" as const,
            purpose: "relationship_model_maintenance" as const,
            maxCandidates: 1 as const,
          },
        }
      : {}),
    currentState: {
      authorityVersion: options.authorityVersion ?? 1,
      contextStatus: "active",
      charterMode: interventionTask
        ? guideIntervention
          ? "guide"
          : "mention"
        : null,
    },
    constraints: {
      allowedProposedActions: ["continue_without_ai"],
      prohibitedEffects: ["authorize", "consent", "share", "transition_state"],
    },
  };
}
