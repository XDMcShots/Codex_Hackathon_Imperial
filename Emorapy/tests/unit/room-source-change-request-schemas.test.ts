import { describe, expect, it } from "vitest";

import { roomSharedSourceChangeRequestSchema } from "@/server/domain/room/room-request-schemas";

const base = {
  expectedClaimVersion: 1,
  expectedSourceCapsuleVersion: 1,
  expectedRoomVersion: 12,
};

describe("room shared-source change request schema", () => {
  it("[EMO-ROOM-CORRECT-001][003] accepts exact owner correction or withdrawal intent only", () => {
    expect(
      roomSharedSourceChangeRequestSchema.safeParse({
        ...base,
        action: "correct",
        exactText: "I felt dismissed when the dinner plan changed.",
        claimType: "feeling",
      }).success,
    ).toBe(true);
    expect(
      roomSharedSourceChangeRequestSchema.safeParse({
        ...base,
        action: "withdraw",
      }).success,
    ).toBe(true);
  });

  it("[EMO-ROOM-CORRECT-002] rejects caller-selected owner, source, dependents, or invalidation effects", () => {
    for (const authority of [
      { sourceUserId: "00000000-0000-4000-8000-000000000101" },
      { sourceCapsuleId: "00000000-0000-4000-8000-000000000201" },
      { frameIds: ["00000000-0000-4000-8000-000000000301"] },
      { interventionIds: ["00000000-0000-4000-8000-000000000401"] },
      { manifestId: "00000000-0000-4000-8000-000000000501" },
      { regenerate: true },
      { reason: "Replace the other person's account." },
    ]) {
      expect(
        roomSharedSourceChangeRequestSchema.safeParse({
          ...base,
          action: "withdraw",
          ...authority,
        }).success,
      ).toBe(false);
    }
  });

  it("[EMO-ROOM-CORRECT-001][003] enforces the discriminated action boundary", () => {
    for (const invalid of [
      { ...base, action: "correct", claimType: "feeling" },
      {
        ...base,
        action: "correct",
        exactText: "A correction.",
        claimType: "fact",
      },
      {
        ...base,
        action: "withdraw",
        exactText: "Hidden replacement.",
      },
      { ...base, action: "withdraw", claimType: "feeling" },
      { ...base, action: "withdraw", expectedRoomVersion: 0 },
      { ...base, action: "withdraw", expectedClaimVersion: -1 },
      { ...base, action: "withdraw", expectedSourceCapsuleVersion: 0 },
    ]) {
      expect(
        roomSharedSourceChangeRequestSchema.safeParse(invalid).success,
      ).toBe(false);
    }
  });
});
