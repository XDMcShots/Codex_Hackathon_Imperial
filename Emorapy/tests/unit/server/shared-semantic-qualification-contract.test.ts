import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  qualificationClaimProofSchema,
  sharedSemanticQualificationInputSchema,
} from "@/server/ai/provider-control/shared-semantic-qualification-contract";

const start = new Date("2026-10-17T12:00:00Z");
function input() {
  return {
    epochId: randomUUID(),
    breakerId: randomUUID(),
    predecessorBreakerId: randomUUID(),
    expectedPredecessorRevision: 2,
    room: { roomId: randomUUID(), caseId: randomUUID() },
    expectedScopeDigest: "a".repeat(64),
    decisionDigest: "b".repeat(64),
    notBefore: start,
    expiresAt: new Date(start.getTime() + 3_600_000),
    ceilingNanoUsd: 1,
  };
}
describe("semantic qualification grant contract", () => {
  it("accepts a bounded prospective grant without claiming qualification", () => {
    expect(
      sharedSemanticQualificationInputSchema.parse(input()),
    ).not.toHaveProperty("qualified");
  });
  it.each([
    { expiresAt: start },
    { expiresAt: new Date(start.getTime() + 3_600_001) },
    { ceilingNanoUsd: 0 },
    { ceilingNanoUsd: 1.5 },
    { ceilingNanoUsd: Number.MAX_SAFE_INTEGER + 1 },
    { expectedPredecessorRevision: 0 },
    { expectedPredecessorRevision: Number.NaN },
    { decisionDigest: "label-only" },
    { epochId: "not-an-id" },
    { qualified: true },
    { state: "active" },
  ])("rejects malformed, unbounded or self-promoting grant %j", (change) => {
    expect(
      sharedSemanticQualificationInputSchema.safeParse({
        ...input(),
        ...change,
      }).success,
    ).toBe(false);
  });
  it("requires all exact claim proof fields and rejects additional authority", () => {
    const proof = {
      epochId: randomUUID(),
      breakerId: randomUUID(),
      projectionHash: "c".repeat(64),
    };
    expect(qualificationClaimProofSchema.safeParse(proof).success).toBe(true);
    for (const change of [
      undefined,
      {},
      { ...proof, projectionHash: "partial" },
      { ...proof, epochId: undefined },
      { ...proof, bypass: true },
    ]) {
      expect(qualificationClaimProofSchema.safeParse(change).success).toBe(
        false,
      );
    }
  });
});
