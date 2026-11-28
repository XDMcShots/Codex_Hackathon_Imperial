import { describe, expect, it } from "vitest";

import {
  currentPrivateConversationRun,
  matchesPrivateRunConflict,
  readPrivateRunFailure,
  privateRunHoldReason,
} from "@/features/private-conversation/private-run-conflict";
import type { PrivateThreadReadModel } from "@/shared/contracts/private-conversation";

function thread(): PrivateThreadReadModel {
  return {
    id: "thread-a",
    purpose: "daily_reflection",
    status: "active",
    version: 1,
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
    messages: [],
    latestRun: {
      id: "run-a",
      sourceMessageId: "message-a",
      taskId: "AI-PRI-CONVERSE-001",
      status: "withheld",
      failureKind: "pending_execution",
      pendingClaimed: false,
      retryable: true,
    },
  };
}

describe("[EMO-ACTIVE-062] Private run conflict", () => {
  it("separates stale authority from uncertain delivery and known 429 retry", () => {
    expect(privateRunHoldReason(409, "stale_version")).toBe("stale");
    expect(privateRunHoldReason(409, "invalid_transition")).toBe("stale");
    expect(privateRunHoldReason(409, "conflict")).toBe("uncertain");
    expect(privateRunHoldReason(408, undefined)).toBe("uncertain");
    expect(privateRunHoldReason(400, undefined)).toBe("uncertain");
    expect(privateRunHoldReason(401, "unauthenticated")).toBe("uncertain");
    expect(privateRunHoldReason(403, "forbidden")).toBe("uncertain");
    expect(privateRunHoldReason(429, undefined)).toBe("uncertain");
    expect(privateRunHoldReason(500, "internal_failure")).toBe("uncertain");
    expect(privateRunHoldReason(503, undefined)).toBe("uncertain");
    expect(privateRunHoldReason(429, "rate_limited")).toBeNull();
    expect(privateRunHoldReason(429, "model_budget_exhausted")).toBeNull();
    expect(privateRunHoldReason(503, "stale_version")).toBe("uncertain");
  });
  it("uses the legacy latest run only when the Conversation field is absent", () => {
    const original = thread();
    expect(currentPrivateConversationRun(original)).toBe(original.latestRun);
    expect(
      currentPrivateConversationRun({
        ...original,
        conversationStatusRun: null,
      }),
    ).toBeNull();
  });

  it("reads the runs API's conflict code without mistaking other errors for it", async () => {
    const conflict = new Response(
      JSON.stringify({ error: { code: "conflict", message: "Conflict." } }),
      { status: 409 },
    );
    const other = new Response(
      JSON.stringify({ error: { code: "stale_version", message: "Refresh." } }),
      { status: 409 },
    );
    const malformed = new Response("not json", { status: 500 });
    await expect(readPrivateRunFailure(conflict)).resolves.toEqual({
      code: "conflict",
      message: "Conflict.",
    });
    await expect(readPrivateRunFailure(other)).resolves.toEqual({
      code: "stale_version",
      message: "Refresh.",
    });
    await expect(readPrivateRunFailure(malformed)).resolves.toEqual({
      code: undefined,
      message: "The private action could not be completed.",
    });
  });

  it("keeps a local uncertainty on the original run through older-page merging", () => {
    const original = thread();
    const conflict = {
      threadId: original.id,
      sourceMessageId: "message-a",
      runAtRequest: original.latestRun,
    };
    expect(matchesPrivateRunConflict(original, conflict)).toBe(true);
    expect(
      matchesPrivateRunConflict(
        { ...original, messages: [...original.messages] },
        conflict,
      ),
    ).toBe(true);
  });

  it("does not apply a late conflict to another thread, source, or freshly read run", () => {
    const original = thread();
    const conflict = {
      threadId: original.id,
      sourceMessageId: "message-a",
      runAtRequest: original.latestRun,
    };
    expect(
      matchesPrivateRunConflict({ ...original, id: "thread-b" }, conflict),
    ).toBe(false);
    expect(
      matchesPrivateRunConflict(original, {
        ...conflict,
        sourceMessageId: "message-b",
      }),
    ).toBe(false);
    expect(
      matchesPrivateRunConflict(
        { ...original, latestRun: { ...original.latestRun! } },
        conflict,
      ),
    ).toBe(false);
  });

  it("does not retain a conflict after a fresh read when no run existed", () => {
    const message = {
      id: "message-a",
      version: 1,
      authorType: "human" as const,
      content: "A fictional message.",
      createdAt: "2026-10-26T00:00:00.000Z",
      rememberedContext: [],
      futureModelUseState: "eligible" as const,
      futureModelUseVersion: 1,
      canStructure: true,
      canWithdrawFutureUse: true,
    };
    const original = { ...thread(), latestRun: null, messages: [message] };
    const conflict = {
      threadId: original.id,
      sourceMessageId: message.id,
      runAtRequest: null,
      sourceAtRequest: message,
    };
    expect(matchesPrivateRunConflict(original, conflict)).toBe(true);
    expect(
      matchesPrivateRunConflict(
        { ...original, messages: [...original.messages] },
        conflict,
      ),
    ).toBe(true);
    expect(
      matchesPrivateRunConflict(
        { ...original, messages: [{ ...message }] },
        conflict,
      ),
    ).toBe(false);
  });

  it("keeps a conflict scoped to the Conversation run when Reflection is latest", () => {
    const original = thread();
    const conversation = original.latestRun!;
    const reflection = {
      ...conversation,
      id: "reflection",
      taskId: "AI-PRI-REFLECT-001" as const,
    };
    const mixed = {
      ...original,
      conversationStatusRun: conversation,
      latestRun: reflection,
    };
    const conflict = {
      threadId: mixed.id,
      sourceMessageId: "message-a",
      runAtRequest: conversation,
    };
    expect(matchesPrivateRunConflict(mixed, conflict)).toBe(true);
    expect(
      matchesPrivateRunConflict(
        { ...mixed, conversationStatusRun: { ...conversation } },
        conflict,
      ),
    ).toBe(false);
  });
});
