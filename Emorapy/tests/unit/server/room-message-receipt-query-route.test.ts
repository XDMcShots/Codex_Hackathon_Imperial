import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const dependencies = vi.hoisted(() => ({
  principal: vi.fn(),
  readReceipt: vi.fn(),
}));
vi.mock("@/server/http/authenticated-route", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/server/http/authenticated-route")
  >()),
  authenticatedRoutePrincipal: dependencies.principal,
}));
vi.mock("@/server/domain/room/room-runtime", () => ({
  getRoomRuntime: () => ({
    service: { readMessageReceiptByRoomId: dependencies.readReceipt },
  }),
}));

import { POST } from "@/app/api/rooms/[roomId]/messages/receipt-query/route";

const actorId = "00000000-0000-4000-8000-000000000001";
const otherActorId = "00000000-0000-4000-8000-000000000002";
const roomId = "00000000-0000-4000-8000-000000000101";
const messageId = "00000000-0000-4000-8000-000000000201";
const key = "receipt-query-test-key";
const body = {
  text: "Fictional private query text",
  clientMessageId: messageId,
  facilitatorRequested: false,
  requestKind: null,
  replyTo: null,
};
const context = { params: Promise.resolve({ roomId }) };

function request(expectedActor?: string, requestKey = key) {
  const headers = new Headers({
    "Content-Type": "application/json",
    "Idempotency-Key": requestKey,
  });
  if (expectedActor) headers.set("X-Emorapy-Expected-Principal", expectedActor);
  return new NextRequest(
    `http://localhost/api/rooms/${roomId}/messages/receipt-query`,
    {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    },
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  dependencies.principal.mockResolvedValue({ id: actorId });
  dependencies.readReceipt.mockResolvedValue({ state: "not_observed" });
});

describe("Room message read-only receipt query route", () => {
  it("requires the current expected principal before dispatch", async () => {
    const missing = await POST(request(), context);
    expect(missing.status).toBe(400);
    expect(missing.headers.get("cache-control")).toBe("no-store");
    const wrong = await POST(request(otherActorId), context);
    expect(wrong.status).toBe(401);
    expect(wrong.headers.get("cache-control")).toBe("no-store");
    expect(dependencies.readReceipt).not.toHaveBeenCalled();
  });

  it("passes the exact request to the read-only service and never echoes text or key", async () => {
    const response = await POST(request(actorId), context);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const payload = await response.json();
    expect(payload.data).toEqual({ state: "not_observed" });
    expect(JSON.stringify(payload)).not.toContain(body.text);
    expect(JSON.stringify(payload)).not.toContain(key);
    expect(dependencies.readReceipt).toHaveBeenCalledOnce();
    expect(dependencies.readReceipt).toHaveBeenCalledWith(actorId, roomId, {
      ...body,
      idempotencyKey: key,
    });
  });

  it("rejects an invalid key without dispatch", async () => {
    const response = await POST(request(actorId, "bad"), context);
    expect(response.status).toBe(400);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(dependencies.readReceipt).not.toHaveBeenCalled();
  });
});
