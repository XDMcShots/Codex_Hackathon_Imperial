import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const dependencies = vi.hoisted(() => ({
  principal: vi.fn(),
  read: vi.fn(),
  propose: vi.fn(),
  decide: vi.fn(),
  withdraw: vi.fn(),
}));

vi.mock("@/server/http/authenticated-route", async (original) => ({
  ...(await original<typeof import("@/server/http/authenticated-route")>()),
  authenticatedRoutePrincipal: dependencies.principal,
}));
vi.mock("@/server/domain/room/room-runtime", () => ({
  getRoomRuntime: () => ({
    longHistoryProductService: {
      getCurrentByRoomId: dependencies.read,
      proposeByRoomId: dependencies.propose,
      decideByRoomId: dependencies.decide,
      withdrawByRoomId: dependencies.withdraw,
    },
  }),
}));

import {
  GET as getCurrent,
  POST as propose,
} from "@/app/api/rooms/[roomId]/long-history-charters/route";
import { POST as decide } from "@/app/api/rooms/[roomId]/long-history-charters/[version]/decisions/route";
import { POST as withdraw } from "@/app/api/rooms/[roomId]/long-history-charters/[version]/withdrawals/route";

const actor = "00000000-0000-4000-8000-000000000001";
const other = "00000000-0000-4000-8000-000000000002";
const roomId = "00000000-0000-4000-8000-000000000101";
const key = "active079-principal-route-test";
const proposalHash = "a".repeat(64);
const cases = [
  {
    name: "read",
    method: "GET",
    body: undefined,
    invoke: dependencies.read,
    handler: (request: NextRequest) =>
      getCurrent(request, { params: Promise.resolve({ roomId }) }),
    args: [actor, roomId],
  },
  {
    name: "proposal",
    method: "POST",
    body: {
      retrospectiveGrant: null,
      expiresAt: "2099-01-01T00:00:00.000Z",
      reviewAt: null,
    },
    invoke: dependencies.propose,
    handler: (request: NextRequest) =>
      propose(request, { params: Promise.resolve({ roomId }) }),
    args: [
      actor,
      roomId,
      {
        retrospectiveGrant: null,
        expiresAt: new Date("2099-01-01T00:00:00.000Z"),
        reviewAt: null,
        idempotencyKey: key,
      },
    ],
  },
  {
    name: "decision",
    method: "POST",
    body: { proposalHash, decision: "approve" },
    invoke: dependencies.decide,
    handler: (request: NextRequest) =>
      decide(request, { params: Promise.resolve({ roomId, version: "2" }) }),
    args: [
      actor,
      roomId,
      2,
      { proposalHash, decision: "approve", idempotencyKey: key },
    ],
  },
  {
    name: "withdrawal",
    method: "POST",
    body: { proposalHash, expectedCapabilityRevision: 2 },
    invoke: dependencies.withdraw,
    handler: (request: NextRequest) =>
      withdraw(request, { params: Promise.resolve({ roomId, version: "2" }) }),
    args: [
      actor,
      roomId,
      2,
      { proposalHash, expectedCapabilityRevision: 2, idempotencyKey: key },
    ],
  },
] as const;

function request(method: string, body: object | undefined, expected?: string) {
  const headers = new Headers({
    "Content-Type": "application/json",
    "Idempotency-Key": key,
  });
  if (expected !== undefined)
    headers.set("X-Emorapy-Expected-Principal", expected);
  return new NextRequest(
    "http://localhost/api/rooms/test/long-history-charters",
    {
      method,
      headers,
      ...(body ? { body: JSON.stringify(body) } : {}),
    },
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  dependencies.principal.mockResolvedValue({ id: actor });
  dependencies.read.mockResolvedValue({ roomId });
  for (const method of [
    dependencies.propose,
    dependencies.decide,
    dependencies.withdraw,
  ]) {
    method.mockResolvedValue({
      data: { roomId },
      receipt: { operationId: roomId },
    });
  }
});

describe.each(cases)("[ACTIVE-079] $name expected principal", (item) => {
  it.each([
    { name: "empty", value: "", status: 400 },
    { name: "malformed", value: "invalid", status: 400 },
    { name: "different actor", value: other, status: 401 },
  ])("rejects $name before the domain call", async ({ value, status }) => {
    const response = await item.handler(request(item.method, item.body, value));
    expect(response.status).toBe(status);
    if (status === 401)
      expect(response.headers.get("cache-control")).toBe("no-store");
    expect(item.invoke).not.toHaveBeenCalled();
  });

  it.each([
    { name: "matching", value: actor },
    { name: "absent legacy header", value: undefined },
  ])("allows $name", async ({ value }) => {
    const response = await item.handler(request(item.method, item.body, value));
    expect(response.status).toBe(200);
    expect(item.invoke).toHaveBeenCalledExactlyOnceWith(...item.args);
  });
});
