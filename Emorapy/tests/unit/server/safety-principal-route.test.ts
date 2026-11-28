import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApplicationError } from "@/shared/contracts/application-error";

const dependencies = vi.hoisted(() => ({
  principal: vi.fn(),
  parse: vi.fn(),
  read: vi.fn(),
  open: vi.fn(),
  action: vi.fn(),
}));
vi.mock("@/server/http/authenticated-route", async (original) => ({
  ...(await original<typeof import("@/server/http/authenticated-route")>()),
  authenticatedRoutePrincipal: dependencies.principal,
  parseAuthenticatedRequest: dependencies.parse,
  authenticatedIdempotencyKey: () => "safety-principal-route-test",
}));
vi.mock("@/server/domain/safety/safety-runtime", () => ({
  getSafetyRuntime: () => ({
    service: {
      getSafety: dependencies.read,
      openCheck: dependencies.open,
      actOnCheck: dependencies.action,
    },
  }),
}));
import { GET as read } from "@/app/api/cases/[caseId]/safety/route";
import { POST as open } from "@/app/api/cases/[caseId]/safety/checks/route";
import { POST as action } from "@/app/api/cases/[caseId]/safety/checks/[checkId]/actions/route";

const actor = "00000000-0000-4000-8000-000000000001";
const other = "00000000-0000-4000-8000-000000000002";
const caseId = "00000000-0000-4000-8000-000000000101";
const checkId = "00000000-0000-4000-8000-000000000201";
const context = { params: Promise.resolve({ caseId, checkId }) };
const cases = [
  { name: "read", method: "GET", handler: read, service: dependencies.read },
  { name: "open", method: "POST", handler: open, service: dependencies.open },
  {
    name: "dismiss",
    method: "POST",
    handler: action,
    service: dependencies.action,
  },
] as const;
function request(method: string, expected?: string) {
  const headers = new Headers({ "Content-Type": "application/json" });
  if (expected !== undefined)
    headers.set("X-Emorapy-Expected-Principal", expected);
  return new NextRequest("http://localhost/api/safety", {
    method,
    headers,
    ...(method === "GET" ? {} : { body: "{}" }),
  });
}
beforeEach(() => {
  vi.resetAllMocks();
  dependencies.principal.mockResolvedValue({ id: actor });
  dependencies.parse.mockResolvedValue({
    action: "dismiss",
    expectedCaseVersion: 1,
    expectedCheckVersion: 1,
  });
  dependencies.read.mockResolvedValue({});
  for (const service of [dependencies.open, dependencies.action]) {
    service.mockResolvedValue({
      safety: {},
      receipt: {
        operationId: checkId,
        committedAt: new Date(0).toISOString(),
        idempotencyStatus: "created",
      },
    });
  }
});
describe.each(cases)("Safety $name expected principal", (item) => {
  it.each([
    { name: "empty", value: "", status: 400 },
    { name: "malformed", value: "invalid", status: 400 },
    { name: "different", value: other, status: 401 },
  ])(
    "rejects $name before parsing and domain work",
    async ({ value, status }) => {
      const result = await item.handler(request(item.method, value), context);
      expect(result.status).toBe(status);
      expect(dependencies.principal).toHaveBeenCalledOnce();
      expect(dependencies.parse).not.toHaveBeenCalled();
      expect(item.service).not.toHaveBeenCalled();
    },
  );
  it.each([
    { name: "matching", value: actor },
    { name: "absent", value: undefined },
  ])("permits $name using the authenticated actor", async ({ value }) => {
    const result = await item.handler(request(item.method, value), context);
    expect(result.status).toBe(200);
    expect(item.service).toHaveBeenCalledOnce();
    expect(item.service.mock.calls[0]?.slice(0, 2)).toEqual([actor, caseId]);
    if (item.name === "dismiss")
      expect(item.service.mock.calls[0]?.[2]).toBe(checkId);
  });
  it("preserves action-specific forbidden", async () => {
    item.service.mockRejectedValue(new ApplicationError("forbidden"));
    expect(
      (await item.handler(request(item.method, actor), context)).status,
    ).toBe(403);
  });
  it("authenticates before comparing the header", async () => {
    dependencies.principal.mockRejectedValue(
      new ApplicationError("unauthenticated"),
    );
    expect(
      (await item.handler(request(item.method, other), context)).status,
    ).toBe(401);
    expect(dependencies.parse).not.toHaveBeenCalled();
    expect(item.service).not.toHaveBeenCalled();
  });
});
