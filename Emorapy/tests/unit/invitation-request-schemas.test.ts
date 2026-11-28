import { describe, expect, it } from "vitest";

import {
  decideInvitationRequestSchema,
  renewInvitationRequestSchema,
  sendInvitationRequestSchema,
  versionedInvitationCommandRequestSchema,
} from "@/server/domain/invitation/invitation-request-schemas";

describe("invitation request schemas", () => {
  it("[EMO-INV-CASE-005][NFR-SEC-001] accepts only version and expiry", () => {
    expect(
      sendInvitationRequestSchema.safeParse({
        expectedCaseVersion: 2,
        expiresAt: "2026-07-26T16:00:00.000Z",
      }).success,
    ).toBe(true);
    expect(
      sendInvitationRequestSchema.safeParse({
        expectedCaseVersion: 2,
        expiresAt: "2026-07-26T16:00:00.000Z",
        intendedUserId: "00000000-0000-4000-8000-000000000001",
      }).success,
    ).toBe(false);
    expect(
      sendInvitationRequestSchema.safeParse({
        expectedCaseVersion: 0,
        expiresAt: "not-a-time",
      }).success,
    ).toBe(false);
  });

  it("[EMO-INV-CASE-002][NFR-SEC-001] accepts only an exact join or decline decision", () => {
    expect(
      decideInvitationRequestSchema.safeParse({
        invitationVersion: 1,
        decision: "join",
      }).success,
    ).toBe(true);
    expect(
      decideInvitationRequestSchema.safeParse({
        invitationVersion: 1,
        decision: "decline",
      }).success,
    ).toBe(true);
    for (const forbidden of [
      { reason: "PRIVATE_REASON_CANARY" },
      { intendedUserId: "00000000-0000-4000-8000-000000000001" },
      { status: "joined" },
      { role: "owner" },
    ]) {
      expect(
        decideInvitationRequestSchema.safeParse({
          invitationVersion: 1,
          decision: "decline",
          ...forbidden,
        }).success,
      ).toBe(false);
    }
  });

  it("[EMO-INV-CASE-004][NFR-SEC-001] keeps reminder, withdrawal, and renewal inputs authority-free", () => {
    expect(
      versionedInvitationCommandRequestSchema.safeParse({
        expectedVersion: 2,
      }).success,
    ).toBe(true);
    expect(
      versionedInvitationCommandRequestSchema.safeParse({
        expectedVersion: 2,
        recipientUserId: "00000000-0000-4000-8000-000000000001",
      }).success,
    ).toBe(false);
    expect(
      renewInvitationRequestSchema.safeParse({
        expectedVersion: 2,
        expiresAt: "2026-07-26T16:00:00.000Z",
      }).success,
    ).toBe(true);
    expect(
      renewInvitationRequestSchema.safeParse({
        expectedVersion: 2,
        expiresAt: "2026-07-26T16:00:00.000Z",
        carryDecisionForward: true,
      }).success,
    ).toBe(false);
  });
});
