import { describe, expect, it } from "vitest";

import {
  livingMemorySupportEnvelopeSchema,
  mergeLivingMemorySupportEnvelopes,
  neutralLivingMemorySupportEnvelope,
} from "@/server/domain/living-memory/living-memory-support-envelope-policy";
import { sharedPersonalizationEligibleParticipantMemoryClasses } from "@/shared/contracts/living-memory-shared-personalization";

describe("MEM-001E1A typed support-envelope contract", () => {
  it("[EMO-MEM-ENVELOPE-001] keeps neutral absence complete, content-free, and strict", () => {
    expect(
      livingMemorySupportEnvelopeSchema.parse(
        neutralLivingMemorySupportEnvelope,
      ),
    ).toEqual(neutralLivingMemorySupportEnvelope);
    expect(Object.keys(neutralLivingMemorySupportEnvelope).sort()).toEqual([
      "acknowledgementOrder",
      "pacing",
      "policyVersion",
      "questionLoad",
      "resolutionPressure",
      "role",
      "wordingDirectness",
    ]);
    expect(() =>
      livingMemorySupportEnvelopeSchema.parse({
        ...neutralLivingMemorySupportEnvelope,
        sourceId: "private-source",
      }),
    ).toThrow();
  });

  it("[EMO-MEM-ENVELOPE-002] merges participant roles symmetrically into one actor-free restrictive policy", () => {
    const first = {
      ...neutralLivingMemorySupportEnvelope,
      pacing: "one_step" as const,
      questionLoad: "at_most_one" as const,
    };
    const second = {
      ...neutralLivingMemorySupportEnvelope,
      acknowledgementOrder: "impact_before_explanation" as const,
      wordingDirectness: "gentle" as const,
    };
    const relationship = {
      ...neutralLivingMemorySupportEnvelope,
      resolutionPressure: "no_immediate_resolution" as const,
    };
    const forward = mergeLivingMemorySupportEnvelopes(
      [first, second],
      relationship,
    );
    const reversed = mergeLivingMemorySupportEnvelopes(
      [second, first],
      relationship,
    );
    expect(forward).toEqual(reversed);
    expect(forward).toEqual({
      policyVersion: "living_memory_room_support_policy.v1",
      role: "actor_free_non_evidence_room_policy",
      pacing: "one_step",
      acknowledgementOrder: "impact_before_explanation",
      questionLoad: "at_most_one",
      resolutionPressure: "no_immediate_resolution",
      wordingDirectness: "gentle",
    });
    expect(Object.keys(forward).sort()).toEqual([
      "acknowledgementOrder",
      "pacing",
      "policyVersion",
      "questionLoad",
      "resolutionPressure",
      "role",
      "wordingDirectness",
    ]);
    expect(JSON.stringify(forward)).not.toMatch(
      /participant|owner|source(?:Id|Text|Count)|item|timestamp|diagnosis/i,
    );
  });

  it("[EMO-MEM-ENVELOPE-003] admits only self-support classes for later participant envelopes", () => {
    expect(sharedPersonalizationEligibleParticipantMemoryClasses).toContain(
      "support_preference",
    );
    expect(sharedPersonalizationEligibleParticipantMemoryClasses).toContain(
      "sensitivity",
    );
    expect(sharedPersonalizationEligibleParticipantMemoryClasses).not.toContain(
      "owner_attributed_perspective" as never,
    );
    expect(sharedPersonalizationEligibleParticipantMemoryClasses).not.toContain(
      "relationship_support_pattern" as never,
    );
  });
});
