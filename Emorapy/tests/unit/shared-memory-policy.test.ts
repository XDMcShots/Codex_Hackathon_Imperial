import { describe, expect, it } from "vitest";

import {
  activationAuthority,
  claimTypeForTarget,
  partnerDecisionSet,
  sharedMemoryEffectFor,
} from "@/server/domain/memory/shared-memory-policy";

describe("shared memory target policy", () => {
  const now = new Date("2026-07-20T12:00:00.000Z");

  it("fixes case and durable effects without caller-selected scope", () => {
    expect(
      sharedMemoryEffectFor("case_limited_perspective", now),
    ).toMatchObject({
      audience: "case_participants",
      purpose: "repair_conversation",
      scope: "current_case",
      duration: "30_days_or_case_end",
      reviewAt: null,
      expiresAt: "2026-08-19T12:00:00.000Z",
    });
    expect(sharedMemoryEffectFor("durable_shared_fact", now)).toMatchObject({
      audience: "relationship_participants",
      purpose: "future_relationship_support",
      scope: "current_relationship",
      duration: "90_days",
      reviewAt: "2026-08-19T12:00:00.000Z",
      expiresAt: "2026-10-18T12:00:00.000Z",
    });
  });

  it("keeps acknowledgment, dispute, fact, and agreement authority distinct", () => {
    expect(
      activationAuthority("case_limited_perspective", "source_approve"),
    ).toBe("shared_perspective");
    expect(
      activationAuthority("durable_shared_perspective", "acknowledge"),
    ).toBe("shared_perspective");
    expect(
      activationAuthority("durable_shared_perspective", "dispute_and_store"),
    ).toBe("shared_dispute");
    expect(activationAuthority("durable_shared_fact", "accept")).toBe(
      "shared_fact",
    );
    expect(activationAuthority("durable_shared_agreement", "accept")).toBe(
      "shared_agreement",
    );
    expect(
      activationAuthority("durable_shared_fact", "source_approve"),
    ).toBeNull();
  });

  it("separates case receipt choices from every durable decline path", () => {
    expect(partnerDecisionSet("durable_shared_perspective")).toEqual([
      "acknowledge",
      "dispute_and_store",
      "decline",
    ]);
    expect(partnerDecisionSet("durable_shared_fact")).toContain("decline");
    expect(partnerDecisionSet("durable_shared_agreement")).toContain("decline");
    expect(partnerDecisionSet("case_limited_perspective")).toEqual([
      "acknowledge",
      "dispute",
    ]);
  });

  it("derives claim type only from the fixed target", () => {
    expect(claimTypeForTarget("case_limited_perspective")).toBe(
      "source_perspective",
    );
    expect(claimTypeForTarget("durable_shared_perspective")).toBe(
      "source_perspective",
    );
    expect(claimTypeForTarget("durable_shared_fact")).toBe("fact");
    expect(claimTypeForTarget("durable_shared_agreement")).toBe("agreement");
  });
});
