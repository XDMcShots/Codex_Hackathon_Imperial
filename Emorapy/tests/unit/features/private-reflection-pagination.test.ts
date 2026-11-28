import { describe, expect, it, vi } from "vitest";

import {
  applyReflectionReadback,
  checkPrivateReflectionMessages,
  clearReflectionHistory,
  createActorBoundReflectionRequest,
  restorePrivateReflectionRange,
} from "@/features/private-conversation/private-reflection-pagination";
import type {
  PrivateMessageReadModel,
  PrivateThreadReadModel,
} from "@/shared/contracts/private-conversation";

function message(id: string, content = id): PrivateMessageReadModel {
  return {
    id,
    version: 1,
    authorType: "human",
    content,
    createdAt: "2026-10-27T00:00:00.000Z",
    rememberedContext: [],
    futureModelUseState: "eligible",
    futureModelUseVersion: 1,
    canStructure: true,
    canWithdrawFutureUse: true,
  };
}

function page(
  messages: PrivateMessageReadModel[],
  cursor: string | null = null,
): PrivateThreadReadModel {
  return {
    id: "thread-a",
    purpose: "daily_reflection",
    status: "active",
    version: 51,
    continuityEpoch: 1,
    eligibilityEpoch: 1,
    currentContextSegmentId: "segment-a",
    contextMode: "ordinary",
    contextModeVersion: 1,
    lifecycleCapabilities: {
      canStartNewConversation: true,
      canArchive: true,
      canReopen: false,
      canResetContinuity: true,
      canEnterCurrentSegmentOnly: true,
    },
    messages,
    transcriptAsOfMessageSequence: 51,
    olderMessagesCursor: cursor,
    latestRun: null,
  };
}

const jsonPage = (value: PrivateThreadReadModel) =>
  new Response(JSON.stringify({ data: value }), { status: 200 });

describe("[EMO-ACTIVE-092] Reflection actor-bound reads", () => {
  it("binds head, older page and conflict fallback without changing request options", async () => {
    const head = page([message("new")], "cursor-1");
    const fresh = page([message("fresh")]);
    const fetchPage = vi
      .fn()
      .mockResolvedValueOnce(jsonPage(head))
      .mockResolvedValueOnce(new Response("conflict", { status: 409 }))
      .mockResolvedValueOnce(jsonPage(fresh));
    const request = createActorBoundReflectionRequest(
      "mounted-actor",
      fetchPage,
    );
    expect(
      await checkPrivateReflectionMessages("thread-a", "old", request),
    ).toEqual({
      kind: "partial",
      thread: fresh,
    });
    expect(fetchPage.mock.calls.map(([url]) => url)).toEqual([
      "/api/private/threads/thread-a",
      "/api/private/threads/thread-a?cursor=cursor-1",
      "/api/private/threads/thread-a",
    ]);
    for (const [, options] of fetchPage.mock.calls) {
      expect(
        new Headers(options.headers).get("X-Emorapy-Expected-Principal"),
      ).toBe("mounted-actor");
      expect(options.cache).toBe("no-store");
      expect(options.signal).toBeInstanceOf(AbortSignal);
    }
  });

  it("preserves existing request headers and signal, and refuses a missing actor before fetch", async () => {
    const fetchPage = vi
      .fn()
      .mockResolvedValue(new Response(null, { status: 204 }));
    const signal = new AbortController().signal;
    const request = createActorBoundReflectionRequest(
      "mounted-actor",
      fetchPage,
    );
    await request("/private", {
      headers: { Accept: "application/json" },
      cache: "no-store",
      signal,
    });
    const options = fetchPage.mock.calls[0]![1];
    expect(new Headers(options.headers).get("Accept")).toBe("application/json");
    expect(
      new Headers(options.headers).get("X-Emorapy-Expected-Principal"),
    ).toBe("mounted-actor");
    expect(options.signal).toBe(signal);
    expect(options.cache).toBe("no-store");
    expect(() => createActorBoundReflectionRequest("", fetchPage)).toThrow();
    expect(fetchPage).toHaveBeenCalledTimes(1);
  });
});

describe("[EMO-ACTIVE-063] Reflection restored pagination", () => {
  it("checks current messages with GET and uses fresh cursor pages only", async () => {
    const head = page([message("new")], "cursor-1");
    const older = page([message("old", "fresh")]);
    const request = vi
      .fn()
      .mockResolvedValueOnce(jsonPage(head))
      .mockResolvedValueOnce(jsonPage(older));
    expect(
      await checkPrivateReflectionMessages("thread-a", "old", request),
    ).toEqual({
      kind: "restored",
      thread: {
        ...head,
        messages: [...older.messages, ...head.messages],
        olderMessagesCursor: null,
      },
    });
    expect(request.mock.calls.map((call) => call[0])).toEqual([
      "/api/private/threads/thread-a",
      "/api/private/threads/thread-a?cursor=cursor-1",
    ]);
    expect(
      request.mock.calls.every((call) => call[1].method === undefined),
    ).toBe(true);
  });

  it("distinguishes an unavailable head from denied access without returning old content", async () => {
    const unavailable = vi
      .fn()
      .mockResolvedValue(new Response("no", { status: 503 }));
    expect(
      await checkPrivateReflectionMessages("thread-a", "old", unavailable),
    ).toEqual({ kind: "failed" });
    const denied = vi
      .fn()
      .mockResolvedValue(new Response("no", { status: 401 }));
    expect(
      await checkPrivateReflectionMessages("thread-a", "old", denied),
    ).toEqual({ kind: "denied", status: 401 });
  });
  it("does not overwrite a later thread or clear a later activity history", () => {
    const before = page([message("old")]);
    const refreshed = page([message("fresh")]);
    const newer = { ...before, version: before.version + 1 };
    expect(applyReflectionReadback(before, before, refreshed)).toBe(refreshed);
    expect(applyReflectionReadback(newer, before, refreshed)).toBe(newer);
    const originalHistory = { runs: [], olderCursor: null };
    const newerHistory = { runs: [], olderCursor: "newer" };
    expect(clearReflectionHistory(originalHistory, originalHistory)).toBeNull();
    expect(clearReflectionHistory(newerHistory, originalHistory)).toBe(
      newerHistory,
    );
  });

  it("accepts a valid unpaginated head when its anchor is already present", async () => {
    const {
      olderMessagesCursor: _cursor,
      transcriptAsOfMessageSequence: _asOf,
      ...head
    } = page([message("old")]);
    expect(_cursor).toBeNull();
    expect(_asOf).toBe(51);
    const request = vi.fn();
    expect(await restorePrivateReflectionRange(head, "old", request)).toEqual({
      kind: "restored",
      thread: head,
    });
    expect(request).not.toHaveBeenCalled();
  });

  it("revalidates a head that has a cursor but lacks its as-of sequence", async () => {
    const { transcriptAsOfMessageSequence: _asOf, ...head } = page(
      [message("new")],
      "cursor-1",
    );
    expect(_asOf).toBe(51);
    const fresh = page([message("fresh")]);
    const request = vi.fn().mockResolvedValue(jsonPage(fresh));
    expect(await restorePrivateReflectionRange(head, "old", request)).toEqual({
      kind: "partial",
      thread: fresh,
    });
    expect(request.mock.calls[0]![0]).toBe("/api/private/threads/thread-a");
  });

  it("uses only newly read pages and preserves the latest head metadata", async () => {
    const head = page([message("new")], "cursor-1");
    const older = page([message("old", "freshly authorized")]);
    const request = vi.fn().mockResolvedValue(jsonPage(older));
    const result = await restorePrivateReflectionRange(head, "old", request);
    expect(result).toEqual({
      kind: "restored",
      thread: {
        ...head,
        messages: [...older.messages, ...head.messages],
        olderMessagesCursor: null,
      },
    });
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0]![0]).toContain("cursor=cursor-1");
  });

  it("discards staged older pages and keeps the authorized head on a transient page failure", async () => {
    const head = page([message("new")], "cursor-1");
    const request = vi
      .fn()
      .mockResolvedValue(new Response("unavailable", { status: 500 }));
    expect(await restorePrivateReflectionRange(head, "old", request)).toEqual({
      kind: "partial",
      thread: head,
    });
  });

  it("re-reads current head after a cursor conflict rather than keeping the stale snapshot", async () => {
    const head = page([message("old-head")], "cursor-1");
    const fresh = {
      ...page([message("current")], "cursor-2"),
      version: 52,
      eligibilityEpoch: 2,
    };
    const request = vi
      .fn()
      .mockResolvedValueOnce(new Response("conflict", { status: 409 }))
      .mockResolvedValueOnce(jsonPage(fresh));
    expect(await restorePrivateReflectionRange(head, "old", request)).toEqual({
      kind: "partial",
      thread: fresh,
    });
    expect(request.mock.calls[1]![0]).toBe("/api/private/threads/thread-a");
  });

  it.each([401, 403, 404])(
    "hides the prior head if page access returns %s",
    async (status) => {
      const request = vi
        .fn()
        .mockResolvedValue(new Response("denied", { status }));
      expect(
        await restorePrivateReflectionRange(
          page([message("private")], "cursor-1"),
          "old",
          request,
        ),
      ).toEqual({ kind: "denied", status });
    },
  );

  it("hides the old head if a conflict cannot be reauthorized", async () => {
    const request = vi
      .fn()
      .mockResolvedValueOnce(new Response("conflict", { status: 409 }))
      .mockResolvedValueOnce(new Response("unavailable", { status: 503 }));
    expect(
      await restorePrivateReflectionRange(
        page([message("private")], "cursor-1"),
        "old",
        request,
      ),
    ).toEqual({ kind: "denied", status: null });
  });

  it("rejects inconsistent authority and looping cursors before applying older content", async () => {
    const head = page([message("new")], "cursor-1");
    const mismatch = { ...page([message("old")]), eligibilityEpoch: 2 };
    const current = { ...page([message("current")]), eligibilityEpoch: 2 };
    const changed = vi
      .fn()
      .mockResolvedValueOnce(jsonPage(mismatch))
      .mockResolvedValueOnce(jsonPage(current));
    expect(await restorePrivateReflectionRange(head, "old", changed)).toEqual({
      kind: "partial",
      thread: current,
    });
    const loop = vi
      .fn()
      .mockResolvedValueOnce(jsonPage(page([message("middle")], "cursor-1")))
      .mockResolvedValueOnce(jsonPage(head));
    expect(await restorePrivateReflectionRange(head, "old", loop)).toEqual({
      kind: "partial",
      thread: head,
    });
  });

  it("does not publish partial older pages if the requested range exceeds three pages", async () => {
    const head = page([message("new")], "cursor-1");
    const request = vi
      .fn()
      .mockResolvedValueOnce(jsonPage(page([message("p1")], "cursor-2")))
      .mockResolvedValueOnce(jsonPage(page([message("p2")], "cursor-3")))
      .mockResolvedValueOnce(jsonPage(page([message("p3")], "cursor-4")));
    expect(await restorePrivateReflectionRange(head, "old", request)).toEqual({
      kind: "partial",
      thread: head,
    });
    expect(request).toHaveBeenCalledTimes(3);
  });
});
