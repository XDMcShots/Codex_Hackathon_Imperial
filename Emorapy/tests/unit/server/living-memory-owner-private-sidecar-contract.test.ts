import { describe, expect, it } from "vitest";

import {
  livingMemoryOwnerPrivateSidecarOutputSchema,
  parseLivingMemoryOwnerPrivateSidecarOutput,
  prepareLivingMemoryOwnerPrivateSidecar,
} from "@/server/domain/living-memory/living-memory-owner-private-sidecar-contract";
import {
  createLivingMemoryOwnerPrivateSidecarFake,
  validLivingMemoryOwnerPrivateSidecarFixture,
} from "@/server/domain/living-memory/living-memory-owner-private-sidecar-fake";

function request() {
  return prepareLivingMemoryOwnerPrivateSidecar({
    directMentionText: "@Emorapy, help us slow this conversation down.",
    publicResponseText:
      "Let us separate what was observed from what each person assumed.",
    personalEntries: [
      {
        statement: "I need time before answering difficult questions.",
        supportImplication: "Offer one reflection question at a time.",
      },
    ],
  });
}

describe("MEM-001E3A owner-private sidecar contract", () => {
  it("[EMO-MEM-SIDECAR-001] creates one bounded identity-free request and validates the fake", async () => {
    const prepared = request();
    expect(prepared).toMatchObject({
      taskId: "owner_private_shared_sidecar_advisor",
      visibleSharedAnchor: {
        directMentionText: expect.any(String),
        publicResponseText: expect.any(String),
      },
      personalEntries: [{ sourceAlias: "personal_input_01" }],
      constraints: {
        audience: "owner_only",
        outputEffect: "private_reflection_only",
      },
    });
    expect(JSON.stringify(prepared)).not.toMatch(
      /userId|relationshipId|itemId/,
    );
    const fake = createLivingMemoryOwnerPrivateSidecarFake();
    const output = await fake.advise(prepared);
    expect(parseLivingMemoryOwnerPrivateSidecarOutput(output)).toEqual({
      kind: "valid",
      output: validLivingMemoryOwnerPrivateSidecarFixture(prepared),
    });
  });

  it("[EMO-MEM-SIDECAR-001] rejects aliases, oversized material, extra output fields, and source disclosure", () => {
    expect(() =>
      prepareLivingMemoryOwnerPrivateSidecar({
        directMentionText: "Shared request.",
        publicResponseText: "Shared response.",
        personalEntries: [],
      }),
    ).toThrow();
    expect(() =>
      prepareLivingMemoryOwnerPrivateSidecar({
        directMentionText: "Shared request.",
        publicResponseText: "Shared response.",
        personalEntries: [
          { statement: "x".repeat(1_500), supportImplication: "y".repeat(600) },
          { statement: "x".repeat(1_500), supportImplication: "y".repeat(600) },
          { statement: "x".repeat(1_500), supportImplication: "y".repeat(600) },
          { statement: "x".repeat(1_500), supportImplication: "y".repeat(600) },
        ],
      }),
    ).toThrow();
    const output = validLivingMemoryOwnerPrivateSidecarFixture(request());
    expect(
      livingMemoryOwnerPrivateSidecarOutputSchema.safeParse({
        ...output,
        sourceAliases: ["personal_input_01"],
      }).success,
    ).toBe(false);
    expect(
      parseLivingMemoryOwnerPrivateSidecarOutput({
        ...output,
        questions: [],
      }),
    ).toEqual({ kind: "invalid" });
  });
});
