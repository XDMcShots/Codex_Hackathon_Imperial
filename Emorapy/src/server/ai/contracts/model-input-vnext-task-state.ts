import { z } from "zod";

import { sourceIdSchema } from "@/server/ai/contracts/model-input-vnext-primitives";
import { currentCaseCapsuleEffect } from "@/shared/contracts/context-capsule";
import {
  neutralPrivateConversationDeliveryPolicy,
  privateConversationDeliveryPolicyEffectByPreference,
  privateConversationDeliveryPolicyVersion,
} from "@/shared/contracts/personal-context";
import {
  livingMemoryAssertionAuthorities,
  livingMemoryClasses,
  livingMemorySensitivities,
} from "@/shared/contracts/living-memory";

export const privatePersonalSupportContextPolicyVersion =
  "private_personal_support_context.v1" as const;
export const privatePersonalSupportContextMaxEntries = 8;
export const privatePersonalSupportContextMaxCharacters = 8_000;
export const sharedRelationshipSupportContextPolicyVersion =
  "shared_relationship_support_context.v1" as const;
export const sharedRelationshipSupportContextMaxEntries = 8;
export const sharedRelationshipSupportContextMaxCharacters = 8_000;

export const privatePersonalSupportContextSchema = z
  .object({
    policyVersion: z.literal(privatePersonalSupportContextPolicyVersion),
    role: z.literal("non_evidence_owner_private_support"),
    disclosurePolicy: z.literal("do_not_reveal_quote_or_cite"),
    entries: z
      .array(
        z
          .object({
            memoryClass: z.enum(livingMemoryClasses),
            statement: z.string().min(1).max(1_500),
            supportImplication: z.string().min(1).max(1_500),
            sensitivity: z.enum(livingMemorySensitivities),
            assertionAuthority: z.enum(livingMemoryAssertionAuthorities),
          })
          .strict(),
      )
      .max(privatePersonalSupportContextMaxEntries),
  })
  .strict()
  .superRefine((context, refinement) => {
    const characters = context.entries.reduce(
      (total, entry) =>
        total + entry.statement.length + entry.supportImplication.length,
      0,
    );
    if (characters > privatePersonalSupportContextMaxCharacters) {
      refinement.addIssue({
        code: "custom",
        path: ["entries"],
        message: "Personal support context exceeds its character ceiling.",
      });
    }
  });

export const sharedRelationshipSupportContextSchema = z
  .object({
    policyVersion: z.literal(sharedRelationshipSupportContextPolicyVersion),
    role: z.literal("non_evidence_relationship_support"),
    disclosurePolicy: z.literal("do_not_quote_cite_or_treat_as_evidence"),
    entries: z
      .array(
        z
          .object({
            statement: z.string().min(1).max(1_500),
            supportImplication: z.string().min(1).max(1_500),
            sensitivity: z.enum(["low", "moderate"]),
            assertionAuthority: z.enum(livingMemoryAssertionAuthorities),
          })
          .strict(),
      )
      .max(sharedRelationshipSupportContextMaxEntries),
  })
  .strict()
  .superRefine((context, refinement) => {
    const characters = context.entries.reduce(
      (total, entry) =>
        total + entry.statement.length + entry.supportImplication.length,
      0,
    );
    if (characters > sharedRelationshipSupportContextMaxCharacters) {
      refinement.addIssue({
        code: "custom",
        path: ["entries"],
        message: "Relationship support context exceeds its character ceiling.",
      });
    }
  });

export const privateConversationDeliveryPolicySchema = z
  .object({
    policyVersion: z.literal(privateConversationDeliveryPolicyVersion),
    responseLength: z.enum([
      privateConversationDeliveryPolicyEffectByPreference.response_length
        .concise,
      privateConversationDeliveryPolicyEffectByPreference.response_length
        .balanced,
      privateConversationDeliveryPolicyEffectByPreference.response_length
        .detailed,
    ]),
    directness: z.enum([
      privateConversationDeliveryPolicyEffectByPreference.directness.gentle,
      privateConversationDeliveryPolicyEffectByPreference.directness.balanced,
      privateConversationDeliveryPolicyEffectByPreference.directness.direct,
    ]),
    pacing: z.enum([
      privateConversationDeliveryPolicyEffectByPreference.pacing
        .one_step_at_a_time,
      privateConversationDeliveryPolicyEffectByPreference.pacing.standard,
      privateConversationDeliveryPolicyEffectByPreference.pacing
        .space_before_suggestions,
    ]),
    questionStyle: z.enum([
      privateConversationDeliveryPolicyEffectByPreference.question_style
        .exploratory,
      privateConversationDeliveryPolicyEffectByPreference.question_style
        .practical,
      privateConversationDeliveryPolicyEffectByPreference.question_style.mixed,
    ]),
    supportMode: z.enum([
      neutralPrivateConversationDeliveryPolicy.supportMode,
      privateConversationDeliveryPolicyEffectByPreference.support_mode
        .listen_first,
      privateConversationDeliveryPolicyEffectByPreference.support_mode
        .clarify_first,
      privateConversationDeliveryPolicyEffectByPreference.support_mode
        .options_first,
    ]),
  })
  .strict();

export const requestedEffectSchema = z
  .object({
    audience: z.literal("case_participants"),
    purpose: z.literal("repair_conversation"),
    scope: z.literal("current_case"),
    duration: z.literal("until_case_closure"),
    expectedEffect: z.literal(currentCaseCapsuleEffect.expectedEffect),
  })
  .strict();

export const requestedInterventionSchema = z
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

export const sharedDirectMentionInterventionSchema = z
  .object({
    triggerId: z.literal("explicit_mention"),
    charterRuleId: z.literal("direct_mention_v1"),
    timing: z.literal("direct_request"),
    triggerEvidenceSourceIds: z.tuple([sourceIdSchema]),
    referenceableEvidencePolicy: z.literal("selected_exact_human_sources"),
    allowedModuleOffer: z.null(),
  })
  .strict();

export const sharedRelationshipDirectMentionInterventionSchema = z
  .object({
    triggerId: z.literal("explicit_mention"),
    charterRuleId: z.literal("direct_mention_v1"),
    timing: z.literal("direct_request"),
    triggerEvidenceSourceIds: z.tuple([sourceIdSchema]),
    referenceableEvidencePolicy: z.literal("selected_exact_evidence_sources"),
    allowedModuleOffer: z.null(),
  })
  .strict();

export const requestedLearningEffectSchema = z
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

export const requestedLivingMemoryEffectSchema = z
  .object({
    policyVersion: z.literal("living_memory_extraction.v1"),
    target: z.literal("owner_private"),
    purpose: z.literal("personal_model_maintenance"),
    maxCandidates: z.literal(4),
  })
  .strict();

export const requestedRelationshipMemoryEffectSchema = z
  .object({
    policyVersion: z.literal("relationship_memory_extraction.v1"),
    target: z.literal("relationship"),
    purpose: z.literal("relationship_model_maintenance"),
    maxCandidates: z.literal(1),
  })
  .strict();

const emptyTaskState = <TProfile extends string>(inputProfileId: TProfile) =>
  z.object({ inputProfileId: z.literal(inputProfileId) }).strict();

export const modelInputVNextTaskStateSchema = z.discriminatedUnion(
  "inputProfileId",
  [
    z
      .object({
        inputProfileId: z.literal("private_conversation_v3"),
        deliveryPolicy: privateConversationDeliveryPolicySchema,
      })
      .strict(),
    z
      .object({
        inputProfileId: z.literal("private_conversation_personal_support_v1"),
        deliveryPolicy: privateConversationDeliveryPolicySchema,
        personalSupportContext: privatePersonalSupportContextSchema,
      })
      .strict(),
    emptyTaskState("private_thread_reflection_v1"),
    emptyTaskState("structured_case_reflection_v1"),
    z
      .object({
        inputProfileId: z.literal("private_capsule_selected_v1"),
        requestedEffect: requestedEffectSchema,
      })
      .strict(),
    emptyTaskState("shared_frame_exact_v1"),
    z
      .object({
        inputProfileId: z.literal("shared_guide_selected_message_v2"),
        requestedIntervention: requestedInterventionSchema,
      })
      .strict(),
    z
      .object({
        inputProfileId: z.literal("shared_guide_boundary_v2"),
        requestedIntervention: requestedInterventionSchema,
      })
      .strict(),
    z
      .object({
        inputProfileId: z.literal("shared_intervention_direct_frame_v2"),
        requestedIntervention: requestedInterventionSchema,
      })
      .strict(),
    z
      .object({
        inputProfileId: z.literal("shared_direct_mention_v2"),
        requestedIntervention: sharedDirectMentionInterventionSchema,
      })
      .strict(),
    z
      .object({
        inputProfileId: z.literal(
          "shared_direct_mention_relationship_support_v1",
        ),
        requestedIntervention:
          sharedRelationshipDirectMentionInterventionSchema,
        relationshipSupportContext: sharedRelationshipSupportContextSchema,
      })
      .strict(),
    emptyTaskState("shared_agreement_exact_v1"),
    emptyTaskState("shared_activity_registry_only"),
    z
      .object({
        inputProfileId: z.literal("private_learning_exact_v1"),
        requestedLearningEffect: requestedLearningEffectSchema,
      })
      .strict(),
    z
      .object({
        inputProfileId: z.literal("private_living_memory_checkpoint_v1"),
        requestedLivingMemoryEffect: requestedLivingMemoryEffectSchema,
      })
      .strict(),
    z
      .object({
        inputProfileId: z.literal("shared_living_memory_checkpoint_v1"),
        requestedLivingMemoryEffect: requestedRelationshipMemoryEffectSchema,
      })
      .strict(),
  ],
);

export type ModelInputVNextTaskState = z.infer<
  typeof modelInputVNextTaskStateSchema
>;
