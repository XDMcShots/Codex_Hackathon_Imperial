import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApplicationError } from "@/shared/contracts/application-error";

const dependencies = vi.hoisted(() => ({
  principal: vi.fn(),
  parse: vi.fn(),
  read: vi.fn(),
  start: vi.fn(),
  preference: vi.fn(),
  confirm: vi.fn(),
  cancel: vi.fn(),
  designRead: vi.fn(),
}));
vi.mock("@/server/http/authenticated-route", async (original) => ({
  ...(await original<typeof import("@/server/http/authenticated-route")>()),
  authenticatedRoutePrincipal: dependencies.principal,
  parseAuthenticatedRequest: dependencies.parse,
  authenticatedIdempotencyKey: () => "active077-route-test",
}));
vi.mock("@/server/domain/room/room-runtime", () => ({
  getRoomRuntime: () => ({
    service: { getRepairPlan: dependencies.read },
    activityService: {
      start: dependencies.start,
      submitPreference: dependencies.preference,
      confirm: dependencies.confirm,
      cancel: dependencies.cancel,
    },
    repairPlanDesignService: { read: dependencies.designRead },
  }),
}));
import { GET as read } from "@/app/api/cases/[caseId]/repair-plan/route";
import { POST as start } from "@/app/api/cases/[caseId]/activity-candidates/route";
import { POST as preference } from "@/app/api/cases/[caseId]/activity-preferences/route";
import { POST as confirm } from "@/app/api/cases/[caseId]/activity-confirmations/route";
import { POST as cancel } from "@/app/api/cases/[caseId]/repair-plans/[planId]/cancel/route";

const actor = "00000000-0000-4000-8000-000000000001";
const other = "00000000-0000-4000-8000-000000000002";
const caseId = "00000000-0000-4000-8000-000000000101";
const planId = "00000000-0000-4000-8000-000000000201";
const context = { params: Promise.resolve({ caseId, planId }) };
const cases = [
  {
    name: "surface read",
    method: "GET",
    handler: read,
    service: dependencies.read,
  },
  {
    name: "start",
    method: "POST",
    handler: start,
    service: dependencies.start,
  },
  {
    name: "private preference",
    method: "POST",
    handler: preference,
    service: dependencies.preference,
  },
  {
    name: "confirmation",
    method: "POST",
    handler: confirm,
    service: dependencies.confirm,
  },
  {
    name: "plan cancellation",
    method: "POST",
    handler: cancel,
    service: dependencies.cancel,
  },
] as const;
function request(method: string, expected?: string) {
  const headers = new Headers({
    "Content-Type": "application/json",
    "Idempotency-Key": "active077-route-test",
  });
  if (expected !== undefined)
    headers.set("X-Emorapy-Expected-Principal", expected);
  return new NextRequest("http://localhost/api/legacy", {
    method,
    headers,
    ...(method === "GET" ? {} : { body: "{}" }),
  });
}
beforeEach(() => {
  vi.resetAllMocks();
  dependencies.principal.mockResolvedValue({ id: actor });
  dependencies.parse.mockResolvedValue({});
  dependencies.read.mockResolvedValue({});
  dependencies.designRead.mockResolvedValue({ readiness: "ready" });
  for (const item of cases.slice(1))
    item.service.mockResolvedValue({
      activity: {},
      receipt: {
        operationId: planId,
        committedAt: new Date(0).toISOString(),
        idempotencyStatus: "created",
      },
    });
});
describe.each(cases)("$name expected principal", (item) => {
  it.each([
    { name: "empty", value: "", status: 400 },
    { name: "malformed", value: "invalid", status: 400 },
    { name: "different", value: other, status: 401 },
  ])(
    "rejects $name before parsing and domain work",
    async ({ value, status }) => {
      expect(
        (await item.handler(request(item.method, value), context)).status,
      ).toBe(status);
      expect(dependencies.principal).toHaveBeenCalledOnce();
      expect(dependencies.parse).not.toHaveBeenCalled();
      expect(item.service).not.toHaveBeenCalled();
      expect(dependencies.designRead).not.toHaveBeenCalled();
    },
  );
  it.each([
    { name: "matching", value: actor },
    { name: "absent", value: undefined },
  ])("permits $name using the authenticated actor", async ({ value }) => {
    expect(
      (await item.handler(request(item.method, value), context)).status,
    ).toBe(200);
    expect(item.service).toHaveBeenCalledOnce();
    expect(item.service.mock.calls[0]?.[0]).toBe(actor);
  });
  it("preserves domain-specific 403", async () => {
    item.service.mockRejectedValue(new ApplicationError("forbidden"));
    expect(
      (await item.handler(request(item.method, actor), context)).status,
    ).toBe(403);
  });
  it("requires authentication before principal comparison", async () => {
    dependencies.principal.mockRejectedValue(
      new ApplicationError("unauthenticated"),
    );
    expect(
      (await item.handler(request(item.method, other), context)).status,
    ).toBe(401);
    expect(dependencies.parse).not.toHaveBeenCalled();
    expect(item.service).not.toHaveBeenCalled();
    expect(dependencies.designRead).not.toHaveBeenCalled();
  });
});
it("preserves co-design cancellation's existing readback after authorization", async () => {
  dependencies.parse.mockResolvedValue({ expectedDesignSessionId: planId });
  const response = await cancel(request("POST", actor), context);
  expect(response.status).toBe(200);
  expect(dependencies.cancel).toHaveBeenCalledOnce();
  expect(dependencies.designRead).toHaveBeenCalledWith(actor, caseId);
  expect((await response.json()).data).toEqual({ readiness: "ready" });
});
