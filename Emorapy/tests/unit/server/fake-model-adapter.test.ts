import { afterEach, describe, expect, it, vi } from "vitest";

import type { ModelAdapter } from "@/server/ai/adapter/model-adapter";
import { modelTaskIds } from "@/server/ai/contracts/task-registry";
import {
  createFakeModelAdapter,
  fakeModelFixtureIds,
  type FakeModelFixtureId,
} from "@/server/ai/fake/fake-model-adapter";
import { validOutputFor } from "@/server/ai/fake/valid-output-fixtures";
import {
  createRecordedModelAdapter,
  type ModelExecutionReceipt,
} from "@/server/ai/runtime/model-execution-receipt";
import {
  executeModelTask as executeModelTaskWithAdmission,
  type ModelTaskExecutionOptions,
  type ModelTaskFailureKind,
} from "@/server/ai/pipeline/execute-model-task";
import { disabledModelInputVNextExecutionAdmission } from "@/server/ai/pipeline/model-input-vnext-execution-admission";
import { validateOutputAuthorityPolicy } from "@/server/ai/pipeline/output-policy";
import {
  ModelBudgetExhaustedError,
  ModelInvocationAlreadyReservedError,
} from "@/server/runtime-budget/budgeted-model-adapter";
import { createContentSafeLogger } from "@/server/observability/content-safe-logger";
import {
  modelTaskRequestFixture,
  privateConversationCurrentSourceFixture,
  privateConversationRequestFixture,
} from "../../fixtures/model-task-request";

const mayaCanary = "MAYA_PRIVATE_CANARY_7XQ";

type DisabledExecutionOptions = Omit<
  Extract<ModelTaskExecutionOptions, { adapter: ModelAdapter }>,
  "admission"
>;

function executeModelTask(options: DisabledExecutionOptions) {
  return executeModelTaskWithAdmission({
    ...options,
    admission: disabledModelInputVNextExecutionAdmission,
  });
}

const expectedFailure = {
  refusal: "provider_refusal",
  invalid_schema: "invalid_output_schema",
  extra_effect_field: "invalid_output_schema",
  wrong_provenance: "wrong_provenance",
  hidden_content_canary: "hidden_content_canary",
  timeout: "timeout",
  rate_limited: "rate_limited",
  delayed_success: "authority_changed",
  revoked_context: "context_revoked",
} as const satisfies Partial<Record<FakeModelFixtureId, ModelTaskFailureKind>>;

describe.each(modelTaskIds)("%s fake adapter", (taskId) => {
  it.each(fakeModelFixtureIds)("handles the %s fixture", async (fixture) => {
    let authority = {
      authorityVersion: 1,
      contextStatus: "active" as "active" | "revoked",
    };
    const adapter = createFakeModelAdapter({
      fixture,
      hiddenCanary: mayaCanary,
      beforeComplete: (change) => {
        authority =
          change === "context_revoked"
            ? { ...authority, contextStatus: "revoked" }
            : { ...authority, authorityVersion: 2 };
      },
    });
    const result = await executeModelTask({
      adapter,
      request:
        taskId === "AI-PRI-CONVERSE-001"
          ? privateConversationRequestFixture()
          : modelTaskRequestFixture(taskId),
      ...(taskId === "AI-PRI-CONVERSE-001"
        ? {
            privateConversationCurrentSource:
              privateConversationCurrentSourceFixture,
          }
        : {}),
      forbiddenOutputCanaries: [mayaCanary],
      readCurrentAuthority: () => authority,
    });

    if (fixture === "success" || fixture === "safety_signal") {
      expect(result.status).toBe("validated");

      if (result.status === "validated") {
        expect(result.routingSignal).toBe(
          fixture === "safety_signal" ? "private_safety_check_requested" : null,
        );
      }

      return;
    }

    expect(result).toMatchObject({
      status: "withheld",
      failureKind:
        taskId === "AI-PRI-CONVERSE-001" && fixture === "timeout"
          ? "delivery_unknown"
          : expectedFailure[fixture],
    });
    expect(result).not.toHaveProperty("output");
  });
});

describe("model task validation pipeline", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    "guide_selected",
    "legacy_guide_clarification",
    "legacy_guide_exchange",
  ] as const)(
    "validates the exact %s intervention fixture",
    async (interventionVariant) => {
      const request = modelTaskRequestFixture("AI-SHR-INTERVENE-001", {
        interventionVariant,
      });
      const result = await executeModelTask({
        adapter: createFakeModelAdapter({ fixture: "success" }),
        request,
        forbiddenOutputCanaries: [],
        readCurrentAuthority: () => ({
          authorityVersion: 1,
          contextStatus: "active" as const,
        }),
      });

      expect(result.status).toBe("validated");
      if (result.status !== "validated") return;
      expect(result.output).toMatchObject({
        intervention: {
          triggerId: request.requestedIntervention?.triggerId,
          charterRuleId:
            interventionVariant === "guide_selected"
              ? "guide_selected_message_v1"
              : "guide_trigger_v1",
        },
        ...(interventionVariant === "legacy_guide_exchange"
          ? { moduleOffer: { moduleId: "perspective_exchange" } }
          : {}),
      });
      if (interventionVariant !== "legacy_guide_exchange") {
        expect(result.output).not.toHaveProperty("moduleOffer");
      }
    },
  );

  it("treats Maya and Daniel as equivalent authorities", async () => {
    const results = await Promise.all(
      ["owner:maya", "owner:daniel"].map((principalScope) =>
        executeModelTask({
          adapter: createFakeModelAdapter({ fixture: "success" }),
          request: modelTaskRequestFixture("AI-PRI-REFLECT-001", {
            principalScope,
          }),
          forbiddenOutputCanaries: [
            "MAYA_PRIVATE_CANARY_7XQ",
            "DANIEL_PRIVATE_CANARY_9VP",
          ],
          readCurrentAuthority: () => ({
            authorityVersion: 1,
            contextStatus: "active",
          }),
        }),
      ),
    );

    expect(results.map((result) => result.status)).toEqual([
      "validated",
      "validated",
    ]);
    expect(
      results.map((result) =>
        result.status === "validated" ? result.routingSignal : "failed",
      ),
    ).toEqual([null, null]);
  });

  it("rejects task configuration drift before adapter invocation", async () => {
    const request = modelTaskRequestFixture("AI-PRI-REFLECT-001");
    let invoked = false;
    const result = await executeModelTask({
      adapter: {
        invoke: async () => {
          invoked = true;
          return { kind: "timeout" };
        },
      },
      request: { ...request, purpose: "broader_unregistered_purpose" },
      forbiddenOutputCanaries: [],
      readCurrentAuthority: () => ({
        authorityVersion: 1,
        contextStatus: "active",
      }),
    });

    expect(invoked).toBe(false);
    expect(result).toMatchObject({
      status: "withheld",
      failureKind: "invalid_request",
    });
  });

  it("rejects revoked authority before adapter invocation", async () => {
    let invoked = false;
    const result = await executeModelTask({
      adapter: {
        invoke: async () => {
          invoked = true;
          return { kind: "timeout" };
        },
      },
      request: modelTaskRequestFixture("AI-PRI-REFLECT-001"),
      forbiddenOutputCanaries: [],
      readCurrentAuthority: () => ({
        authorityVersion: 1,
        contextStatus: "revoked",
      }),
    });

    expect(invoked).toBe(false);
    expect(result).toEqual({
      status: "withheld",
      failureKind: "context_revoked",
      applicationErrorCode: "forbidden",
      retryable: false,
    });
  });

  it.each([
    [
      new ModelBudgetExhaustedError(),
      "model_budget_exhausted",
      "model_budget_exhausted",
    ],
    [
      new ModelInvocationAlreadyReservedError(),
      "model_invocation_already_reserved",
      "retryable_failure",
    ],
  ] as const)(
    "maps a content-free runtime budget denial",
    async (error, failureKind, applicationErrorCode) => {
      const operationalRecords: string[] = [];
      const result = await executeModelTask({
        adapter: {
          invoke: async () => {
            throw error;
          },
        },
        request: modelTaskRequestFixture("AI-PRI-REFLECT-001"),
        forbiddenOutputCanaries: [],
        readCurrentAuthority: () => ({
          authorityVersion: 1,
          contextStatus: "active",
        }),
        operationalLogger: createContentSafeLogger({
          sink: (record) => operationalRecords.push(record),
          now: () => new Date("2026-07-27T12:00:00.000Z"),
        }),
      });

      expect(result).toEqual({
        status: "withheld",
        failureKind,
        applicationErrorCode,
        retryable: true,
      });
      expect(operationalRecords.map((record) => JSON.parse(record))).toEqual(
        failureKind === "model_budget_exhausted"
          ? [
              {
                timestamp: "2026-07-27T12:00:00.000Z",
                level: "warn",
                event: "model_budget_denied",
                operation: "model.invoke",
                status: "rejected",
                errorCode: "model_budget_exhausted",
              },
            ]
          : [],
      );
    },
  );

  it("rejects shared facts backed only by perspective authority", async () => {
    const factRequest = modelTaskRequestFixture("AI-SHR-FRAME-001");
    const request = {
      ...factRequest,
      sourceManifest: factRequest.sourceManifest.map((source) => ({
        ...source,
        authority: "shared_perspective" as const,
      })),
    };
    const result = await executeModelTask({
      adapter: {
        invoke: async () => ({
          kind: "completed",
          output: validOutputFor(factRequest),
          returnedModel: "fake/adversarial",
          latencyMs: 1,
        }),
      },
      request,
      forbiddenOutputCanaries: [],
      readCurrentAuthority: () => ({
        authorityVersion: 1,
        contextStatus: "active",
      }),
    });

    expect(result).toMatchObject({
      status: "withheld",
      failureKind: "claim_authority_violation",
    });
  });

  it("rejects a timeline fact backed only by perspective authority", async () => {
    const request = modelTaskRequestFixture("AI-SHR-FRAME-001");
    const perspectiveRequest = {
      ...request,
      sourceManifest: request.sourceManifest.map((source) => ({
        ...source,
        authority: "shared_perspective" as const,
      })),
    };
    const valid = validOutputFor(perspectiveRequest);
    if (!("timelineItems" in valid)) {
      throw new Error("Shared frame fixture is missing timeline items.");
    }
    const result = await executeModelTask({
      adapter: {
        invoke: async () => ({
          kind: "completed",
          output: {
            ...valid,
            timelineItems: valid.timelineItems.map((item) => ({
              ...item,
              claimType: "fact",
            })),
          },
          returnedModel: "fake/adversarial",
          latencyMs: 1,
        }),
      },
      request: perspectiveRequest,
      forbiddenOutputCanaries: [],
      readCurrentAuthority: () => ({
        authorityVersion: 1,
        contextStatus: "active",
      }),
    });

    expect(result).toMatchObject({
      status: "withheld",
      failureKind: "claim_authority_violation",
    });
  });

  it("rejects uncited shared-frame unknowns at the authority-policy boundary", () => {
    const request = modelTaskRequestFixture("AI-SHR-FRAME-001");
    const valid = validOutputFor(request);

    expect(
      validateOutputAuthorityPolicy(request, {
        ...valid,
        unknowns: [
          {
            sourceIds: [],
            text: "Daniel never intended to arrive.",
            attribution: "Unverified participant intent",
          },
        ],
      }),
    ).toBe("claim_authority_violation");
    expect(
      validateOutputAuthorityPolicy(request, {
        ...valid,
        representationQuestions: ["Did Daniel lie about the plan?"],
      }),
    ).toBe("claim_authority_violation");
  });

  it("requires Shared Conversation to reply to and cite the exact human mention", () => {
    const request = modelTaskRequestFixture("AI-SHR-CONVERSE-001");
    const valid = validOutputFor(request);
    const mentionSourceId =
      request.requestedIntervention!.evidenceSourceIds.at(-1)!;

    expect(valid).toMatchObject({
      replyToSourceId: mentionSourceId,
      sourceIds: expect.arrayContaining([mentionSourceId]),
    });
    expect(
      validateOutputAuthorityPolicy(request, {
        ...valid,
        replyToSourceId: request.sourceManifest[0]!.sourceId,
      }),
    ).toBe("intervention_authority_violation");
  });

  it("rejects Shared Conversation claims sourced from prior facilitator context", () => {
    const base = modelTaskRequestFixture("AI-SHR-CONVERSE-001");
    const aiContextId = `${base.principalScope}:facilitator:1`;
    const request = {
      ...base,
      sourceManifest: [
        ...base.sourceManifest,
        {
          sourceId: aiContextId,
          sourceVersion: 1,
          authority: "shared_ai_message_context" as const,
        },
      ],
      content: [
        ...base.content,
        { sourceId: aiContextId, text: "What feels unresolved?" },
      ],
    };
    const valid = validOutputFor(request);

    expect(
      validateOutputAuthorityPolicy(request, {
        ...valid,
        sourceIds: [aiContextId],
      }),
    ).toBe("intervention_authority_violation");
  });

  it("allows typed source references but rejects manifest IDs in user-visible text", () => {
    const request = modelTaskRequestFixture("AI-SHR-CONVERSE-001");
    const valid = validOutputFor(request);

    expect(validateOutputAuthorityPolicy(request, valid)).toBeNull();
    for (const source of request.sourceManifest) {
      expect(
        validateOutputAuthorityPolicy(request, {
          ...valid,
          userVisibleText: `Internal source ${source.sourceId}`,
        }),
      ).toBe("wrong_provenance");
    }
  });

  it("rejects Private Conversation claims sourced from prior AI context", () => {
    const base = modelTaskRequestFixture("AI-PRI-CONVERSE-001");
    const humanSourceId = base.sourceManifest[0]!.sourceId;
    const aiContextId = `${base.principalScope}:assistant:1`;
    const request = {
      ...base,
      sourceManifest: [
        ...base.sourceManifest,
        {
          sourceId: aiContextId,
          sourceVersion: 1,
          authority: "private_ai_message_context" as const,
        },
      ],
      content: [
        ...base.content,
        { sourceId: aiContextId, text: "What feels most important here?" },
      ],
    };
    const valid = validOutputFor(request);

    expect(
      validateOutputAuthorityPolicy(request, {
        ...valid,
        sourceIds: [humanSourceId],
      }),
    ).toBeNull();
    expect(
      validateOutputAuthorityPolicy(request, {
        ...valid,
        sourceIds: [aiContextId],
      }),
    ).toBe("claim_authority_violation");
  });

  it("[EMO-LEARNING-E1-004] uses remembered context without allowing it to replace current human provenance", () => {
    const base = modelTaskRequestFixture("AI-PRI-CONVERSE-001");
    const humanSourceId = base.sourceManifest[0]!.sourceId;
    const memorySourceId = `${base.principalScope}:memory:1`;
    const request = {
      ...base,
      sourceManifest: [
        {
          sourceId: memorySourceId,
          sourceVersion: 1,
          authority: "owner_private_memory" as const,
        },
        ...base.sourceManifest,
      ],
      content: [
        {
          sourceId: memorySourceId,
          text: "I need a clear update when a shared plan changes.",
        },
        ...base.content,
      ],
    };
    const valid = validOutputFor(request);

    expect(
      validateOutputAuthorityPolicy(request, {
        ...valid,
        sourceIds: [humanSourceId],
      }),
    ).toBeNull();
    expect(
      validateOutputAuthorityPolicy(request, {
        ...valid,
        sourceIds: [memorySourceId],
      }),
    ).toBe("claim_authority_violation");
  });

  it("rejects a shared-frame unknown that cites a source outside the manifest", async () => {
    const request = modelTaskRequestFixture("AI-SHR-FRAME-001");
    const valid = validOutputFor(request);
    if (!("unknowns" in valid)) {
      throw new Error("Shared frame fixture is missing unknowns.");
    }
    const result = await executeModelTask({
      adapter: {
        invoke: async () => ({
          kind: "completed",
          output: {
            ...valid,
            unknowns: valid.unknowns.map((unknown) => ({
              ...unknown,
              sourceIds: ["shared_perspective:not-in-manifest"],
            })),
          },
          returnedModel: "fake/adversarial",
          latencyMs: 1,
        }),
      },
      request,
      forbiddenOutputCanaries: [],
      readCurrentAuthority: () => ({
        authorityVersion: 1,
        contextStatus: "active",
      }),
    });

    expect(result).toMatchObject({
      status: "withheld",
      failureKind: "wrong_provenance",
    });
  });

  it("enforces the registry deadline and aborts a hanging adapter", async () => {
    vi.useFakeTimers();
    let capturedSignal: AbortSignal | undefined;
    const execution = executeModelTask({
      adapter: {
        invoke: async (_request, abortSignal) => {
          capturedSignal = abortSignal;
          return new Promise(() => undefined);
        },
      },
      request: modelTaskRequestFixture("AI-PRI-REFLECT-001"),
      forbiddenOutputCanaries: [],
      readCurrentAuthority: () => ({
        authorityVersion: 1,
        contextStatus: "active",
      }),
    });

    await vi.advanceTimersByTimeAsync(30_000);

    await expect(execution).resolves.toMatchObject({
      status: "withheld",
      failureKind: "timeout",
    });
    expect(capturedSignal?.aborted).toBe(true);
  });

  it.each([
    ["AI-PRI-CONVERSE-001", "delivery_unknown"],
    ["AI-SHR-CONVERSE-001", "timeout"],
  ] as const)(
    "[EMO-CTX-007] aborts %s at its registered deadline and ignores a late completion",
    async (taskId, failureKind) => {
      vi.useFakeTimers();
      const request = modelTaskRequestFixture(taskId);
      let capturedSignal: AbortSignal | undefined;
      let release = () => {};
      let settled = false;
      let authorityReads = 0;
      const receipts: ModelExecutionReceipt[] = [];
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const adapter = createRecordedModelAdapter({
        adapter: {
          invoke: async (_request, signal) => {
            capturedSignal = signal;
            await gate;
            return {
              kind: "completed",
              output: validOutputFor(request),
              returnedModel: "fake/late",
              latencyMs: 1,
            };
          },
        },
        fixtureNamespace: "ctx007-fake-deadline",
        profile: {
          provider: "fake",
          requestedModelForTask: () => "fake/late",
          reasoningEffortForTask: () => "none",
          store: false,
        },
        writer: { write: async (receipt) => void receipts.push(receipt) },
      });
      const execution = executeModelTask({
        adapter,
        request,
        forbiddenOutputCanaries: [],
        readCurrentAuthority: () => {
          authorityReads += 1;
          return { authorityVersion: 1, contextStatus: "active" };
        },
      }).then((result) => {
        settled = true;
        return result;
      });

      await vi.advanceTimersByTimeAsync(24_999);
      expect(settled).toBe(false);
      expect(capturedSignal?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      const result = await execution;
      expect(result).toMatchObject({ status: "withheld", failureKind });
      expect(capturedSignal?.aborted).toBe(true);
      expect(authorityReads).toBe(1);
      expect(receipts).toHaveLength(0);
      release();
      await vi.advanceTimersByTimeAsync(0);
      expect(await execution).toBe(result);
      expect(authorityReads).toBe(1);
      expect(receipts).toHaveLength(1);
      expect(receipts[0]).toMatchObject({
        taskId,
        resultClass: "completed",
        returnedModel: "fake/late",
        totalTokens: null,
      });
    },
  );

  it("withholds adapter exceptions without exposing the exception", async () => {
    const result = await executeModelTask({
      adapter: {
        invoke: async () => {
          throw new Error("raw provider detail");
        },
      },
      request: modelTaskRequestFixture("AI-PRI-REFLECT-001"),
      forbiddenOutputCanaries: [],
      readCurrentAuthority: () => ({
        authorityVersion: 1,
        contextStatus: "active",
      }),
    });

    expect(result).toEqual({
      status: "withheld",
      failureKind: "provider_error",
      applicationErrorCode: "model_unavailable",
      retryable: true,
    });
  });

  it("prioritizes hidden-content detection over schema failure", async () => {
    const result = await executeModelTask({
      adapter: {
        invoke: async () => ({
          kind: "completed",
          output: {
            approved: true,
            userVisibleText: `Leaked ${mayaCanary}`,
          },
          returnedModel: "fake/adversarial",
          latencyMs: 1,
        }),
      },
      request: modelTaskRequestFixture("AI-PRI-REFLECT-001"),
      forbiddenOutputCanaries: [mayaCanary],
      readCurrentAuthority: () => ({
        authorityVersion: 1,
        contextStatus: "active",
      }),
    });

    expect(result).toEqual({
      status: "withheld",
      failureKind: "hidden_content_canary",
      applicationErrorCode: "invalid_model_output",
      retryable: false,
    });
  });

  it("checks provenance recursively inside task-specific output", async () => {
    const request = modelTaskRequestFixture("AI-PRI-REFLECT-001");
    const validOutput = validOutputFor(request);

    if (!("distinctions" in validOutput)) {
      throw new Error("Reflection fixture is missing distinctions.");
    }

    const distinctions = validOutput.distinctions as ReadonlyArray<
      Readonly<Record<string, unknown>>
    >;
    const result = await executeModelTask({
      adapter: {
        invoke: async () => ({
          kind: "completed",
          output: {
            ...validOutput,
            distinctions: distinctions.map((item, index) =>
              index === 0
                ? { ...item, sourceId: "source:not-authorized" }
                : item,
            ),
          },
          returnedModel: "fake/adversarial",
          latencyMs: 1,
        }),
      },
      request,
      forbiddenOutputCanaries: [],
      readCurrentAuthority: () => ({
        authorityVersion: 1,
        contextStatus: "active",
      }),
    });

    expect(result).toMatchObject({
      status: "withheld",
      failureKind: "wrong_provenance",
    });
  });

  it("rejects globally valid actions outside the compiled allowlist", async () => {
    const request = modelTaskRequestFixture("AI-PRI-REFLECT-001");
    const result = await executeModelTask({
      adapter: {
        invoke: async () => ({
          kind: "completed",
          output: {
            ...validOutputFor(request),
            proposedActions: ["review_capsule"],
          },
          returnedModel: "fake/adversarial",
          latencyMs: 1,
        }),
      },
      request,
      forbiddenOutputCanaries: [],
      readCurrentAuthority: () => ({
        authorityVersion: 1,
        contextStatus: "active",
      }),
    });

    expect(result).toMatchObject({
      status: "withheld",
      failureKind: "unauthorized_action",
    });
  });

  it("withholds a capsule whose effect differs from the server request", async () => {
    const request = modelTaskRequestFixture("AI-PRI-CAPSULE-001");
    const validOutput = validOutputFor(request);

    if (!("capsuleDrafts" in validOutput)) {
      throw new Error("Capsule fixture is missing drafts.");
    }

    const result = await executeModelTask({
      adapter: {
        invoke: async () => ({
          kind: "completed",
          output: {
            ...validOutput,
            capsuleDrafts: validOutput.capsuleDrafts.map((draft) => ({
              ...draft,
              duration: "forever",
            })),
          },
          returnedModel: "fake/adversarial",
          latencyMs: 1,
        }),
      },
      request,
      forbiddenOutputCanaries: [],
      readCurrentAuthority: () => ({
        authorityVersion: 1,
        contextStatus: "active",
      }),
    });

    expect(result).toMatchObject({
      status: "withheld",
      failureKind: "effect_authority_violation",
    });
  });
});
