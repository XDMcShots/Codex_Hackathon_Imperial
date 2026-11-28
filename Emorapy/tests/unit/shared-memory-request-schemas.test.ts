import { describe, expect, it } from "vitest";

import {
  createSharedMemoryProposalRequestSchema,
  decideSharedMemoryProposalRequestSchema,
} from "@/server/domain/memory/shared-memory-request-schemas";

describe("shared memory request schemas", () => {
  it("accepts only one named target and exact private proposal version", () => {
    expect(
      createSharedMemoryProposalRequestSchema.parse({
        expectedPrivateProposalVersion: 2,
        target: "durable_shared_fact",
      }),
    ).toEqual({
      expectedPrivateProposalVersion: 2,
      target: "durable_shared_fact",
    });
    expect(() =>
      createSharedMemoryProposalRequestSchema.parse({
        expectedPrivateProposalVersion: 2,
        target: "shared_memory",
        audience: "everyone",
      }),
    ).toThrow();
  });

  it("keeps source and partner decisions explicit", () => {
    for (const decision of [
      "source_approve",
      "source_reject",
      "acknowledge",
      "dispute",
      "dispute_and_store",
      "accept",
      "decline",
    ]) {
      expect(
        decideSharedMemoryProposalRequestSchema.parse({
          expectedProposalVersion: 1,
          decision,
        }),
      ).toMatchObject({ decision });
    }
    expect(() =>
      decideSharedMemoryProposalRequestSchema.parse({
        expectedProposalVersion: 1,
        decision: "approve_for_partner",
      }),
    ).toThrow();
  });
});
