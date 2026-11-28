import { describe, expect, it } from "vitest";

import { compileSharedFrameDecisionCore } from "@/server/domain/room/decision-core-compiler";
import { ApplicationError } from "@/shared/contracts/application-error";

const mayaId = "00000000-0000-4000-8000-000000000101";
const danielId = "00000000-0000-4000-8000-000000000102";
const caseId = "00000000-0000-4000-8000-000000000201";

function candidate(
  sourceUserId: string,
  claimId: string,
  exactText: string,
  claimType: "feeling" | "perspective" = "perspective",
) {
  return {
    claimId,
    claimVersion: 1,
    sourceCapsuleId: claimId,
    sourceCapsuleVersion: 1,
    sourceUserId,
    exactText,
    claimType,
    audience: "case_participants" as const,
    purpose: "repair_conversation" as const,
    scope: "current_case" as const,
    duration: "until_case_closure" as const,
    expectedEffect:
      "Makes this exact source-labeled perspective available to the current case after approval.",
  };
}

describe("shared frame Decision Core compiler", () => {
  it("[EMO-CORE-001][002] selects, labels, orders, and hashes exact bilateral current sources deterministically", () => {
    const mayaClaim = candidate(
      mayaId,
      "00000000-0000-4000-8000-000000000302",
      "I felt hurt when the dinner plan changed.",
      "feeling",
    );
    const danielClaim = candidate(
      danielId,
      "00000000-0000-4000-8000-000000000301",
      "I understood the plan differently.",
    );
    const input = {
      operationId: "00000000-0000-4000-8000-000000000401",
      caseId,
      roomVersion: 8,
      charterVersion: 2,
      charterMode: "mention" as const,
      participantUserIds: [mayaId, danielId] as const,
      candidates: [mayaClaim, danielClaim],
    };

    const first = compileSharedFrameDecisionCore(input);
    const second = compileSharedFrameDecisionCore({
      ...input,
      candidates: [danielClaim, mayaClaim],
    });

    expect(first.manifestHash).toMatch(/^[a-f0-9]{64}$/);
    expect(second.manifestHash).toBe(first.manifestHash);
    expect(first.items.map((item) => item.sourceUserId)).toEqual([
      mayaId,
      danielId,
    ]);
    expect(
      first.items.every((item) => item.authority === "shared_perspective"),
    ).toBe(true);
    expect(
      first.items.every((item) => /^[a-f0-9]{64}$/.test(item.contentHash)),
    ).toBe(true);
    expect(first.request).toMatchObject({
      taskId: "AI-SHR-FRAME-001",
      principalScope: `case:${caseId}`,
      currentState: { authorityVersion: 8, charterMode: "mention" },
    });
    expect(first.request.content.map((item) => item.text)).toEqual([
      mayaClaim.exactText,
      danielClaim.exactText,
    ]);
  });

  it("[EMO-CORE-003][005] fails closed for Listen, one-sided, wrong-effect, fact, or foreign-owner input", () => {
    const valid = candidate(
      mayaId,
      "00000000-0000-4000-8000-000000000301",
      "A current perspective.",
    );
    const base = {
      operationId: "00000000-0000-4000-8000-000000000401",
      caseId,
      roomVersion: 8,
      charterVersion: 2,
      charterMode: "mention" as const,
      participantUserIds: [mayaId, danielId] as const,
      candidates: [
        valid,
        candidate(
          danielId,
          "00000000-0000-4000-8000-000000000302",
          "Another current perspective.",
        ),
      ],
    };

    for (const changed of [
      { ...base, charterMode: "listen" as const },
      { ...base, candidates: [valid] },
      {
        ...base,
        candidates: [{ ...base.candidates[0]!, purpose: "broader_use" }],
      },
      {
        ...base,
        candidates: [{ ...base.candidates[0]!, claimType: "fact" }],
      },
      {
        ...base,
        candidates: [
          ...base.candidates,
          candidate(
            "00000000-0000-4000-8000-000000000999",
            "00000000-0000-4000-8000-000000000303",
            "Foreign owner content.",
          ),
        ],
      },
    ]) {
      expect(() => compileSharedFrameDecisionCore(changed as never)).toThrow(
        ApplicationError,
      );
    }
  });

  it("[EMO-OUT-MEMORY-002][S14] preserves exact typed shared-memory authority in the manifest", () => {
    const base = {
      operationId: "00000000-0000-4000-8000-000000000401",
      caseId,
      roomVersion: 9,
      charterVersion: 2,
      charterMode: "mention" as const,
      participantUserIds: [mayaId, danielId] as const,
      candidates: [
        candidate(
          mayaId,
          "00000000-0000-4000-8000-000000000301",
          "A current perspective.",
        ),
        candidate(
          danielId,
          "00000000-0000-4000-8000-000000000302",
          "Another current perspective.",
        ),
      ],
      memories: [
        {
          itemId: "00000000-0000-4000-8000-000000000501",
          itemVersion: 3,
          sourceUserId: mayaId,
          exactText: "We agreed to send an update before changing the plan.",
          claimType: "agreement" as const,
          target: "durable_shared_agreement" as const,
          authority: "shared_agreement" as const,
        },
      ],
    };
    const compiled = compileSharedFrameDecisionCore(base);
    expect(compiled.memoryItems).toMatchObject([
      {
        ordinal: 2,
        sourceVersion: 3,
        memoryItemVersion: 3,
        authority: "shared_agreement",
      },
    ]);
    expect(compiled.request.sourceManifest.at(-1)).toMatchObject({
      authority: "shared_agreement",
      sourceVersion: 3,
    });

    expect(() =>
      compileSharedFrameDecisionCore({
        ...base,
        memories: [
          {
            ...base.memories[0]!,
            authority: "shared_fact" as const,
          },
        ],
      }),
    ).toThrow(ApplicationError);
    expect(() =>
      compileSharedFrameDecisionCore({
        ...base,
        memories: [
          {
            ...base.memories[0]!,
            target: "case_limited_perspective" as const,
            claimType: "source_perspective" as const,
            authority: "shared_dispute" as const,
          },
        ],
      }),
    ).toThrow(ApplicationError);
  });
});
