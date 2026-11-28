import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApplicationError } from "@/shared/contracts/application-error";

const deps = vi.hoisted(() => ({
  principal: vi.fn(),
  parse: vi.fn(),
  runtime: vi.fn(),
  list: vi.fn(),
  create: vi.fn(),
  change: vi.fn(),
}));
vi.mock("@/server/http/authenticated-route", async (original) => ({
  ...(await original<typeof import("@/server/http/authenticated-route")>()),
  authenticatedRoutePrincipal: deps.principal,
  parseAuthenticatedRequest: deps.parse,
}));
vi.mock("@/server/domain/personal-context/personal-context-runtime", () => ({
  getPersonalContextRuntime: deps.runtime,
}));
import { GET } from "@/app/api/private/context/route";
import { POST } from "@/app/api/private/context/items/route";
import { PATCH } from "@/app/api/private/context/items/[itemId]/route";

const actor = "00000000-0000-4000-8000-000000000001";
const other = "00000000-0000-4000-8000-000000000002";
const itemId = "00000000-0000-4000-8000-000000000101";
const item = {
  id: itemId,
  kind: "response_length",
  value: "concise",
  version: 2,
  status: "active",
};
const receipt = {
  operationId: "operation",
  commandType: "personal_context.change",
  targetId: itemId,
  resultingVersion: 2,
  idempotencyStatus: "replayed",
  committedAt: "2026-01-01T00:00:00.000Z",
};
const createBody = { kind: "response_length", value: "concise" };
const changeBody = { action: "correct", expectedVersion: 1, value: "concise" };
function request(
  method: "GET" | "POST" | "PATCH",
  expected?: string,
  key = "test-key-1234",
) {
  const headers = new Headers({
    "Content-Type": "application/json",
    "Idempotency-Key": key,
  });
  if (expected !== undefined)
    headers.set("X-Emorapy-Expected-Principal", expected);
  return new NextRequest("http://localhost/api/private/context", {
    method,
    headers,
    ...(method === "GET" ? {} : { body: "{}" }),
  });
}
const handlers = [
  {
    name: "list",
    method: "GET",
    domain: deps.list,
    call: (value?: string, key?: string) => GET(request("GET", value, key)),
  },
  {
    name: "create",
    method: "POST",
    domain: deps.create,
    call: (value?: string, key?: string) => POST(request("POST", value, key)),
  },
  {
    name: "change",
    method: "PATCH",
    domain: deps.change,
    call: (value?: string, key?: string) =>
      PATCH(request("PATCH", value, key), {
        params: Promise.resolve({ itemId }),
      }),
  },
] as const;
beforeEach(() => {
  vi.resetAllMocks();
  deps.principal.mockResolvedValue({ id: actor });
  deps.list.mockResolvedValue([item]);
  deps.create.mockResolvedValue({ item, receipt });
  deps.change.mockResolvedValue({ item, receipt });
  deps.runtime.mockReturnValue({
    service: { list: deps.list, create: deps.create, change: deps.change },
  });
});
describe("Personal Context expected principal", () => {
  for (const handler of handlers) {
    it.each([
      { value: "", status: 400 },
      { value: "invalid", status: 400 },
      { value: other, status: 401 },
    ])(
      `${handler.name} rejects $value before parsing and domain`,
      async ({ value, status }) => {
        deps.parse.mockResolvedValue(
          handler.name === "create" ? createBody : changeBody,
        );
        expect((await handler.call(value)).status).toBe(status);
        expect(deps.principal).toHaveBeenCalledOnce();
        expect(deps.parse).not.toHaveBeenCalled();
        expect(deps.runtime).not.toHaveBeenCalled();
      },
    );
    it(`${handler.name} authenticates first`, async () => {
      deps.principal.mockRejectedValue(new ApplicationError("unauthenticated"));
      expect((await handler.call("invalid")).status).toBe(401);
      expect(deps.parse).not.toHaveBeenCalled();
      expect(deps.runtime).not.toHaveBeenCalled();
    });
    it.each([
      { name: "matching", value: actor },
      { name: "omitted", value: undefined },
    ])(
      `${handler.name} retains $name owner and operation`,
      async ({ value }) => {
        deps.parse.mockResolvedValue(
          handler.name === "create" ? createBody : changeBody,
        );
        const response = await handler.call(value);
        expect(response.status).toBe(200);
        if (handler.name === "list") {
          expect(deps.list).toHaveBeenCalledExactlyOnceWith(actor);
          expect((await response.json()).data).toEqual({ items: [item] });
        } else if (handler.name === "create") {
          expect(deps.create).toHaveBeenCalledExactlyOnceWith(actor, {
            ...createBody,
            idempotencyKey: "test-key-1234",
          });
          expect(await response.json()).toEqual({ data: item, receipt });
        } else {
          expect(deps.change).toHaveBeenCalledExactlyOnceWith(actor, itemId, {
            ...changeBody,
            idempotencyKey: "test-key-1234",
          });
          expect(await response.json()).toEqual({ data: item, receipt });
        }
      },
    );
    it.each([
      { code: "forbidden", status: 403 },
      { code: "not_found", status: 404 },
      { code: "stale_version", status: 409 },
    ] as const)(
      `${handler.name} preserves domain $code`,
      async ({ code, status }) => {
        deps.parse.mockResolvedValue(
          handler.name === "create" ? createBody : changeBody,
        );
        handler.domain.mockRejectedValue(new ApplicationError(code));
        expect((await handler.call(actor)).status).toBe(status);
      },
    );
  }
  it("rejects mismatch before change params and body", async () => {
    const params = vi.fn(() => {
      throw new Error("params should not be accessed");
    });
    const response = await PATCH(request("PATCH", other), {
      get params(): Promise<never> {
        return params();
      },
    });
    expect(response.status).toBe(401);
    expect(params).not.toHaveBeenCalled();
    expect(deps.parse).not.toHaveBeenCalled();
    expect(deps.runtime).not.toHaveBeenCalled();
  });
  it.each(["create", "change"] as const)(
    "retains invalid idempotency denial for %s",
    async (name) => {
      deps.parse.mockResolvedValue(name === "create" ? createBody : changeBody);
      const handler = handlers.find((candidate) => candidate.name === name)!;
      expect((await handler.call(actor, "bad")).status).toBe(400);
      expect(handler.domain).not.toHaveBeenCalled();
    },
  );
});
