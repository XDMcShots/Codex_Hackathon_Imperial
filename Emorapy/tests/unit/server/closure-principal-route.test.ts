import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApplicationError } from "@/shared/contracts/application-error";

const dependencies = vi.hoisted(() => ({
  principal: vi.fn(),
  parse: vi.fn(),
  read: vi.fn(),
  close: vi.fn(),
}));
vi.mock("@/server/http/authenticated-route", async (original) => ({
  ...(await original<typeof import("@/server/http/authenticated-route")>()),
  authenticatedRoutePrincipal: dependencies.principal,
  parseAuthenticatedRequest: dependencies.parse,
  authenticatedIdempotencyKey: () => "closure-principal-route-test",
}));
vi.mock("@/server/domain/closure/closure-runtime", () => ({
  getClosureRuntime: () => ({
    service: { getClosure: dependencies.read, closeCase: dependencies.close },
  }),
}));
import { GET, POST } from "@/app/api/cases/[caseId]/closure/route";
const actor = "00000000-0000-4000-8000-000000000001";
const other = "00000000-0000-4000-8000-000000000002";
const caseId = "00000000-0000-4000-8000-000000000101";
const context = { params: Promise.resolve({ caseId }) };
const cases = [
  { name: "read", method: "GET", handler: GET, service: dependencies.read },
  { name: "close", method: "POST", handler: POST, service: dependencies.close },
] as const;
function request(method: string, expected?: string) {
  const headers = new Headers({ "Content-Type": "application/json" });
  if (expected !== undefined)
    headers.set("X-Emorapy-Expected-Principal", expected);
  return new NextRequest("http://localhost/api/closure", {
    method,
    headers,
    ...(method === "GET" ? {} : { body: "{}" }),
  });
}
beforeEach(() => {
  vi.resetAllMocks();
  dependencies.principal.mockResolvedValue({ id: actor });
  dependencies.parse.mockResolvedValue({ expectedCaseVersion: 1 });
  dependencies.read.mockResolvedValue({ caseId });
  dependencies.close.mockResolvedValue({
    closure: { caseId },
    receipt: {
      operationId: caseId,
      committedAt: new Date(0).toISOString(),
      idempotencyStatus: "created",
    },
  });
});
describe.each(cases)("Closure $name expected principal", (item) => {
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
  ])("permits $name using authenticated actor", async ({ value }) => {
    const result = await item.handler(request(item.method, value), context);
    expect(result.status).toBe(200);
    expect(item.service).toHaveBeenCalledOnce();
    expect(item.service.mock.calls[0]?.slice(0, 2)).toEqual([actor, caseId]);
  });
  it("preserves domain-specific forbidden", async () => {
    item.service.mockRejectedValue(new ApplicationError("forbidden"));
    expect(
      (await item.handler(request(item.method, actor), context)).status,
    ).toBe(403);
  });
  it("authenticates before comparing header", async () => {
    dependencies.principal.mockRejectedValue(
      new ApplicationError("unauthenticated"),
    );
    expect(
      (await item.handler(request(item.method, other), context)).status,
    ).toBe(401);
    expect(dependencies.parse).not.toHaveBeenCalled();
    expect(item.service).not.toHaveBeenCalled();
  });
  it("rejects a different principal before case-id validation", async () => {
    const badContext = { params: Promise.resolve({ caseId: "invalid" }) };
    expect(
      (await item.handler(request(item.method, other), badContext)).status,
    ).toBe(401);
    expect(dependencies.parse).not.toHaveBeenCalled();
    expect(item.service).not.toHaveBeenCalled();
  });
});
