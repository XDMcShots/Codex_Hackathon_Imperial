import { describe, expect, it } from "vitest";

import type {
  HumanRoomMessageReadModel,
  RoomAiRequestStatusReadModel,
} from "@/shared/contracts/room";
import {
  assessSharedBackgroundRequestStatuses,
  effectiveSharedBackgroundRequestStatus,
  mergeSharedBackgroundRequestStatuses,
  nextSharedBackgroundRequestBatch,
  parseSharedBackgroundRequestStatusResponse,
  selectPendingSharedBackgroundRequests,
  type SharedBackgroundRequestStatusOverlay,
} from "@/features/room/use-shared-background-request-status";

const roomId = "10000000-0000-4000-8000-000000000001";
const caseId = "10000000-0000-4000-8000-000000000002";
const scopeGeneration = "room:case:principal:access-1:source-2:connection-3";

function humanMessage(
  id: string,
  overrides: Partial<HumanRoomMessageReadModel> = {},
): HumanRoomMessageReadModel {
  return {
    id,
    authorType: "human",
    authorUserId: "10000000-0000-4000-8000-000000000003",
    authorDisplayName: "Maya",
    authorAvatarKey: "maya",
    isCurrentUser: true,
    messageType: "human",
    facilitatorRequested: true,
    facilitatorRequestKind: "direct_conversation",
    facilitatorRequestStatus: "pending",
    text: "@Emorapy, please reply.",
    status: "saved",
    version: 1,
    createdAt: "2026-11-12T12:00:00.000Z",
    ...overrides,
  };
}

function statusResponse(
  statuses: RoomAiRequestStatusReadModel["statuses"],
  overrides: Partial<RoomAiRequestStatusReadModel> = {},
): RoomAiRequestStatusReadModel {
  return {
    roomId,
    caseId,
    roomVersion: 12,
    statuses,
    ...overrides,
  };
}

describe("Shared background request status projection", () => {
  it("selects both participants' saved native pending requests and rotates batches of at most 50", () => {
    const maya = humanMessage("10000000-0000-4000-8000-000000000010", {
      facilitatorRequestHandledInBackground: true,
    });
    const daniel = humanMessage("10000000-0000-4000-8000-000000000011", {
      authorUserId: "10000000-0000-4000-8000-000000000004",
      authorDisplayName: "Daniel",
      isCurrentUser: false,
      facilitatorRequestHandledInBackground: true,
    });
    const fake = humanMessage("10000000-0000-4000-8000-000000000012");
    const guide = humanMessage("10000000-0000-4000-8000-000000000013", {
      facilitatorRequestKind: "selected_message_clarification",
      facilitatorRequestHandledInBackground: true,
    });
    const terminal = humanMessage("10000000-0000-4000-8000-000000000014", {
      facilitatorRequestStatus: "withheld",
      facilitatorRequestHandledInBackground: true,
    });

    expect(
      selectPendingSharedBackgroundRequests(
        [maya, daniel, fake, guide, terminal],
        new Map(),
        scopeGeneration,
      ),
    ).toEqual([
      { messageId: maya.id, messageVersion: 1 },
      { messageId: daniel.id, messageVersion: 1 },
    ]);
    expect(
      selectPendingSharedBackgroundRequests(
        [maya, daniel],
        new Map([
          [
            maya.id,
            {
              messageVersion: maya.version,
              scopeGeneration,
              status: "published" as const,
            },
          ],
        ]),
        scopeGeneration,
      ),
    ).toEqual([{ messageId: daniel.id, messageVersion: 1 }]);

    const items = Array.from({ length: 120 }, (_, index) => index);
    const first = nextSharedBackgroundRequestBatch(items, 0);
    const second = nextSharedBackgroundRequestBatch(items, first.nextOffset);
    const third = nextSharedBackgroundRequestBatch(items, second.nextOffset);

    expect(first.items).toEqual(items.slice(0, 50));
    expect(first.nextOffset).toBe(50);
    expect(second.items).toEqual(items.slice(50, 100));
    expect(second.nextOffset).toBe(100);
    expect(third.items).toEqual(items.slice(100));
    expect(third.nextOffset).toBe(0);
  });

  it("accepts only an exact Room, Case, requested IDs, versions, and scope generation", () => {
    const source = humanMessage("10000000-0000-4000-8000-000000000020", {
      facilitatorRequestHandledInBackground: true,
    });
    const requested = [
      { messageId: source.id, messageVersion: source.version },
    ];
    const response = statusResponse([
      { messageId: source.id, messageVersion: 1, status: "published" },
    ]);
    const envelope = {
      data: response,
      meta: {
        schemaVersion: "v1",
        generatedAt: "2026-11-12T12:00:00.000Z",
      },
    };
    const parsed = parseSharedBackgroundRequestStatusResponse(envelope);
    expect(parsed).toEqual(response);
    expect(
      parseSharedBackgroundRequestStatusResponse({
        ...envelope,
        data: { ...response, unexpected: true },
      }),
    ).toBeNull();
    expect(
      parseSharedBackgroundRequestStatusResponse({ data: response }),
    ).toBeNull();
    expect(
      parseSharedBackgroundRequestStatusResponse({
        ...envelope,
        data: statusResponse([
          { messageId: source.id, messageVersion: 1, status: "not_started" },
        ]),
      }),
    ).toBeNull();

    const validInput = {
      response,
      roomId,
      caseId,
      currentRoomVersion: 12,
      scopeGenerationAtRequest: scopeGeneration,
      currentScopeGeneration: scopeGeneration,
      requested,
      messages: [source],
    } as const;
    expect(assessSharedBackgroundRequestStatuses(validInput)).toEqual({
      kind: "apply",
      statuses: response.statuses,
    });
    expect(
      assessSharedBackgroundRequestStatuses({
        ...validInput,
        currentScopeGeneration: `${scopeGeneration}:stale`,
      }),
    ).toEqual({ kind: "stale" });
    expect(
      assessSharedBackgroundRequestStatuses({
        ...validInput,
        response: statusResponse(response.statuses, {
          roomId: "10000000-0000-4000-8000-000000000099",
        }),
      }),
    ).toEqual({ kind: "invalid" });
    expect(
      assessSharedBackgroundRequestStatuses({
        ...validInput,
        response: statusResponse(response.statuses, { roomVersion: 13 }),
      }),
    ).toEqual({ kind: "reconcile", reason: "newer_room" });
    expect(
      assessSharedBackgroundRequestStatuses({
        ...validInput,
        response: statusResponse([
          {
            messageId: "10000000-0000-4000-8000-000000000021",
            messageVersion: 1,
            status: "published",
          },
        ]),
      }),
    ).toEqual({ kind: "invalid" });
    expect(
      assessSharedBackgroundRequestStatuses({
        ...validInput,
        response: statusResponse([
          { messageId: source.id, messageVersion: 1, status: "published" },
          { messageId: source.id, messageVersion: 1, status: "published" },
        ]),
      }),
    ).toEqual({ kind: "invalid" });
    expect(
      assessSharedBackgroundRequestStatuses({
        ...validInput,
        response: statusResponse([]),
      }),
    ).toEqual({ kind: "reconcile", reason: "missing_message" });
    expect(
      assessSharedBackgroundRequestStatuses({
        ...validInput,
        response: statusResponse([
          { messageId: source.id, messageVersion: 2, status: "published" },
        ]),
      }),
    ).toEqual({ kind: "reconcile", reason: "message_version" });
    expect(
      assessSharedBackgroundRequestStatuses({
        ...validInput,
        response: statusResponse(response.statuses, { roomVersion: 13 }),
        currentRoomVersion: 13,
      }),
    ).toEqual({ kind: "apply", statuses: response.statuses });
    expect(
      assessSharedBackgroundRequestStatuses({
        ...validInput,
        response: statusResponse(response.statuses, { roomVersion: 13 }),
      }),
    ).toEqual({ kind: "reconcile", reason: "newer_room" });
  });

  it("lets the Room snapshot terminal win and never replaces terminal overlay with late pending", () => {
    const source = humanMessage("10000000-0000-4000-8000-000000000030", {
      facilitatorRequestHandledInBackground: true,
    });
    const pendingOverlay: SharedBackgroundRequestStatusOverlay =
      mergeSharedBackgroundRequestStatuses({
        current: new Map(),
        messages: [source],
        statuses: [
          { messageId: source.id, messageVersion: 1, status: "published" },
        ],
        scopeGeneration,
      });
    expect(
      effectiveSharedBackgroundRequestStatus(
        source,
        pendingOverlay,
        scopeGeneration,
      ),
    ).toBe("published");

    const latePending = mergeSharedBackgroundRequestStatuses({
      current: pendingOverlay,
      messages: [source],
      statuses: [
        { messageId: source.id, messageVersion: 1, status: "pending" },
      ],
      scopeGeneration,
    });
    expect(latePending).toBe(pendingOverlay);

    const terminalSnapshot = humanMessage(source.id, {
      facilitatorRequestStatus: "withheld",
      facilitatorRequestHandledInBackground: true,
    });
    const snapshotWins = mergeSharedBackgroundRequestStatuses({
      current: new Map(),
      messages: [terminalSnapshot],
      statuses: [
        { messageId: source.id, messageVersion: 1, status: "pending" },
      ],
      scopeGeneration,
    });
    expect(snapshotWins.size).toBe(0);
    expect(
      effectiveSharedBackgroundRequestStatus(
        terminalSnapshot,
        pendingOverlay,
        scopeGeneration,
      ),
    ).toBe("withheld");
    expect(
      effectiveSharedBackgroundRequestStatus(
        humanMessage(source.id, { version: 2 }),
        pendingOverlay,
        scopeGeneration,
      ),
    ).toBe("pending");
    expect(
      effectiveSharedBackgroundRequestStatus(
        source,
        new Map([
          [
            source.id,
            {
              messageVersion: source.version,
              scopeGeneration: `${scopeGeneration}:old`,
              status: "published" as const,
            },
          ],
        ]),
        scopeGeneration,
      ),
    ).toBe("pending");
  });

  it("treats an empty overlay as absent for an older human message without a version", () => {
    const source = humanMessage("10000000-0000-4000-8000-000000000031", {
      facilitatorRequestHandledInBackground: true,
    });
    const { version, ...legacyMessage } = source;
    expect(version).toBe(1);

    expect(
      effectiveSharedBackgroundRequestStatus(
        legacyMessage as HumanRoomMessageReadModel,
        new Map(),
        scopeGeneration,
      ),
    ).toBe("pending");
    expect(
      selectPendingSharedBackgroundRequests(
        [legacyMessage as HumanRoomMessageReadModel],
        new Map(),
        scopeGeneration,
      ),
    ).toEqual([]);
  });
});
