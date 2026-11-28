import { describe, expect, it, vi } from "vitest";

import { requestPrivateCommand } from "@/features/private-conversation/private-run-request";

describe("[EMO-ACTIVE-092] mounted Private run request", () => {
  it.each(["AI-PRI-CONVERSE-001", "AI-PRI-REFLECT-001"])(
    "binds %s to the mounted actor while retaining the body and idempotency key",
    async (taskId) => {
      const request = vi
        .fn()
        .mockResolvedValue(new Response(null, { status: 200 }));
      const body = JSON.stringify({ taskId, sourceMessageId: "source-a" });
      const response = await requestPrivateCommand(
        "/api/private/threads/thread-a/runs",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": "operation-a",
          },
          body,
        },
        "mounted-actor",
        request,
      );
      expect(response.status).toBe(200);
      const [url, options] = request.mock.calls[0]!;
      expect(url).toBe("/api/private/threads/thread-a/runs");
      expect(options.method).toBe("POST");
      expect(options.body).toBe(body);
      const headers = new Headers(options.headers);
      expect(headers.get("X-Emorapy-Expected-Principal")).toBe("mounted-actor");
      expect(headers.get("Idempotency-Key")).toBe("operation-a");
      expect(headers.get("Content-Type")).toBe("application/json");
    },
  );

  it("rejects a missing actor without dispatching or inventing a response", async () => {
    const request = vi.fn();
    await expect(
      requestPrivateCommand("/runs", { method: "POST" }, "", request),
    ).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
  });

  it("propagates transport failure to the existing unknown-delivery handling", async () => {
    const failure = new Error("network loss");
    const request = vi.fn().mockRejectedValue(failure);
    await expect(
      requestPrivateCommand(
        "/runs",
        { method: "POST" },
        "mounted-actor",
        request,
      ),
    ).rejects.toBe(failure);
  });
});

describe("[EMO-ACTIVE-092] mounted Private lifecycle requests", () => {
  it.each([
    [
      "new conversation",
      "/api/private/threads",
      { command: "new_conversation", expectedActiveThreadVersion: 4 },
    ],
    ["archive", "/api/private/threads/t/archive", { expectedThreadVersion: 4 }],
    ["reopen", "/api/private/threads/t/reopen", { expectedThreadVersion: 4 }],
    [
      "reset",
      "/api/private/threads/t/reset-continuity",
      { expectedContinuityEpoch: 2 },
    ],
    [
      "current only",
      "/api/private/threads/t/context-modes/current-segment-only",
      { expectedModeVersion: 3 },
    ],
    [
      "withdrawal",
      "/api/private/messages/m/future-use-withdrawals",
      { expectedFutureModelUseVersion: 1 },
    ],
  ])(
    "binds %s without changing its key or body",
    async (_name, url, payload) => {
      const request = vi
        .fn()
        .mockResolvedValue(new Response(null, { status: 403 }));
      const body = JSON.stringify(payload);
      const result = await requestPrivateCommand(
        url,
        {
          method: "POST",
          headers: {
            "Idempotency-Key": "original-key",
            "Content-Type": "application/json",
          },
          body,
        },
        "mounted-actor",
        request,
      );
      expect(result.status).toBe(403);
      const [actualUrl, options] = request.mock.calls[0]!;
      expect(actualUrl).toBe(url);
      expect(options.body).toBe(body);
      const headers = new Headers(options.headers);
      expect(headers.get("X-Emorapy-Expected-Principal")).toBe("mounted-actor");
      expect(headers.get("Idempotency-Key")).toBe("original-key");
      expect(headers.get("Content-Type")).toBe("application/json");
    },
  );
});
