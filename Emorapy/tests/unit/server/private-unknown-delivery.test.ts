import { describe, expect, it } from "vitest";

import type { ModelProviderResult } from "@/server/ai/adapter/model-adapter";
import { executeModelTask } from "@/server/ai/pipeline/execute-model-task";
import { createRecordedModelAdapter } from "@/server/ai/runtime/model-execution-receipt";
import {
  ModelBudgetExhaustedError,
  ModelInvocationAlreadyReservedError,
} from "@/server/runtime-budget/budgeted-model-adapter";

import { modelTaskRequestFixture } from "../../fixtures/model-task-request";

function execute(result: ModelProviderResult) {
  const request = modelTaskRequestFixture("AI-PRI-CONVERSE-001");
  return executeModelTask({
    admission: { mode: "disabled" },
    adapter: { invoke: async () => result },
    request,
    forbiddenOutputCanaries: [],
    readCurrentAuthority: () => ({
      authorityVersion: request.currentState.authorityVersion,
      contextStatus: "active",
    }),
  });
}

describe("[EMO-ACTIVE-062] Private delivery classification", () => {
  it("withholds a provider response if its execution receipt cannot be written", async () => {
    let invocations = 0;
    const request = modelTaskRequestFixture("AI-PRI-CONVERSE-001");
    const adapter = createRecordedModelAdapter({
      adapter: {
        invoke: async () => {
          invocations += 1;
          return {
            kind: "completed",
            output: {},
            returnedModel: "fake/model",
            latencyMs: 1,
          };
        },
      },
      profile: {
        provider: "fake",
        requestedModelForTask: () => "fake/model",
        reasoningEffortForTask: () => "none",
        store: false,
      },
      fixtureNamespace: "unknown-recording-test",
      writer: {
        write: async () => {
          throw new Error("fictional receipt failure");
        },
      },
    });
    const result = await executeModelTask({
      admission: { mode: "disabled" },
      adapter,
      request,
      forbiddenOutputCanaries: [],
      readCurrentAuthority: () => ({
        authorityVersion: request.currentState.authorityVersion,
        contextStatus: "active",
      }),
    });
    expect(invocations).toBe(1);
    expect(result).toMatchObject({
      status: "withheld",
      failureKind: "delivery_unknown",
      retryable: false,
    });
  });

  it.each([
    [
      "an unexpected invocation exception",
      new Error("fictional transport exception"),
    ],
    ["an existing reservation", new ModelInvocationAlreadyReservedError()],
  ])("treats %s as an uncertain Private outcome", async (_label, error) => {
    const request = modelTaskRequestFixture("AI-PRI-CONVERSE-001");
    const result = await executeModelTask({
      admission: { mode: "disabled" },
      adapter: {
        invoke: async () => {
          throw error;
        },
      },
      request,
      forbiddenOutputCanaries: [],
      readCurrentAuthority: () => ({
        authorityVersion: request.currentState.authorityVersion,
        contextStatus: "active",
      }),
    });
    expect(result).toMatchObject({
      status: "withheld",
      failureKind: "delivery_unknown",
      retryable: false,
    });
  });

  it("keeps explicit pre-dispatch budget denial retryable", async () => {
    const request = modelTaskRequestFixture("AI-PRI-CONVERSE-001");
    const result = await executeModelTask({
      admission: { mode: "disabled" },
      adapter: {
        invoke: async () => {
          throw new ModelBudgetExhaustedError();
        },
      },
      request,
      forbiddenOutputCanaries: [],
      readCurrentAuthority: () => ({
        authorityVersion: request.currentState.authorityVersion,
        contextStatus: "active",
      }),
    });
    expect(result).toMatchObject({
      status: "withheld",
      failureKind: "model_budget_exhausted",
      retryable: true,
    });
  });

  it("keeps factory failures distinct before invocation begins", async () => {
    const request = modelTaskRequestFixture("AI-PRI-CONVERSE-001");
    const result = await executeModelTask({
      admission: { mode: "disabled" },
      createAdapter: () => {
        throw new Error("fictional factory failure");
      },
      request,
      forbiddenOutputCanaries: [],
      readCurrentAuthority: () => ({
        authorityVersion: request.currentState.authorityVersion,
        contextStatus: "active",
      }),
    });
    expect(result).toMatchObject({
      status: "withheld",
      failureKind: "provider_setup_unavailable",
      retryable: true,
    });
  });

  it.each([
    {
      taskId: "AI-PRI-CONVERSE-001" as const,
      failureKind: "delivery_unknown",
      retryable: false,
    },
    {
      taskId: "AI-SHR-CONVERSE-001" as const,
      failureKind: "model_invocation_already_reserved",
      retryable: true,
    },
  ])(
    "classifies an already-reserved factory error before invocation for $taskId",
    async ({ taskId, failureKind, retryable }) => {
      const request = modelTaskRequestFixture(taskId);
      let factoryCalls = 0;
      const result = await executeModelTask({
        admission: { mode: "disabled" },
        createAdapter: () => {
          factoryCalls += 1;
          throw new ModelInvocationAlreadyReservedError();
        },
        request,
        forbiddenOutputCanaries: [],
        readCurrentAuthority: () => ({
          authorityVersion: request.currentState.authorityVersion,
          contextStatus: "active",
        }),
      });
      expect(factoryCalls).toBe(1);
      expect(result).toMatchObject({
        status: "withheld",
        failureKind,
        retryable,
      });
    },
  );

  it("leaves Shared exception classification unchanged", async () => {
    const request = modelTaskRequestFixture("AI-SHR-CONVERSE-001");
    const result = await executeModelTask({
      admission: { mode: "disabled" },
      adapter: {
        invoke: async () => {
          throw new Error("fictional transport exception");
        },
      },
      request,
      forbiddenOutputCanaries: [],
      readCurrentAuthority: () => ({
        authorityVersion: request.currentState.authorityVersion,
        contextStatus: "active",
      }),
    });
    expect(result).toMatchObject({
      status: "withheld",
      failureKind: "provider_error",
      retryable: true,
    });
  });
  it.each([
    "provider_abort",
    "provider_deadline",
    "provider_transport",
    "provider_delivery_unknown",
  ])("retains uncertainty for %s", async (reasonCode) => {
    expect(
      await execute({ kind: "provider_error", reasonCode, retryable: false }),
    ).toMatchObject({
      status: "withheld",
      failureKind: "delivery_unknown",
      retryable: false,
    });
  });

  it("does not imply non-delivery after an application deadline", async () => {
    expect(await execute({ kind: "timeout" })).toMatchObject({
      status: "withheld",
      failureKind: "delivery_unknown",
      retryable: false,
    });
  });

  it.each([
    "provider_invalid_response",
    "provider_configuration",
    "provider_authentication",
    "provider_permission",
    "provider_credit_or_spend",
    "provider_overload",
  ])(
    "preserves %s as a non-retryable local terminal attempt",
    async (reasonCode) => {
      expect(
        await execute({
          kind: "provider_error",
          reasonCode,
          retryable: false,
        }),
      ).toMatchObject({
        status: "withheld",
        failureKind: "provider_attempt_terminal",
        retryable: false,
      });
    },
  );

  it("retains the rate-limit classification", async () => {
    expect(
      await execute({ kind: "rate_limited", retryAfterMs: 1_000 }),
    ).toMatchObject({ status: "withheld", failureKind: "rate_limited" });
  });

  it("does not assume an unrecognized provider error was not delivered", async () => {
    expect(
      await execute({
        kind: "provider_error",
        reasonCode: "future_adapter_error",
        retryable: false,
      }),
    ).toMatchObject({
      status: "withheld",
      failureKind: "delivery_unknown",
      retryable: false,
    });
  });
});
