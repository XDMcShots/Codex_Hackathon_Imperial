import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApplicationError } from "@/shared/contracts/application-error";

const deps = vi.hoisted(() => ({
  principal: vi.fn(),
  parse: vi.fn(),
  runtime: vi.fn(),
  send: vi.fn(),
  get: vi.fn(),
  remind: vi.fn(),
  withdraw: vi.fn(),
  renew: vi.fn(),
  analytics: vi.fn(),
  failure: vi.fn(),
}));
vi.mock("@/server/http/authenticated-route", async (original) => ({
  ...(await original<typeof import("@/server/http/authenticated-route")>()),
  authenticatedRoutePrincipal: deps.principal,
  parseAuthenticatedRequest: deps.parse,
}));
vi.mock("@/server/domain/invitation/invitation-runtime", () => ({
  getInvitationRuntime: deps.runtime,
}));
vi.mock("@/server/analytics/analytics-runtime", () => ({
  scheduleAccountAnalytics: deps.analytics,
  scheduleProductAnalyticsFailure: deps.failure,
}));
import { POST as send } from "@/app/api/cases/[caseId]/invitations/route";
import { GET as get } from "@/app/api/cases/[caseId]/invitation/route";
import { POST as remind } from "@/app/api/invitations/[invitationId]/reminder/route";
import { POST as withdraw } from "@/app/api/invitations/[invitationId]/withdrawal/route";
import { POST as renew } from "@/app/api/invitations/[invitationId]/renewal/route";

const actor = "00000000-0000-4000-8000-000000000001";
const other = "00000000-0000-4000-8000-000000000002";
const caseId = "00000000-0000-4000-8000-000000000101";
const invitationId = "00000000-0000-4000-8000-000000000102";
const expiresAt = "2099-01-01T00:00:00.000Z";
const invitation = { id: invitationId, caseId, status: "sent", version: 2 };
const receipt = {
  operationId: "operation",
  commandType: "case_invitation.send",
  targetId: invitationId,
  resultingVersion: 2,
  idempotencyStatus: "replayed",
  committedAt: "2026-01-01T00:00:00.000Z",
};
function request(
  method: "GET" | "POST",
  expected?: string,
  key = "test-key-1234",
) {
  const headers = new Headers({
    "Content-Type": "application/json",
    "Idempotency-Key": key,
  });
  if (expected !== undefined)
    headers.set("X-Emorapy-Expected-Principal", expected);
  return new NextRequest("http://localhost/api/invitation", {
    method,
    headers,
    ...(method === "POST" ? { body: "{}" } : {}),
  });
}
const caseContext = { params: Promise.resolve({ caseId }) };
const invitationContext = { params: Promise.resolve({ invitationId }) };
const handlers = [
  {
    name: "send",
    domain: deps.send,
    call: (expected?: string) => send(request("POST", expected), caseContext),
  },
  {
    name: "status",
    domain: deps.get,
    call: (expected?: string) => get(request("GET", expected), caseContext),
  },
  {
    name: "remind",
    domain: deps.remind,
    call: (expected?: string) =>
      remind(request("POST", expected), invitationContext),
  },
  {
    name: "withdraw",
    domain: deps.withdraw,
    call: (expected?: string) =>
      withdraw(request("POST", expected), invitationContext),
  },
  {
    name: "renew",
    domain: deps.renew,
    call: (expected?: string) =>
      renew(request("POST", expected), invitationContext),
  },
] as const;
beforeEach(() => {
  vi.resetAllMocks();
  deps.principal.mockResolvedValue({ id: actor });
  deps.parse.mockResolvedValue({
    expectedVersion: 1,
    expectedCaseVersion: 1,
    expiresAt,
  });
  deps.get.mockResolvedValue(invitation);
  for (const handler of handlers.filter((entry) => entry.name !== "status"))
    handler.domain.mockResolvedValue({ invitation, receipt });
  deps.runtime.mockReturnValue({
    service: {
      send: deps.send,
      getForOwner: deps.get,
      remind: deps.remind,
      withdraw: deps.withdraw,
      renew: deps.renew,
    },
  });
});
describe("Invitation owner expected principal", () => {
  for (const handler of handlers) {
    it.each([
      { value: "", status: 400 },
      { value: "invalid", status: 400 },
      { value: other, status: 401 },
    ])(
      `${handler.name} rejects $value before parsing or domain`,
      async ({ value, status }) => {
        expect((await handler.call(value)).status).toBe(status);
        expect(deps.principal).toHaveBeenCalledOnce();
        expect(deps.parse).not.toHaveBeenCalled();
        expect(deps.runtime).not.toHaveBeenCalled();
        expect(deps.analytics).not.toHaveBeenCalled();
        expect(deps.failure).not.toHaveBeenCalled();
      },
    );
    it(`${handler.name} authenticates first`, async () => {
      deps.principal.mockRejectedValue(new ApplicationError("unauthenticated"));
      expect((await handler.call("invalid")).status).toBe(401);
      expect(deps.parse).not.toHaveBeenCalled();
      expect(deps.runtime).not.toHaveBeenCalled();
    });
    it.each([
      { label: "matching", value: actor },
      { label: "omitted", value: undefined },
    ])(`${handler.name} retains $label actor and result`, async ({ value }) => {
      const response = await handler.call(value);
      expect(response.status).toBe(200);
      if (handler.name === "status") {
        expect(deps.get).toHaveBeenCalledExactlyOnceWith(actor, caseId);
        expect((await response.json()).data).toEqual(invitation);
      } else {
        const target = handler.name === "send" ? caseId : invitationId;
        const input =
          handler.name === "send"
            ? {
                expectedCaseVersion: 1,
                expiresAt: new Date(expiresAt),
                idempotencyKey: "test-key-1234",
              }
            : handler.name === "renew"
              ? {
                  expectedVersion: 1,
                  expiresAt: new Date(expiresAt),
                  idempotencyKey: "test-key-1234",
                }
              : { expectedVersion: 1, idempotencyKey: "test-key-1234" };
        expect(handler.domain).toHaveBeenCalledExactlyOnceWith(
          actor,
          target,
          input,
        );
        expect(await response.json()).toEqual({ data: invitation, receipt });
      }
    });
    it.each([
      { code: "forbidden", status: 403 },
      { code: "not_found", status: 404 },
      { code: "stale_version", status: 409 },
      { code: "relationship_paused", status: 423 },
    ] as const)(
      `${handler.name} preserves domain $code`,
      async ({ code, status }) => {
        handler.domain.mockRejectedValue(new ApplicationError(code));
        expect((await handler.call(actor)).status).toBe(status);
      },
    );
  }
  it("rejects mismatched actor before route params", async () => {
    const params = vi.fn(() => {
      throw new Error("params must not be read");
    });
    const response = await send(request("POST", other), {
      get params(): Promise<never> {
        return params();
      },
    });
    expect(response.status).toBe(401);
    expect(params).not.toHaveBeenCalled();
    expect(deps.parse).not.toHaveBeenCalled();
    expect(deps.runtime).not.toHaveBeenCalled();
  });
});
