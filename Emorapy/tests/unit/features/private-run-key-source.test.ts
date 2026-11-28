import { describe, expect, it, vi } from "vitest";

import {
  classifyReflectionOutcome,
  privateRunReceiptId,
  reflectionHttpFailureIsUnconfirmed,
  selectPrivateRunKey,
} from "@/features/private-conversation/private-run-conflict";

describe("[EMO-ACTIVE-063] Private run key source binding", () => {
  it("requires a scoped command receipt without equating it to latestRun", () => {
    const operationId = "11111111-1111-4111-8111-111111111111";
    const receipt = {
      operationId,
      commandType: "private_conversation.run",
      targetId: "thread-a",
      idempotencyStatus: "created",
    };
    expect(
      privateRunReceiptId({ receipt }, "private_conversation.run", "thread-a"),
    ).toBe(operationId);
    expect(
      privateRunReceiptId({}, "private_conversation.run", "thread-a"),
    ).toBeNull();
    expect(
      privateRunReceiptId(
        { receipt: { ...receipt, targetId: "other" } },
        "private_conversation.run",
        "thread-a",
      ),
    ).toBeNull();
    expect(
      privateRunReceiptId(
        { receipt: { ...receipt, commandType: "private_reflection.run" } },
        "private_conversation.run",
        "thread-a",
      ),
    ).toBeNull();
    expect(
      privateRunReceiptId(
        { receipt: { ...receipt, operationId: "not-a-uuid" } },
        "private_conversation.run",
        "thread-a",
      ),
    ).toBeNull();
    expect(
      privateRunReceiptId(
        { receipt: { ...receipt, idempotencyStatus: "not_applicable" } },
        "private_conversation.run",
        "thread-a",
      ),
    ).toBeNull();
  });

  it("classifies Reflection from the exact operation outcome and fails closed for unknown classes", () => {
    const id = "11111111-1111-4111-8111-111111111111";
    const run = {
      id,
      sourceMessageId: "source-a",
      taskId: "AI-PRI-REFLECT-001",
      status: "withheld",
      failureKind: "rate_limited",
      retryable: true,
    };
    expect(classifyReflectionOutcome(run, "source-a", id)).toBe("retryable");
    expect(
      classifyReflectionOutcome(
        { ...run, status: "validated", failureKind: null, retryable: false },
        "source-a",
        id,
      ),
    ).toBe("validated");
    for (const failureKind of [
      "safety_signal",
      "authority_changed",
      "context_revoked",
      "hidden_content_canary",
      "provider_incomplete",
      "provider_attempt_terminal",
    ]) {
      expect(
        classifyReflectionOutcome(
          { ...run, failureKind, retryable: false },
          "source-a",
          id,
        ),
      ).toBe("unavailable");
    }
    for (const failureKind of [
      "pending_execution",
      "timeout",
      "provider_error",
      "model_invocation_already_reserved",
      "delivery_unknown",
      "future_unknown_failure",
    ]) {
      expect(
        classifyReflectionOutcome(
          { ...run, failureKind, retryable: false },
          "source-a",
          id,
        ),
      ).toBe("unconfirmed");
    }
    expect(
      classifyReflectionOutcome(
        { ...run, sourceMessageId: "source-b" },
        "source-a",
        id,
      ),
    ).toBe("unconfirmed");
    expect(
      classifyReflectionOutcome(
        { ...run, taskId: "AI-PRI-CONVERSE-001" },
        "source-a",
        id,
      ),
    ).toBe("unconfirmed");
    expect(
      classifyReflectionOutcome(
        { ...run, id: "22222222-2222-4222-8222-222222222222" },
        "source-a",
        id,
      ),
    ).toBe("unconfirmed");
    expect(classifyReflectionOutcome(null, "source-a", id)).toBe("unconfirmed");
    expect(
      classifyReflectionOutcome(
        { ...run, failureKind: "rate_limited", retryable: false },
        "source-a",
        id,
      ),
    ).toBe("unavailable");
    expect(
      classifyReflectionOutcome(
        { ...run, failureKind: "future_unknown_failure", retryable: true },
        "source-a",
        id,
      ),
    ).toBe("unconfirmed");
  });

  it("holds Reflection HTTP failures unless they are explicit known 429 denials", () => {
    expect(reflectionHttpFailureIsUnconfirmed(408, undefined)).toBe(true);
    expect(reflectionHttpFailureIsUnconfirmed(400, undefined)).toBe(true);
    expect(reflectionHttpFailureIsUnconfirmed(429, undefined)).toBe(true);
    expect(reflectionHttpFailureIsUnconfirmed(429, "rate_limited")).toBe(false);
    expect(
      reflectionHttpFailureIsUnconfirmed(429, "model_budget_exhausted"),
    ).toBe(false);
  });
  it("retains a key for the same operation and allocates one for a different source", () => {
    const createKey = vi
      .fn()
      .mockReturnValueOnce("first-key")
      .mockReturnValueOnce("second-key");
    const first = selectPrivateRunKey(
      null,
      "thread-a",
      "message-a",
      false,
      createKey,
    );
    expect(
      selectPrivateRunKey(first, "thread-a", "message-a", false, createKey),
    ).toEqual(first);
    const next = selectPrivateRunKey(
      first,
      "thread-a",
      "message-b",
      false,
      createKey,
    );
    expect(first.key).toBe("first-key");
    expect(next.key).toBe("second-key");
    expect(createKey).toHaveBeenCalledTimes(2);
  });

  it("allocates a new key for an explicit retry and for another thread", () => {
    const createKey = vi
      .fn()
      .mockReturnValueOnce("retry-key")
      .mockReturnValueOnce("other-thread-key");
    const first = {
      threadId: "thread-a",
      sourceMessageId: "message-a",
      key: "first-key",
    };
    expect(
      selectPrivateRunKey(first, "thread-a", "message-a", true, createKey).key,
    ).toBe("retry-key");
    expect(
      selectPrivateRunKey(first, "thread-b", "message-a", false, createKey).key,
    ).toBe("other-thread-key");
    expect(createKey).toHaveBeenCalledTimes(2);
  });
});
