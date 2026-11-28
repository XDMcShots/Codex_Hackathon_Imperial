import { z } from "zod";

export const charterModes = ["listen", "mention", "guide"] as const;
export type CharterMode = (typeof charterModes)[number];

export const charterTriggerIds = [
  "clarify_fact_perspective_boundary",
  "offer_perspective_exchange",
] as const;
export type CharterTriggerId = (typeof charterTriggerIds)[number];

// The broader list remains a read-compatibility boundary for historical rows.
export const currentCharterTriggerIds = [
  "clarify_fact_perspective_boundary",
] as const;
export type CurrentCharterTriggerId = (typeof currentCharterTriggerIds)[number];

export const charterPolicyVersion = 1 as const;
export const charterPolicyKey = "charter_policy_v1" as const;

export const charterTriggerCatalog: Readonly<Record<CharterTriggerId, string>> =
  {
    clarify_fact_perspective_boundary:
      "Let a participant request help separating observation from interpretation for one selected visible message.",
    offer_perspective_exchange:
      "Legacy Guide setting; no new action. Perspective Exchange remains independently participant-proposed.",
  };

const rawProposalSchema = z
  .object({
    mode: z.enum(charterModes),
    triggerIds: z
      .array(z.enum(charterTriggerIds))
      .max(charterTriggerIds.length),
  })
  .strict();

export type CanonicalCharterProposal = Readonly<{
  mode: CharterMode;
  triggerIds: readonly CharterTriggerId[];
}>;

export function canonicalizeCharterProposal(
  input: unknown,
): CanonicalCharterProposal {
  const parsed = rawProposalSchema.parse(input);
  if (new Set(parsed.triggerIds).size !== parsed.triggerIds.length) {
    throw new z.ZodError([]);
  }
  if (parsed.mode === "guide" && parsed.triggerIds.length === 0) {
    throw new z.ZodError([]);
  }
  if (parsed.mode !== "guide" && parsed.triggerIds.length > 0) {
    throw new z.ZodError([]);
  }
  return {
    mode: parsed.mode,
    triggerIds: [...parsed.triggerIds].sort(),
  };
}

const modeRank: Readonly<Record<CharterMode, number>> = {
  listen: 0,
  mention: 1,
  guide: 2,
};

export function compareCharterPermissions(
  current: CanonicalCharterProposal,
  proposed: CanonicalCharterProposal,
): "equivalent" | "reduction" | "increase" | "incomparable" {
  const currentRank = modeRank[current.mode];
  const proposedRank = modeRank[proposed.mode];
  if (proposedRank < currentRank) return "reduction";
  if (proposedRank > currentRank) return "increase";
  if (current.mode !== "guide" || proposed.mode !== "guide") {
    return "equivalent";
  }

  const currentTriggers = new Set(current.triggerIds);
  const proposedTriggers = new Set(proposed.triggerIds);
  const proposedIsSubset = proposed.triggerIds.every((trigger) =>
    currentTriggers.has(trigger),
  );
  const currentIsSubset = current.triggerIds.every((trigger) =>
    proposedTriggers.has(trigger),
  );
  if (proposedIsSubset && currentIsSubset) return "equivalent";
  if (proposedIsSubset) return "reduction";
  if (currentIsSubset) return "increase";
  return "incomparable";
}
