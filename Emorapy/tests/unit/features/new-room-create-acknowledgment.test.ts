import { describe, expect, it } from "vitest";

import { isNewRoomCreateAcknowledgment } from "@/features/private-case/new-room-create-acknowledgment";

const caseId = "11111111-1111-4111-8111-111111111111";
const relationshipId = "22222222-2222-4222-8222-222222222222";
const operationId = "33333333-3333-4333-8333-333333333333";
const otherId = "44444444-4444-4444-8444-444444444444";
const topic = "Something we want to understand together";

function acknowledgment(status: "created" | "replayed" = "created") {
  return {
    data: {
      id: caseId,
      relationshipId,
      caseRole: "creator",
      version: 1,
      status: "private_draft",
      privateTitle: "",
      neutralTopic: topic,
      incidentPrompt: "",
      desiredOutcome: "",
      readiness: "drafting",
      updatedAt: "2026-10-28T12:00:00.000Z",
      availableActions: ["edit", "discard", "continue_privately"],
    },
    receipt: {
      operationId,
      commandType: "relationship_room.create_draft",
      targetId: caseId,
      resultingVersion: 1,
      idempotencyStatus: status,
      committedAt: "2026-10-28T12:00:00.000Z",
    },
  };
}

describe("[ACTIVE-098] New Room create acknowledgment", () => {
  it.each(["created", "replayed"] as const)(
    "accepts %s only when the receipt and current initial draft agree",
    (status) => {
      expect(isNewRoomCreateAcknowledgment(acknowledgment(status), topic)).toBe(
        true,
      );
    },
  );

  it.each([
    ["wrong receipt target", { receipt: { targetId: otherId } }],
    ["wrong command", { receipt: { commandType: "private_case.create" } }],
    ["wrong receipt version", { receipt: { resultingVersion: 2 } }],
    [
      "unknown receipt status",
      { receipt: { idempotencyStatus: "not_applicable" } },
    ],
    ["invalid operation id", { receipt: { operationId: "not-a-uuid" } }],
    ["invalid receipt time", { receipt: { committedAt: "invalid" } }],
    ["invalid case id", { data: { id: "not-a-uuid" } }],
    [
      "different relationship id invalid",
      { data: { relationshipId: "invalid" } },
    ],
    ["different topic", { data: { neutralTopic: "A plan that changed" } }],
    ["partner projection", { data: { caseRole: "partner" } }],
    ["progressed status", { data: { status: "awaiting_partner" } }],
    ["progressed readiness", { data: { readiness: "ready_for_structure" } }],
    ["invalid projection time", { data: { updatedAt: "invalid" } }],
    ["projection has advanced version", { data: { version: 2 } }],
  ] as Array<
    [
      string,
      { data?: Record<string, unknown>; receipt?: Record<string, unknown> },
    ]
  >)("rejects %s", (_label, overrides) => {
    const initial = acknowledgment();
    const value = {
      data: { ...initial.data, ...overrides.data },
      receipt: { ...initial.receipt, ...overrides.receipt },
    };
    expect(isNewRoomCreateAcknowledgment(value, topic)).toBe(false);
  });

  it("does not treat a valid historical replay receipt as current if its projection has advanced", () => {
    const initial = acknowledgment("replayed");
    expect(
      isNewRoomCreateAcknowledgment(
        {
          ...initial,
          data: {
            ...initial.data,
            version: 2,
            privateTitle: "Later preparation",
          },
        },
        topic,
      ),
    ).toBe(false);
    expect(
      isNewRoomCreateAcknowledgment(
        { ...initial, data: { ...initial.data, status: "awaiting_partner" } },
        topic,
      ),
    ).toBe(false);
  });

  it("rejects malformed envelopes and does not infer a topic", () => {
    expect(isNewRoomCreateAcknowledgment(null, topic)).toBe(false);
    expect(
      isNewRoomCreateAcknowledgment({ data: acknowledgment().data }, topic),
    ).toBe(false);
    expect(
      isNewRoomCreateAcknowledgment(
        { receipt: acknowledgment().receipt },
        topic,
      ),
    ).toBe(false);
    expect(
      isNewRoomCreateAcknowledgment(acknowledgment(), "A plan that changed"),
    ).toBe(false);
  });
});
