import { describe, expect, it } from "vitest";

import {
  capsuleClaimTypeLabel,
  sharedMemoryAcknowledgmentLabel,
  sharedMemoryDecisionLabel,
  sharedMemoryItemStatusLabel,
  sharedMemoryKindLabel,
  sharedMemoryScopeLabel,
  sharedSourceRevisionLabel,
} from "@/features/room/shared-labels";

const raw = /_|^[a-z]/;

describe("[EMO-TASK-UX-009][X2-04] Room panel labels", () => {
  it("names every stored value in plain words", () => {
    const labels = [
      ...(
        [
          "observation",
          "perspective",
          "feeling",
          "need",
          "boundary",
          "request",
          "constraint",
          "unknown",
        ] as const
      ).map(capsuleClaimTypeLabel),
      ...(["current_case", "current_relationship"] as const).map(
        sharedMemoryScopeLabel,
      ),
      ...(["source_perspective", "fact", "agreement"] as const).map(
        sharedMemoryKindLabel,
      ),
      ...(["acknowledge_or_dispute", "accept_or_decline"] as const).map(
        sharedMemoryDecisionLabel,
      ),
      ...(
        [
          "active",
          "correction_pending",
          "withdrawn",
          "invalidated",
          "expired",
        ] as const
      ).map(sharedMemoryItemStatusLabel),
      ...(["pending", "acknowledged", "disputed", "accepted"] as const).map(
        sharedMemoryAcknowledgmentLabel,
      ),
    ];
    for (const label of labels) expect(label).not.toMatch(raw);
    expect(sharedMemoryScopeLabel("current_case")).toBe("This Room only");
    expect(sharedMemoryKindLabel("source_perspective")).toBe(
      "One person's perspective",
    );
    expect(sharedMemoryDecisionLabel("acknowledge_or_dispute")).toBe(
      "Acknowledge or dispute",
    );
  });

  it("says Corrected or Edited instead of a version number", () => {
    expect(sharedSourceRevisionLabel(1)).toBeNull();
    expect(sharedSourceRevisionLabel(2)).toBe("Corrected");
  });
});
