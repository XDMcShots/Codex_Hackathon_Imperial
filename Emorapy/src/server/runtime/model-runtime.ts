import { readSharedScopedRolloutScopeUsing } from "@/server/domain/room/shared-scoped-rollout-scope";
import { z } from "zod";

import type { ModelAdapter } from "@/server/ai/adapter/model-adapter";
import {
  createFakeModelAdapter,
  type FakeModelFixtureId,
} from "@/server/ai/fake/fake-model-adapter";
import { createConfiguredOpenAIModelAdapter } from "@/server/ai/openai/openai-model-adapter";
import { buildOpenAIResponseRequest } from "@/server/ai/openai/openai-model-adapter";
import { openAIReasoningEffortForTask } from "@/server/ai/openai/openai-model-adapter";
import { createModelInputVNextExecutionAdmission } from "@/server/ai/pipeline/model-input-vnext-execution-admission";
import {
  createRecordedModelAdapter,
  type ModelExecutionReceiptWriter,
} from "@/server/ai/runtime/model-execution-receipt";
import { parseOpenAIEnvironment } from "@/server/config/openai-environment";
import { parseModelInputVNextEnvironment } from "@/server/config/model-input-vnext-environment";
import { parseRuntimeBudgetEnvironment } from "@/server/config/runtime-budget-environment";
import { parseSharedAiSourceTimeEnvironment } from "@/server/config/shared-ai-source-time-environment";
import type { EmorapyDatabase } from "@/server/data/database";
import { createBudgetedModelAdapter } from "@/server/runtime-budget/budgeted-model-adapter";
import { createDatabaseModelExecutionReceiptWriter } from "@/server/runtime/model-execution-repository";
import { createSharedDirectMentionProvider } from "@/server/runtime/shared-direct-mention-provider";
import {
  createSharedModelExecutionReadinessResolver,
  sharedModelExecutionDenialMessage,
} from "@/server/runtime/shared-model-execution-readiness";
import type { ModelProcessingProvider } from "@/shared/contracts/model-processing";

type EnvironmentSource = Readonly<Record<string, string | undefined>>;

const modelProviderSchema = z.enum(["fake", "openai"]).default("fake");

export type ModelAdapterFactory = (fixture: FakeModelFixtureId) => ModelAdapter;

export function parseModelProvider(source: EnvironmentSource) {
  return modelProviderSchema.parse(source.MODEL_PROVIDER);
}

export function getModelProcessingProvider(
  source: EnvironmentSource = process.env,
): ModelProcessingProvider {
  const provider = parseModelProvider(source);
  if (provider === "openai") parseOpenAIEnvironment(source);
  return provider;
}

export function createConfiguredModelAdapterFactory(options: {
  environment: EnvironmentSource;
  fixtureNamespace: string;
  writer: ModelExecutionReceiptWriter;
  database?: EmorapyDatabase;
  openAIAdapter?: ModelAdapter;
  fetch?: typeof globalThis.fetch;
  now?: () => Date;
}): ModelAdapterFactory {
  const provider = parseModelProvider(options.environment);
  const sourceTimeEnvironment = parseSharedAiSourceTimeEnvironment(
    options.environment,
  );
  const sharedModelExecutionReadiness =
    createSharedModelExecutionReadinessResolver({
      provider,
      sourceTimeEnvironment,
      fixtureNamespace: options.fixtureNamespace,
      ...(options.database ? { database: options.database } : {}),
    });

  function createSharedProviderControlPlaneGate(adapter: ModelAdapter) {
    return {
      invoke: async (request, abortSignal, invocationOptions) => {
        if (request.taskId.startsWith("AI-SHR-")) {
          const readiness = await sharedModelExecutionReadiness(request.taskId);
          if (!readiness.ready) {
            throw new Error(
              sharedModelExecutionDenialMessage(readiness.reason),
            );
          }
        }
        return adapter.invoke(request, abortSignal, invocationOptions);
      },
    } satisfies ModelAdapter;
  }

  if (provider === "fake") {
    return (fixture) =>
      createRecordedModelAdapter({
        adapter: createSharedProviderControlPlaneGate(
          createFakeModelAdapter({ fixture }),
        ),
        profile: {
          provider: "fake",
          requestedModelForTask: () => "fake/emorapy-v0",
          reasoningEffortForTask: () => "none",
          store: false,
        },
        fixtureNamespace: options.fixtureNamespace,
        writer: options.writer,
        ...(options.now ? { now: options.now } : {}),
      });
  }

  const configuration = parseOpenAIEnvironment(options.environment);
  const runtimeBudgetEnvironment = parseRuntimeBudgetEnvironment(
    options.environment,
  );
  const adapter =
    options.openAIAdapter ??
    createConfiguredOpenAIModelAdapter({
      configuration,
      environment: options.environment,
      ...(options.fetch ? { fetch: options.fetch } : {}),
    });

  return (fixture) => {
    const selectedAdapter: ModelAdapter =
      fixture === "success"
        ? adapter
        : {
            invoke: async () => {
              throw new Error(
                "Live model mode does not accept fake failure fixtures.",
              );
            },
          };

    const recordedAdapter = createRecordedModelAdapter({
      adapter: createSharedProviderControlPlaneGate(selectedAdapter),
      profile: {
        provider: "openai",
        requestedModelForTask: (taskId) =>
          taskId.startsWith("AI-PRI-")
            ? configuration.OPENAI_MODEL_PRIVATE
            : configuration.OPENAI_MODEL_SHARED,
        reasoningEffortForTask: (taskId) =>
          openAIReasoningEffortForTask(taskId, configuration),
        store: configuration.OPENAI_STORE,
      },
      fixtureNamespace: options.fixtureNamespace,
      writer: options.writer,
      ...(options.now ? { now: options.now } : {}),
    });
    if (
      runtimeBudgetEnvironment.profileId === "disabled" ||
      fixture !== "success"
    ) {
      return recordedAdapter;
    }
    if (!options.database) {
      throw new Error("Active runtime budgets require a database.");
    }

    return createBudgetedModelAdapter({
      adapter: recordedAdapter,
      database: options.database,
      environment: runtimeBudgetEnvironment,
      serializedRequestBytes: (request, invocation) =>
        new TextEncoder().encode(
          JSON.stringify(
            buildOpenAIResponseRequest(request, configuration, invocation),
          ),
        ).length,
      ...(options.now ? { now: options.now } : {}),
    });
  };
}

export function createModelRuntime(options: {
  database: EmorapyDatabase;
  fixtureNamespace: string;
  environment?: EnvironmentSource;
  fetch?: typeof globalThis.fetch;
}) {
  const environment = options.environment ?? process.env;
  const modelInputVNextEnvironment =
    parseModelInputVNextEnvironment(environment);
  const provider = parseModelProvider(environment);
  const budgetEnvironment =
    provider === "openai"
      ? parseRuntimeBudgetEnvironment(environment)
      : { profileId: "disabled" as const };
  const sharedDirectMentionProvider =
    provider === "openai" && budgetEnvironment.profileId !== "disabled"
      ? createSharedDirectMentionProvider({
          readRolloutScopeUsing: (database, reference) =>
            readSharedScopedRolloutScopeUsing(
              database,
              options.fixtureNamespace,
              reference,
            ),
          database: options.database,
          fixtureNamespace: options.fixtureNamespace,
          environment,
          configuration: parseOpenAIEnvironment(environment),
          budgetEnvironment,
          ...(options.fetch ? { fetch: options.fetch } : {}),
        })
      : undefined;
  const sharedModelExecutionReadiness =
    createSharedModelExecutionReadinessResolver({
      provider,
      sourceTimeEnvironment: parseSharedAiSourceTimeEnvironment(environment),
      fixtureNamespace: options.fixtureNamespace,
      database: options.database,
      ...(sharedDirectMentionProvider
        ? {
            directMentionProviderReadiness:
              sharedDirectMentionProvider.readiness,
          }
        : {}),
    });
  return {
    modelAdapterFactory: createConfiguredModelAdapterFactory({
      environment,
      database: options.database,
      fixtureNamespace: options.fixtureNamespace,
      writer: createDatabaseModelExecutionReceiptWriter(options.database),
      ...(options.fetch ? { fetch: options.fetch } : {}),
    }),
    modelInputVNextExecutionAdmission: createModelInputVNextExecutionAdmission(
      modelInputVNextEnvironment.mode,
    ),
    provider,
    sharedModelExecutionReadiness,
    sharedDirectMentionProvider,
  };
}
