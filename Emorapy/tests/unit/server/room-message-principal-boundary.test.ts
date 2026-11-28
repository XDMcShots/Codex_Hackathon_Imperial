import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const dependencies = vi.hoisted(() => ({
  principal: vi.fn(),
  sendMessage: vi.fn(),
  sendMessageByRoomId: vi.fn(),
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
      sendMessage: dependencies.sendMessage,
      sendMessageByRoomId: dependencies.sendMessageByRoomId,
    },
  }),
}));

import { POST as postCaseMessage } from "@/app/api/cases/[caseId]/messages/route";
import { POST as postRoomMessage } from "@/app/api/rooms/[roomId]/messages/route";

const principalId = "00000000-0000-4000-8000-000000000001";
const alternatePrincipalId = "00000000-0000-4000-8000-000000000002";
const targetId = "00000000-0000-4000-8000-000000000101";

function request(expectedPrincipal?: string) {
  const headers = new Headers({
    "Content-Type": "application/json",
    "Idempotency-Key": "pb001b-route-message",
  });
  if (expectedPrincipal !== undefined) {
    headers.set("X-Emorapy-Expected-Principal", expectedPrincipal);
  }
  return new NextRequest("http://localhost/api/messages", {
    method: "POST",
    headers,
    body: JSON.stringify({
      text: "A synthetic message",
      clientMessageId: "00000000-0000-4000-8000-000000000201",
      facilitatorRequested: false,
      requestKind: null,
      replyTo: null,
    }),
  });
}

const context = (name: "caseId" | "roomId") => ({
  params: Promise.resolve({ [name]: targetId }),
});

beforeEach(() => {
  vi.resetAllMocks();
  dependencies.principal.mockResolvedValue({ id: principalId });
  dependencies.sendMessage.mockResolvedValue({
    room: { roomId: targetId },
    receipt: {
      operationId: "00000000-0000-4000-8000-000000000301",
      commandType: "room.message",
      targetId,
      resultingVersion: 2,
      idempotencyStatus: "created",
      committedAt: "2026-09-21T00:00:00.000Z",
    },
  });
  dependencies.sendMessageByRoomId.mockResolvedValue({
    room: { roomId: targetId },
    receipt: {
      operationId: "00000000-0000-4000-8000-000000000302",
      commandType: "room.message",
      targetId,
      resultingVersion: 2,
      idempotencyStatus: "created",
      committedAt: "2026-09-21T00:00:00.000Z",
    },
  });
});

describe("Room message expected-principal boundary", () => {
  it.each([
    [
      "canonical case route",
      postCaseMessage,
      context("caseId"),
      dependencies.sendMessage,
    ],
    [
      "room-id route",
      postRoomMessage,
      context("roomId"),
      dependencies.sendMessageByRoomId,
    ],
  ] as const)(
    "rejects an absent header before domain dispatch: %s",
    async (_label, post, routeContext, dispatch) => {
      const response = await post(request(), routeContext as never);
      expect(response.status).toBe(400);
      expect((await response.json()).error.code).toBe("invalid_request");
      expect(dispatch).not.toHaveBeenCalled();
    },
  );

  it.each([
    [
      "canonical case route",
      postCaseMessage,
      context("caseId"),
      dependencies.sendMessage,
    ],
    [
      "room-id route",
      postRoomMessage,
      context("roomId"),
      dependencies.sendMessageByRoomId,
    ],
  ] as const)(
    "rejects a different expected principal before domain dispatch: %s",
    async (_label, post, routeContext, dispatch) => {
      const response = await post(
        request(alternatePrincipalId),
        routeContext as never,
      );
      expect(response.status).toBe(401);
      expect((await response.json()).error.code).toBe("unauthenticated");
      expect(dispatch).not.toHaveBeenCalled();
    },
  );

  it.each([
    [
      "canonical case route",
      postCaseMessage,
      context("caseId"),
      dependencies.sendMessage,
    ],
    [
      "room-id route",
      postRoomMessage,
      context("roomId"),
      dependencies.sendMessageByRoomId,
    ],
  ] as const)(
    "dispatches only after the expected principal matches: %s",
    async (_label, post, routeContext, dispatch) => {
      const response = await post(request(principalId), routeContext as never);
      expect(response.status).toBe(200);
      expect(dispatch).toHaveBeenCalledOnce();
      expect(dispatch.mock.calls[0]?.[0]).toBe(principalId);
    },
  );
});
