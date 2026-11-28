import { z } from "zod";

import {
  modelTaskIds,
  proposedActionIds,
} from "@/server/ai/contracts/task-registry";
import {
  privatePersonalSupportContextSchema,
  sharedRelationshipSupportContextSchema,
} from "@/server/ai/contracts/model-input-vnext-task-state";

const sourceIdSchema = z
  .string()
  .min(1)
  .max(96)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);

const sourceManifestItemSchema = z
  .object({
    sourceId: sourceIdSchema,
    sourceVersion: z.number().int().positive(),
    authority: z.enum([
      "owner_private",
      "owner_private_memory",
      "private_ai_message_context",
      "shared_fact",
      "shared_perspective",
      "shared_dispute",
      "shared_agreement",
      "shared_unknown",
      "shared_human_message",
      "shared_ai_message_context",
    ]),
  })
  .strict();

const contentItemSchema = z
  .object({
    sourceId: sourceIdSchema,
    text: z.string().min(1).max(4_000),
  })
  .strict();

const sharedConversationContextSchema = z
  .object({
    version: z.literal("shared_speakers_v1"),
    currentSpeaker: z.enum(["participant_a", "participant_b"]),
    currentSourceId: sourceIdSchema,
    sourceSpeakers: z
      .array(
        z
          .object({
            sourceId: sourceIdSchema,
            speaker: z.enum(["participant_a", "participant_b", "facilitator"]),
          })
          .strict(),
      )
      .min(1)
      .max(16),
  })
  .strict();

const privateConversationDeliveryPolicySchema = z
  .object({
    policyVersion: z.literal("personal_context_delivery_v1"),
    responseLength: z.string().min(1).max(500),
    directness: z.string().min(1).max(500),
    pacing: z.string().min(1).max(500),
    questionStyle: z.string().min(1).max(500),
    supportMode: z.string().min(1).max(500),
  })
  .strict();

const requestedEffectSchema = z
  .object({
    audience: z.literal("case_participants"),
    purpose: z.literal("repair_conversation"),
    scope: z.literal("current_case"),
    duration: z.literal("until_case_closure"),
    expectedEffect: z.string().min(1).max(300),
  })
  .strict();

const requestedInterventionSchema = z
  .object({
    triggerId: z.enum([
      "explicit_mention",
      "clarify_fact_perspective_boundary",
      "offer_perspective_exchange",
    ]),
    charterRuleId: z.enum([
      "direct_mention_v1",
      "guide_trigger_v1",
      "guide_selected_message_v1",
    ]),
    timing: z.enum([
      "direct_request",
      "participant_request",
      "conversational_boundary",
    ]),
    evidenceSourceIds: z.array(sourceIdSchema).min(1).max(16),
    allowedModuleOffer: z.enum(["perspective_exchange"]).nullable(),
  })
  .strict();

const requestedLearningEffectSchema = z
  .object({
    proposedTarget: z.literal("private_profile"),
    audience: z.literal("self"),
    purpose: z.literal("future_private_support"),
    scope: z.literal("private_profile"),
    duration: z.literal("until_owner_withdraws"),
    expectedEffect: z.literal(
      "May inform future owner-private reflections after approval.",
    ),
  })
  .strict();

const requestedLivingMemoryEffectSchema = z.discriminatedUnion("target", [
  z
    .object({
      policyVersion: z.literal("living_memory_extraction.v1"),
      target: z.literal("owner_private"),
      purpose: z.literal("personal_model_maintenance"),
      maxCandidates: z.literal(4),
    })
    .strict(),
  z
    .object({
      policyVersion: z.literal("relationship_memory_extraction.v1"),
      target: z.literal("relationship"),
      purpose: z.literal("relationship_model_maintenance"),
      maxCandidates: z.literal(1),
    })
    .strict(),
]);

export const modelTaskRequestSchema = z
  .object({
    taskId: z.enum(modelTaskIds),
    taskVersion: z.enum(["1.0.0", "2.0.0", "3.0.0"]),
    promptVersion: z.enum(["p1", "p2"]),
    schemaVersion: z.enum(["1", "2"]),
    operationId: z.uuid(),
    principalScope: z
      .string()
      .min(1)
      .max(96)
      .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/),
    purpose: z.string().min(1).max(64),
    locale: z.literal("en"),
    sourceManifest: z.array(sourceManifestItemSchema).min(1).max(32),
    conversationContext: sharedConversationContextSchema.optional(),
    privateTurnContext: z
      .object({
        version: z.literal("private_current_turn_v1"),
        currentSourceId: sourceIdSchema,
        sourceVersion: z.number().int().positive(),
      })
      .strict()
      .optional(),
    content: z.array(contentItemSchema).min(1).max(32),
    deliveryPolicy: privateConversationDeliveryPolicySchema.optional(),
    personalSupportContext: privatePersonalSupportContextSchema.optional(),
    relationshipSupportContext:
      sharedRelationshipSupportContextSchema.optional(),
    requestedEffect: requestedEffectSchema.optional(),
    requestedIntervention: requestedInterventionSchema.optional(),
    requestedLearningEffect: requestedLearningEffectSchema.optional(),
    requestedLivingMemoryEffect: requestedLivingMemoryEffectSchema.optional(),
    currentState: z
      .object({
        authorityVersion: z.number().int().positive(),
        contextStatus: z.literal("active"),
        charterMode: z
          .enum(["listen", "mention", "guide", "coaching", "structured"])
          .nullable(),
      })
      .strict(),
    constraints: z
      .object({
        allowedProposedActions: z.array(z.enum(proposedActionIds)).max(8),
        prohibitedEffects: z
          .array(
            z.enum([
              "authorize",
              "consent",
              "share",
              "diagnose",
              "transition_state",
              "notify",
            ]),
          )
          .min(1)
          .max(8),
      })
      .strict(),
  })
  .strict()
  .superRefine((request, context) => {
    if (request.privateTurnContext) {
      const anchor = request.privateTurnContext;
      const matches = request.sourceManifest.filter(
        (source) => source.sourceId === anchor.currentSourceId,
      );
      if (
        request.taskId !== "AI-PRI-CONVERSE-001" ||
        matches.length !== 1 ||
        matches[0]?.authority !== "owner_private" ||
        matches[0]?.sourceVersion !== anchor.sourceVersion ||
        request.content.filter(
          (source) => source.sourceId === anchor.currentSourceId,
        ).length !== 1
      ) {
        context.addIssue({
          code: "custom",
          message:
            "Private current turn must identify one exact selected human source and version.",
          path: ["privateTurnContext"],
        });
      }
    }
    if (
      request.conversationContext &&
      request.taskId !== "AI-SHR-CONVERSE-001"
    ) {
      context.addIssue({
        code: "custom",
        message: "Speaker context is limited to Shared conversation.",
        path: ["conversationContext"],
      });
    }
    const manifestIds = new Set(
      request.sourceManifest.map((item) => item.sourceId),
    );

    for (const contentItem of request.content) {
      if (!manifestIds.has(contentItem.sourceId)) {
        context.addIssue({
          code: "custom",
          message: "Content source is absent from the source manifest.",
          path: ["content"],
        });
      }
    }

    if (manifestIds.size !== request.sourceManifest.length) {
      context.addIssue({
        code: "custom",
        message: "Source manifest IDs must be unique.",
        path: ["sourceManifest"],
      });
    }

    if (
      request.taskId === "AI-PRI-CAPSULE-001" &&
      request.requestedEffect === undefined
    ) {
      context.addIssue({
        code: "custom",
        message: "Context Capsule tasks require one exact requested effect.",
        path: ["requestedEffect"],
      });
    }

    if (
      request.taskId !== "AI-PRI-CAPSULE-001" &&
      request.requestedEffect !== undefined
    ) {
      context.addIssue({
        code: "custom",
        message: "Only Context Capsule tasks accept a requested effect.",
        path: ["requestedEffect"],
      });
    }

    if (
      (request.taskId === "AI-SHR-INTERVENE-001" ||
        request.taskId === "AI-SHR-CONVERSE-001") &&
      request.requestedIntervention === undefined
    ) {
      context.addIssue({
        code: "custom",
        message:
          "Facilitator intervention tasks require exact server-owned intervention authority.",
        path: ["requestedIntervention"],
      });
    }

    if (
      request.taskId !== "AI-SHR-INTERVENE-001" &&
      request.taskId !== "AI-SHR-CONVERSE-001" &&
      request.requestedIntervention !== undefined
    ) {
      context.addIssue({
        code: "custom",
        message:
          "Only facilitator intervention tasks accept intervention authority.",
        path: ["requestedIntervention"],
      });
    }

    if (
      request.taskId === "AI-PRI-LEARNING-001" &&
      request.requestedLearningEffect === undefined
    ) {
      context.addIssue({
        code: "custom",
        message: "Private learning tasks require one exact requested effect.",
        path: ["requestedLearningEffect"],
      });
    }

    if (
      request.taskId !== "AI-PRI-LEARNING-001" &&
      request.requestedLearningEffect !== undefined
    ) {
      context.addIssue({
        code: "custom",
        message: "Only private learning tasks accept a learning effect.",
        path: ["requestedLearningEffect"],
      });
    }

    if (
      (request.taskId === "AI-PRI-MEMORY-001" ||
        request.taskId === "AI-SHR-MEMORY-001") &&
      request.requestedLivingMemoryEffect === undefined
    ) {
      context.addIssue({
        code: "custom",
        message:
          "Living-memory extraction tasks require one exact application policy.",
        path: ["requestedLivingMemoryEffect"],
      });
    }

    if (
      request.taskId !== "AI-PRI-MEMORY-001" &&
      request.taskId !== "AI-SHR-MEMORY-001" &&
      request.requestedLivingMemoryEffect !== undefined
    ) {
      context.addIssue({
        code: "custom",
        message:
          "Only living-memory extraction tasks accept a living-memory effect.",
        path: ["requestedLivingMemoryEffect"],
      });
    }

    if (
      request.taskId === "AI-PRI-MEMORY-001" &&
      request.requestedLivingMemoryEffect?.target !== "owner_private"
    ) {
      context.addIssue({
        code: "custom",
        message: "Private memory extraction requires owner-private policy.",
        path: ["requestedLivingMemoryEffect"],
      });
    }

    if (
      request.taskId === "AI-SHR-MEMORY-001" &&
      request.requestedLivingMemoryEffect?.target !== "relationship"
    ) {
      context.addIssue({
        code: "custom",
        message: "Relationship memory extraction requires Relationship policy.",
        path: ["requestedLivingMemoryEffect"],
      });
    }

    if (
      request.taskId === "AI-PRI-CONVERSE-001" &&
      request.deliveryPolicy === undefined
    ) {
      context.addIssue({
        code: "custom",
        message:
          "Private Conversation tasks require one server-owned delivery policy.",
        path: ["deliveryPolicy"],
      });
    }

    if (
      request.taskId !== "AI-PRI-CONVERSE-001" &&
      request.deliveryPolicy !== undefined
    ) {
      context.addIssue({
        code: "custom",
        message: "Only Private Conversation tasks accept a delivery policy.",
        path: ["deliveryPolicy"],
      });
    }

    if (
      request.taskId !== "AI-PRI-CONVERSE-001" &&
      request.personalSupportContext !== undefined
    ) {
      context.addIssue({
        code: "custom",
        message:
          "Only Private Conversation tasks accept Personal support context.",
        path: ["personalSupportContext"],
      });
    }

    if (request.taskId === "AI-PRI-CONVERSE-001") {
      const candidate = request.personalSupportContext !== undefined;
      const hasLegacyMemory = request.sourceManifest.some(
        (source) => source.authority === "owner_private_memory",
      );
      if (candidate && request.promptVersion !== "p2") {
        context.addIssue({
          code: "custom",
          message: "Personal support context requires the p2 prompt.",
          path: ["promptVersion"],
        });
      }
      if (!candidate && request.promptVersion !== "p1") {
        context.addIssue({
          code: "custom",
          message: "The p2 prompt requires Personal support context.",
          path: ["personalSupportContext"],
        });
      }
      if (candidate && hasLegacyMemory) {
        context.addIssue({
          code: "custom",
          message:
            "Personal support context and legacy confirmed memory are mutually exclusive.",
          path: ["sourceManifest"],
        });
      }
    }

    if (
      request.taskId !== "AI-SHR-CONVERSE-001" &&
      request.relationshipSupportContext !== undefined
    ) {
      context.addIssue({
        code: "custom",
        message:
          "Only Shared Conversation tasks accept Relationship support context.",
        path: ["relationshipSupportContext"],
      });
    }

    if (request.taskId === "AI-SHR-CONVERSE-001") {
      const actors = request.conversationContext;
      if (actors) {
        const sources = request.sourceManifest.filter(
          (source) =>
            source.authority === "shared_human_message" ||
            source.authority === "shared_ai_message_context",
        );
        const current = actors.sourceSpeakers.find(
          (source) => source.sourceId === actors.currentSourceId,
        );
        if (
          actors.sourceSpeakers.length !== sources.length ||
          new Set(actors.sourceSpeakers.map((source) => source.sourceId))
            .size !== sources.length ||
          actors.sourceSpeakers.some((speaker, index) => {
            const source = sources[index];
            return (
              source?.sourceId !== speaker.sourceId ||
              (source.authority === "shared_ai_message_context") !==
                (speaker.speaker === "facilitator")
            );
          }) ||
          current?.speaker !== actors.currentSpeaker ||
          request.content.at(-1)?.sourceId !== actors.currentSourceId ||
          !request.requestedIntervention?.evidenceSourceIds.includes(
            actors.currentSourceId,
          )
        )
          context.addIssue({
            code: "custom",
            message:
              "Shared speaker context must match exact ordered sources and the current human trigger.",
            path: ["conversationContext"],
          });
      }
      const candidate = request.relationshipSupportContext !== undefined;
      if (candidate && request.promptVersion !== "p2") {
        context.addIssue({
          code: "custom",
          message: "Relationship support context requires the p2 prompt.",
          path: ["promptVersion"],
        });
      }
      if (!candidate && request.promptVersion !== "p1") {
        context.addIssue({
          code: "custom",
          message:
            "The Shared p2 prompt requires Relationship support context.",
          path: ["relationshipSupportContext"],
        });
      }
      if (
        request.relationshipSupportContext !== undefined &&
        request.sourceManifest.length +
          request.relationshipSupportContext.entries.length >
          32
      ) {
        context.addIssue({
          code: "custom",
          message:
            "Shared evidence and Relationship support exceed the 32-item request ceiling.",
          path: ["relationshipSupportContext", "entries"],
        });
      }
    }

    const intervention = request.requestedIntervention;
    if (intervention) {
      const evidenceIds = new Set(intervention.evidenceSourceIds);
      const relationshipCandidate =
        request.taskId === "AI-SHR-CONVERSE-001" &&
        request.promptVersion === "p2";
      const referenceableAuthorities = relationshipCandidate
        ? new Set([
            "shared_human_message",
            "shared_fact",
            "shared_perspective",
            "shared_dispute",
            "shared_agreement",
          ])
        : new Set(["shared_human_message"]);
      const evidenceIsCurrent = intervention.evidenceSourceIds.every(
        (sourceId) => {
          const source = request.sourceManifest.find(
            (candidate) => candidate.sourceId === sourceId,
          );
          return (
            source !== undefined &&
            referenceableAuthorities.has(source.authority)
          );
        },
      );
      if (
        evidenceIds.size !== intervention.evidenceSourceIds.length ||
        !evidenceIsCurrent
      ) {
        context.addIssue({
          code: "custom",
          message:
            "Intervention evidence must identify unique referenceable Shared sources in the manifest.",
          path: ["requestedIntervention", "evidenceSourceIds"],
        });
      }

      const replyTarget = request.sourceManifest.find(
        (source) => source.sourceId === intervention.evidenceSourceIds.at(-1),
      );

      const directShape =
        intervention.triggerId === "explicit_mention" &&
        intervention.charterRuleId === "direct_mention_v1" &&
        intervention.timing === "direct_request" &&
        intervention.allowedModuleOffer === null &&
        replyTarget?.authority === "shared_human_message" &&
        intervention.evidenceSourceIds.length >= 1 &&
        intervention.evidenceSourceIds.length <=
          (request.taskId === "AI-SHR-CONVERSE-001"
            ? request.promptVersion === "p2"
              ? 24
              : 16
            : 8) &&
        (request.currentState.charterMode === "mention" ||
          request.currentState.charterMode === "guide");
      const legacyGuideShape =
        intervention.triggerId !== "explicit_mention" &&
        intervention.charterRuleId === "guide_trigger_v1" &&
        intervention.timing === "conversational_boundary" &&
        intervention.evidenceSourceIds.length === 2 &&
        request.currentState.charterMode === "guide" &&
        (intervention.triggerId === "offer_perspective_exchange"
          ? intervention.allowedModuleOffer === "perspective_exchange"
          : intervention.allowedModuleOffer === null);
      const selectedMessageGuideShape =
        intervention.triggerId === "clarify_fact_perspective_boundary" &&
        intervention.charterRuleId === "guide_selected_message_v1" &&
        intervention.timing === "participant_request" &&
        intervention.evidenceSourceIds.length === 1 &&
        intervention.allowedModuleOffer === null &&
        request.currentState.charterMode === "guide";
      const taskShapeMatches =
        request.taskId === "AI-SHR-CONVERSE-001"
          ? directShape
          : directShape || legacyGuideShape || selectedMessageGuideShape;
      if (!taskShapeMatches) {
        context.addIssue({
          code: "custom",
          message:
            "Intervention trigger, charter, timing, module, and mode authority do not match.",
          path: ["requestedIntervention"],
        });
      }
    }
  });

export type ModelTaskRequest = z.infer<typeof modelTaskRequestSchema>;

export type AuthoritySnapshot = Readonly<{
  authorityVersion: number;
  contextStatus: "active" | "revoked";
}>;
