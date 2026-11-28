import { describe, expect, it } from "vitest";

import {
  decodeRepairPlanHistoryCursor,
  encodeRepairPlanHistoryCursor,
} from "@/server/domain/room/repair-plan-hub-cursor";

const secret = "repair-plan-hub-cursor-test-secret-with-sufficient-entropy";
const actorUserId = "00000000-0000-4000-8000-000000000001";
const otherActorUserId = "00000000-0000-4000-8000-000000000002";
const caseId = "00000000-0000-4000-8000-000000000003";
const planId = "00000000-0000-4000-8000-000000000004";

describe("Repair Plan Hub History cursor", () => {
  it("round-trips one purpose-bound actor position", () => {
    const cursor = encodeRepairPlanHistoryCursor(secret, {
      actorUserId,
      asOf: "2026-08-08T01:00:00.000Z",
      boundaryTransitionAt: "2026-08-07T23:00:00.000Z",
      boundaryCaseId: caseId,
      boundaryPlanId: planId,
    });

    expect(decodeRepairPlanHistoryCursor(secret, actorUserId, cursor)).toEqual({
      actorUserId,
      asOf: "2026-08-08T01:00:00.000Z",
      boundaryTransitionAt: "2026-08-07T23:00:00.000Z",
      boundaryCaseId: caseId,
      boundaryPlanId: planId,
    });
  });

  it("rejects tampering, malformed payloads, and cross-actor replay", () => {
    const cursor = encodeRepairPlanHistoryCursor(secret, {
      actorUserId,
      asOf: "2026-08-08T01:00:00.000Z",
      boundaryTransitionAt: "2026-08-07T23:00:00.000Z",
      boundaryCaseId: caseId,
      boundaryPlanId: planId,
    });

    expect(() =>
      decodeRepairPlanHistoryCursor(secret, actorUserId, `${cursor}x`),
    ).toThrow();
    expect(() =>
      decodeRepairPlanHistoryCursor(secret, otherActorUserId, cursor),
    ).toThrow();
    expect(() =>
      decodeRepairPlanHistoryCursor(secret, actorUserId, "not-a-cursor"),
    ).toThrow();
  });
});
