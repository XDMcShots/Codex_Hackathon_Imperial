import { z } from "zod";

import {
  livingMemoryRoomSupportPolicyVersion,
  livingMemorySupportEnvelopePolicyVersion,
  type LivingMemoryRoomSupportPolicy,
  type LivingMemorySupportEnvelope,
} from "@/shared/contracts/living-memory-shared-personalization";

export const livingMemorySupportEnvelopeSchema = z
  .object({
    policyVersion: z.literal(livingMemorySupportEnvelopePolicyVersion),
    role: z.literal("non_evidence_support_envelope"),
    pacing: z.enum(["standard", "one_step"]),
    acknowledgementOrder: z.enum(["standard", "impact_before_explanation"]),
    questionLoad: z.enum(["standard", "at_most_one"]),
    resolutionPressure: z.enum(["standard", "no_immediate_resolution"]),
    wordingDirectness: z.enum(["balanced", "gentle"]),
  })
  .strict();

export const livingMemoryRoomSupportPolicySchema = z
  .object({
    policyVersion: z.literal(livingMemoryRoomSupportPolicyVersion),
    role: z.literal("actor_free_non_evidence_room_policy"),
    pacing: z.enum(["standard", "one_step"]),
    acknowledgementOrder: z.enum(["standard", "impact_before_explanation"]),
    questionLoad: z.enum(["standard", "at_most_one"]),
    resolutionPressure: z.enum(["standard", "no_immediate_resolution"]),
    wordingDirectness: z.enum(["balanced", "gentle"]),
  })
  .strict();

export const neutralLivingMemorySupportEnvelope: LivingMemorySupportEnvelope =
  Object.freeze({
    policyVersion: livingMemorySupportEnvelopePolicyVersion,
    role: "non_evidence_support_envelope",
    pacing: "standard",
    acknowledgementOrder: "standard",
    questionLoad: "standard",
    resolutionPressure: "standard",
    wordingDirectness: "balanced",
  });

function restrictive<T extends string>(
  values: readonly T[],
  restrictiveValue: T,
  neutralValue: T,
) {
  return values.includes(restrictiveValue) ? restrictiveValue : neutralValue;
}

export function mergeLivingMemorySupportEnvelopes(
  participantEnvelopes: readonly [
    LivingMemorySupportEnvelope,
    LivingMemorySupportEnvelope,
  ],
  relationshipEnvelope: LivingMemorySupportEnvelope,
): LivingMemoryRoomSupportPolicy {
  const envelopes = [...participantEnvelopes, relationshipEnvelope].map(
    (envelope) => livingMemorySupportEnvelopeSchema.parse(envelope),
  );
  return Object.freeze(
    livingMemoryRoomSupportPolicySchema.parse({
      policyVersion: livingMemoryRoomSupportPolicyVersion,
      role: "actor_free_non_evidence_room_policy",
      pacing: restrictive(
        envelopes.map((envelope) => envelope.pacing),
        "one_step",
        "standard",
      ),
      acknowledgementOrder: restrictive(
        envelopes.map((envelope) => envelope.acknowledgementOrder),
        "impact_before_explanation",
        "standard",
      ),
      questionLoad: restrictive(
        envelopes.map((envelope) => envelope.questionLoad),
        "at_most_one",
        "standard",
      ),
      resolutionPressure: restrictive(
        envelopes.map((envelope) => envelope.resolutionPressure),
        "no_immediate_resolution",
        "standard",
      ),
      wordingDirectness: restrictive(
        envelopes.map((envelope) => envelope.wordingDirectness),
        "gentle",
        "balanced",
      ),
    }),
  );
}
