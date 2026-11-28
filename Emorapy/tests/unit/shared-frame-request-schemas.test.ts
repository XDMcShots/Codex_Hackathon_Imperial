import { describe, expect, it } from "vitest";

import { roomSharedFrameRequestSchema } from "@/server/domain/room/room-request-schemas";

describe("shared frame request schemas", () => {
  it("[EMO-CORE-001][005] binds one server-selected frame run to exact room authority", () => {
    expect(
      roomSharedFrameRequestSchema.safeParse({
        expectedRoomVersion: 8,
        expectedCharterVersion: 2,
      }).success,
    ).toBe(true);

    expect(
      roomSharedFrameRequestSchema.safeParse({
        expectedRoomVersion: 8,
        expectedCharterVersion: 2,
        sourceUserId: "00000000-0000-4000-8000-000000000001",
        capsuleIds: ["00000000-0000-4000-8000-000000000002"],
        claimAuthority: "shared_fact",
        modelContext: "PRIVATE_CONTEXT_CANARY",
      }).success,
    ).toBe(false);
  });

  it("[EMO-CORE-005] rejects absent, stale-shaped, and non-positive authority versions", () => {
    for (const candidate of [
      {},
      { expectedRoomVersion: 0, expectedCharterVersion: 2 },
      { expectedRoomVersion: 8, expectedCharterVersion: -1 },
      { expectedRoomVersion: 8, expectedCharterVersion: 2.5 },
    ]) {
      expect(roomSharedFrameRequestSchema.safeParse(candidate).success).toBe(
        false,
      );
    }
  });
});
