import { randomUUID } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import type {
  ModelAdapter,
  ModelProviderResult,
} from "@/server/ai/adapter/model-adapter";
import {
  createRecordedModelAdapter,
  modelExecutionReceiptSchema,
  type ModelExecutionReceipt,
  type ModelExecutionReceiptWriter,
} from "@/server/ai/runtime/model-execution-receipt";
import {
  createConfiguredModelAdapterFactory,
  createModelRuntime,
  getModelProcessingProvider,
  parseModelProvider,
} from "@/server/runtime/model-runtime";
import type { EmorapyDatabase } from "@/server/data/database";
import { decideModelInputVNextExecutionAdmission } from "@/server/ai/pipeline/model-input-vnext-execution-admission";
import { EnvironmentConfigurationError } from "@/server/config/environment";
import { modelTaskRequestFixture } from "../../fixtures/model-task-request";

function collectingWriter(receipts: ModelExecutionReceipt[]) {
  return {
    write: vi.fn(async (receipt: ModelExecutionReceipt) => {
      receipts.push(receipt);
    }),
  } satisfies ModelExecutionReceiptWriter;
}

function fixedClock() {
  return vi
    .fn<() => Date>()
    .mockReturnValueOnce(new Date("2026-07-21T00:00:00.000Z"))
    .mockReturnValue(new Date("2026-07-21T00:00:00.042Z"));
}

const openAIEnvironment = {
  MODEL_PROVIDER: "openai",
  OPENAI_API_KEY: "synthetic-test-key",
  OPENAI_CREDENTIAL_PROFILE_KEY: "openai_primary_v1",
  OPENAI_ATTESTED_ORGANIZATION: "org_synthetic",
  OPENAI_ATTESTED_PROJECT: "proj_synthetic",
  OPENAI_SAFETY_IDENTIFIER_SECRET:
    "synthetic-safety-identifier-secret-32-characters",
  OPENAI_MODEL_PRIVATE: "gpt-5.6-luna",
  OPENAI_MODEL_SHARED: "gpt-5.6-sol",
  OPENAI_REASONING_EFFORT: "high",
  OPENAI_STORE: "false",
  MODEL_TIMEOUT_MS: "30000",
};

const enforcedSourceTimeEnvironment = {
  CTX_SHARED_AI_SOURCE_TIME_MODE: "enforced",
};

describe("recorded model adapter", () => {
  it("records the current p2 selected-message Guide contract", async () => {
    const receipts: ModelExecutionReceipt[] = [];
    const request = modelTaskRequestFixture("AI-SHR-INTERVENE-001", {
      interventionVariant: "guide_selected",
    });
    const adapter = createRecordedModelAdapter({
      adapter: {
        invoke: async () => ({
          kind: "completed",
          output: { userVisibleText: "validated elsewhere" },
          returnedModel: "fake/emorapy-v0",
          latencyMs: 1,
        }),
      },
      profile: {
        provider: "fake",
        requestedModelForTask: () => "fake/emorapy-v0",
        reasoningEffortForTask: () => "none",
        store: false,
      },
      fixtureNamespace: "synthetic-runtime-test",
      writer: collectingWriter(receipts),
      now: fixedClock(),
    });

    await adapter.invoke(request, new AbortController().signal);

    expect(receipts).toHaveLength(1);
    expect(receipts[0]).toMatchObject({
      taskId: "AI-SHR-INTERVENE-001",
      taskVersion: "2.0.0",
      promptVersion: "p2",
      schemaVersion: "2",
      resultClass: "completed",
    });
  });

  it("rejects any content-bearing receipt field", () => {
    const request = modelTaskRequestFixture("AI-PRI-REFLECT-001");
    expect(() =>
      modelExecutionReceiptSchema.parse({
        receiptId: randomUUID(),
        operationId: request.operationId,
        taskId: request.taskId,
        taskVersion: request.taskVersion,
        promptVersion: request.promptVersion,
        schemaVersion: request.schemaVersion,
        provider: "fake",
        requestedModel: "fake/emorapy-v0",
        returnedModel: "fake/emorapy-v0",
        reasoningEffort: "none",
        store: false,
        attemptNumber: 1,
        maxOutputTokens: 1_200,
        resultClass: "completed",
        failureKind: null,
        latencyMs: 1,
        retryAfterMs: null,
        inputTokens: 0,
        cachedInputTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 0,
        reasoningTokens: 0,
        totalTokens: 0,
        createdAt: new Date(),
        fixtureNamespace: "synthetic-runtime-test",
        content: "must be rejected",
      }),
    ).toThrow();
  });

  it.each([
    { resultClass: "timeout", returnedModel: null, failureKind: null },
    { inputTokens: 1, cachedInputTokens: null },
  ])("rejects an inconsistent receipt shape", (override) => {
    const request = modelTaskRequestFixture("AI-PRI-REFLECT-001");
    expect(() =>
      modelExecutionReceiptSchema.parse({
        receiptId: randomUUID(),
        operationId: request.operationId,
        taskId: request.taskId,
        taskVersion: request.taskVersion,
        promptVersion: request.promptVersion,
        schemaVersion: request.schemaVersion,
        provider: "fake",
        requestedModel: "fake/emorapy-v0",
        returnedModel: "fake/emorapy-v0",
        reasoningEffort: "none",
        store: false,
        attemptNumber: 1,
        maxOutputTokens: 1_200,
        resultClass: "completed",
        failureKind: null,
        latencyMs: 1,
        retryAfterMs: null,
        inputTokens: 0,
        cachedInputTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 0,
        reasoningTokens: 0,
        totalTokens: 0,
        createdAt: new Date(),
        fixtureNamespace: "synthetic-runtime-test",
        ...override,
      }),
    ).toThrow();
  });

  it.each([
    [
      "completed",
      {
        kind: "completed",
        output: { userVisibleText: "must not enter receipt" },
        returnedModel: "fake/emorapy-v0",
        latencyMs: 12,
        usage: {
          inputTokens: 1,
          cachedInputTokens: 0,
          cacheWriteTokens: 0,
          outputTokens: 2,
          reasoningTokens: 0,
          totalTokens: 3,
        },
      },
      null,
    ],
    [
      "refusal",
      { kind: "refusal", reasonCode: "provider_refusal" },
      "provider_refusal",
    ],
    [
      "incomplete",
      { kind: "incomplete", reasonCode: "content_filter" },
      "content_filter",
    ],
    ["timeout", { kind: "timeout" }, "timeout"],
    [
      "rate_limited",
      { kind: "rate_limited", retryAfterMs: 1_000 },
      "rate_limited",
    ],
    [
      "provider_error",
      {
        kind: "provider_error",
        reasonCode: "provider_delivery_unknown",
        retryable: false,
        providerRequestId: "req_synthetic",
      },
      "provider_delivery_unknown",
    ],
  ] as const)(
    "writes one content-safe %s receipt",
    async (resultClass, providerResult, failureKind) => {
      const receipts: ModelExecutionReceipt[] = [];
      const request = modelTaskRequestFixture("AI-PRI-REFLECT-001");
      const adapter = createRecordedModelAdapter({
        adapter: {
          invoke: async () => providerResult as ModelProviderResult,
        },
        profile: {
          provider: "fake",
          requestedModelForTask: () => "fake/emorapy-v0",
          reasoningEffortForTask: () => "none",
          store: false,
        },
        fixtureNamespace: "synthetic-runtime-test",
        writer: collectingWriter(receipts),
        now: fixedClock(),
      });

      await adapter.invoke(request, new AbortController().signal);

      expect(receipts).toHaveLength(1);
      expect(receipts[0]).toMatchObject({
        receiptId: expect.any(String),
        operationId: request.operationId,
        taskId: request.taskId,
        provider: "fake",
        requestedModel: "fake/emorapy-v0",
        reasoningEffort: "none",
        store: false,
        attemptNumber: 1,
        maxOutputTokens: 1_200,
        resultClass,
        failureKind,
        providerRequestId:
          resultClass === "provider_error" ? "req_synthetic" : null,
        latencyMs: 42,
        fixtureNamespace: "synthetic-runtime-test",
      });
      expect(JSON.stringify(receipts[0])).not.toContain(
        "Synthetic missed-dinner fixture content.",
      );
      expect(receipts[0]).not.toHaveProperty("principalScope");
      expect(receipts[0]).not.toHaveProperty("sourceId");
      expect(receipts[0]).not.toHaveProperty("output");
    },
  );

  it("records known completion metadata separately from an invalid product result", async () => {
    const receipts: ModelExecutionReceipt[] = [];
    const request = modelTaskRequestFixture("AI-SHR-CONVERSE-001");
    const completedResponseMetadata = {
      returnedModel: "gpt-5.6-sol",
      providerRequestId: "req_synthetic_completed_rejection",
      usage: {
        inputTokens: 120,
        cachedInputTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 40,
        reasoningTokens: 4,
        totalTokens: 160,
      },
    };
    const adapter = createRecordedModelAdapter({
      adapter: {
        invoke: async () => ({
          kind: "provider_error",
          reasonCode: "provider_invalid_response",
          retryable: false,
          providerRequestId: completedResponseMetadata.providerRequestId,
          completedResponseMetadata,
        }),
      },
      profile: {
        provider: "openai",
        requestedModelForTask: () => "gpt-5.6-sol",
        reasoningEffortForTask: () => "medium",
        store: false,
      },
      fixtureNamespace: "synthetic-runtime-test",
      writer: collectingWriter(receipts),
      now: fixedClock(),
    });

    const result = await adapter.invoke(request, new AbortController().signal);

    expect(result).toMatchObject({
      kind: "provider_error",
      reasonCode: "provider_invalid_response",
      retryable: false,
    });
    expect(receipts).toHaveLength(1);
    expect(receipts[0]).toMatchObject({
      resultClass: "completed",
      failureKind: null,
      returnedModel: completedResponseMetadata.returnedModel,
      providerRequestId: completedResponseMetadata.providerRequestId,
      inputTokens: 120,
      cachedInputTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 40,
      reasoningTokens: 4,
      totalTokens: 160,
    });
    expect(receipts[0]).not.toHaveProperty("output");
    expect(receipts[0]).not.toHaveProperty("content");
  });

  it("records a sanitized provider error and rethrows no raw detail", async () => {
    const receipts: ModelExecutionReceipt[] = [];
    const adapter = createRecordedModelAdapter({
      adapter: {
        invoke: async () => {
          throw new Error("raw provider detail");
        },
      },
      profile: {
        provider: "openai",
        requestedModelForTask: () => "gpt-5.6-sol",
        reasoningEffortForTask: () => "medium",
        store: false,
      },
      fixtureNamespace: "synthetic-runtime-test",
      writer: collectingWriter(receipts),
      now: fixedClock(),
    });

    await expect(
      adapter.invoke(
        modelTaskRequestFixture("AI-PRI-REFLECT-001"),
        new AbortController().signal,
      ),
    ).rejects.toThrow("Model provider request failed.");
    expect(receipts[0]).toMatchObject({
      resultClass: "provider_error",
      failureKind: "provider_error",
      attemptNumber: 1,
      maxOutputTokens: 1_200,
    });
    expect(JSON.stringify(receipts)).not.toContain("raw provider detail");
  });

  it("never returns completed output when receipt persistence fails", async () => {
    const adapter = createRecordedModelAdapter({
      adapter: {
        invoke: async () => ({
          kind: "completed",
          output: { userVisibleText: "withhold me" },
          returnedModel: "fake/emorapy-v0",
          latencyMs: 1,
        }),
      },
      profile: {
        provider: "fake",
        requestedModelForTask: () => "fake/emorapy-v0",
        reasoningEffortForTask: () => "none",
        store: false,
      },
      fixtureNamespace: "synthetic-runtime-test",
      writer: {
        write: async () => {
          throw new Error("raw database detail");
        },
      },
    });

    await expect(
      adapter.invoke(
        modelTaskRequestFixture("AI-PRI-REFLECT-001"),
        new AbortController().signal,
      ),
    ).rejects.toThrow("Model execution receipt could not be persisted.");
  });

  it("records the registered Agreement escalation as a distinct attempt", async () => {
    const receipts: ModelExecutionReceipt[] = [];
    const request = modelTaskRequestFixture("AI-SHR-AGREEMENT-001");
    const adapter = createRecordedModelAdapter({
      adapter: {
        invoke: async () => ({
          kind: "completed",
          output: {},
          returnedModel: "gpt-5.6-sol",
          latencyMs: 1,
        }),
      },
      profile: {
        provider: "openai",
        requestedModelForTask: () => "gpt-5.6-sol",
        reasoningEffortForTask: () => "medium",
        store: false,
      },
      fixtureNamespace: "synthetic-runtime-test",
      writer: collectingWriter(receipts),
    });

    await adapter.invoke(request, new AbortController().signal);
    await adapter.invoke(request, new AbortController().signal, {
      attemptNumber: 2,
      maxOutputTokens: 2_000,
    });

    expect(receipts).toHaveLength(2);
    expect(
      receipts.map(({ attemptNumber, maxOutputTokens }) => ({
        attemptNumber,
        maxOutputTokens,
      })),
    ).toEqual([
      { attemptNumber: 1, maxOutputTokens: 1_400 },
      { attemptNumber: 2, maxOutputTokens: 2_000 },
    ]);
  });
});

describe("configured model adapter factory", () => {
  it.each([
    [undefined, "allowed"],
    ["disabled", "allowed"],
    ["shadow", "allowed"],
    ["enforced", "unsupported_enforced"],
  ] as const)(
    "projects CTX_MODEL_INPUT_VNEXT_MODE=%s into common runtime admission",
    (mode, expected) => {
      const runtime = createModelRuntime({
        database: {} as EmorapyDatabase,
        fixtureNamespace: "synthetic-runtime-test",
        environment: mode ? { CTX_MODEL_INPUT_VNEXT_MODE: mode } : {},
      });

      expect(runtime.modelInputVNextExecutionAdmission.mode).toBe(
        mode ?? "disabled",
      );
      expect(
        decideModelInputVNextExecutionAdmission(
          runtime.modelInputVNextExecutionAdmission,
        ),
      ).toBe(expected);
    },
  );

  it("derives a disclosure provider only from a complete runtime configuration", () => {
    expect(getModelProcessingProvider({})).toBe("fake");
    expect(getModelProcessingProvider(openAIEnvironment)).toBe("openai");
    expect(() =>
      getModelProcessingProvider({ MODEL_PROVIDER: "openai" }),
    ).toThrow(EnvironmentConfigurationError);
  });

  it("defaults to deterministic fake without reading OpenAI configuration", async () => {
    const receipts: ModelExecutionReceipt[] = [];
    const factory = createConfiguredModelAdapterFactory({
      environment: {},
      fixtureNamespace: "synthetic-runtime-test",
      writer: collectingWriter(receipts),
    });

    const result = await factory("timeout").invoke(
      modelTaskRequestFixture("AI-PRI-REFLECT-001"),
      new AbortController().signal,
    );

    expect(parseModelProvider({})).toBe("fake");
    expect(result).toEqual({ kind: "timeout" });
    expect(receipts[0]).toMatchObject({
      provider: "fake",
      resultClass: "timeout",
    });
  });

  it("fails closed when explicit OpenAI mode is incomplete", () => {
    expect(() =>
      createConfiguredModelAdapterFactory({
        environment: { MODEL_PROVIDER: "openai" },
        fixtureNamespace: "synthetic-runtime-test",
        writer: collectingWriter([]),
      }),
    ).toThrow(EnvironmentConfigurationError);
  });

  it("[EMO-CTX-EVAL-064][EMO-CTX-EVAL-070] records isolated Luna-High Private routing", async () => {
    const receipts: ModelExecutionReceipt[] = [];
    const invoke = vi.fn<ModelAdapter["invoke"]>(async () => ({
      kind: "completed",
      output: {},
      returnedModel: "gpt-5.6-luna",
      latencyMs: 1,
    }));
    const factory = createConfiguredModelAdapterFactory({
      environment: {
        ...openAIEnvironment,
        ...enforcedSourceTimeEnvironment,
      },
      fixtureNamespace: "synthetic-runtime-test",
      writer: collectingWriter(receipts),
      openAIAdapter: { invoke },
    });

    await factory("success").invoke(
      modelTaskRequestFixture("AI-PRI-REFLECT-001"),
      new AbortController().signal,
    );

    expect(invoke).toHaveBeenCalledOnce();
    expect(receipts[0]).toMatchObject({
      provider: "openai",
      requestedModel: "gpt-5.6-luna",
      reasoningEffort: "high",
      store: false,
    });
  });

  it.each(["AI-SHR-FRAME-001", "AI-SHR-AGREEMENT-001"] as const)(
    "blocks OpenAI handoff for %s until CTX-FND-002 is integrated",
    async (taskId) => {
      const receipts: ModelExecutionReceipt[] = [];
      const invoke = vi.fn<ModelAdapter["invoke"]>();
      const factory = createConfiguredModelAdapterFactory({
        environment: {
          ...openAIEnvironment,
          ...enforcedSourceTimeEnvironment,
        },
        fixtureNamespace: "synthetic-runtime-test",
        writer: collectingWriter(receipts),
        openAIAdapter: { invoke },
      });

      await expect(
        factory("success").invoke(
          modelTaskRequestFixture(taskId),
          new AbortController().signal,
        ),
      ).rejects.toThrow("Model provider request failed.");

      expect(invoke).not.toHaveBeenCalled();
      expect(receipts[0]).toMatchObject({
        provider: "openai",
        requestedModel: "gpt-5.6-sol",
        resultClass: "provider_error",
      });
    },
  );

  it("defaults all Shared fake execution to off before adapter invocation", async () => {
    const receipts: ModelExecutionReceipt[] = [];
    const factory = createConfiguredModelAdapterFactory({
      environment: {},
      fixtureNamespace: "synthetic-runtime-test",
      writer: collectingWriter(receipts),
    });

    await expect(
      factory("success").invoke(
        modelTaskRequestFixture("AI-SHR-FRAME-001"),
        new AbortController().signal,
      ),
    ).rejects.toThrow("Model provider request failed.");
    expect(receipts[0]).toMatchObject({
      provider: "fake",
      resultClass: "provider_error",
    });
  });

  it("rejects fake failure fixtures in OpenAI mode before invocation and records the failure", async () => {
    const receipts: ModelExecutionReceipt[] = [];
    const invoke = vi.fn<ModelAdapter["invoke"]>();
    const factory = createConfiguredModelAdapterFactory({
      environment: openAIEnvironment,
      fixtureNamespace: "synthetic-runtime-test",
      writer: collectingWriter(receipts),
      openAIAdapter: { invoke },
    });

    await expect(
      factory("invalid_schema").invoke(
        modelTaskRequestFixture("AI-PRI-REFLECT-001"),
        new AbortController().signal,
      ),
    ).rejects.toThrow("Model provider request failed.");
    expect(receipts[0]).toMatchObject({
      provider: "openai",
      resultClass: "provider_error",
      failureKind: "provider_error",
    });
    expect(JSON.stringify(receipts)).not.toContain(
      "Live model mode does not accept fake failure fixtures.",
    );
    expect(invoke).not.toHaveBeenCalled();
  });
});
