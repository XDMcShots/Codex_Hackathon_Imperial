import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApplicationError } from "@/shared/contracts/application-error";

const dependencies = vi.hoisted(() => ({
  principal: vi.fn(),
  readStatuses: vi.fn(),
}));

vi.mock("@/server/http/authenticated-route", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/server/http/authenticated-route")
  >()),
  authenticatedRoutePrincipal: dependencies.principal,
}));
vi.mock("@/server/domain/room/room-runtime", () => ({
  getRoomRuntime: () => ({
    service: {
      readSharedRuntimeRequestStatusesByRoomId: dependencies.readStatuses,
    },
  }),
}));

import { GET } from "@/app/api/rooms/[roomId]/messages/ai-request-status/route";

const actorId = "00000000-0000-4000-8000-000000000001";
const otherActorId = "00000000-0000-4000-8000-000000000002";
const roomId = "00000000-0000-4000-8000-000000000101";
const firstMessageId = "00000000-0000-4000-8000-0000000002af";
const secondMessageId = "00000000-0000-4000-8000-0000000002b0";
const result = {
  roomId,
  caseId: "00000000-0000-4000-8000-000000000102",
  roomVersion: 8,
  statuses: [
    { messageId: firstMessageId, messageVersion: 1, status: "pending" },
    { messageId: secondMessageId, messageVersion: 2, status: "withheld" },
  ],
};

function request(
  input: Readonly<{
    expectedPrincipal?: string | undefined;
    messageIds?: readonly string[];
    extraQuery?: readonly (readonly [string, string])[];
    pathRoomId?: string;
  }> = {},
) {
  const url = new URL(
    `http://localhost/api/rooms/${input.pathRoomId ?? roomId}/messages/ai-request-status`,
  );
  for (const messageId of input.messageIds ?? []) {
    url.searchParams.append("messageId", messageId);
  }
  for (const [key, value] of input.extraQuery ?? []) {
    url.searchParams.append(key, value);
  }

  const headers = new Headers();
  if (input.expectedPrincipal !== undefined) {
    headers.set("X-Emorapy-Expected-Principal", input.expectedPrincipal);
  }
  return new NextRequest(url, { headers });
}

function context(pathRoomId = roomId) {
  return { params: Promise.resolve({ roomId: pathRoomId }) };
}

beforeEach(() => {
  vi.resetAllMocks();
  dependencies.principal.mockResolvedValue({ id: actorId });
  dependencies.readStatuses.mockResolvedValue(result);
});

describe("Shared Room AI request status route", () => {
  it("passes normalized unique IDs to the authorized read and disables caching", async () => {
    const response = await GET(
      request({
        expectedPrincipal: actorId,
        messageIds: [firstMessageId.toUpperCase(), secondMessageId],
      }),
      context(),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({ data: result });
    expect(dependencies.readStatuses).toHaveBeenCalledExactlyOnceWith(
      actorId,
      roomId,
      [firstMessageId, secondMessageId],
    );
  });

  it.each([
    { name: "missing", expectedPrincipal: undefined, status: 400 },
    { name: "malformed", expectedPrincipal: "not-a-uuid", status: 400 },
    {
      name: "different actor",
      expectedPrincipal: otherActorId,
      status: 401,
    },
  ])(
    "requires the $name expected principal",
    async ({ expectedPrincipal, status }) => {
      const response = await GET(
        request({ expectedPrincipal, messageIds: [firstMessageId] }),
        context(),
      );

      expect(response.status).toBe(status);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(dependencies.readStatuses).not.toHaveBeenCalled();
    },
  );

  it("rejects invalid, repeated, excessive, or extra query parameters before reading", async () => {
    const tooManyIds = Array.from(
      { length: 51 },
      (_, index) =>
        `00000000-0000-4000-8000-${index.toString(16).padStart(12, "0")}`,
    );
    const invalidRequests = [
      request({ expectedPrincipal: actorId }),
      request({ expectedPrincipal: actorId, messageIds: ["not-a-uuid"] }),
      request({
        expectedPrincipal: actorId,
        messageIds: [firstMessageId, firstMessageId.toUpperCase()],
      }),
      request({ expectedPrincipal: actorId, messageIds: tooManyIds }),
      request({
        expectedPrincipal: actorId,
        messageIds: [firstMessageId],
        extraQuery: [["cursor", "ignored"]],
      }),
    ];

    for (const invalidRequest of invalidRequests) {
      const response = await GET(invalidRequest, context());
      expect(response.status).toBe(400);
      expect(response.headers.get("cache-control")).toBe("no-store");
    }
    expect(dependencies.readStatuses).not.toHaveBeenCalled();
  });

  it("keeps service denials uncached", async () => {
    dependencies.readStatuses.mockRejectedValue(
      new ApplicationError("not_found"),
    );
    const response = await GET(
      request({ expectedPrincipal: actorId, messageIds: [firstMessageId] }),
      context(),
    );

    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(dependencies.readStatuses).toHaveBeenCalledExactlyOnceWith(
      actorId,
      roomId,
      [firstMessageId],
    );
  });
});
