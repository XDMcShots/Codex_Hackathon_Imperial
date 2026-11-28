import { describe, expect, it } from "vitest";

import {
  createHumanContextCapsuleRequestSchema,
  decideContextCapsuleRequestSchema,
  editContextCapsuleRequestSchema,
  generateContextCapsuleRequestSchema,
} from "@/server/domain/consent/context-capsule-request-schemas";

const sourceId = "00000000-0000-4000-8000-000000000101";

describe("Context Capsule request schemas", () => {
  it("[EMO-CON-CAPSULE-001][NFR-SEC-001] rejects caller-supplied effect, owner, and eligibility authority", () => {
    expect(
      generateContextCapsuleRequestSchema.safeParse({
        expectedCaseVersion: 1,
        sourceItemIds: [sourceId],
        audience: "case_participants",
      }).success,
    ).toBe(false);
    expect(
      createHumanContextCapsuleRequestSchema.safeParse({
        expectedCaseVersion: 1,
        sourceItemIds: [sourceId],
        exactText: "I felt hurt when our plan did not happen.",
        claimType: "feeling",
        ownerUserId: "00000000-0000-4000-8000-000000000102",
        eligible: true,
      }).success,
    ).toBe(false);
  });

  it("rejects duplicate, empty, unsupported, and action-mismatched input", () => {
    expect(
      generateContextCapsuleRequestSchema.safeParse({
        expectedCaseVersion: 1,
        sourceItemIds: [sourceId, sourceId],
      }).success,
    ).toBe(false);
    expect(
      editContextCapsuleRequestSchema.safeParse({
        expectedVersion: 1,
        exactText: "Edited wording.",
        claimType: "diagnosis",
      }).success,
    ).toBe(false);
    expect(
      decideContextCapsuleRequestSchema.safeParse({
        expectedVersion: 1,
        action: "approve",
        exactText: "A decision cannot edit content.",
      }).success,
    ).toBe(false);
  });
});
