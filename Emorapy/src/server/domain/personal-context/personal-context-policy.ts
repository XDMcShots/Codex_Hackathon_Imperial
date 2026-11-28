import {
  neutralPrivateConversationDeliveryPolicy,
  personalContextPreferenceKinds,
  personalContextPreferenceValues,
  privateConversationDeliveryPolicyEffectByPreference,
  privateConversationDeliveryPolicyVersion,
  type PersonalContextPreference,
  type PersonalContextPreferenceKind,
  type PrivateConversationDeliveryPolicy,
} from "@/shared/contracts/personal-context";

export const personalContextTaxonomyPolicyVersion =
  "personal_context_taxonomy_v1" as const;
export const personalContextDeliveryPolicyVersion =
  privateConversationDeliveryPolicyVersion;
export const personalContextPrivatePurpose =
  "private_companion_response_presentation" as const;

const neutralDeliveryPolicy: PrivateConversationDeliveryPolicy =
  neutralPrivateConversationDeliveryPolicy;

const effectByKind = privateConversationDeliveryPolicyEffectByPreference;

const labelByKind = {
  response_length: {
    concise: "Concise responses",
    balanced: "Balanced response length",
    detailed: "Detailed responses",
  },
  directness: {
    gentle: "Gentler phrasing",
    balanced: "Balanced directness",
    direct: "Direct phrasing",
  },
  pacing: {
    one_step_at_a_time: "One step at a time",
    standard: "Standard pacing",
    space_before_suggestions: "Acknowledge before suggestions",
  },
  question_style: {
    exploratory: "Exploratory questions",
    practical: "Practical questions",
    mixed: "Mixed question style",
  },
  support_mode: {
    listen_first: "Listen first",
    clarify_first: "Clarify first",
    options_first: "Offer options first",
  },
} as const;

export function isPersonalContextPreference(
  value: Readonly<{ kind: string; value: string }>,
): value is PersonalContextPreference {
  if (
    !(personalContextPreferenceKinds as readonly string[]).includes(value.kind)
  ) {
    return false;
  }

  const kind = value.kind as PersonalContextPreferenceKind;
  return (personalContextPreferenceValues[kind] as readonly string[]).includes(
    value.value,
  );
}

export function compilePrivateConversationDeliveryPolicy(
  preferences: readonly PersonalContextPreference[],
): PrivateConversationDeliveryPolicy {
  const policy = { ...neutralDeliveryPolicy };
  const seenKinds = new Set<PersonalContextPreferenceKind>();

  for (const preference of preferences) {
    if (seenKinds.has(preference.kind)) {
      throw new Error("Personal Context contains a duplicate preference kind.");
    }
    seenKinds.add(preference.kind);

    const effects = effectByKind[preference.kind] as Record<string, string>;
    const effect = effects[preference.value];
    if (!effect) {
      throw new Error(
        "Personal Context contains a prohibited preference value.",
      );
    }
    switch (preference.kind) {
      case "response_length":
        policy.responseLength = effectByKind.response_length[preference.value];
        break;
      case "directness":
        policy.directness = effectByKind.directness[preference.value];
        break;
      case "pacing":
        policy.pacing = effectByKind.pacing[preference.value];
        break;
      case "question_style":
        policy.questionStyle = effectByKind.question_style[preference.value];
        break;
      case "support_mode":
        policy.supportMode = effectByKind.support_mode[preference.value];
        break;
    }
  }

  return policy;
}

export function resolvePersonalContextPreferenceSnapshot(
  preference: PersonalContextPreference,
) {
  const effects = effectByKind[preference.kind] as Record<string, string>;
  const labels = labelByKind[preference.kind] as Record<string, string>;
  const effect = effects[preference.value];
  const ownerFacingLabel = labels[preference.value];

  if (!effect || !ownerFacingLabel) {
    throw new Error("Personal Context contains a prohibited preference value.");
  }

  return {
    kind: preference.kind,
    normalizedValue: preference.value,
    ownerFacingLabel,
    effect,
    contextClass: "delivery_preference" as const,
    sensitivity: "low" as const,
    purpose: personalContextPrivatePurpose,
    taxonomyPolicyVersion: personalContextTaxonomyPolicyVersion,
    deliveryPolicyVersion: personalContextDeliveryPolicyVersion,
  };
}
