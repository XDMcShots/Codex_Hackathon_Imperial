import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { PrivateChat } from "@/features/private-conversation/private-chat";
import type { PrivateThreadReadModel } from "@/shared/contracts/private-conversation";

function renderFailure(
  failureKind: string,
  retryable: boolean,
  status: "active" | "archived" = "active",
  pendingClaimed?: boolean,
  reflectionIsLatest = false,
  noConversationRun = false,
  noOverallRun = false,
  nextHumanSource = false,
) {
  const conversationRun = {
    id: "run-a",
    sourceMessageId: "message-a",
    taskId: "AI-PRI-CONVERSE-001" as const,
    status: "withheld" as const,
    failureKind,
    retryable,
    ...(pendingClaimed === undefined ? {} : { pendingClaimed }),
  };
  const thread: PrivateThreadReadModel = {
    id: "thread-a",
    purpose: "daily_reflection",
    status,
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
    messages: noConversationRun
      ? [
          {
            id: "message-a",
            version: 1,
            authorType: "human",
            content: "A fictional older message.",
            createdAt: "2026-10-26T00:00:00.000Z",
            rememberedContext: [],
            futureModelUseState: "eligible",
            futureModelUseVersion: 1,
            canStructure: true,
            canWithdrawFutureUse: true,
          },
        ]
      : [],
    latestRun: noOverallRun
      ? null
      : reflectionIsLatest
        ? {
            ...conversationRun,
            id: "reflection-a",
            taskId: "AI-PRI-REFLECT-001",
          }
        : conversationRun,
    ...(nextHumanSource
      ? {
          conversationStatusRun: {
            ...conversationRun,
            id: "run-b",
            sourceMessageId: "message-b",
            failureKind: "pending_execution",
            retryable: true,
            pendingClaimed: false,
          },
        }
      : noConversationRun
        ? { conversationStatusRun: null }
        : reflectionIsLatest
          ? { conversationStatusRun: conversationRun }
          : {}),
  };
  return renderToStaticMarkup(
    createElement(PrivateChat, {
      principal: { id: "maya", displayName: "Maya" },
      initialThread: thread,
      initialThreadList: { threads: [], olderCursor: null },
      modelProvider: "fake",
    }),
  );
}

describe("[EMO-ACTIVE-062] Private unknown-delivery presentation", () => {
  it("explains the unconfirmed response without offering an unsafe retry", () => {
    const html = renderFailure("delivery_unknown", false);
    expect(html).toContain("Your message is saved.");
    expect(html).toContain("The conversation response could not be confirmed.");
    expect(html).toContain("You can continue writing.");
    expect(html).not.toContain("Retry response");
  });

  it("preserves the existing retry for a known retryable failure", () => {
    const html = renderFailure("rate_limited", true);
    expect(html).toContain("Retry response");
    expect(html).toContain("The conversation response is not visible.");
    expect(html).not.toContain("The AI response is not visible.");
  });

  it("explains the unconfirmed response in archived history without implying it is writable", () => {
    const html = renderFailure("delivery_unknown", false, "archived");
    expect(html).toContain("The conversation response could not be confirmed.");
    expect(html).not.toContain("You can continue writing.");
    expect(html).not.toContain("Retry response");
  });

  it("treats a historical Conversation provider error as unconfirmed without retry", () => {
    const active = renderFailure("provider_error", false);
    expect(active).toContain(
      "The conversation response could not be confirmed.",
    );
    expect(active).toContain("You can continue writing.");
    expect(active).not.toContain("Retry response");
    const archived = renderFailure("provider_error", false, "archived");
    expect(archived).toContain(
      "The conversation response could not be confirmed.",
    );
    expect(archived).not.toContain("You can continue writing.");
    expect(renderFailure("provider_error", true)).not.toContain(
      "Retry response",
    );
  });

  it("does not turn a Reflection-only provider error into a Conversation warning", () => {
    const html = renderFailure(
      "provider_error",
      false,
      "active",
      undefined,
      true,
      true,
    );
    expect(html).not.toContain(
      "The conversation response could not be confirmed.",
    );
  });

  it("clears an older provider-error warning for a new human source", () => {
    const html = renderFailure(
      "provider_error",
      false,
      "active",
      undefined,
      false,
      false,
      false,
      true,
    );
    expect(html).not.toContain(
      "The conversation response could not be confirmed.",
    );
    expect(html).toContain("Retry response");
  });

  it("offers a safe readback for a claimed pending response without offering a retry", () => {
    const html = renderFailure("pending_execution", false, "active", true);
    expect(html).toContain(
      "The AI response may still be processing or could not be confirmed.",
    );
    expect(html).toContain("You can continue writing.");
    expect(html).toContain("Check for updates");
    expect(html).toContain(
      "Checking loads the latest messages; earlier messages can be loaded again.",
    );
    expect(html).not.toContain("Retry response");
  });

  it("retains the explanation and check for claimed pending work in archived history without suggesting writing", () => {
    const html = renderFailure("pending_execution", false, "archived", true);
    expect(html).toContain(
      "The AI response may still be processing or could not be confirmed.",
    );
    expect(html).toContain("Check for updates");
    expect(html).not.toContain("You can continue writing.");
    expect(html).not.toContain("Retry response");
  });

  it("keeps an unclaimed eligible intent retryable without claiming it is in progress", () => {
    const html = renderFailure("pending_execution", true, "active", false);
    expect(html).toContain("Retry response");
    expect(html).not.toContain("may still be processing");
  });

  it("does not mistake an ineligible unclaimed intent for in-flight work", () => {
    const html = renderFailure("pending_execution", false, "active", false);
    expect(html).not.toContain("may still be processing");
    expect(html).not.toContain("Retry response");
  });

  it.each([
    ["delivery_unknown", false, undefined, "could not be confirmed"],
    ["pending_execution", false, true, "may still be processing"],
    ["rate_limited", true, undefined, "Retry response"],
  ])(
    "keeps Conversation state visible when Reflection is latest: %s",
    (failureKind, retryable, pendingClaimed, text) => {
      const html = renderFailure(
        failureKind,
        retryable,
        "active",
        pendingClaimed,
        true,
      );
      expect(html).toContain(text);
      if (!retryable) expect(html).not.toContain("Retry response");
    },
  );

  it.each([false, true])(
    "does not offer an older human retry when explicit Conversation state is empty and an overall run exists (reflection=%s)",
    (reflection) => {
      const html = renderFailure(
        "delivery_unknown",
        false,
        "active",
        undefined,
        reflection,
        true,
      );
      expect(html).not.toContain("Retry response");
    },
  );

  it("retains the legacy human-only retry when no run exists at all", () => {
    const html = renderFailure(
      "delivery_unknown",
      false,
      "active",
      undefined,
      false,
      true,
      true,
    );
    expect(html).toContain("Retry response");
  });

  it.each([
    "provider_attempt_terminal",
    "provider_incomplete",
    "safety_signal",
  ])("explains %s without an unsafe retry or a safety claim", (failureKind) => {
    const active = renderFailure(failureKind, false);
    expect(active).toContain("Your message is saved.");
    expect(active).toContain("The conversation response is unavailable.");
    expect(active).toContain("You can continue writing.");
    expect(active).not.toContain("Retry response");
    expect(active).not.toContain("safety signal");
    const archived = renderFailure(failureKind, false, "archived");
    expect(archived).toContain("The conversation response is unavailable.");
    expect(archived).not.toContain("You can continue writing.");
    expect(archived).not.toContain("Retry response");
    expect(renderFailure(failureKind, true)).not.toContain("Retry response");
  });

  it.each([
    "provider_attempt_terminal",
    "provider_incomplete",
    "safety_signal",
  ])(
    "clears the old %s notice when a new human source becomes current",
    (failureKind) => {
      const html = renderFailure(
        failureKind,
        false,
        "active",
        undefined,
        false,
        false,
        false,
        true,
      );
      expect(html).not.toContain("The conversation response is unavailable.");
      expect(html).toContain("Retry response");
    },
  );
});
