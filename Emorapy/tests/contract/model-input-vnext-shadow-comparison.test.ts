import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it, vi } from "vitest";

import {
  buildPrivateConversationShadowComparisonEvent,
  modelInputShadowComparisonEventVersion,
  privateConversationShadowComparisonEventSchema,
  privateConversationShadowComparisonReasonClasses,
  privateConversationShadowComparisonVersion,
  type PrivateConversationShadowComparisonBuildInput,
} from "@/server/ai/contracts/model-input-vnext-shadow-comparison";
import { createPrivateConversationShadowComparisonObserver } from "@/server/ai/contracts/model-input-vnext-shadow-observer";

const operationOne = "00000000-0000-4000-8000-000000000101";
const operationTwo = "00000000-0000-4000-8000-000000000102";
const operationThree = "00000000-0000-4000-8000-000000000103";
const operationFour = "00000000-0000-4000-8000-000000000104";

function equivalentInput(
  overrides: Partial<PrivateConversationShadowComparisonBuildInput> = {},
): PrivateConversationShadowComparisonBuildInput {
  return {
    namespace: "ctx-fnd-001b1-fictional",
    operationId: operationOne,
    comparisonClass: "equivalent",
    legacySelectedCount: 3,
    shadowSelectedCount: 3,
    shadowOmittedCount: 0,
    reasonClasses: [],
    ...overrides,
  };
}

function buildEquivalent(
  overrides: Partial<PrivateConversationShadowComparisonBuildInput> = {},
) {
  return buildPrivateConversationShadowComparisonEvent(
    equivalentInput(overrides),
  );
}

describe("[EMO-CTX-MODEL-INPUT-010] private shadow-comparison event contract", () => {
  it("builds the exact closed event with stable golden digests", () => {
    const event = buildEquivalent();

    expect(modelInputShadowComparisonEventVersion).toBe(
      "model_input_shadow_comparison_event.v4",
    );
    expect(event).toEqual({
      eventVersion: modelInputShadowComparisonEventVersion,
      inputContractVersion: "model_input_vnext.v5",
      taskId: "AI-PRI-CONVERSE-001",
      inputProfileId: "private_conversation_v3",
      comparisonVersion: privateConversationShadowComparisonVersion,
      comparisonClass: "equivalent",
      legacySelectedCount: 3,
      shadowSelectedCount: 3,
      shadowOmittedCount: 0,
      reasonClasses: [],
      correlationDigest:
        "1e8f0cf1e49f43563cca0d959cb06aae28758be22cd39e5368c9850faf2c959a",
      payloadDigest:
        "f7a46a6d699934244dffa234be6f0ce4498d046d523f2a7a9ba7f25cf1741523",
    });
    expect(privateConversationShadowComparisonEventSchema.parse(event)).toEqual(
      event,
    );
    expect(Object.isFrozen(event)).toBe(true);
    expect(Object.isFrozen(event.reasonClasses)).toBe(true);
    expect(
      privateConversationShadowComparisonEventSchema.safeParse({
        ...event,
        eventVersion: "model_input_shadow_comparison_event.v3",
      }).success,
    ).toBe(false);
    expect(
      privateConversationShadowComparisonEventSchema.safeParse({
        ...event,
        inputContractVersion: "model_input_vnext.v4",
      }).success,
    ).toBe(false);
  });

  it("normalizes reason classes before hashing and produces one stable payload", () => {
    const left = buildPrivateConversationShadowComparisonEvent({
      ...equivalentInput(),
      comparisonClass: "vnext_stricter_expected",
      shadowSelectedCount: 1,
      shadowOmittedCount: 2,
      reasonClasses: [
        "expected_historical_ai_omission",
        "expected_dependency_omission",
        "expected_historical_ai_omission",
      ],
    });
    const right = buildPrivateConversationShadowComparisonEvent({
      ...equivalentInput(),
      comparisonClass: "vnext_stricter_expected",
      shadowSelectedCount: 1,
      shadowOmittedCount: 2,
      reasonClasses: [
        "expected_dependency_omission",
        "expected_historical_ai_omission",
      ],
    });

    expect(left.reasonClasses).toEqual([
      "expected_dependency_omission",
      "expected_historical_ai_omission",
    ]);
    expect(left).toEqual(right);
  });

  it.each([
    ["rawText", "FICTIONAL_SHADOW_CONTENT_CANARY"],
    ["namespace", "secret_namespace"],
    ["operationId", operationTwo],
    ["clientIdempotencyKey", "client_key"],
    ["ownerUserId", "owner_private"],
    ["threadId", "private_thread"],
    ["sourceId", "private_source"],
    ["principalScope", "owner:private"],
    ["sourceHash", "a".repeat(64)],
    ["contentHash", "b".repeat(64)],
    ["bindingDigest", "c".repeat(64)],
    ["stateDigest", "d".repeat(64)],
    ["dependencyHash", "d".repeat(64)],
    ["authorityInputHash", "e".repeat(64)],
    ["providerProjectionHash", "f".repeat(64)],
    ["personalContextDependencies", []],
    ["memoryDependencies", []],
    ["partnerLabel", "partner_a"],
  ])("rejects prohibited output field %s", (field, value) => {
    const event = buildEquivalent();
    expect(
      privateConversationShadowComparisonEventSchema.safeParse({
        ...event,
        [field]: value,
      }).success,
    ).toBe(false);
  });

  it("does not emit correlation preimages or content canaries", () => {
    const event = buildEquivalent({
      namespace: "FICTIONAL_SHADOW_CONTENT_CANARY",
    });
    const serialized = JSON.stringify(event);

    expect(serialized).not.toContain("FICTIONAL_SHADOW_CONTENT_CANARY");
    expect(serialized).not.toContain(operationOne);
    expect(serialized).not.toContain("namespace");
    expect(serialized).not.toContain("operationId");
  });

  it("binds distinct digest domains and every correlation field", () => {
    const baseline = buildEquivalent();
    const anotherNamespace = buildEquivalent({ namespace: "another-fixture" });
    const anotherOperation = buildEquivalent({ operationId: operationTwo });

    expect(baseline.correlationDigest).not.toBe(baseline.payloadDigest);
    expect(anotherNamespace.correlationDigest).not.toBe(
      baseline.correlationDigest,
    );
    expect(anotherOperation.correlationDigest).not.toBe(
      baseline.correlationDigest,
    );
    expect(anotherNamespace.payloadDigest).toBe(baseline.payloadDigest);
    expect(anotherOperation.payloadDigest).toBe(baseline.payloadDigest);
  });

  it.each([
    ["legacySelectedCount", 4],
    ["shadowSelectedCount", 2],
    ["shadowOmittedCount", 1],
    ["comparisonClass", "divergent"],
    ["reasonClasses", ["source_identity_mismatch"]],
  ])("rejects a payload mutation without a new digest: %s", (field, value) => {
    const event = buildEquivalent();
    expect(
      privateConversationShadowComparisonEventSchema.safeParse({
        ...event,
        [field]: value,
      }).success,
    ).toBe(false);
  });

  it("rejects unsorted or duplicate event reasons", () => {
    const event = buildPrivateConversationShadowComparisonEvent({
      ...equivalentInput(),
      comparisonClass: "divergent",
      reasonClasses: ["source_identity_mismatch", "provider_wire_order_delta"],
    });

    expect(
      privateConversationShadowComparisonEventSchema.safeParse({
        ...event,
        reasonClasses: [...event.reasonClasses].reverse(),
      }).success,
    ).toBe(false);
    expect(
      privateConversationShadowComparisonEventSchema.safeParse({
        ...event,
        reasonClasses: [...event.reasonClasses, event.reasonClasses.at(-1)],
      }).success,
    ).toBe(false);
  });

  it.each([
    equivalentInput({ shadowSelectedCount: 2 }),
    equivalentInput({ legacySelectedCount: 0 }),
    equivalentInput({ legacySelectedCount: 33, shadowSelectedCount: 33 }),
    equivalentInput({
      comparisonClass: "vnext_stricter_expected",
      shadowSelectedCount: 2,
      shadowOmittedCount: 1,
      reasonClasses: ["source_identity_mismatch"],
    }),
    equivalentInput({
      comparisonClass: "divergent",
      reasonClasses: ["expected_future_use_omission"],
    }),
    equivalentInput({
      comparisonClass: "rejected",
      reasonClasses: ["shadow_contract_rejected"],
    }),
    equivalentInput({
      comparisonClass: "shadow_internal_error",
      shadowSelectedCount: 0,
      reasonClasses: ["shadow_contract_rejected"],
    }),
    equivalentInput({
      comparisonClass: "not_compared_stale_operation",
      shadowSelectedCount: 0,
      reasonClasses: ["shadow_internal_error"],
    }),
  ])("rejects an invalid class or count combination", (input) => {
    expect(() =>
      buildPrivateConversationShadowComparisonEvent(input),
    ).toThrow();
  });

  it("accepts every registered reason only through its closed vocabulary", () => {
    expect(privateConversationShadowComparisonReasonClasses).toHaveLength(16);
    expect(() =>
      buildPrivateConversationShadowComparisonEvent({
        ...equivalentInput(),
        comparisonClass: "divergent",
        reasonClasses: ["unregistered_reason" as never],
      }),
    ).toThrow();
  });

  it.each([
    ["rejected", "shadow_contract_rejected"],
    ["shadow_internal_error", "shadow_internal_error"],
    ["not_compared_stale_operation", "stale_operation"],
  ] as const)(
    "accepts the closed %s terminal shape",
    (comparisonClass, reason) => {
      const event = buildPrivateConversationShadowComparisonEvent({
        ...equivalentInput(),
        comparisonClass,
        shadowSelectedCount: 0,
        reasonClasses: [reason],
      });

      expect(event.comparisonClass).toBe(comparisonClass);
      expect(event.reasonClasses).toEqual([reason]);
    },
  );
});

describe("[EMO-CTX-MODEL-INPUT-010] bounded local shadow observer", () => {
  it("attempts one sink call and collapses the retained duplicate", () => {
    const sink = vi.fn();
    const observer = createPrivateConversationShadowComparisonObserver({
      maxRetainedIdentities: 2,
      sink,
    });
    const event = buildEquivalent();

    expect(observer.observe({ kind: "eligible", event })).toEqual({
      status: "attempted",
    });
    expect(observer.observe({ kind: "eligible", event })).toEqual({
      status: "duplicate_collapsed",
    });
    expect(sink).toHaveBeenCalledOnce();
  });

  it("reports a same-identity payload conflict without overwrite or delivery", () => {
    const sink = vi.fn();
    const observer = createPrivateConversationShadowComparisonObserver({
      maxRetainedIdentities: 2,
      sink,
    });
    const baseline = buildEquivalent();
    const conflicting = buildPrivateConversationShadowComparisonEvent({
      ...equivalentInput(),
      comparisonClass: "divergent",
      legacySelectedCount: 3,
      shadowSelectedCount: 2,
      shadowOmittedCount: 1,
      reasonClasses: ["source_identity_mismatch"],
    });

    expect(observer.observe({ kind: "eligible", event: baseline }).status).toBe(
      "attempted",
    );
    expect(observer.observe({ kind: "eligible", event: conflicting })).toEqual({
      status: "integrity_conflict",
    });
    expect(observer.observe({ kind: "eligible", event: baseline })).toEqual({
      status: "duplicate_collapsed",
    });
    expect(sink).toHaveBeenCalledOnce();
  });

  it("uses deterministic FIFO eviction without refreshing duplicates", () => {
    const sink = vi.fn();
    const observer = createPrivateConversationShadowComparisonObserver({
      maxRetainedIdentities: 2,
      sink,
    });
    const first = buildEquivalent({ operationId: operationOne });
    const second = buildEquivalent({ operationId: operationTwo });
    const third = buildEquivalent({ operationId: operationThree });

    expect(observer.observe({ kind: "eligible", event: first }).status).toBe(
      "attempted",
    );
    expect(observer.observe({ kind: "eligible", event: second }).status).toBe(
      "attempted",
    );
    expect(observer.observe({ kind: "eligible", event: first }).status).toBe(
      "duplicate_collapsed",
    );
    expect(observer.observe({ kind: "eligible", event: third }).status).toBe(
      "attempted",
    );
    expect(observer.observe({ kind: "eligible", event: first }).status).toBe(
      "attempted",
    );
    expect(sink).toHaveBeenCalledTimes(4);
  });

  it("keeps recovery on one identity and a terminal retry on a new identity", () => {
    const sink = vi.fn();
    const observer = createPrivateConversationShadowComparisonObserver({
      maxRetainedIdentities: 4,
      sink,
    });
    const original = buildEquivalent({ operationId: operationOne });
    const crashRecovery = buildEquivalent({ operationId: operationOne });
    const terminalRetry = buildEquivalent({ operationId: operationFour });

    expect(observer.observe({ kind: "eligible", event: original }).status).toBe(
      "attempted",
    );
    expect(
      observer.observe({ kind: "eligible", event: crashRecovery }).status,
    ).toBe("duplicate_collapsed");
    expect(
      observer.observe({ kind: "eligible", event: terminalRetry }).status,
    ).toBe("attempted");
    expect(sink).toHaveBeenCalledTimes(2);
  });

  it("suppresses replay readback and rejects invalid events without a sink call", () => {
    const sink = vi.fn();
    const observer = createPrivateConversationShadowComparisonObserver({
      maxRetainedIdentities: 2,
      sink,
    });

    expect(observer.observe({ kind: "replay_readback" })).toEqual({
      status: "replay_suppressed",
    });
    expect(
      observer.observe({ kind: "replay_readback", event: buildEquivalent() }),
    ).toEqual({
      status: "invalid_event",
    });
    expect(observer.observe({ kind: "eligible", rawText: "private" })).toEqual({
      status: "invalid_event",
    });
    expect(sink).not.toHaveBeenCalled();
  });

  it("isolates synchronous and asynchronous sink failures", async () => {
    const syncObserver = createPrivateConversationShadowComparisonObserver({
      maxRetainedIdentities: 2,
      sink: () => {
        throw new Error("fictional sink failure");
      },
    });
    const asyncObserver = createPrivateConversationShadowComparisonObserver({
      maxRetainedIdentities: 2,
      sink: () => Promise.reject(new Error("fictional async sink failure")),
    });
    const syncEvent = buildEquivalent({ operationId: operationOne });
    const asyncEvent = buildEquivalent({ operationId: operationTwo });

    expect(
      syncObserver.observe({ kind: "eligible", event: syncEvent }),
    ).toEqual({
      status: "delivery_unknown",
    });
    expect(
      syncObserver.observe({ kind: "eligible", event: syncEvent }),
    ).toEqual({
      status: "duplicate_collapsed",
    });
    expect(
      asyncObserver.observe({ kind: "eligible", event: asyncEvent }),
    ).toEqual({
      status: "attempted",
    });
    await Promise.resolve();
  });

  it.each([0, -1, 1.5, 4_097])(
    "rejects an unsafe retention bound: %s",
    (maxRetainedIdentities) => {
      expect(() =>
        createPrivateConversationShadowComparisonObserver({
          maxRetainedIdentities,
          sink: vi.fn(),
        }),
      ).toThrow();
    },
  );

  it("has no production sink, logger, metric, trace, or runtime consumer", () => {
    const comparisonPath =
      "src/server/ai/contracts/model-input-vnext-shadow-comparison.ts";
    const observerPath =
      "src/server/ai/contracts/model-input-vnext-shadow-observer.ts";
    const comparisonSource = readFileSync(
      resolve(process.cwd(), comparisonPath),
      "utf8",
    );
    const observerSource = readFileSync(
      resolve(process.cwd(), observerPath),
      "utf8",
    );
    const prohibitedSinkTerms = [
      "content-safe-logger",
      "console.",
      "metric",
      "trace",
      "opentelemetry",
    ];

    expect(
      prohibitedSinkTerms.filter((term) => observerSource.includes(term)),
    ).toEqual([]);
    expect(observerSource).not.toContain("executeModelTask");
    expect(comparisonSource).not.toContain("executeModelTask");
  });
});
