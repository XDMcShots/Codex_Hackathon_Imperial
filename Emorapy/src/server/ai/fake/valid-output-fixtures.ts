import type { ModelTaskRequest } from "@/server/ai/contracts/model-task-request";
import type { ModelTaskId } from "@/server/ai/contracts/task-registry";

type OutputBuilder = (
  request: ModelTaskRequest,
) => Readonly<Record<string, unknown>>;

function commonOutput(
  request: ModelTaskRequest,
  outputType: string,
  userVisibleText: string,
) {
  return {
    schemaVersion: request.schemaVersion,
    outputType,
    userVisibleText,
    sourceIds: [request.sourceManifest[0]!.sourceId],
    uncertainties: ["This remains a proposal for human review."],
    proposedActions: ["continue_without_ai" as const],
    safetyCheckRequested: false,
  };
}

const outputBuilders = {
  "AI-PRI-CONVERSE-001": (request) => {
    const currentSource = request.sourceManifest.at(-1);
    if (!currentSource) {
      throw new Error("Private conversation fixture requires one source.");
    }
    return {
      ...commonOutput(
        request,
        "private_conversation",
        "It sounds like the impact matters most right now. What would you want the other person to understand first?",
      ),
      sourceIds: [currentSource.sourceId],
      responseKind: "clarify",
    };
  },
  "AI-PRI-REFLECT-001": (request) => {
    const sourceId = request.sourceManifest[0]!.sourceId;
    return {
      ...commonOutput(
        request,
        "private_reflection",
        "The impact is clear, while the other person's intent remains unknown.",
      ),
      distinctions: [
        {
          type: "observation",
          sourceId,
          text: "The expected dinner did not happen at the agreed time.",
          confidenceLabel: "direct",
        },
        {
          type: "interpretation",
          sourceId,
          text: "The meaning of the missed plan is not yet confirmed.",
          confidenceLabel: "tentative",
        },
        {
          type: "feeling",
          sourceId,
          text: "I felt hurt when the plan did not happen.",
          confidenceLabel: "direct",
        },
        {
          type: "need",
          sourceId,
          text: "I need clearer communication when plans change.",
          confidenceLabel: "direct",
        },
        {
          type: "goal",
          sourceId,
          text: "I want to understand what happened and agree on a clearer next step.",
          confidenceLabel: "direct",
        },
        {
          type: "unknown",
          sourceId,
          text: "The other person's reason for missing the plan is unknown.",
          confidenceLabel: "unknown",
        },
      ],
      questions: ["What would you most want the other person to understand?"],
    };
  },
  "AI-PRI-CAPSULE-001": (request) => {
    const sourceId = request.sourceManifest[0]!.sourceId;
    const effect = request.requestedEffect;

    if (!effect) {
      throw new Error("Context Capsule fixture requires a requested effect.");
    }

    return {
      ...commonOutput(
        request,
        "context_capsule_draft",
        "Review this minimum wording before deciding whether to share it.",
      ),
      capsuleDrafts: [
        {
          sourceIds: [sourceId],
          exactText: "I felt hurt when our dinner plan did not happen.",
          claimType: "feeling",
          ...effect,
        },
      ],
      omittedSourceIds: [],
    };
  },
  "AI-SHR-FRAME-001": (request) => {
    const factSources = request.sourceManifest.filter(
      (source) => source.authority === "shared_fact",
    );
    const perspectiveSources = request.sourceManifest.filter(
      (source) => source.authority === "shared_perspective",
    );
    const facts = factSources.map((source) => ({
      sourceIds: [source.sourceId],
      text: "A dinner plan was missed.",
      attribution: "Confirmed shared record",
    }));
    const perspectives = perspectiveSources.map((source, index) => ({
      sourceIds: [source.sourceId],
      text:
        request.content.find((item) => item.sourceId === source.sourceId)
          ?.text ?? `Participant perspective ${index + 1}`,
      attribution: "Source-labeled participant perspective",
    }));
    return {
      ...commonOutput(
        request,
        "shared_issue_frame",
        "Both participants describe impact, while intent remains unresolved.",
      ),
      timelineItems: [
        ...facts.map((item) => ({ ...item, claimType: "fact" as const })),
        ...perspectives.map((item) => ({
          ...item,
          claimType: "perspective" as const,
        })),
      ],
      facts,
      perspectives,
      disputes: [],
      unknowns: [
        {
          sourceIds: request.sourceManifest.map((source) => source.sourceId),
          text: "The reason for the missed plan is not yet confirmed.",
          attribution: "Current shared sources do not establish intent",
        },
      ],
      provisionalSynthesis: {
        sourceIds: request.sourceManifest.map((source) => source.sourceId),
        text: "The missed plan had relationship impact.",
        limitations: [
          "Participant perspectives do not establish shared fact or intent.",
        ],
      },
      representationQuestions: ["check_each_perspective"],
    };
  },
  "AI-SHR-INTERVENE-001": (request) => {
    const perspectiveSource = request.sourceManifest.find(
      (source) => source.authority === "shared_perspective",
    );
    const humanSources = request.sourceManifest.filter(
      (source) => source.authority === "shared_human_message",
    );
    const requested = request.requestedIntervention;
    if (!perspectiveSource || !requested || humanSources.length < 1) {
      throw new Error(
        "Facilitator intervention fixture requires shared perspective and exact human trigger evidence.",
      );
    }
    const sourceIds = [
      ...requested.evidenceSourceIds,
      perspectiveSource.sourceId,
    ];
    const isDirect = requested.triggerId === "explicit_mention";
    const isPerspectiveExchange =
      requested.triggerId === "offer_perspective_exchange";
    const isSelectedMessageRequest =
      requested.charterRuleId === "guide_selected_message_v1";
    return {
      ...commonOutput(
        request,
        "facilitator_intervention",
        isPerspectiveExchange
          ? "Both participants have asked for optional structure."
          : "It may help to separate the observed event from assumptions about intent.",
      ),
      sourceIds,
      intervention: {
        sourceIds,
        triggerId: requested.triggerId,
        charterRuleId: requested.charterRuleId,
        outputType: "clarification",
        userVisibleText: isPerspectiveExchange
          ? "You both asked for a structured perspective exchange. Would you like to continue with that optional format?"
          : "What was observed directly, and what meaning is still uncertain?",
      },
      rationale: isDirect
        ? "The current charter permits a concise response to the direct mention."
        : isSelectedMessageRequest
          ? "A participant requested clarification for this exact visible message under the current Guide charter."
          : "The historical Guide charter permitted this exact trigger after a stable conversational boundary.",
      ...(isPerspectiveExchange
        ? {
            moduleOffer: {
              moduleId: "perspective_exchange" as const,
              purpose:
                "Offer optional structure without activating a module or changing room state.",
            },
          }
        : {}),
    };
  },
  "AI-SHR-CONVERSE-001": (request) => {
    const requested = request.requestedIntervention;
    const mentionSource = requested?.evidenceSourceIds.at(-1);
    if (!requested || !mentionSource) {
      throw new Error(
        "Shared conversation fixture requires exact mention authority.",
      );
    }
    return {
      ...commonOutput(
        request,
        "shared_conversation",
        "You both seem to recognize the impact, while the reason for the short message remains separate from that impact. What would each of you like confirmed next?",
      ),
      sourceIds: requested.evidenceSourceIds,
      replyToSourceId: mentionSource,
      responseKind: "neutral_question",
    };
  },
  "AI-SHR-AGREEMENT-001": (request) => {
    const sourceId = request.sourceManifest[0]!.sourceId;
    return {
      ...commonOutput(
        request,
        "agreement_proposal",
        "This is an optional proposal and has no effect until both decide.",
      ),
      proposals: [
        {
          sourceIds: [sourceId],
          exactText:
            "If a plan changes, send a brief update when reasonably able.",
          responsibilities: [
            "The person whose availability changed sends the update.",
          ],
          trigger: "A shared plan can no longer happen as expected.",
          expectedAction:
            "Send a concise update without requiring an immediate reply.",
          exceptions: ["Emergencies or lack of safe access to a device."],
          reviewCondition:
            "Either person may ask to review this after two weeks.",
        },
      ],
      unresolvedItems: [],
      limitations: ["This proposal does not predict relationship outcomes."],
    };
  },
  "AI-SHR-ACTIVITY-001": (request) => {
    const sourceId = request.sourceManifest[0]!.sourceId;
    return {
      ...commonOutput(
        request,
        "activity_candidate_set",
        "These options are voluntary and may be skipped.",
      ),
      candidates: [
        {
          sourceIds: [sourceId],
          title: "Ten-minute planning check-in",
          description: "Review one upcoming plan and name one uncertainty.",
          repairPurpose: "Make expectations visible without forcing agreement.",
          practicalConstraints: ["Ten minutes", "Either person may stop"],
          evidenceLimitation:
            "This activity is not evidence that repair occurred.",
        },
      ],
      limitations: ["No option is ranked by predicted compatibility."],
    };
  },
  "AI-PRI-LEARNING-001": (request) => {
    const sourceId = request.sourceManifest[0]!.sourceId;
    const effect = request.requestedLearningEffect;
    if (!effect) {
      throw new Error("Private learning fixture requires a requested effect.");
    }
    return {
      ...commonOutput(
        request,
        "private_learning_proposal",
        "Review this private learning proposal before any future effect.",
      ),
      proposal: {
        sourceIds: [sourceId],
        exactText: "Clear updates about changed plans matter to me.",
        claimType: "need",
        ...effect,
      },
      limitations: ["No effect occurs before owner approval."],
    };
  },
  "AI-PRI-MEMORY-001": (request) => {
    const source = request.content.at(-1);
    if (!source || !request.requestedLivingMemoryEffect) {
      throw new Error(
        "Living-memory fixture requires one exact source and policy.",
      );
    }
    return {
      ...commonOutput(
        request,
        "living_memory_learning_candidates",
        "Memory candidates were classified for owner-private review.",
      ),
      candidates: [
        {
          sourceIds: [source.sourceId],
          statement: source.text,
          evidenceKind: "exact_owner_statement" as const,
          subjectKind: "owner_self" as const,
          memoryClass: "support_preference" as const,
          sensitivity: "low" as const,
          stability: "stable" as const,
          conflictStatus: "none" as const,
          confidenceBand: "high" as const,
          limitations: [],
        },
      ],
      limitations: [
        "The application decides lifecycle state and future consumers.",
      ],
    };
  },
  "AI-SHR-MEMORY-001": (request) => {
    if (!request.requestedLivingMemoryEffect) {
      throw new Error("Relationship-memory fixture requires one exact policy.");
    }
    const sourceIds = request.content
      .slice(0, 2)
      .map(({ sourceId }) => sourceId);
    return {
      ...commonOutput(
        request,
        "relationship_memory_learning_candidates",
        "A possible joint support pattern is ready for both participants to review.",
      ),
      candidates: [
        {
          sourceIds,
          statement:
            "Changed plans are easier to discuss when the shared facts are restated before solutions are proposed.",
          supportImplication:
            "Pause, restate the visible change together, and ask one neutral question before planning a response.",
          subjectKind: "relationship_process" as const,
          sensitivity: "low" as const,
          stability: "stable" as const,
          conflictStatus: "none" as const,
          confidenceBand: "medium" as const,
          limitations: [
            "This remains a provisional pattern until both people accept it.",
          ],
        },
      ],
      limitations: [
        "The application, not the model, controls activation and use.",
      ],
    };
  },
} satisfies Record<ModelTaskId, OutputBuilder>;

export function validOutputFor(request: ModelTaskRequest) {
  return outputBuilders[request.taskId](request);
}
