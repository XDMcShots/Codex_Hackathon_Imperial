import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ModelAdapter } from "@/server/ai/adapter/model-adapter";
import type { ModelTaskRequest } from "@/server/ai/contracts/model-task-request";
import type { EmorapyDatabase } from "@/server/data/database";
import { modelTaskRequestFixture } from "../../fixtures/model-task-request";

const repository = vi.hoisted(() => ({
  reserve: vi.fn(),
  settle: vi.fn(),
}));

vi.mock("@/server/runtime-budget/model-budget-repository", () => ({
  createModelBudgetRepository: () => repository,
}));

import {
  consumeModelBudgetDenialEvidence,
  createBudgetedModelAdapter,
  ModelBudgetExhaustedError,
  ModelInvocationAlreadyReservedError,
} from "@/server/runtime-budget/budgeted-model-adapter";

function fixture() {
  const inner: ModelAdapter = {
    invoke: vi.fn(async () => ({ kind: "timeout" as const })),
  };
  const adapter = createBudgetedModelAdapter({
    adapter: inner,
    database: {} as EmorapyDatabase,
    environment: {
      profileId: "standalone_alpha_v1",
      environmentName: "fictional-budget-evidence",
      hashSecret: "fictional-budget-evidence-secret-00000000000000",
    },
    serializedRequestBytes: () => 128,
  });
  const request = modelTaskRequestFixture("AI-PRI-REFLECT-001", {
    principalScope: "owner:fictional-a",
  });
  const scope = {
    adapter,
    operationId: request.operationId,
    attemptNumber: 1,
    taskId: request.taskId,
    principalScope: request.principalScope,
  };
  return { adapter, inner, request, scope };
}

async function captured(adapter: ModelAdapter, request: ModelTaskRequest) {
  try {
    await adapter.invoke(request, new AbortController().signal);
  } catch (error) {
    return error;
  }
  throw new Error("Expected a fictional adapter failure.");
}

describe("[EMO-ACTIVE-063] budget denial evidence", () => {
  beforeEach(() => {
    repository.reserve.mockReset();
    repository.settle.mockReset();
  });

  it("records a real wrapper denial before inner invoke and consumes it once", async () => {
    repository.reserve.mockResolvedValue({ status: "denied" });
    const { adapter, inner, request, scope } = fixture();
    const error = await captured(adapter, request);
    expect(error).toBeInstanceOf(ModelBudgetExhaustedError);
    expect(inner.invoke).not.toHaveBeenCalled();
    expect(consumeModelBudgetDenialEvidence(error, scope)).toBe(true);
    expect(consumeModelBudgetDenialEvidence(error, scope)).toBe(false);
  });

  it("binds exact wrapper, operation, attempt, task and principal without consuming on mismatch", async () => {
    repository.reserve.mockResolvedValue({ status: "denied" });
    const { adapter, request, scope } = fixture();
    const other = fixture();
    const error = await captured(adapter, request);
    for (const candidate of [
      { ...scope, adapter: other.adapter },
      { ...scope, operationId: "00000000-0000-4000-8000-000000000302" },
      { ...scope, attemptNumber: 2 },
      { ...scope, taskId: "AI-PRI-CONVERSE-001" as const },
      { ...scope, principalScope: "owner:fictional-b" },
    ]) {
      expect(consumeModelBudgetDenialEvidence(error, candidate)).toBe(false);
    }
    expect(consumeModelBudgetDenialEvidence(error, scope)).toBe(true);
  });

  it("rejects duplicate reservations and unregistered same-name errors", async () => {
    const { adapter, request, scope } = fixture();
    repository.reserve.mockResolvedValue({ status: "duplicate" });
    const duplicate = await captured(adapter, request);
    expect(duplicate).toBeInstanceOf(ModelInvocationAlreadyReservedError);
    expect(consumeModelBudgetDenialEvidence(duplicate, scope)).toBe(false);
    expect(
      consumeModelBudgetDenialEvidence(new ModelBudgetExhaustedError(), scope),
    ).toBe(false);
    expect(
      consumeModelBudgetDenialEvidence(
        new Error("Model budget exhausted."),
        scope,
      ),
    ).toBe(false);
    expect(consumeModelBudgetDenialEvidence(null, scope)).toBe(false);
  });

  it("does not trust a same-name exception thrown by an invoked inner adapter", async () => {
    repository.reserve.mockResolvedValue({ status: "reserved" });
    const { adapter, inner, request, scope } = fixture();
    vi.mocked(inner.invoke).mockRejectedValue(new ModelBudgetExhaustedError());
    const error = await captured(adapter, request);
    expect(inner.invoke).toHaveBeenCalledOnce();
    expect(consumeModelBudgetDenialEvidence(error, scope)).toBe(false);
  });

  it("keeps two denials isolated by exact error and request", async () => {
    repository.reserve.mockResolvedValue({ status: "denied" });
    const { adapter, request, scope } = fixture();
    const otherRequest = {
      ...request,
      operationId: "00000000-0000-4000-8000-000000000302",
    };
    const first = await captured(adapter, request);
    const second = await captured(adapter, otherRequest);
    expect(first).not.toBe(second);
    expect(
      consumeModelBudgetDenialEvidence(first, {
        ...scope,
        operationId: otherRequest.operationId,
      }),
    ).toBe(false);
    expect(consumeModelBudgetDenialEvidence(second, scope)).toBe(false);
    expect(consumeModelBudgetDenialEvidence(first, scope)).toBe(true);
    expect(
      consumeModelBudgetDenialEvidence(second, {
        ...scope,
        operationId: otherRequest.operationId,
      }),
    ).toBe(true);
  });

  it("binds the request snapshot actually sent to reserve even if the object changes while waiting", async () => {
    let entered = () => {};
    let release = () => {};
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const resume = new Promise<void>((resolve) => {
      release = resolve;
    });
    repository.reserve.mockImplementation(async () => {
      entered();
      await resume;
      return { status: "denied" };
    });
    const { adapter, request, scope } = fixture();
    const pending = captured(adapter, request);
    try {
      await started;
      request.operationId = "00000000-0000-4000-8000-000000000302";
      request.taskId = "AI-PRI-CONVERSE-001";
      request.principalScope = "owner:fictional-b";
      release();
      const error = await pending;
      expect(repository.reserve).toHaveBeenCalledWith(
        expect.objectContaining({
          operationId: scope.operationId,
          principalScope: scope.principalScope,
          attemptNumber: 1,
        }),
      );
      expect(
        consumeModelBudgetDenialEvidence(error, {
          ...scope,
          operationId: request.operationId,
          taskId: request.taskId,
          principalScope: request.principalScope,
        }),
      ).toBe(false);
      expect(consumeModelBudgetDenialEvidence(error, scope)).toBe(true);
    } finally {
      release();
      await Promise.allSettled([pending]);
    }
  });
});
