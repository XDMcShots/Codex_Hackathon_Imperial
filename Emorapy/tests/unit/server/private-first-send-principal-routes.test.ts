import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApplicationError } from "@/shared/contracts/application-error";

const deps = vi.hoisted(() => ({
  principal: vi.fn(),
  parseMessage: vi.fn(),
  parseOptional: vi.fn(),
  runtime: vi.fn(),
  list: vi.fn(),
  getDaily: vi.fn(),
  createDaily: vi.fn(),
  start: vi.fn(),
  append: vi.fn(),
  analytics: vi.fn(),
  analyticsFailure: vi.fn(),
}));
vi.mock("@/server/http/authenticated-route", async (original) => ({
  ...(await original<typeof import("@/server/http/authenticated-route")>()),
  authenticatedRoutePrincipal: deps.principal,
  parseAuthenticatedRequest: deps.parseMessage,
}));
vi.mock("@/server/http/json-request", async (original) => ({
  ...(await original<typeof import("@/server/http/json-request")>()),
  parseOptionalJsonRequestBody: deps.parseOptional,
}));
vi.mock("@/server/domain/private/private-conversation-runtime", () => ({
  getPrivateConversationRuntime: deps.runtime,
}));
vi.mock("@/server/analytics/analytics-runtime", () => ({
  scheduleAccountAnalytics: deps.analytics,
  scheduleProductAnalyticsFailure: deps.analyticsFailure,
}));
import { GET as list, POST as create } from "@/app/api/private/threads/route";
import { POST as send } from "@/app/api/private/threads/[threadId]/messages/route";

const actor = "00000000-0000-4000-8000-000000000001";
const other = "00000000-0000-4000-8000-000000000002";
const threadId = "00000000-0000-4000-8000-000000000101";
const messageId = "00000000-0000-4000-8000-000000000102";
const messageBody = {
  text: "Fictional message",
  clientMessageId: "message-key-1",
  expectedThreadVersion: 1,
};
const thread = { id: threadId, version: 1, messages: [] };
const context = { params: Promise.resolve({ threadId }) };
function request(method: "GET" | "POST", expected?: string, query = "") {
  const headers = new Headers({
    "Idempotency-Key": "test-key-1234",
    "Content-Type": "application/json",
  });
  if (expected !== undefined)
    headers.set("X-Emorapy-Expected-Principal", expected);
  return new NextRequest(`http://localhost/api/private/threads${query}`, {
    method,
    headers,
    ...(method === "POST" ? { body: "{}" } : {}),
  });
}
beforeEach(() => {
  vi.resetAllMocks();
  deps.principal.mockResolvedValue({ id: actor });
  deps.parseMessage.mockResolvedValue(messageBody);
  deps.parseOptional.mockResolvedValue(null);
  deps.list.mockResolvedValue({ threads: [], olderCursor: null });
  deps.getDaily.mockResolvedValue(null);
  deps.createDaily.mockResolvedValue(thread);
  deps.start.mockResolvedValue({
    thread,
    receipt: {
      operationId: threadId,
      commandType: "private_thread.new_conversation",
      targetId: threadId,
      resultingVersion: 1,
      idempotencyStatus: "created",
      committedAt: new Date().toISOString(),
    },
  });
  deps.append.mockResolvedValue({
    thread,
    messageId,
    idempotencyStatus: "created",
  });
  deps.runtime.mockReturnValue({
    service: {
      listThreadPages: deps.list,
      getDailyThread: deps.getDaily,
      getOrCreateDailyThread: deps.createDaily,
      startNewConversation: deps.start,
      appendHumanMessage: deps.append,
    },
  });
});
const handlers = [
  {
    name: "list GET",
    call: (expected?: string) => list(request("GET", expected)),
  },
  {
    name: "thread POST",
    call: (expected?: string) => create(request("POST", expected)),
  },
  {
    name: "message POST",
    call: (expected?: string) => send(request("POST", expected), context),
  },
] as const;
describe("Private first-send expected principal", () => {
  for (const handler of handlers) {
    it.each([
      { value: "", status: 400 },
      { value: "invalid", status: 400 },
      { value: other, status: 401 },
    ])(
      `$value rejected before ${handler.name} domain`,
      async ({ value, status }) => {
        expect((await handler.call(value)).status).toBe(status);
        expect(deps.principal).toHaveBeenCalledOnce();
        expect(deps.runtime).not.toHaveBeenCalled();
        expect(deps.parseMessage).not.toHaveBeenCalled();
        expect(deps.parseOptional).not.toHaveBeenCalled();
        expect(deps.analytics).not.toHaveBeenCalled();
        expect(deps.analyticsFailure).not.toHaveBeenCalled();
      },
    );
    it(`authenticates before comparing ${handler.name} header`, async () => {
      deps.principal.mockRejectedValue(new ApplicationError("unauthenticated"));
      expect((await handler.call("invalid")).status).toBe(401);
      expect(deps.runtime).not.toHaveBeenCalled();
    });
    it.each([
      { name: "matching", value: actor },
      { name: "omitted", value: undefined },
    ])(`accepts $name for ${handler.name}`, async ({ value }) => {
      expect((await handler.call(value)).status).toBe(200);
      if (handler.name === "list GET")
        expect(deps.list).toHaveBeenCalledExactlyOnceWith(
          actor,
          "all",
          undefined,
        );
      if (handler.name === "thread POST") {
        expect(deps.getDaily).toHaveBeenCalledExactlyOnceWith(actor);
        expect(deps.createDaily).toHaveBeenCalledExactlyOnceWith(actor);
      }
      if (handler.name === "message POST")
        expect(deps.append).toHaveBeenCalledExactlyOnceWith(
          actor,
          threadId,
          messageBody,
        );
    });
    it(`retains action-specific 403 for ${handler.name}`, async () => {
      const domain =
        handler.name === "list GET"
          ? deps.list
          : handler.name === "thread POST"
            ? deps.getDaily
            : deps.append;
      domain.mockRejectedValue(new ApplicationError("forbidden"));
      expect((await handler.call(actor)).status).toBe(403);
    });
  }
  it("rejects mismatch before list query validation", async () => {
    expect((await list(request("GET", other, "?unknown=1"))).status).toBe(401);
    expect(deps.runtime).not.toHaveBeenCalled();
  });
  it("rejects mismatch before idempotency-key validation", async () => {
    const invalid = new NextRequest("http://localhost/api/private/threads", {
      method: "POST",
      headers: { "X-Emorapy-Expected-Principal": other },
    });
    expect((await create(invalid)).status).toBe(401);
    expect(deps.runtime).not.toHaveBeenCalled();
    expect(deps.parseOptional).not.toHaveBeenCalled();
  });
  it("preserves existing-thread create replay", async () => {
    deps.getDaily.mockResolvedValue(thread);
    const response = await create(request("POST", actor));
    expect(response.status).toBe(200);
    expect(deps.getDaily).toHaveBeenCalledExactlyOnceWith(actor);
    expect(deps.createDaily).not.toHaveBeenCalled();
    expect((await response.json()).receipt.idempotencyStatus).toBe("replayed");
  });
  it("rejects mismatch before message params are read", async () => {
    const params = vi.fn(() => {
      throw new Error("must not access params");
    });
    const guarded = {
      get params(): Promise<{ threadId: string }> {
        return params();
      },
    };
    expect((await send(request("POST", other), guarded)).status).toBe(401);
    expect(params).not.toHaveBeenCalled();
  });
  it.each([
    { name: "matching", value: actor },
    { name: "omitted", value: undefined },
  ])("accepts $name for explicit new conversation", async ({ value }) => {
    const input = {
      command: "new_conversation",
      expectedActiveThreadId: threadId,
      expectedActiveThreadVersion: 1,
    };
    deps.parseOptional.mockResolvedValue(input);
    expect((await create(request("POST", value))).status).toBe(200);
    expect(deps.start).toHaveBeenCalledExactlyOnceWith(
      actor,
      input,
      "test-key-1234",
    );
    expect(deps.getDaily).not.toHaveBeenCalled();
  });
});
