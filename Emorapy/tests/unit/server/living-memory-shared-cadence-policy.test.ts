import { describe, expect, it } from "vitest";

import {
  planSharedLivingMemoryCadence,
  sharedLivingMemoryCadenceLimits,
} from "@/server/domain/living-memory/living-memory-shared-cadence-policy";

const maya = "00000000-0000-4000-8000-000000000001";
const daniel = "00000000-0000-4000-8000-000000000002";

function sources(
  authors: readonly string[],
  content = "A bounded shared observation.",
) {
  return authors.map((authorUserId, index) => ({
    id: `00000000-0000-4000-8000-${String(index + 10).padStart(12, "0")}`,
    version: 1,
    sequence: index + 1,
    authorUserId,
    sourceAuthorFutureUseVersion: 1,
    content,
    contentHash: "a".repeat(64),
  }));
}

function plan(
  overrides: Partial<Parameters<typeof planSharedLivingMemoryCadence>[0]> = {},
) {
  return planSharedLivingMemoryCadence({
    now: new Date("2026-08-10T12:00:00.000Z"),
    hasPendingIntent: false,
    hasOpenProposal: false,
    lastAdmittedAt: null,
    admissionsToday: 0,
    participantUserIds: [maya, daniel],
    contiguousEligibleSources: sources([
      maya,
      daniel,
      maya,
      daniel,
      maya,
      daniel,
    ]),
    ...overrides,
  });
}

describe("MEM-001D1B2A Shared cadence policy", () => {
  it("admits one balanced six-message exact suffix", () => {
    const result = plan();
    expect(result).toMatchObject({ kind: "admit" });
    if (result.kind !== "admit") throw new Error("Expected admission.");
    expect(result.sources).toHaveLength(6);
    expect(result.sources.map((source) => source.authorUserId)).toEqual([
      maya,
      daniel,
      maya,
      daniel,
      maya,
      daniel,
    ]);
  });

  it("is role-symmetric and requires two messages from each participant", () => {
    expect(
      plan({
        participantUserIds: [daniel, maya],
        contiguousEligibleSources: sources([
          daniel,
          maya,
          daniel,
          maya,
          daniel,
          maya,
        ]),
      }),
    ).toMatchObject({ kind: "admit" });
    expect(
      plan({
        contiguousEligibleSources: sources([
          maya,
          maya,
          maya,
          maya,
          maya,
          daniel,
        ]),
      }),
    ).toEqual({
      kind: "skip",
      reason: "insufficient_balanced_context",
    });
  });

  it("enforces pending, open-proposal, cooldown, and daily ceilings before source admission", () => {
    expect(plan({ hasPendingIntent: true })).toEqual({
      kind: "skip",
      reason: "pending_intent",
    });
    expect(plan({ hasOpenProposal: true })).toEqual({
      kind: "skip",
      reason: "open_proposal",
    });
    expect(
      plan({ lastAdmittedAt: new Date("2026-08-10T11:45:00.000Z") }),
    ).toEqual({ kind: "skip", reason: "cooldown_active" });
    expect(
      plan({
        admissionsToday: sharedLivingMemoryCadenceLimits.maximumDailyAdmissions,
      }),
    ).toEqual({ kind: "skip", reason: "daily_limit_reached" });
  });

  it("never truncates content and keeps only the latest bounded exact suffix", () => {
    const overBudget = "x".repeat(8_100);
    expect(
      plan({
        contiguousEligibleSources: sources(
          [maya, daniel, maya, daniel, maya, daniel],
          overBudget,
        ),
      }),
    ).toEqual({
      kind: "skip",
      reason: "insufficient_balanced_context",
    });
    const ten = sources([
      maya,
      daniel,
      maya,
      daniel,
      maya,
      daniel,
      maya,
      daniel,
      maya,
      daniel,
    ]);
    const result = plan({ contiguousEligibleSources: ten });
    if (result.kind !== "admit") throw new Error("Expected admission.");
    expect(result.sources).toEqual(ten.slice(-8));
  });
});
