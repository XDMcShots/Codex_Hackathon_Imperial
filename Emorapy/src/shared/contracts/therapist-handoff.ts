import { z } from "zod";

export const therapistHandoffConsent = {
  intent: "prepare_therapist_handoff",
  scope: "profile_memory_case_briefs_private_chat.v1",
  consent: true,
} as const;

export const therapistHandoffConsentSchema = z.strictObject({
  intent: z.literal(therapistHandoffConsent.intent),
  scope: z.literal(therapistHandoffConsent.scope),
  consent: z.literal(true),
});

export const therapistHandoffSessionHeader = "X-Emorapy-Handoff-Session";

export const handoffSectionTitles = {
  profile: "Profile and approved Interview notes",
  memory: "Saved experiences and Memory notes",
  cases: "Personal Case Briefs",
  chat: "Private Chat timeline",
} as const;

export type HandoffSection = Readonly<{
  source: keyof typeof handoffSectionTitles;
  text: string;
  scope: string;
}>;

export type TherapistHandoff = Readonly<{
  preparedAt: string;
  sections: readonly HandoffSection[];
}>;
