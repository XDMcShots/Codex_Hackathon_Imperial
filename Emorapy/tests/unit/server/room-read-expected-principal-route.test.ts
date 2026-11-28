import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const dependencies = vi.hoisted(() => ({ principal: vi.fn(), read: vi.fn() }));

vi.mock("@/server/http/authenticated-route", async (original) => ({
  ...(await original<typeof import("@/server/http/authenticated-route")>()),
  authenticatedRoutePrincipal: dependencies.principal,
}));
vi.mock("@/server/domain/room/room-runtime", () => ({
  getRoomRuntime: () => ({ service: { getRoomById: dependencies.read } }),
}));

import { GET } from "@/app/api/rooms/[roomId]/route";

const actor = "00000000-0000-4000-8000-000000000001";
const other = "00000000-0000-4000-8000-000000000002";
const roomId = "00000000-0000-4000-8000-000000000101";

function request(expected?: string) {
  const headers = new Headers();
  if (expected !== undefined)
    headers.set("X-Emorapy-Expected-Principal", expected);
  return new NextRequest(`http://localhost/api/rooms/${roomId}`, { headers });
}

beforeEach(() => {
  vi.resetAllMocks();
  dependencies.principal.mockResolvedValue({ id: actor });
  dependencies.read.mockResolvedValue({ roomId });
});

describe("[ACTIVE-070] Room read expected principal", () => {
  it.each([
    { name: "empty", value: "", status: 400 },
    { name: "malformed", value: "not-a-uuid", status: 400 },
    { name: "different actor", value: other, status: 401 },
  ])(
    "rejects $name before reading actor-relative state",
    async ({ value, status }) => {
      const response = await GET(request(value), {
        params: Promise.resolve({ roomId }),
      });
      expect(response.status).toBe(status);
      if (status === 401)
        expect(response.headers.get("cache-control")).toBe("no-store");
      expect(dependencies.read).not.toHaveBeenCalled();
    },
  );

  it.each([
    { name: "matching", value: actor },
    { name: "absent legacy header", value: undefined },
  ])("allows $name", async ({ value }) => {
    const response = await GET(request(value), {
      params: Promise.resolve({ roomId }),
    });
    expect(response.status).toBe(200);
    expect(dependencies.read).toHaveBeenCalledExactlyOnceWith(
      actor,
      roomId,
      undefined,
    );
  });
});
