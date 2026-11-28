import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApplicationError } from "@/shared/contracts/application-error";

const dependencies = vi.hoisted(() => ({
  principal: vi.fn(),
  parse: vi.fn(),
  setArchived: vi.fn(),
}));
vi.mock("@/server/http/authenticated-route", async (original) => ({
  ...(await original<typeof import("@/server/http/authenticated-route")>()),
  authenticatedRoutePrincipal: dependencies.principal,
  parseAuthenticatedRequest: dependencies.parse,
}));
vi.mock("@/server/domain/room/room-runtime", () => ({
  getRoomRuntime: () => ({
    preferenceService: { setArchived: dependencies.setArchived },
  }),
}));
import { PATCH } from "@/app/api/rooms/[roomId]/preferences/route";
const actor = "00000000-0000-4000-8000-000000000001";
const other = "00000000-0000-4000-8000-000000000002";
const roomId = "00000000-0000-4000-8000-000000000101";
const context = { params: Promise.resolve({ roomId }) };
function request(expected?: string) {
  const headers = new Headers({ "Content-Type": "application/json" });
  if (expected !== undefined)
    headers.set("X-Emorapy-Expected-Principal", expected);
  return new NextRequest("http://localhost/api/rooms/preferences", {
    method: "PATCH",
    headers,
    body: "{}",
  });
}
beforeEach(() => {
  vi.resetAllMocks();
  dependencies.principal.mockResolvedValue({ id: actor });
  dependencies.parse.mockResolvedValue({ archived: true, expectedVersion: 0 });
  dependencies.setArchived.mockResolvedValue({ archivedAt: null, version: 1 });
});
describe("Room preference expected principal", () => {
  it.each([
    { name: "empty", value: "", status: 400 },
    { name: "malformed", value: "invalid", status: 400 },
    { name: "different", value: other, status: 401 },
  ])(
    "rejects $name before parsing and domain work",
    async ({ value, status }) => {
      expect((await PATCH(request(value), context)).status).toBe(status);
      expect(dependencies.principal).toHaveBeenCalledOnce();
      expect(dependencies.parse).not.toHaveBeenCalled();
      expect(dependencies.setArchived).not.toHaveBeenCalled();
    },
  );
  it.each([
    { name: "matching", value: actor },
    { name: "absent", value: undefined },
  ])(
    "permits $name using authenticated actor and unchanged version",
    async ({ value }) => {
      expect((await PATCH(request(value), context)).status).toBe(200);
      expect(dependencies.setArchived).toHaveBeenCalledExactlyOnceWith(
        actor,
        roomId,
        { archived: true, expectedVersion: 0 },
      );
    },
  );
  it("preserves domain-specific forbidden", async () => {
    dependencies.setArchived.mockRejectedValue(
      new ApplicationError("forbidden"),
    );
    expect((await PATCH(request(actor), context)).status).toBe(403);
  });
  it("authenticates before comparing header", async () => {
    dependencies.principal.mockRejectedValue(
      new ApplicationError("unauthenticated"),
    );
    expect((await PATCH(request(other), context)).status).toBe(401);
    expect(dependencies.parse).not.toHaveBeenCalled();
    expect(dependencies.setArchived).not.toHaveBeenCalled();
  });
  it("rejects a different principal before room-id validation", async () => {
    const badContext = { params: Promise.resolve({ roomId: "invalid" }) };
    expect((await PATCH(request(other), badContext)).status).toBe(401);
    expect(dependencies.parse).not.toHaveBeenCalled();
    expect(dependencies.setArchived).not.toHaveBeenCalled();
  });
});
