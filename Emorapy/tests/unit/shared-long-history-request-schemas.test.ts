import { describe, expect, it } from "vitest";

import {
  sharedLongHistoryDecisionRequestSchema,
  sharedLongHistoryProposalRequestSchema,
  sharedLongHistoryWithdrawalRequestSchema,
} from "@/server/domain/room/shared-long-history-request-schemas";
import { roomMessageRequestSchema } from "@/server/domain/room/room-request-schemas";

describe("CTX-004B3 product request contracts", () => {
  it("[EMO-CTX-SHR-HISTORY-019] accepts prospective exact proposals without inferred scope", () => {
    expect(
      sharedLongHistoryProposalRequestSchema.safeParse({
        retrospectiveGrant: null,
        expiresAt: "2026-09-03T10:00:00.000Z",
        reviewAt: "2026-08-18T10:00:00.000Z",
      }).success,
    ).toBe(true);
    expect(
      sharedLongHistoryProposalRequestSchema.safeParse({
        retrospectiveGrant: null,
        expiresAt: "2026-09-03T10:00:00.000Z",
        reviewAt: null,
        includePrivate: true,
      }).success,
    ).toBe(false);
  });

  it("[EMO-CTX-SHR-HISTORY-020] binds decisions and withdrawals to exact authority", () => {
    const proposalHash = "a".repeat(64);
    expect(
      sharedLongHistoryDecisionRequestSchema.safeParse({
        proposalHash,
        decision: "approve",
      }).success,
    ).toBe(true);
    expect(
      sharedLongHistoryWithdrawalRequestSchema.safeParse({
        proposalHash,
        expectedCapabilityRevision: 2,
      }).success,
    ).toBe(true);
    expect(
      sharedLongHistoryWithdrawalRequestSchema.safeParse({
        proposalHash,
        expectedCapabilityRevision: 2,
        reason: "hidden unilateral explanation",
      }).success,
    ).toBe(false);
  });

  it("[EMO-CTX-SHR-HISTORY-021] accepts only a caller-visible exact reply identity", () => {
    const request = {
      text: "I am answering this exact message.",
      clientMessageId: "00000000-0000-4000-8000-000000000001",
      replyTo: {
        messageId: "00000000-0000-4000-8000-000000000002",
        messageVersion: 1,
      },
    };
    expect(roomMessageRequestSchema.safeParse(request).success).toBe(true);
    expect(
      roomMessageRequestSchema.safeParse({
        ...request,
        replyTo: { ...request.replyTo, dependencyKind: "correction" },
      }).success,
    ).toBe(false);
  });
});
