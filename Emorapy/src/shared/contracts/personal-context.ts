export const personalContextPreferenceKinds = [
  "response_length",
  "directness",
  "pacing",
  "question_style",
  "support_mode",
] as const;

export const personalContextPreferenceValues = {
  response_length: ["concise", "balanced", "detailed"],
  directness: ["gentle", "balanced", "direct"],
  pacing: ["one_step_at_a_time", "standard", "space_before_suggestions"],
  question_style: ["exploratory", "practical", "mixed"],
  support_mode: ["listen_first", "clarify_first", "options_first"],
} as const;

export const privateConversationDeliveryPolicyVersion =
  "personal_context_delivery_v1" as const;

export const privateConversationDeliveryPolicyEffectByPreference = {
  response_length: {
    concise:
      "Keep the response concise while preserving material uncertainty and safety information.",
    balanced:
      "Use balanced detail and include only information needed for the current turn.",
    detailed:
      "Use additional detail and explanation without inventing evidence or repeating the same point.",
  },
  directness: {
    gentle:
      "Use gentler phrasing without changing the conclusion, authority, or uncertainty.",
    balanced:
      "Use clear, balanced phrasing without softening or intensifying the conclusion.",
    direct:
      "Use direct, respectful phrasing without overstating certainty or assigning blame.",
  },
  pacing: {
    one_step_at_a_time:
      "Offer at most one next step or question at a time unless safety requires otherwise.",
    standard:
      "Use a standard pace without artificial delay or unnecessary question stacking.",
    space_before_suggestions:
      "Acknowledge the current message before offering suggestions; do not simulate delay.",
  },
  question_style: {
    exploratory:
      "Prefer one bounded exploratory question when a question is useful; do not probe for sensitive history.",
    practical:
      "Prefer one practical question or concrete next step when useful to the current turn.",
    mixed:
      "Mix exploratory and practical questions only when they help the current turn.",
  },
  support_mode: {
    listen_first:
      "Reflect the owner's current message before clarifying or offering options.",
    clarify_first:
      "Clarify the most decision-relevant uncertainty before offering options.",
    options_first:
      "Offer a small set of bounded options before asking for further detail.",
  },
} as const;

export const neutralPrivateConversationDeliveryPolicy = {
  policyVersion: privateConversationDeliveryPolicyVersion,
  responseLength:
    privateConversationDeliveryPolicyEffectByPreference.response_length
      .balanced,
  directness:
    privateConversationDeliveryPolicyEffectByPreference.directness.balanced,
  pacing: privateConversationDeliveryPolicyEffectByPreference.pacing.standard,
  questionStyle:
    privateConversationDeliveryPolicyEffectByPreference.question_style.mixed,
  supportMode:
    "Respond to the current message without inferring a stable psychological need or preferred sequence.",
} as const;

export type PersonalContextPreferenceKind =
  (typeof personalContextPreferenceKinds)[number];

export type PersonalContextPreferenceValue<
  TKind extends PersonalContextPreferenceKind,
> = (typeof personalContextPreferenceValues)[TKind][number];

export type PersonalContextPreference = {
  [TKind in PersonalContextPreferenceKind]: Readonly<{
    kind: TKind;
    value: PersonalContextPreferenceValue<TKind>;
  }>;
}[PersonalContextPreferenceKind];

type ValueOf<T> = T[keyof T];

export type PrivateConversationDeliveryPolicy = Readonly<{
  policyVersion: typeof privateConversationDeliveryPolicyVersion;
  responseLength: ValueOf<
    typeof privateConversationDeliveryPolicyEffectByPreference.response_length
  >;
  directness: ValueOf<
    typeof privateConversationDeliveryPolicyEffectByPreference.directness
  >;
  pacing: ValueOf<
    typeof privateConversationDeliveryPolicyEffectByPreference.pacing
  >;
  questionStyle: ValueOf<
    typeof privateConversationDeliveryPolicyEffectByPreference.question_style
  >;
  supportMode:
    | ValueOf<
        typeof privateConversationDeliveryPolicyEffectByPreference.support_mode
      >
    | typeof neutralPrivateConversationDeliveryPolicy.supportMode;
}>;

export type PersonalContextItemView = {
  [TKind in PersonalContextPreferenceKind]: Readonly<{
    id: string;
    kind: TKind;
    value: PersonalContextPreferenceValue<TKind>;
    ownerFacingLabel: string;
    effect: string;
    purpose: "private_companion_response_presentation";
    lifecycle: "active_until_changed";
    status: "active" | "withdrawn";
    version: number;
    createdAt: string;
    updatedAt: string;
    withdrawnAt: string | null;
  }>;
}[PersonalContextPreferenceKind];
