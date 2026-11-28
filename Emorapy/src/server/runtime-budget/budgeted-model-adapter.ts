import type { ModelAdapter } from "@/server/ai/adapter/model-adapter";
import type { ModelTaskRequest } from "@/server/ai/contracts/model-task-request";
import { resolveModelInvocationOptions } from "@/server/ai/contracts/model-invocation";
import type { RuntimeBudgetEnvironment } from "@/server/config/runtime-budget-environment";
import type { EmorapyDatabase } from "@/server/data/database";
import { resolveRuntimeBudgetProfile } from "@/server/runtime-budget/budget-profiles";
import { createModelBudgetRepository } from "@/server/runtime-budget/model-budget-repository";
import {
  completedModelCostNanoUsd,
  conservativeModelExposureNanoUsd,
} from "@/server/runtime-budget/model-pricing";

export class ModelBudgetExhaustedError extends Error {
  constructor() {
    super("Model budget exhausted.");
    this.name = "ModelBudgetExhaustedError";
  }
}

export class ModelInvocationAlreadyReservedError extends Error {
  constructor() {
    super("Model invocation already reserved.");
    this.name = "ModelInvocationAlreadyReservedError";
  }
}

export type ModelBudgetDenialScope = Readonly<{
  adapter: ModelAdapter;
  operationId: string;
  attemptNumber: number;
  taskId: ModelTaskRequest["taskId"];
  principalScope: string;
}>;

const denialEvidence = new WeakMap<
  ModelBudgetExhaustedError,
  ModelBudgetDenialScope
>();

export function consumeModelBudgetDenialEvidence(
  error: unknown,
  scope: ModelBudgetDenialScope,
): boolean {
  if (!(error instanceof ModelBudgetExhaustedError)) return false;
  const recorded = denialEvidence.get(error);
  if (
    !recorded ||
    recorded.adapter !== scope.adapter ||
    recorded.operationId !== scope.operationId ||
    recorded.attemptNumber !== scope.attemptNumber ||
    recorded.taskId !== scope.taskId ||
    recorded.principalScope !== scope.principalScope
  )
    return false;
  denialEvidence.delete(error);
  return true;
}

type ActiveEnvironment = Exclude<
  RuntimeBudgetEnvironment,
  { profileId: "disabled" }
>;

export function createBudgetedModelAdapter(options: {
  adapter: ModelAdapter;
  database: EmorapyDatabase;
  environment: ActiveEnvironment;
  serializedRequestBytes: (
    request: Parameters<ModelAdapter["invoke"]>[0],
    invocation: ReturnType<typeof resolveModelInvocationOptions>,
  ) => number;
  now?: () => Date;
}): ModelAdapter {
  const profile = resolveRuntimeBudgetProfile(options.environment.profileId);
  if (!profile) throw new Error("An active model budget profile is required.");
  const repository = createModelBudgetRepository({
    database: options.database,
    environment: options.environment,
    ...(options.now ? { now: options.now } : {}),
  });

  const budgetedAdapter: ModelAdapter = {
    async invoke(request, abortSignal, rawInvocationOptions) {
      const invocation = resolveModelInvocationOptions(
        request,
        rawInvocationOptions,
      );
      const reservedNanoUsd = conservativeModelExposureNanoUsd({
        serializedRequestBytes: options.serializedRequestBytes(
          request,
          invocation,
        ),
        maxOutputTokens: invocation.maxOutputTokens,
        pricing: profile.model.pricing,
      });
      const denialScope: ModelBudgetDenialScope = {
        adapter: budgetedAdapter,
        operationId: request.operationId,
        attemptNumber: invocation.attemptNumber,
        taskId: request.taskId,
        principalScope: request.principalScope,
      };
      const reservation = await repository.reserve({
        operationId: denialScope.operationId,
        attemptNumber: denialScope.attemptNumber,
        principalScope: denialScope.principalScope,
        reservedNanoUsd,
      });

      if (reservation.status === "denied") {
        const error = new ModelBudgetExhaustedError();
        denialEvidence.set(error, denialScope);
        throw error;
      }
      if (reservation.status === "duplicate") {
        throw new ModelInvocationAlreadyReservedError();
      }

      const result = await options.adapter.invoke(
        request,
        abortSignal,
        invocation,
      );
      if (result.kind === "completed" && result.usage) {
        const actualNanoUsd = completedModelCostNanoUsd(
          result.usage,
          profile.model.pricing,
        );
        await repository
          .settle({
            operationId: request.operationId,
            attemptNumber: invocation.attemptNumber,
            actualNanoUsd,
          })
          .catch(() => undefined);
      }
      return result;
    },
  };
  return budgetedAdapter;
}
