import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { agreementDraftRequestFingerprint } from "@/server/domain/room/agreement-draft-admission";
import { roomAgreementDraftRequestSchema } from "@/server/domain/room/room-request-schemas";

describe("Agreement draft intent identity", () => {
  const boundary = {
    expectedRoomVersion: 4,
    expectedLatestAgreementVersion: 0,
    expectedPendingAgreementVersion: null,
    expectedActiveAgreementVersion: null,
    expectedCharterVersion: 2,
  };

  it("preserves existing schema-normalized stored fingerprints", () => {
    const old = createHash("sha256")
      .update(
        JSON.stringify({
          caseId: "case",
          ...roomAgreementDraftRequestSchema.parse(boundary),
          idempotencyKey: undefined,
          fixture: undefined,
        }),
      )
      .digest("hex");
    expect(agreementDraftRequestFingerprint("case", boundary)).toBe(old);
  });

  it("ignores object order and transport identity but binds every authority version", () => {
    const original = agreementDraftRequestFingerprint("case", boundary);
    const reordered = {
      expectedCharterVersion: 2,
      expectedActiveAgreementVersion: null,
      expectedPendingAgreementVersion: null,
      expectedLatestAgreementVersion: 0,
      expectedRoomVersion: 4,
      idempotencyKey: "not-a-new-intent",
      fixture: "success",
    };
    expect(agreementDraftRequestFingerprint("case", reordered)).toBe(original);
    expect(agreementDraftRequestFingerprint("other", boundary)).not.toBe(
      original,
    );
    for (const field of Object.keys(boundary)) {
      expect(
        agreementDraftRequestFingerprint("case", { ...boundary, [field]: 9 }),
      ).not.toBe(original);
    }
  });
});
