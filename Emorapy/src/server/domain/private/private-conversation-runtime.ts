import {
  createConversationInputTokenCounter,
  createProfileQualifiedConversationInputTokenCounter,
} from "@/server/ai/conversation-runtime/conversation-input-token-counter";
import {
  personalTodoOutputFormatName,
  privateProductOutputTextFormat,
} from "@/server/ai/conversation-runtime/private-product-output";
import {
  createHardenedOpenAIInputTokenCountBoundary,
  createHardenedOpenAIResponsesRawBoundary,
} from "@/server/ai/openai/hardened-openai-responses-boundary";
import { parseApplicationRuntimeEnvironment } from "@/server/config/application-runtime-environment";
import { EnvironmentConfigurationError } from "@/server/config/environment";
import { parseOpenAIEnvironment } from "@/server/config/openai-environment";
import { parsePrivateConversationRuntimeEnvironment } from "@/server/config/private-conversation-runtime-environment";
import { parsePrivateContinuityDecisionEnvironment } from "@/server/config/private-continuity-decision-environment";
import { parsePrivateLivingMemoryConsumerEnvironment } from "@/server/config/private-living-memory-consumer-environment";
import { parsePrivateLifecycleEnvironment } from "@/server/config/private-lifecycle-environment";
import { parseLivingMemoryEnvironment } from "@/server/config/living-memory-environment";
import { parseRuntimeBudgetEnvironment } from "@/server/config/runtime-budget-environment";
import {
  getDatabaseConnection,
  type EmorapyDatabase,
} from "@/server/data/database";
import { localInterviewAccess } from "@/server/domain/private/interview/personal-interview-policy";
import { createPrivateConversationService } from "@/server/domain/private/private-conversation-service";
import { createPrivateRuntimeProductExecutor } from "@/server/domain/private/private-runtime-product-executor";
import { createPrivateRuntimeProductPolicy } from "@/server/domain/private/private-runtime-product-policy";
import { createPrivateRuntimeProviderPlanner } from "@/server/domain/private/private-runtime-provider-planner";
import { createPrivateRuntimeTurnHost } from "@/server/domain/private/private-runtime-turn-host";
import { createPrivateRuntimeExecutionStore } from "@/server/domain/private/private-runtime-execution-store";
import { createPrivateRuntimePublicationStore } from "@/server/domain/private/private-runtime-publication-store";
import { isConversationRuntimeProviderProfileReadyUsing } from "@/server/runtime/conversation-runtime-product-provider-planner";
import { createPrivateConversationShadowComparisonObserver } from "@/server/ai/contracts/model-input-vnext-shadow-observer";
import { createPrivatePersonalProjectionShadowObserver } from "@/server/domain/private/private-personal-projection-shadow";
import { createModelRuntime } from "@/server/runtime/model-runtime";
import { getConversationRuntimeReplyUsageDispatchPortUsing } from "@/server/runtime/conversation-runtime-local-usage-port";
import type { OpenAIEnvironment } from "@/server/config/openai-environment";
import type { ConversationRuntimeReplyUsageDispatchPort } from "@/server/runtime/conversation-runtime-reply-usage-reservation";
import type { StopPendingUserTurnResult } from "@/server/domain/private/private-runtime-execution-store";

type EnvironmentSource = Readonly<Record<string, string | undefined>>;

type CreatePrivateConversationRuntimeOptions = Readonly<{
  environment: EnvironmentSource;
  database: EmorapyDatabase;
  reserveReplyUsageWithin?: ConversationRuntimeReplyUsageDispatchPort;
  fetch?: typeof globalThis.fetch;
}>;

type PrivateConversationRuntime = Readonly<{
  environment: ReturnType<typeof parseApplicationRuntimeEnvironment>;
  service: ReturnType<typeof createPrivateConversationService>;
  stopPrivateConversationRun?: (
    input: Readonly<{
      principalId: string;
      threadId: string;
      operationId: string;
      sourceMessageId: string;
      idempotencyKey: string;
    }>,
  ) => Promise<
    | StopPendingUserTurnResult
    | Readonly<{
        status: "published";
        threadId: string;
        runId: string;
        sourceMessageId: string;
        outputMessageId: string;
      }>
  >;
  ecrDescriptor?: ReturnType<
    typeof createPrivateRuntimeProductPolicy
  >["descriptor"];
}>;

let cachedRuntime: PrivateConversationRuntime | null = null;

function captureEnvironment(source: EnvironmentSource): EnvironmentSource {
  const captured = Object.fromEntries(
    Object.entries(source).map(([name, value]) => [
      name,
      typeof value === "string" ? value : undefined,
    ]),
  );
  return Object.freeze(captured);
}

function createServiceOptions(
  input: Readonly<{
    environment: ReturnType<typeof parseApplicationRuntimeEnvironment>;
    source: EnvironmentSource;
    database: EmorapyDatabase;
    modelAdapterFactory: ReturnType<
      typeof createModelRuntime
    >["modelAdapterFactory"];
    modelInputVNextExecutionAdmission: ReturnType<
      typeof createModelRuntime
    >["modelInputVNextExecutionAdmission"];
    privateRuntimeProductExecutor?: Parameters<
      typeof createPrivateConversationService
    >[0]["privateRuntimeProductExecutor"];
  }>,
) {
  const continuityDecisionEnvironment =
    parsePrivateContinuityDecisionEnvironment(input.source);
  const privateLifecycleEnvironment = parsePrivateLifecycleEnvironment(
    input.source,
  );
  const livingMemoryEnvironment = parseLivingMemoryEnvironment(input.source);
  const privateLivingMemoryConsumerEnvironment =
    parsePrivateLivingMemoryConsumerEnvironment(
      input.source,
      livingMemoryEnvironment.enabled,
    );
  const privateConversationShadowObserver =
    createPrivateConversationShadowComparisonObserver({
      maxRetainedIdentities: 4_096,
      sink: () => undefined,
    });
  const privatePersonalProjectionShadowObserver =
    createPrivatePersonalProjectionShadowObserver({
      maxRetainedIdentities: 4_096,
      sink: () => undefined,
    });

  return createPrivateConversationService({
    database: input.database,
    fixtureNamespace: input.environment.DEMO_FIXTURE_NAMESPACE,
    modelAdapterFactory: input.modelAdapterFactory,
    modelInputVNextExecutionAdmission: input.modelInputVNextExecutionAdmission,
    ...(input.privateRuntimeProductExecutor
      ? { privateRuntimeProductExecutor: input.privateRuntimeProductExecutor }
      : {}),
    privateConversationShadowObserver,
    privateLivingMemoryConsumerMode:
      privateLivingMemoryConsumerEnvironment.mode,
    privatePersonalProjectionShadowObserver,
    privateContinuityDecisionWriterEnabled:
      continuityDecisionEnvironment.writerEnabled,
    privateLifecycleEnabled: privateLifecycleEnvironment.enabled,
    personalInterviewActionAccess: localInterviewAccess(input.source),
    cursorSecret: input.environment.SESSION_SIGNING_SECRET,
  });
}

function createEcrRuntime(
  input: Readonly<{
    environment: EnvironmentSource;
    applicationEnvironment: ReturnType<
      typeof parseApplicationRuntimeEnvironment
    >;
    database: EmorapyDatabase;
    fetch: typeof globalThis.fetch;
    modelRuntime: ReturnType<typeof createModelRuntime>;
    openAI: OpenAIEnvironment;
    deployment: Extract<
      ReturnType<typeof parsePrivateConversationRuntimeEnvironment>,
      { mode: "ecr_v1" }
    >["policy"];
    modelRequestCountPolicy?: "uncapped";
    reserveReplyUsageWithin?: ConversationRuntimeReplyUsageDispatchPort;
  }>,
) {
  if (input.environment.MODEL_PROVIDER !== "openai") {
    throw new EnvironmentConfigurationError(["MODEL_PROVIDER"]);
  }
  if (
    input.openAI.OPENAI_MODEL_PRIVATE !== input.deployment.expectedPrivateModel
  ) {
    throw new EnvironmentConfigurationError([
      "OPENAI_MODEL_PRIVATE",
      "PRIVATE_CONVERSATION_RUNTIME_POLICY_JSON",
    ]);
  }
  const operationalBudget = parseRuntimeBudgetEnvironment(input.environment);
  if (operationalBudget.profileId === "disabled") {
    throw new EnvironmentConfigurationError(["RUNTIME_BUDGET_PROFILE"]);
  }
  const isLocalOpenAITurn = (
    globalThis as typeof globalThis & {
      mentalSupportIsLocalOpenAITurn?: () => boolean;
    }
  ).mentalSupportIsLocalOpenAITurn;
  const omitModelRequestCountLimits =
    input.modelRequestCountPolicy === "uncapped"
      ? () => true
      : input.environment.EMORAPY_PRIVATE_OPENAI_LIVE === "1" &&
          input.environment.NODE_ENV === "development" &&
          input.environment.APP_ENV === "test" &&
          input.environment.AUTH_PROVIDER === "demo"
        ? isLocalOpenAITurn
        : undefined;

  const boundaryProfile = {
    credentialProfileKey: input.openAI.OPENAI_CREDENTIAL_PROFILE_KEY,
    apiKey: input.openAI.OPENAI_API_KEY,
    organization: input.openAI.OPENAI_ATTESTED_ORGANIZATION,
    project: input.openAI.OPENAI_ATTESTED_PROJECT,
    timeoutMs: input.openAI.MODEL_TIMEOUT_MS,
  };
  const boundary = createHardenedOpenAIResponsesRawBoundary({
    environment: input.environment,
    profile: boundaryProfile,
    fetch: input.fetch,
  });
  const countBoundary = createHardenedOpenAIInputTokenCountBoundary({
    environment: input.environment,
    profile: boundaryProfile,
    fetch: input.fetch,
  });
  const providerCountInput = createConversationInputTokenCounter({
    boundary: countBoundary,
    modelIds: [input.openAI.OPENAI_MODEL_PRIVATE],
  });
  const product = createPrivateRuntimeProductPolicy({
    deployment: input.deployment,
    openAI: input.openAI,
    boundary,
  });
  const countInput = createProfileQualifiedConversationInputTokenCounter({
    countInput: providerCountInput,
    providerProfiles: product.providerProfiles,
    replyOutputFormat: privateProductOutputTextFormat(
      personalTodoOutputFormatName,
    ),
    isProfileReady: (profile) =>
      isConversationRuntimeProviderProfileReadyUsing({
        database: input.database,
        fixtureNamespace: input.applicationEnvironment.DEMO_FIXTURE_NAMESPACE,
        profile,
      }),
  });
  const planner = createPrivateRuntimeProviderPlanner({
    database: input.database,
    fixtureNamespace: input.applicationEnvironment.DEMO_FIXTURE_NAMESPACE,
    product,
  });
  const host = createPrivateRuntimeTurnHost({
    database: input.database,
    fixtureNamespace: input.applicationEnvironment.DEMO_FIXTURE_NAMESPACE,
    operationalBudget,
    ...(typeof omitModelRequestCountLimits === "function"
      ? { omitModelRequestCountLimits }
      : {}),
    leaseDurationMs: input.deployment.leaseDurationMs,
    sourceContentReadBatchSize: product.sourceContentReadBatchSize,
    maxMemorySourceRows: product.maxMemorySourceRows,
    supportedPublicationRuntimeRevisions:
      product.supportedPublicationRuntimeRevisions,
    runtimeRevision: product.runtimeRevision,
    policy: product.policy,
    providerProfile: product.providerProfiles.reply,
    boundary,
    budgetProfile: product.budgetProfile,
    compaction: product.compaction,
    countInput,
    prepareProviderPlan: planner.prepareProviderPlan,
    prepareContinuationPlan: planner.prepareContinuationPlan,
    tools: product.tools,
    ...(input.reserveReplyUsageWithin === undefined
      ? {}
      : { reserveReplyUsageWithin: input.reserveReplyUsageWithin }),
  });
  const productExecutor = createPrivateRuntimeProductExecutor({
    database: input.database,
    fixtureNamespace: input.applicationEnvironment.DEMO_FIXTURE_NAMESPACE,
    run: host.run,
    runtimeRevision: product.runtimeRevision,
    policyRevision: product.policyRevision,
    safetyIdentifierSecret: input.openAI.OPENAI_SAFETY_IDENTIFIER_SECRET,
  });
  const service = createServiceOptions({
    environment: input.applicationEnvironment,
    source: input.environment,
    database: input.database,
    modelAdapterFactory: input.modelRuntime.modelAdapterFactory,
    modelInputVNextExecutionAdmission:
      input.modelRuntime.modelInputVNextExecutionAdmission,
    privateRuntimeProductExecutor: productExecutor,
  });

  const executionStore = createPrivateRuntimeExecutionStore({
    database: input.database,
    fixtureNamespace: input.applicationEnvironment.DEMO_FIXTURE_NAMESPACE,
    leaseDurationMs: input.deployment.leaseDurationMs,
  });
  const publicationStore = createPrivateRuntimePublicationStore({
    database: input.database,
    fixtureNamespace: input.applicationEnvironment.DEMO_FIXTURE_NAMESPACE,
    supportedPublicationRuntimeRevisions:
      product.supportedPublicationRuntimeRevisions,
  });
  const stopPrivateConversationRun: NonNullable<
    PrivateConversationRuntime["stopPrivateConversationRun"]
  > = async (stopInput) => {
    const result = await executionStore.stopPendingUserTurn(stopInput);
    if (result.status !== "operation_registered") return result;

    const publication = await publicationStore.read({
      principalId: stopInput.principalId,
      threadId: stopInput.threadId,
      operationId: stopInput.operationId,
    });
    if (
      publication.status === "found" &&
      publication.receipt.state === "published" &&
      publication.receipt.runId === stopInput.operationId &&
      publication.receipt.trigger.sourceId === stopInput.sourceMessageId
    ) {
      return {
        status: "published",
        threadId: stopInput.threadId,
        runId: stopInput.operationId,
        sourceMessageId: stopInput.sourceMessageId,
        outputMessageId: publication.outputMessageId,
      };
    }
    return result;
  };

  return Object.freeze({
    service,
    stopPrivateConversationRun,
    ecrDescriptor: product.descriptor,
  });
}

export function createPrivateConversationRuntime(
  options: CreatePrivateConversationRuntimeOptions,
): PrivateConversationRuntime {
  const environmentSource = captureEnvironment(options.environment);
  const applicationEnvironment =
    parseApplicationRuntimeEnvironment(environmentSource);
  const runtimeMode =
    parsePrivateConversationRuntimeEnvironment(environmentSource);
  const reserveReplyUsageWithin = options.reserveReplyUsageWithin;
  if (
    reserveReplyUsageWithin !== undefined &&
    typeof reserveReplyUsageWithin !== "function"
  ) {
    throw new EnvironmentConfigurationError([
      "PRIVATE_CONVERSATION_RUNTIME_MODE",
    ]);
  }
  if (runtimeMode.mode === "legacy" && reserveReplyUsageWithin !== undefined) {
    throw new EnvironmentConfigurationError([
      "PRIVATE_CONVERSATION_RUNTIME_MODE",
    ]);
  }
  const openAI =
    runtimeMode.mode === "ecr_v1"
      ? parseOpenAIEnvironment(environmentSource)
      : undefined;
  const fetch = options.fetch ?? globalThis.fetch;
  const modelRuntime = createModelRuntime({
    database: options.database,
    fixtureNamespace: applicationEnvironment.DEMO_FIXTURE_NAMESPACE,
    environment: environmentSource,
    fetch,
  });

  if (runtimeMode.mode === "legacy") {
    return Object.freeze({
      environment: applicationEnvironment,
      service: createServiceOptions({
        environment: applicationEnvironment,
        source: environmentSource,
        database: options.database,
        modelAdapterFactory: modelRuntime.modelAdapterFactory,
        modelInputVNextExecutionAdmission:
          modelRuntime.modelInputVNextExecutionAdmission,
      }),
    });
  }

  if (!openAI) throw new Error("Expected an ECR OpenAI configuration.");
  const ecr = createEcrRuntime({
    environment: environmentSource,
    applicationEnvironment,
    database: options.database,
    fetch,
    modelRuntime,
    openAI,
    deployment: runtimeMode.policy,
    ...(runtimeMode.modelRequestCountPolicy === undefined
      ? {}
      : { modelRequestCountPolicy: runtimeMode.modelRequestCountPolicy }),
    ...(reserveReplyUsageWithin === undefined
      ? {}
      : { reserveReplyUsageWithin }),
  });
  return Object.freeze({ environment: applicationEnvironment, ...ecr });
}

function createRuntime() {
  const environment = captureEnvironment(process.env);
  const database = getDatabaseConnection();
  const reserveReplyUsageWithin =
    parsePrivateConversationRuntimeEnvironment(environment).mode === "ecr_v1"
      ? getConversationRuntimeReplyUsageDispatchPortUsing(environment)
      : undefined;
  return createPrivateConversationRuntime({
    environment,
    database: database.database,
    ...(reserveReplyUsageWithin === undefined
      ? {}
      : { reserveReplyUsageWithin }),
  });
}

export function getPrivateConversationRuntime() {
  cachedRuntime ??= createRuntime();
  return cachedRuntime;
}
