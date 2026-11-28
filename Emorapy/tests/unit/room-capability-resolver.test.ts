import { describe, expect, it } from "vitest";

import {
  hasCompatibleRoomParticipation,
  resolveRoomCapabilities,
  type RoomAuthoritySnapshot,
} from "@/server/domain/room/room-capability-resolver";

const activeMentionSnapshot: RoomAuthoritySnapshot = {
  roomId: "00000000-0000-4000-8000-000000000001",
  caseId: "00000000-0000-4000-8000-000000000002",
  relationshipId: "00000000-0000-4000-8000-000000000003",
  relationshipStatus: "linked",
  actorAccessEnded: false,
  caseStatus: "room_active",
  actorParticipantStatus: "joined",
  effectiveCharterMode: "mention",
  pendingCharter: false,
  sharedActivityOccurred: true,
};

describe("room capability resolver", () => {
  it.each(["joined", "preparing", "ready"] as const)(
    "accepts progressive Room participation in the %s compatibility state",
    (participantStatus) => {
      expect(hasCompatibleRoomParticipation(true, participantStatus)).toBe(
        true,
      );
    },
  );

  it("keeps legacy Room participation gated on exact readiness", () => {
    expect(hasCompatibleRoomParticipation(false, "joined")).toBe(false);
    expect(hasCompatibleRoomParticipation(false, "preparing")).toBe(false);
    expect(hasCompatibleRoomParticipation(false, "ready")).toBe(true);
  });

  it("keeps base human chat independent from structured readiness", () => {
    const capabilities = resolveRoomCapabilities(activeMentionSnapshot);

    expect(capabilities.discover).toEqual({ allowed: true });
    expect(capabilities.history).toEqual({
      visibility: "full",
      reason: null,
    });
    expect(capabilities.writeHumanMessage).toEqual({ allowed: true });
    expect(capabilities.invokeMention).toEqual({ allowed: true });
    expect(capabilities.availableActions).not.toContain("mutate_artifact");
  });

  it("returns capability-specific mode and pending-charter denials", () => {
    const humanOnly = resolveRoomCapabilities({
      ...activeMentionSnapshot,
      effectiveCharterMode: "listen",
    });
    const charterPending = resolveRoomCapabilities({
      ...activeMentionSnapshot,
      effectiveCharterMode: null,
      pendingCharter: true,
    });

    expect(humanOnly.writeHumanMessage).toEqual({ allowed: true });
    expect(humanOnly.invokeMention).toEqual({
      allowed: false,
      reason: "human_only",
    });
    expect(charterPending.invokeMention).toEqual({
      allowed: false,
      reason: "charter_pending",
    });
  });

  it.each([
    {
      name: "access ended",
      change: { actorAccessEnded: true },
      history: { visibility: "none", reason: "access_ended" },
      denial: "access_ended",
    },
    {
      name: "safety hold",
      change: { caseStatus: "safety_hold" as const },
      history: { visibility: "restricted", reason: "safety_hold" },
      denial: "safety_hold",
    },
    {
      name: "Relationship paused",
      change: { relationshipStatus: "paused" as const },
      history: { visibility: "full", reason: "relationship_paused" },
      denial: "relationship_paused",
    },
    {
      name: "Room paused",
      change: { caseStatus: "paused" as const },
      history: { visibility: "full", reason: "room_paused" },
      denial: "room_paused",
    },
    {
      name: "Case closed",
      change: { caseStatus: "closed" as const },
      history: { visibility: "full", reason: "case_closed" },
      denial: "case_closed",
    },
    {
      name: "awaiting participant",
      change: { caseStatus: "awaiting_partner" as const },
      history: { visibility: "none", reason: "awaiting_participant" },
      denial: "awaiting_participant",
    },
  ])(
    "applies actor-relative precedence for $name",
    ({ change, history, denial }) => {
      const capabilities = resolveRoomCapabilities({
        ...activeMentionSnapshot,
        ...change,
      });

      expect(capabilities.history).toEqual(history);
      expect(capabilities.writeHumanMessage).toEqual({
        allowed: false,
        reason: denial,
      });
    },
  );

  it("allows resume only from a paused shared lifecycle", () => {
    const paused = resolveRoomCapabilities({
      ...activeMentionSnapshot,
      relationshipStatus: "paused",
    });
    const active = resolveRoomCapabilities(activeMentionSnapshot);

    expect(paused.proposeResume).toEqual({ allowed: true });
    expect(active.proposeResume).toEqual({
      allowed: false,
      reason: "mode_not_authorized",
    });
  });

  it.each(["declined", "expired"] as const)(
    "does not expose Room history when a Case is %s before shared activity",
    (caseStatus) => {
      const capabilities = resolveRoomCapabilities({
        ...activeMentionSnapshot,
        caseStatus,
      });

      expect(capabilities.history).toEqual({
        visibility: "none",
        reason: "case_closed",
      });
      expect(capabilities.writeHumanMessage).toEqual({
        allowed: false,
        reason: "case_closed",
      });
    },
  );

  it("does not expose a closed Room that never reached shared activity", () => {
    const capabilities = resolveRoomCapabilities({
      ...activeMentionSnapshot,
      caseStatus: "closed",
      sharedActivityOccurred: false,
    });

    expect(capabilities.history).toEqual({
      visibility: "none",
      reason: "case_closed",
    });
  });

  it("gives access end precedence over safety and pause", () => {
    const capabilities = resolveRoomCapabilities({
      ...activeMentionSnapshot,
      actorAccessEnded: true,
      relationshipStatus: "paused",
      caseStatus: "safety_hold",
    });

    expect(capabilities.discover).toEqual({
      allowed: false,
      reason: "access_ended",
    });
    expect(capabilities.history).toEqual({
      visibility: "none",
      reason: "access_ended",
    });
  });
});
