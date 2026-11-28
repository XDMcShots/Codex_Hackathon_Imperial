import { z } from "zod";
import { personalContextPreferenceValues } from "./personal-context";

export const sharedFixedResponseLengths =
  personalContextPreferenceValues.response_length;
export const sharedFixedQuestionStyles =
  personalContextPreferenceValues.question_style;
export const sharedFixedPacingOptions = personalContextPreferenceValues.pacing;
export const sharedFixedPreferencesDeliveryPolicyVersion =
  "shared_fixed_preferences_delivery_v1" as const;
export const sharedFixedPreferencesDeliveryPolicyRole =
  "actor_free_non_evidence_room_policy" as const;

export const sharedFixedPreferencesSchema = z
  .object({
    responseLength: z.enum(sharedFixedResponseLengths).nullable(),
    questionStyle: z.enum(sharedFixedQuestionStyles).nullable(),
    pacing: z.enum(sharedFixedPacingOptions).nullable(),
  })
  .strict();

export const sharedFixedPreferencesPolicySchema = z
  .object({
    policyVersion: z.literal(sharedFixedPreferencesDeliveryPolicyVersion),
    role: z.literal(sharedFixedPreferencesDeliveryPolicyRole),
    responseLength: z.enum(sharedFixedResponseLengths),
    questionStyle: z.enum(sharedFixedQuestionStyles),
    pacing: z.enum(sharedFixedPacingOptions),
  })
  .strict();

export const saveSharedFixedPreferencesRequestSchema = z
  .object({
    relationshipId: z.string().uuid(),
    expectedVersion: z.number().int().safe().nonnegative(),
    preferences: sharedFixedPreferencesSchema,
  })
  .strict();

export type SharedFixedPreferences = z.infer<
  typeof sharedFixedPreferencesSchema
>;
export type SharedFixedPreferencesPolicy = z.infer<
  typeof sharedFixedPreferencesPolicySchema
>;

export type SharedFixedPreferencesView = Readonly<{
  relationshipId: string;
  relationshipStatus: "linked" | "paused";
  relationshipVersion: number;
  version: number;
  preferences: SharedFixedPreferences;
  permissions: Readonly<{
    canSet: boolean;
    canWithdraw: true;
    featureEnabled: boolean;
  }>;
}>;

export type SharedFixedPreferencesReadResult =
  | Readonly<{
      kind: "available";
      setting: SharedFixedPreferencesView;
    }>
  | Readonly<{
      kind: "unavailable";
      reason: "relationship_unavailable" | "feature_not_enabled";
    }>;

export type SharedFixedPreferencesSaveResult = Readonly<{
  kind: "saved" | "unchanged";
  setting: SharedFixedPreferencesView;
}>;
