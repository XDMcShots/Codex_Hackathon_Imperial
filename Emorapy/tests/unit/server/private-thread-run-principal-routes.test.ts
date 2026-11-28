import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApplicationError } from "@/shared/contracts/application-error";

const deps = vi.hoisted(() => ({
  principal: vi.fn(),
  parse: vi.fn(),
  runtime: vi.fn(),
  threadRead: vi.fn(),
  runRead: vi.fn(),
  conversation: vi.fn(),
  reflection: vi.fn(),
  analytics: vi.fn(),
  analyticsFailure: vi.fn(),
}));
vi.mock("@/server/http/authenticated-route", async (original) => ({
  ...(await original<typeof import("@/server/http/authenticated-route")>()),
  authenticatedRoutePrincipal: deps.principal,
  parseAuthenticatedRequest: deps.parse,
}));
vi.mock("@/server/domain/private/private-conversation-runtime", () => ({
  getPrivateConversationRuntime: deps.runtime,
}));
vi.mock("@/server/analytics/analytics-runtime", () => ({
  scheduleAccountAnalytics: deps.analytics,
  scheduleProductAnalyticsFailure: deps.analyticsFailure,
}));
import { GET as threadGet } from "@/app/api/private/threads/[threadId]/route";
import {
  GET as runsGet,
  POST as runsPost,
} from "@/app/api/private/threads/[threadId]/runs/route";

const actor = "00000000-0000-4000-8000-000000000001";
const other = "00000000-0000-4000-8000-000000000002";
const threadId = "00000000-0000-4000-8000-000000000101";
const sourceId = "00000000-0000-4000-8000-000000000102";
const runId = "00000000-0000-4000-8000-000000000103";
const context = { params: Promise.resolve({ threadId }) };
function request(method: "GET" | "POST", expected?: string, query = "") {
  const headers = new Headers({
    "Idempotency-Key": "test-key-1234",
    "Content-Type": "application/json",
  });
  if (expected !== undefined)
    headers.set("X-Emorapy-Expected-Principal", expected);
  return new NextRequest(
    `http://localhost/api/private/threads/${threadId}/runs${query}`,
    { method, headers, ...(method === "POST" ? { body: "{}" } : {}) },
  );
}
beforeEach(() => {
  vi.resetAllMocks();
  deps.principal.mockResolvedValue({ id: actor });
  deps.parse.mockResolvedValue({
    taskId: "AI-PRI-CONVERSE-001",
    sourceMessageId: sourceId,
  });
  deps.threadRead.mockResolvedValue({ id: threadId, version: 1, messages: [] });
  deps.runRead.mockResolvedValue({ runs: [], olderCursor: null });
  const run = {
    id: threadId,
    version: 1,
    latestRun: null,
    runId,
    idempotencyStatus: "created",
  };
  deps.conversation.mockResolvedValue(run);
  deps.reflection.mockResolvedValue(run);
  deps.runtime.mockReturnValue({
    environment: { APP_ENV: "test" },
    service: {
      getThreadPage: deps.threadRead,
      getRunHistoryPage: deps.runRead,
      runPrivateConversation: deps.conversation,
      runPrivateReflection: deps.reflection,
    },
  });
});
const handlers = [
  {
    name: "thread GET",
    call: (value?: string) => threadGet(request("GET", value), context),
  },
  {
    name: "runs GET",
    call: (value?: string) => runsGet(request("GET", value), context),
  },
  {
    name: "runs POST",
    call: (value?: string) => runsPost(request("POST", value), context),
  },
] as const;
describe("Private thread and run expected principal", () => {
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
        expect(deps.parse).not.toHaveBeenCalled();
        expect(deps.analytics).not.toHaveBeenCalled();
        expect(deps.analyticsFailure).not.toHaveBeenCalled();
      },
    );
    it(`authenticates before comparing ${handler.name} header`, async () => {
      deps.principal.mockRejectedValue(new ApplicationError("unauthenticated"));
      expect((await handler.call("invalid")).status).toBe(401);
      expect(deps.runtime).not.toHaveBeenCalled();
      expect(deps.parse).not.toHaveBeenCalled();
    });
    it.each([
      { name: "matching", value: actor },
      { name: "omitted", value: undefined },
    ])(`accepts $name for ${handler.name}`, async ({ value }) => {
      expect((await handler.call(value)).status).toBe(200);
      if (handler.name === "thread GET")
        expect(deps.threadRead).toHaveBeenCalledExactlyOnceWith(
          actor,
          threadId,
          undefined,
        );
      if (handler.name === "runs GET")
        expect(deps.runRead).toHaveBeenCalledExactlyOnceWith(
          actor,
          threadId,
          undefined,
        );
      if (handler.name === "runs POST")
        expect(deps.conversation).toHaveBeenCalledExactlyOnceWith(
          actor,
          threadId,
          sourceId,
          "success",
          "test-key-1234",
        );
    });
    it(`retains domain-specific 403 for ${handler.name}`, async () => {
      const domain =
        handler.name === "thread GET"
          ? deps.threadRead
          : handler.name === "runs GET"
            ? deps.runRead
            : deps.conversation;
      domain.mockRejectedValue(new ApplicationError("forbidden"));
      expect((await handler.call(actor)).status).toBe(403);
    });
    it(`rejects ${handler.name} mismatch before params`, async () => {
      const params = vi.fn(() => {
        throw new Error("must not access params");
      });
      const guarded = {
        get params(): Promise<{ threadId: string }> {
          return params();
        },
      };
      const response =
        handler.name === "thread GET"
          ? await threadGet(request("GET", other), guarded)
          : handler.name === "runs GET"
            ? await runsGet(request("GET", other), guarded)
            : await runsPost(request("POST", other), guarded);
      expect(response.status).toBe(401);
      expect(params).not.toHaveBeenCalled();
    });
  }
  it.each([
    { name: "matching", value: actor },
    { name: "omitted", value: undefined },
  ])("retains $name Reflection run and receipt", async ({ value }) => {
    deps.parse.mockResolvedValue({
      taskId: "AI-PRI-REFLECT-001",
      sourceMessageId: sourceId,
    });
    const response = await runsPost(request("POST", value), context);
    expect(response.status).toBe(200);
    expect(deps.reflection).toHaveBeenCalledExactlyOnceWith(
      actor,
      threadId,
      sourceId,
      "success",
      "test-key-1234",
    );
    expect((await response.json()).receipt.commandType).toBe(
      "private_reflection.run",
    );
    expect(deps.conversation).not.toHaveBeenCalled();
  });
  it("preserves run idempotency replay and receipt", async () => {
    deps.conversation.mockResolvedValue({
      id: threadId,
      version: 1,
      latestRun: null,
      runId,
      idempotencyStatus: "replayed",
    });
    const response = await runsPost(request("POST", actor), context);
    expect(response.status).toBe(200);
    expect(deps.conversation).toHaveBeenCalledExactlyOnceWith(
      actor,
      threadId,
      sourceId,
      "success",
      "test-key-1234",
    );
    expect((await response.json()).receipt.idempotencyStatus).toBe("replayed");
  });
  it("preserves a domain stale-version response", async () => {
    deps.conversation.mockRejectedValue(new ApplicationError("stale_version"));
    expect((await runsPost(request("POST", actor), context)).status).toBe(409);
  });
  it.each([
    { name: "thread", handler: threadGet },
    { name: "runs", handler: runsGet },
  ])("rejects $name mismatch before query validation", async ({ handler }) => {
    expect(
      (await handler(request("GET", other, "?unknown=1"), context)).status,
    ).toBe(401);
    expect(deps.runtime).not.toHaveBeenCalled();
  });
});
