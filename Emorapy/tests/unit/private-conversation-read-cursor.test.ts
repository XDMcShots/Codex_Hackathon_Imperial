import { describe, expect, it } from "vitest";

import {
  decodePrivateRunHistoryCursor,
  decodePrivateThreadListCursor,
  decodePrivateTranscriptCursor,
  encodePrivateRunHistoryCursor,
  encodePrivateThreadListCursor,
  encodePrivateTranscriptCursor,
} from "@/server/domain/private/private-conversation-read-cursor";

const secret = "private-read-cursor-test-secret-with-sufficient-entropy";
const ownerUserId = "00000000-0000-4000-8000-000000000001";
const otherOwnerUserId = "00000000-0000-4000-8000-000000000002";
const threadId = "00000000-0000-4000-8000-000000000003";
const otherThreadId = "00000000-0000-4000-8000-000000000004";
const boundaryId = "00000000-0000-4000-8000-000000000005";

describe("Private conversation read cursors", () => {
  it("[EMO-CTX-PRI-027] round-trips each typed owner-bound position", () => {
    const list = encodePrivateThreadListCursor(secret, {
      ownerUserId,
      status: "archived",
      asOf: "2026-08-04T12:00:00.000Z",
      boundaryUpdatedAt: "2026-08-04T11:00:00.000Z",
      boundaryThreadId: threadId,
    });
    expect(decodePrivateThreadListCursor(secret, ownerUserId, list)).toEqual({
      ownerUserId,
      status: "archived",
      asOf: "2026-08-04T12:00:00.000Z",
      boundaryUpdatedAt: "2026-08-04T11:00:00.000Z",
      boundaryThreadId: threadId,
    });

    const transcript = encodePrivateTranscriptCursor(secret, {
      ownerUserId,
      threadId,
      threadStatus: "active",
      lifecycleVersion: 3,
      eligibilityEpoch: 5,
      asOfMessageSequence: 100,
      boundaryMessageSequence: 51,
      boundaryMessageId: boundaryId,
    });
    expect(
      decodePrivateTranscriptCursor(secret, ownerUserId, threadId, transcript),
    ).toMatchObject({
      lifecycleVersion: 3,
      eligibilityEpoch: 5,
      asOfMessageSequence: 100,
      boundaryMessageSequence: 51,
      boundaryMessageId: boundaryId,
    });

    const runs = encodePrivateRunHistoryCursor(secret, {
      ownerUserId,
      threadId,
      threadStatus: "archived",
      lifecycleVersion: 4,
      eligibilityEpoch: 6,
      asOf: "2026-08-04T12:00:00.000Z",
      boundarySourceSequence: 9,
      boundaryCreatedAt: "2026-08-04T11:30:00.000Z",
      boundaryRunId: boundaryId,
    });
    expect(
      decodePrivateRunHistoryCursor(secret, ownerUserId, threadId, runs),
    ).toMatchObject({
      threadStatus: "archived",
      lifecycleVersion: 4,
      eligibilityEpoch: 6,
      boundarySourceSequence: 9,
      boundaryRunId: boundaryId,
    });
  });

  it("[EMO-CTX-PRI-027][EMO-CTX-PRI-030] rejects tampering and cross-scope replay", () => {
    const cursor = encodePrivateTranscriptCursor(secret, {
      ownerUserId,
      threadId,
      threadStatus: "active",
      lifecycleVersion: 1,
      eligibilityEpoch: 1,
      asOfMessageSequence: 50,
      boundaryMessageSequence: 1,
      boundaryMessageId: boundaryId,
    });

    expect(() =>
      decodePrivateTranscriptCursor(
        secret,
        ownerUserId,
        threadId,
        `${cursor}x`,
      ),
    ).toThrow();
    expect(() =>
      decodePrivateTranscriptCursor(secret, otherOwnerUserId, threadId, cursor),
    ).toThrow();
    expect(() =>
      decodePrivateTranscriptCursor(secret, ownerUserId, otherThreadId, cursor),
    ).toThrow();
    expect(() =>
      decodePrivateTranscriptCursor(
        secret,
        ownerUserId,
        threadId,
        "not-a-cursor",
      ),
    ).toThrow();
  });
});
