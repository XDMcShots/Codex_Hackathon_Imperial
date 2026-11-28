import { describe, expect, it } from "vitest";

import {
  decidePrivateLearningProposalRequestSchema,
  editPrivateLearningProposalRequestSchema,
  generatePrivateLearningRequestSchema,
  withdrawPrivateMemoryRequestSchema,
} from "@/server/domain/memory/private-learning-request-schemas";

describe("private learning request schemas", () => {
  it("requires the exact generation source ID and version", () => {
    const source = {
      expectedOutcomeId: "00000000-0000-4000-8000-000000000001",
      expectedOutcomeVersion: 3,
    };
    expect(generatePrivateLearningRequestSchema.safeParse(source).success).toBe(
      true,
    );
    expect(
      generatePrivateLearningRequestSchema.safeParse({
        expectedOutcomeVersion: 3,
      }).success,
    ).toBe(false);
    expect(
      generatePrivateLearningRequestSchema.safeParse({
        ...source,
        target: "shared_memory",
      }).success,
    ).toBe(false);
  });

  it("accepts exact proposal edits and rejects authority fields", () => {
    expect(
      editPrivateLearningProposalRequestSchema.safeParse({
        expectedProposalVersion: 1,
        exactText: "Clear updates about changed plans matter to me.",
      }).success,
    ).toBe(true);
    expect(
      editPrivateLearningProposalRequestSchema.safeParse({
        expectedProposalVersion: 1,
        exactText: "A note",
        ownerUserId: "00000000-0000-4000-8000-000000000001",
      }).success,
    ).toBe(false);
  });

  it("limits decisions to exact approval or reason-free rejection", () => {
    expect(
      decidePrivateLearningProposalRequestSchema.safeParse({
        expectedProposalVersion: 2,
        decision: "approve",
      }).success,
    ).toBe(true);
    expect(
      decidePrivateLearningProposalRequestSchema.safeParse({
        expectedProposalVersion: 2,
        decision: "share",
      }).success,
    ).toBe(false);
  });

  it("withdraws only an exact current private-memory version", () => {
    expect(
      withdrawPrivateMemoryRequestSchema.safeParse({
        expectedMemoryVersion: 1,
      }).success,
    ).toBe(true);
    expect(
      withdrawPrivateMemoryRequestSchema.safeParse({
        expectedMemoryVersion: 1,
        deleteHistory: true,
      }).success,
    ).toBe(false);
  });
});
