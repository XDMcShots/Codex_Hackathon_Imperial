import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const dependencies = vi.hoisted(() => ({
  principal: vi.fn(),
  generate: vi.fn(),
}));
vi.mock("@/server/http/authenticated-route", async (original) => ({
  ...(await original<typeof import("@/server/http/authenticated-route")>()),
  authenticatedRoutePrincipal: dependencies.principal,
}));
vi.mock("@/server/domain/room/room-runtime", () => ({
  getRoomRuntime: () => ({
    environment: { APP_ENV: "test" },
    sharedFrameService: { generate: dependencies.generate },
  }),
}));
import { POST } from "@/app/api/cases/[caseId]/frames/runs/route";

const actor = "00000000-0000-4000-8000-000000000001";
const other = "00000000-0000-4000-8000-000000000002";
const caseId = "00000000-0000-4000-8000-000000000101";
const context = { params: Promise.resolve({ caseId }) };
function request(expected?: string) {
  const headers = new Headers({
    "Content-Type": "application/json",
    "Idempotency-Key": "active075-route-test",
  });
  if (expected !== undefined)
    headers.set("X-Emorapy-Expected-Principal", expected);
  return new NextRequest("http://localhost/api/frames/runs", {
    method: "POST",
    headers,
    body: JSON.stringify({ expectedRoomVersion: 1, expectedCharterVersion: 1 }),
  });
}
beforeEach(() => {
  vi.resetAllMocks();
  dependencies.principal.mockResolvedValue({ id: actor });
  dependencies.generate.mockResolvedValue({
    result: { frame: { id: caseId } },
    receipt: {
      operationId: caseId,
      committedAt: new Date(0).toISOString(),
      idempotencyStatus: "created",
    },
  });
});
describe("Shared Frame optional expected principal", () => {
  it.each([
    { name: "empty", value: "", status: 400 },
    { name: "malformed", value: "invalid", status: 400 },
    { name: "different", value: other, status: 401 },
  ])("rejects $name before service dispatch", async ({ value, status }) => {
    expect((await POST(request(value), context)).status).toBe(status);
    expect(dependencies.generate).not.toHaveBeenCalled();
  });
  it.each([
    { name: "matching", value: actor },
    { name: "absent", value: undefined },
  ])("allows $name", async ({ value }) => {
    expect((await POST(request(value), context)).status).toBe(200);
    expect(dependencies.generate).toHaveBeenCalledOnce();
    expect(dependencies.generate).toHaveBeenCalledWith(
      actor,
      caseId,
      expect.objectContaining({
        expectedRoomVersion: 1,
        expectedCharterVersion: 1,
        idempotencyKey: "active075-route-test",
      }),
    );
  });
});
