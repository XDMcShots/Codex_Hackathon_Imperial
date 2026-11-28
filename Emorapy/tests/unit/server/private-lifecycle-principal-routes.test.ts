import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApplicationError } from "@/shared/contracts/application-error";
import {
  privateCurrentSegmentOnlyEffectPreviewVersion,
  privateFutureUseWithdrawalEffectPreviewVersion,
  privateResetContinuityPreviewVersion,
} from "@/shared/contracts/private-conversation";

const deps = vi.hoisted(() => ({
  principal: vi.fn(),
  parse: vi.fn(),
  runtime: vi.fn(),
  archive: vi.fn(),
  reopen: vi.fn(),
  reset: vi.fn(),
  current: vi.fn(),
  withdraw: vi.fn(),
}));
vi.mock("@/server/http/authenticated-route", async (original) => ({
  ...(await original<typeof import("@/server/http/authenticated-route")>()),
  authenticatedRoutePrincipal: deps.principal,
}));
vi.mock("@/server/http/json-request", () => ({
  parseJsonRequestBody: deps.parse,
}));
vi.mock("@/server/domain/private/private-conversation-runtime", () => ({
  getPrivateConversationRuntime: deps.runtime,
}));
import { POST as archive } from "@/app/api/private/threads/[threadId]/archive/route";
import { POST as reopen } from "@/app/api/private/threads/[threadId]/reopen/route";
import { POST as reset } from "@/app/api/private/threads/[threadId]/reset-continuity/route";
import { POST as current } from "@/app/api/private/threads/[threadId]/context-modes/current-segment-only/route";
import { POST as withdraw } from "@/app/api/private/messages/[messageId]/future-use-withdrawals/route";

const actor = "00000000-0000-4000-8000-000000000001";
const other = "00000000-0000-4000-8000-000000000002";
const threadId = "00000000-0000-4000-8000-000000000101";
const messageId = "00000000-0000-4000-8000-000000000102";
const segmentId = "00000000-0000-4000-8000-000000000103";
const receipt = {
  operationId: "operation",
  commandType: "lifecycle",
  targetId: threadId,
  resultingVersion: 2,
  idempotencyStatus: "replayed",
  committedAt: "2026-01-01T00:00:00.000Z",
};
const thread = { id: threadId, version: 2 };
const dependencyClosure = { status: "retained" };
const transition = { expectedThreadVersion: 1, expectedEligibilityEpoch: 1 };
const handlers = [
  {
    name: "archive",
    call: archive,
    domain: deps.archive,
    target: threadId,
    input: transition,
    params: { threadId },
    data: thread,
  },
  {
    name: "reopen",
    call: reopen,
    domain: deps.reopen,
    target: threadId,
    input: transition,
    params: { threadId },
    data: thread,
  },
  {
    name: "reset",
    call: reset,
    domain: deps.reset,
    target: threadId,
    input: {
      ...transition,
      effectPreviewVersion: privateResetContinuityPreviewVersion,
      expectedContinuityEpoch: 1,
    },
    params: { threadId },
    data: thread,
  },
  {
    name: "current-only",
    call: current,
    domain: deps.current,
    target: threadId,
    input: {
      ...transition,
      effectPreviewVersion: privateCurrentSegmentOnlyEffectPreviewVersion,
      expectedContextSegmentId: segmentId,
      expectedContinuityEpoch: 1,
      expectedModeVersion: 1,
    },
    params: { threadId },
    data: thread,
  },
  {
    name: "withdraw",
    call: withdraw,
    domain: deps.withdraw,
    target: messageId,
    input: {
      effectPreviewVersion: privateFutureUseWithdrawalEffectPreviewVersion,
      expectedThreadId: threadId,
      expectedMessageVersion: 1,
      expectedFutureModelUseState: "eligible",
      expectedFutureModelUseVersion: 1,
      expectedEligibilityEpoch: 1,
    },
    params: { messageId },
    data: { thread, dependencyClosure },
  },
] as const;
function request(expected?: string, key = "test-key-1234") {
  const headers = new Headers({
    "Content-Type": "application/json",
    "Idempotency-Key": key,
  });
  if (expected !== undefined)
    headers.set("X-Emorapy-Expected-Principal", expected);
  return new NextRequest("http://localhost/api/private/lifecycle", {
    method: "POST",
    headers,
    body: "{}",
  });
}
beforeEach(() => {
  vi.resetAllMocks();
  deps.principal.mockResolvedValue({ id: actor });
  for (const handler of handlers)
    handler.domain.mockResolvedValue({ thread, dependencyClosure, receipt });
  deps.runtime.mockReturnValue({
    service: {
      archiveConversation: deps.archive,
      reopenConversation: deps.reopen,
      resetContinuity: deps.reset,
      enterCurrentSegmentOnly: deps.current,
      withdrawMessageFutureUse: deps.withdraw,
    },
  });
});
describe("Private lifecycle expected principal", () => {
  for (const handler of handlers) {
    function call(expected?: string, key?: string) {
      // All route contexts accept only their corresponding exact parameter.
      if (handler.name === "withdraw")
        return withdraw(request(expected, key), {
          params: Promise.resolve({ messageId }),
        });
      const context = { params: Promise.resolve({ threadId }) };
      return handler.call(request(expected, key), context as never);
    }
    it.each([
      { value: "", status: 400 },
      { value: "invalid", status: 400 },
      { value: other, status: 401 },
    ])(
      `${handler.name} rejects $value before body and domain`,
      async ({ value, status }) => {
        deps.parse.mockResolvedValue(handler.input);
        expect((await call(value)).status).toBe(status);
        expect(deps.principal).toHaveBeenCalledOnce();
        expect(deps.parse).not.toHaveBeenCalled();
        expect(deps.runtime).not.toHaveBeenCalled();
      },
    );
    it(`${handler.name} authenticates before header validation`, async () => {
      deps.principal.mockRejectedValue(new ApplicationError("unauthenticated"));
      expect((await call("invalid")).status).toBe(401);
      expect(deps.parse).not.toHaveBeenCalled();
      expect(deps.runtime).not.toHaveBeenCalled();
    });
    it(`${handler.name} compares principal before params or idempotency validation`, async () => {
      const params = vi.fn(() => {
        throw new Error("params must not be read");
      });
      const context = {
        get params(): Promise<never> {
          return params();
        },
      };
      const response = await handler.call(request(other, "bad"), context);
      expect(response.status).toBe(401);
      expect(params).not.toHaveBeenCalled();
      expect(deps.parse).not.toHaveBeenCalled();
      expect(deps.runtime).not.toHaveBeenCalled();
    });
    it.each([
      { name: "matching", value: actor },
      { name: "omitted", value: undefined },
    ])(
      `${handler.name} retains $name operation, version and replay receipt`,
      async ({ value }) => {
        deps.parse.mockResolvedValue(handler.input);
        const response = await call(value);
        expect(response.status).toBe(200);
        expect(handler.domain).toHaveBeenCalledExactlyOnceWith(
          actor,
          handler.target,
          handler.input,
          "test-key-1234",
        );
        expect(await response.json()).toEqual({ data: handler.data, receipt });
      },
    );
    it.each([
      { code: "forbidden", status: 403 },
      { code: "not_found", status: 404 },
      { code: "stale_version", status: 409 },
    ] as const)(
      `${handler.name} retains domain $code`,
      async ({ code, status }) => {
        deps.parse.mockResolvedValue(handler.input);
        handler.domain.mockRejectedValue(new ApplicationError(code));
        expect((await call(actor)).status).toBe(status);
        expect(handler.domain).toHaveBeenCalledExactlyOnceWith(
          actor,
          handler.target,
          handler.input,
          "test-key-1234",
        );
      },
    );
    it(`${handler.name} rejects invalid request body before domain`, async () => {
      deps.parse.mockResolvedValue({});
      expect((await call(actor)).status).toBe(400);
      expect(deps.runtime).not.toHaveBeenCalled();
    });
  }
});
