import { describe, expect, it } from "vitest";
import * as recovery from "@/features/invitation/owner-invitation-recovery";
import type { InvitationOwnerReadModel } from "@/shared/contracts/invitation";

const parse = (
  recovery as unknown as {
    parseInitialInvitationAcknowledgment: (
      payload: unknown,
      caseId: string,
    ) => InvitationOwnerReadModel | null;
  }
).parseInitialInvitationAcknowledgment;
const caseId = "00000000-0000-4000-8000-000000000101";
const invitationId = "00000000-0000-4000-8000-000000000102";
const owner: InvitationOwnerReadModel = {
  id: invitationId,
  caseId,
  version: 1,
  status: "sent",
  neutralTopic: "A plan that changed",
  recipient: { displayName: "Daniel" },
  expiresAt: "2026-11-02T12:00:00.000Z",
  processCopyVersion: "invitation-process-v1",
  privacyCopyVersion: "invitation-privacy-v1",
  deliveryStatus: "sent",
  reminderStatus: "not_sent",
  relationshipStatus: "linked",
  availableActions: ["remind", "withdraw"],
  initialRoomMode: "mention",
};
const receipt = {
  operationId: "00000000-0000-4000-8000-000000000103",
  commandType: "case_invitation.send",
  targetId: invitationId,
  resultingVersion: 1,
  idempotencyStatus: "created",
  committedAt: "2026-10-28T12:00:00.000Z",
};
const payload = () => ({ data: { ...owner }, receipt: { ...receipt } });

describe("initial invitation send acknowledgment", () => {
  it("accepts a matching created receipt and owner projection", () => {
    expect(parse(payload(), caseId)).toEqual(owner);
  });
  it.each(["joined", "declined"] as const)(
    "retains the actual advanced %s projection on replay",
    (status) => {
      const data: InvitationOwnerReadModel = {
        ...owner,
        version: 3,
        status,
        availableActions: [],
      };
      expect(
        parse(
          { data, receipt: { ...receipt, idempotencyStatus: "replayed" } },
          caseId,
        ),
      ).toEqual(data);
    },
  );
  it.each([
    ["non-object", null],
    ["missing receipt", { data: owner }],
    ["missing projection", { receipt }],
    ["wrong case", { data: { ...owner, caseId: "different-case" }, receipt }],
    [
      "wrong command",
      {
        data: owner,
        receipt: { ...receipt, commandType: "case_invitation.renew" },
      },
    ],
    [
      "wrong target",
      { data: owner, receipt: { ...receipt, targetId: "other-invitation" } },
    ],
    [
      "wrong resulting version",
      { data: owner, receipt: { ...receipt, resultingVersion: 2 } },
    ],
    [
      "zero result version",
      { data: owner, receipt: { ...receipt, resultingVersion: 0 } },
    ],
    [
      "unsupported idempotency",
      {
        data: owner,
        receipt: { ...receipt, idempotencyStatus: "not_applicable" },
      },
    ],
    [
      "missing operation identity",
      { data: owner, receipt: { ...receipt, operationId: "" } },
    ],
    [
      "invalid commit time",
      { data: owner, receipt: { ...receipt, committedAt: "not-a-date" } },
    ],
    ["invalid projection version", { data: { ...owner, version: 0 }, receipt }],
    [
      "invalid invitation status",
      { data: { ...owner, status: "pending" }, receipt },
    ],
    ["invalid recipient", { data: { ...owner, recipient: null }, receipt }],
  ])("rejects %s without fabricating success", (_name, value) => {
    expect(parse(value, caseId)).toBeNull();
  });
});
