import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const dependencies = vi.hoisted(() => ({
  principal: vi.fn(),
  propose: vi.fn(),
  decide: vi.fn(),
}));
vi.mock("@/server/http/authenticated-route", async (original) => ({
  ...(await original<typeof import("@/server/http/authenticated-route")>()),
  authenticatedRoutePrincipal: dependencies.principal,
}));
vi.mock("@/server/domain/room/room-runtime", () => ({
  getRoomRuntime: () => ({
    service: {
      proposeCharterByRoomId: dependencies.propose,
      decideCharterByRoomId: dependencies.decide,
    },
  }),
}));
import { POST as proposal } from "@/app/api/rooms/[roomId]/charters/route";
import { POST as decision } from "@/app/api/rooms/[roomId]/charters/[version]/decisions/route";

const actor = "00000000-0000-4000-8000-000000000001";
const other = "00000000-0000-4000-8000-000000000002";
const roomId = "00000000-0000-4000-8000-000000000101";
const cases = [
  {
    name: "proposal",
    handler: proposal,
    invoke: dependencies.propose,
    context: { params: Promise.resolve({ roomId, version: "2" }) },
    body: {
      mode: "listen",
      triggerIds: [],
      expectedRoomVersion: 2,
      expectedEffectiveCharterVersion: 1,
      expectedPendingCharterVersion: null,
    },
  },
  {
    name: "decision",
    handler: decision,
    invoke: dependencies.decide,
    context: { params: Promise.resolve({ roomId, version: "2" }) },
    body: {
      decision: "approve",
      expectedRoomVersion: 2,
      expectedEffectiveCharterVersion: 1,
      expectedPendingCharterVersion: 2,
    },
  },
] as const;
function request(body: object, expected?: string) {
  const headers = new Headers({
    "Content-Type": "application/json",
    "Idempotency-Key": "active074-route-test",
  });
  if (expected !== undefined)
    headers.set("X-Emorapy-Expected-Principal", expected);
  return new NextRequest("http://localhost/api/charters", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}
beforeEach(() => {
  vi.resetAllMocks();
  dependencies.principal.mockResolvedValue({ id: actor });
  for (const item of cases)
    item.invoke.mockResolvedValue({
      room: {},
      receipt: {
        operationId: roomId,
        committedAt: new Date(0).toISOString(),
        idempotencyStatus: "created",
      },
    });
});
describe.each(cases)("$name optional expected principal", (item) => {
  it.each([
    { name: "empty", value: "", status: 400 },
    { name: "malformed", value: "invalid", status: 400 },
    { name: "different", value: other, status: 401 },
  ])("rejects $name before charter service", async ({ value, status }) => {
    expect(
      (await item.handler(request(item.body, value), item.context)).status,
    ).toBe(status);
    expect(item.invoke).not.toHaveBeenCalled();
  });
  it.each([
    { name: "matching", value: actor },
    { name: "absent", value: undefined },
  ])("allows $name", async ({ value }) => {
    expect(
      (await item.handler(request(item.body, value), item.context)).status,
    ).toBe(200);
    expect(item.invoke).toHaveBeenCalledOnce();
  });
});
