import { describe, expect, it } from "vitest";

import {
  buildLivingMemorySupportEnvelopeSourceBundle,
  livingMemorySupportEnvelopeSourceLimits,
  type SupportEnvelopeSourceEntry,
} from "@/server/domain/living-memory/living-memory-support-envelope-source-policy";

function source(
  sourceId: string,
  statement: string,
  overrides: Partial<SupportEnvelopeSourceEntry> = {},
): SupportEnvelopeSourceEntry {
  return {
    sourceId,
    sourceVersion: 1,
    sourceContentHash: sourceId.padEnd(64, "0").slice(0, 64),
    memoryClass: "support_preference",
    sensitivity: "low",
    statement,
    supportImplication: "Offer one bounded next step.",
    reviewAt: null,
    expiresAt: null,
    ...overrides,
  };
}

const projection = {
  id: "projection-1",
  version: 3,
  contentHash: "a".repeat(64),
} as const;

describe("MEM-001E1B1 support-envelope source policy", () => {
  it("[EMO-MEM-ENVELOPE-SOURCE-006] produces the same bundle under source-order permutations", () => {
    const entries = [
      source("source-b", "Ask one question."),
      source("source-a", "Acknowledge the impact first.", {
        memoryClass: "communication_preference",
      }),
    ];

    const forward = buildLivingMemorySupportEnvelopeSourceBundle(
      "participant_support_input",
      "owner-1",
      projection,
      entries,
    );
    const reversed = buildLivingMemorySupportEnvelopeSourceBundle(
      "participant_support_input",
      "owner-1",
      projection,
      [...entries].reverse(),
    );

    expect(reversed).toEqual(forward);
    expect(forward.entries.map((entry) => entry.sourceId)).toEqual([
      "source-a",
      "source-b",
    ]);
  });

  it("[EMO-MEM-ENVELOPE-SOURCE-007] applies entry and character ceilings without truncating source text", () => {
    const oversized = source(
      "source-oversized",
      "x".repeat(
        livingMemorySupportEnvelopeSourceLimits.maximumSelectedCharacters + 1,
      ),
    );
    const fitting = source("source-fitting", "Keep this exact statement.");

    const bundle = buildLivingMemorySupportEnvelopeSourceBundle(
      "participant_support_input",
      "owner-1",
      projection,
      [oversized, fitting],
    );

    expect(bundle).toMatchObject({
      eligibleEntryCount: 2,
      selectedEntryCount: 1,
      omittedByBudgetCount: 1,
      selectedCharacters:
        fitting.statement.length + fitting.supportImplication.length,
    });
    expect(bundle.entries).toEqual([fitting]);
  });

  it("[EMO-MEM-ENVELOPE-SOURCE-008] carries the earliest selected review or expiry boundary", () => {
    const bundle = buildLivingMemorySupportEnvelopeSourceBundle(
      "relationship_support_input",
      null,
      projection,
      [
        source("source-a", "First", {
          reviewAt: "2026-09-10T12:00:00.000Z",
        }),
        source("source-b", "Second", {
          expiresAt: "2026-08-20T12:00:00.000Z",
        }),
      ],
    );

    expect(bundle.validThrough).toBe("2026-08-20T12:00:00.000Z");
  });
});
