import { createHash, randomUUID } from "node:crypto";

import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { freezeConversationRuntimeProviderProfile } from "@/server/ai/conversation-runtime/provider-request-binding";
import * as openclawCompactionPlanner from "@/server/ai/conversation-runtime/openclaw-compaction-planner";
import {
  createHardenedOpenAIInputTokenCountBoundary,
  createHardenedOpenAIResponsesRawBoundary,
  hardenedOpenAISDKVersion,
} from "@/server/ai/openai/hardened-openai-responses-boundary";
import { createConversationInputTokenCounter } from "@/server/ai/conversation-runtime/conversation-input-token-counter";
import { assembleConversationContext } from "@/server/ai/conversation-runtime/conversation-context-assembler";
import type { ConversationRuntimeBeginDispatchInput } from "@/server/runtime/conversation-runtime-authority-port";
import { createFakeModelAdapter } from "@/server/ai/fake/fake-model-adapter";
import * as scopedReadToolsModule from "@/server/ai/conversation-runtime/scoped-read-tools";
import { parseDemoSessionEnvironment } from "@/server/config/demo-session-environment";
import { parseRuntimeBudgetEnvironment } from "@/server/config/runtime-budget-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import {
  privateModelRuns,
  privateRuntimeOperations,
  privateRuntimeCheckpoints,
  privateRuntimePublications,
  privateRuntimeThreadHeads,
  privateMessages,
  providerBudgetReservations,
  providerExposureAttempts,
  providerOperationGraphs,
  providerOperationNodes,
  providerRuntimeAttemptEvents,
  providerRuntimeNodeBindings,
  runtimeModelBudgetCounters,
  runtimeModelBudgetDecisions,
} from "@/server/data/schema";
import { privateModelMemoryDependencies } from "@/server/data/schema/memory";
import { personalContextModelDependencies } from "@/server/data/schema/personal-context";
import { seedFictionalPrincipals } from "@/server/data/fixtures/fictional-principals";
import { readPrivateContextAuthorityUsing } from "@/server/domain/private/private-context-authority-read-model";
import { createPrivateConversationService } from "@/server/domain/private/private-conversation-service";
import { createPrivateLearningService } from "@/server/domain/memory/private-learning-service";
import { createPersonalContextService } from "@/server/domain/personal-context/personal-context-service";
import { loadPrivateRuntimeEffectiveMemoryProjection } from "@/server/domain/private/private-runtime-memory-authority";
import { loadPrivateRuntimeEffectivePreferenceProjection } from "@/server/domain/private/private-runtime-preference-projection";
import { createPrivateRuntimeProductExecutor } from "@/server/domain/private/private-runtime-product-executor";
import { createPrivateRuntimeCheckpointStore } from "@/server/domain/private/private-runtime-checkpoint-store";
import * as privateRuntimeCheckpointStoreModule from "@/server/domain/private/private-runtime-checkpoint-store";
import * as privateRuntimeContextSourceLoaderModule from "@/server/domain/private/private-runtime-context-source-loader";
import {
  privateRuntimeCheckpointSummaryDigest,
  privateRuntimeCompactionInputManifestDigest,
  privateRuntimeCheckpointGenerationProofSchema,
} from "@/server/domain/private/private-runtime-compaction-contract";
import {
  createPrivateRuntimeExecutionStore,
  type PrivateRuntimeExecutionReconcileOperationInput,
  type PrivateRuntimeExecutionReconcileOperationResult,
} from "@/server/domain/private/private-runtime-execution-store";
import * as privateRuntimeExecutionStoreModule from "@/server/domain/private/private-runtime-execution-store";
import { createPrivateRuntimePublicationStore } from "@/server/domain/private/private-runtime-publication-store";
import * as privateRuntimePublicationStoreModule from "@/server/domain/private/private-runtime-publication-store";
import * as privateRuntimeDispatchAuthorityModule from "@/server/domain/private/private-runtime-dispatch-authority";
import {
  createPrivateRuntimeTurnHost,
  type CreatePrivateRuntimeTurnHostOptions,
  type PrivateRuntimeTurnHostResult,
} from "@/server/domain/private/private-runtime-turn-host";
import * as conversationRuntimeAttemptServiceModule from "@/server/runtime/conversation-runtime-attempt-service";
import { createConversationRuntimeAttemptService } from "@/server/runtime/conversation-runtime-attempt-service";
import {
  createConversationRuntimeOperationService,
  loadConversationRuntimeNodeUsing,
} from "@/server/runtime/conversation-runtime-operation-service";
import { createConversationRuntimeNodeService } from "@/server/runtime/conversation-runtime-node-service";
import { createProviderOperationService } from "@/server/runtime/provider-operation-service";
import { createModelBudgetRepository } from "@/server/runtime-budget/model-budget-repository";
import { privateFutureUseWithdrawalEffectPreviewVersion } from "@/shared/contracts/private-conversation";
import { privateRuntimeMemoryFeatureRevision } from "@/server/domain/private/private-runtime-capabilities";
import { sourceRefSchema } from "@/server/ai/conversation-runtime/contracts/turn";
import { createActive107MemoryFixture } from "./support/active107-private-memory-fixture";
import { personalWireInput } from "../fixtures/conversation-runtime/wire";

const syntheticApiKey = "synthetic-ecr-private-runtime-turn-host-key";
type PrivateRuntimeTurnHostRunInput = Parameters<
  ReturnType<typeof createPrivateRuntimeTurnHost>["run"]
>[0];
type OwnedContinuationTurn = NonNullable<
  PrivateRuntimeExecutionReconcileOperationInput["ownedContinuationStop"]
>["turn"];
let connection: DatabaseConnection;
const environment = parseDemoSessionEnvironment(process.env);

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function createSyntheticOperationalBudgetEnvironment() {
  const environment = parseRuntimeBudgetEnvironment({
    RUNTIME_BUDGET_PROFILE: "standalone_alpha_v1",
    RUNTIME_BUDGET_ENVIRONMENT: `ecr-host-${randomUUID().replaceAll("-", "")}`,
    RUNTIME_BUDGET_HASH_SECRET: `synthetic-host-quota-${randomUUID()}-${randomUUID()}`,
  });
  if (environment.profileId === "disabled") {
    throw new Error("Expected the explicit synthetic quota profile.");
  }
  return environment;
}

function successfulResponse(model: string, text: string, responseId: string) {
  return {
    id: responseId,
    object: "response",
    status: "completed",
    model,
    output: [
      {
        id: `message_${responseId}`,
        type: "message",
        role: "assistant",
        status: "completed",
        content: [{ type: "output_text", text, annotations: [] }],
      },
    ],
    usage: null,
  };
}

function searchHistoryToolResponse(
  model: string,
  responseId: string,
  callId: string,
  query: string,
) {
  return {
    id: responseId,
    object: "response",
    status: "completed",
    model,
    output: [
      {
        id: `rs_${responseId}`,
        type: "reasoning",
        status: "completed",
        summary: [{ type: "summary_text", text: "private lookup" }],
        content: [{ type: "reasoning_text", text: "private lookup" }],
        encrypted_content: "opaque-encrypted-private-runtime-tool-replay",
      },
      {
        id: `fc_${responseId}`,
        type: "function_call",
        status: "completed",
        call_id: callId,
        name: "search_history",
        arguments: JSON.stringify({ query, cursor: null }),
      },
    ],
    usage: null,
  };
}

function refusalResponse(model: string, responseId: string) {
  return {
    id: responseId,
    object: "response",
    status: "completed",
    model,
    output: [
      {
        id: `message_${responseId}`,
        type: "message",
        role: "assistant",
        status: "completed",
        content: [{ type: "refusal", refusal: "private refusal canary" }],
      },
    ],
    usage: null,
  };
}

type Mutable<T> = { -readonly [Key in keyof T]: T[Key] };
type FetchCall = Readonly<{
  body: string;
  clientRequestId: string | null;
  callIndex: number;
}>;
type FetchResponder = (call: FetchCall) => Response | Promise<Response>;
type CountFetchCall = Readonly<{
  url: string;
  body: string;
  clientRequestId: string | null;
}>;

function jsonResponse(value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function createSyntheticSdkCountInput(
  modelIds: readonly string[],
  options: Readonly<{
    onCount?: (call: CountFetchCall, count: number) => void;
    respond?: (call: CountFetchCall, count: number) => Response;
  }> = {},
) {
  const calls: CountFetchCall[] = [];
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    const request = input instanceof Request ? input : null;
    const body =
      typeof init?.body === "string"
        ? init.body
        : request
          ? await request.clone().text()
          : "";
    const headers = new Headers(request?.headers ?? init?.headers);
    const call = {
      url: request?.url ?? String(input),
      body,
      clientRequestId: headers.get("x-client-request-id"),
    };
    calls.push(call);
    options.onCount?.(call, calls.length);
    return (
      options.respond?.(call, calls.length) ??
      jsonResponse({ object: "response.input_tokens", input_tokens: 100 })
    );
  });
  const boundary = createHardenedOpenAIInputTokenCountBoundary({
    environment: {},
    profile: {
      credentialProfileKey: "openai_primary_v1",
      apiKey: syntheticApiKey,
      organization: null,
      project: null,
      timeoutMs: 5_000,
    },
    fetch,
  });
  return {
    countInput: createConversationInputTokenCounter({ boundary, modelIds }),
    calls,
    fetch,
  };
}

async function createTurnHostFixture(runtimeRevision = "runtime-v1") {
  const capturedRuntimeRevision = runtimeRevision;
  const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-turn-host-${randomUUID()}`;
  const [owner] = await seedFictionalPrincipals(
    connection.database,
    fixtureNamespace,
  );
  if (!owner) throw new Error("Expected a fictional Personal principal.");
  const principalId = owner.id;
  const createConversationService = () =>
    createPrivateConversationService({
      database: connection.database,
      fixtureNamespace,
      privateLifecycleEnabled: true,
      cursorSecret: "synthetic-private-runtime-turn-host-cursor-secret-v1",
    });
  let conversationService = createConversationService();
  const thread = await conversationService.getOrCreateDailyThread(principalId);
  const wire = personalWireInput();
  const requests: Array<
    Readonly<{ body: string; clientRequestId: string | null }>
  > = [];
  const replies = [
    "The first synthetic reply is visible to the next turn.",
    "The second synthetic reply is persisted once.",
  ];
  let responder: FetchResponder = ({ callIndex }) => {
    const reply = replies[callIndex - 1];
    if (!reply) throw new Error("Unexpected additional Provider request.");
    return jsonResponse(
      successfulResponse(
        wire.profile.requestedModel,
        reply,
        `resp_private_runtime_turn_${callIndex}`,
      ),
    );
  };
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    const request = input instanceof Request ? input : null;
    const body =
      typeof init?.body === "string"
        ? init.body
        : request
          ? await request.clone().text()
          : "";
    const headers = new Headers(request?.headers ?? init?.headers);
    const call = {
      body,
      clientRequestId: headers.get("x-client-request-id"),
      callIndex: requests.length + 1,
    };
    requests.push({ body, clientRequestId: call.clientRequestId });
    return await responder(call);
  });
  const boundary = createHardenedOpenAIResponsesRawBoundary({
    environment: {},
    profile: {
      credentialProfileKey: "openai_primary_v1",
      apiKey: syntheticApiKey,
      organization: null,
      project: null,
      timeoutMs: 5_000,
    },
    fetch,
  });
  const providerProfile = freezeConversationRuntimeProviderProfile({
    schemaVersion: "ecr_provider_profile/1",
    credentialProfileKey: boundary.credentialProfileKey,
    projectKeyDigest: boundary.projectKeyDigest,
    sdkVersion: hardenedOpenAISDKVersion,
    boundaryVersion: "hardened_openai_responses_raw_boundary.v1",
    modelProfile: wire.profile,
    allowedReturnedModels: [wire.profile.requestedModel],
    costPolicyRef: {
      revision: "synthetic-private-turn-cost-policy-v1",
      digest: digest(`synthetic-cost-policy:${fixtureNamespace}`),
    },
  });

  const providerOperationService = createProviderOperationService({
    database: connection.database,
    fixtureNamespace,
  });
  const availability = await providerOperationService.registerAvailabilityGate({
    gateId: randomUUID(),
    credentialProfileKey: providerProfile.profile.credentialProfileKey,
    projectKeyDigest: providerProfile.profile.projectKeyDigest,
    endpointClass: "responses",
    state: "available",
    revision: 1,
    notBefore: null,
    reasonCode: "synthetic_host_gate_approval",
    decisionDigest: digest(`synthetic-availability:${fixtureNamespace}`),
  });
  const attemptService = createConversationRuntimeAttemptService({
    database: connection.database,
    fixtureNamespace,
  });
  const semantic = await attemptService.registerProfileGate({
    profile: providerProfile,
    decision: {
      reasonCode: "synthetic_host_profile_approval",
      decisionDigest: digest(`synthetic-profile:${fixtureNamespace}`),
    },
  });
  expect(semantic.status).toBe("registered");
  if (semantic.status !== "registered") {
    throw new Error("Expected the explicit synthetic profile gate.");
  }

  let planResponder: CreatePrivateRuntimeTurnHostOptions["prepareProviderPlan"] =
    ({ turn }) => ({
      status: "ready",
      authorization: {
        state: "authorized",
        revision: 1,
        decisionDigest: digest(`synthetic-authorization:${turn.operationId}`),
      },
      runPolicy: {
        schemaVersion: "ecr_runtime_run_policy/1",
        revision: "synthetic-host-run-policy-v1",
        maxProviderAttempts: 1,
        deadlineAt: new Date(Date.now() + 5 * 60_000).toISOString(),
        approvedProfileDigests: [providerProfile.digest],
      },
      reservation: {
        inputTokens: 5_000,
        outputTokens: 1_000,
        nanoUsd: 100_000,
      },
      worstCase: { inputTokens: 500, outputTokens: 32, nanoUsd: 50_000 },
      availability: {
        gateId: availability.gateId,
        revision: availability.revision,
      },
      semantic: {
        breakerId: semantic.breakerId,
        revision: semantic.revision,
      },
    });
  const prepareProviderPlan = vi.fn<
    CreatePrivateRuntimeTurnHostOptions["prepareProviderPlan"]
  >((input) => planResponder(input));
  const countInput = vi.fn<CreatePrivateRuntimeTurnHostOptions["countInput"]>(
    async (projection) => ({
      status: "counted",
      requestDigest: projection.requestDigest,
      projectionDigest: projection.projectionDigest,
      inputTokens: 42,
      method: "conservative_estimate",
    }),
  );
  const continuationPlanner = vi.fn<
    CreatePrivateRuntimeTurnHostOptions["prepareContinuationPlan"]
  >(() => ({
    status: "ready",
    worstCase: { inputTokens: 7_000, outputTokens: 32, nanoUsd: 50_000 },
    availability: {
      gateId: availability.gateId,
      revision: availability.revision,
    },
    semantic: { breakerId: semantic.breakerId, revision: semantic.revision },
  }));
  const hostOptions: Mutable<CreatePrivateRuntimeTurnHostOptions> = {
    database: connection.database,
    fixtureNamespace,
    leaseDurationMs: 60_000,
    sourceContentReadBatchSize: 10,
    ...(capturedRuntimeRevision === privateRuntimeMemoryFeatureRevision
      ? { maxMemorySourceRows: 10 }
      : {}),
    supportedPublicationRuntimeRevisions: [
      ...new Set(["runtime-v1", capturedRuntimeRevision]),
    ].sort((left, right) => left.localeCompare(right)),
    runtimeRevision: capturedRuntimeRevision,
    policy: { ...wire.policy, revision: "policy-v1" },
    providerProfile,
    boundary,
    budgetProfile: {
      revision: "synthetic-host-budget-v1",
      modelProfileRevision: wire.profile.revision,
      window: 8_192,
      maxInputTokens: 7_000,
      outputReserve: wire.profile.maxOutputTokens,
      safetyMargin: 256,
      compactionTriggerTokens: 7_000,
    },
    compaction: {
      summaryProfile: providerProfile,
      budgetProfile: {
        revision: "synthetic-host-summary-budget-v1",
        modelProfileRevision: wire.profile.revision,
        window: 16_384,
        maxInputTokens: 15_000,
        outputReserve: wire.profile.maxOutputTokens,
        safetyMargin: 512,
        compactionTriggerTokens: 15_000,
      },
      retention: {
        revision: "synthetic-host-compaction-retention-v1",
        reserveTokens: 128,
        keepRecentTokens: 96,
      },
      promptFormat: {
        revision: "synthetic-host-compaction-prompt-v1",
        historyInstructions:
          "Summarize the complete earlier history without inventing facts.",
        turnPrefixInstructions:
          "Preserve the current turn prefix and its intent accurately.",
      },
      maxPasses: 1,
    },
    countInput,
    prepareProviderPlan,
    prepareContinuationPlan: continuationPlanner,
    tools: {
      limits: {
        scanPageSources: 10,
        maxSearchResults: 4,
        excerptCodePoints: 500,
        readPageCodePoints: 1_000,
        maxQueryCodePoints: 128,
        maxCursorBytes: 2_048,
      },
      maxToolCalls: 2,
    },
  };
  const createHost = () => createPrivateRuntimeTurnHost(hostOptions);
  const operationService = createConversationRuntimeOperationService({
    database: connection.database,
    fixtureNamespace,
  });

  async function pendingAdmission(
    sourceMessageId: string,
    targetThreadId = thread.id,
  ) {
    const [page, history] = await Promise.all([
      conversationService.getThreadPage(principalId, targetThreadId),
      conversationService.getRunHistoryPage(principalId, targetThreadId),
    ]);
    const run = history.runs.find(
      (candidate) =>
        candidate.sourceMessageId === sourceMessageId &&
        candidate.taskId === "AI-PRI-CONVERSE-001",
    );
    expect(run).toBeDefined();
    expect(run).toMatchObject({ failureKind: "pending_execution" });
    if (!run) throw new Error("Expected the canonical pending run identity.");
    return {
      page,
      admission: {
        principalId,
        threadId: targetThreadId,
        operationId: run.id,
        operationKey: `private-host-${sourceMessageId}`,
        requestDigest: digest(
          `private-host-request:${run.id}:${sourceMessageId}`,
        ),
        runtimeRevision: capturedRuntimeRevision,
        policyRevision: "policy-v1",
        expectedEpoch: page.continuityEpoch,
      },
    };
  }

  async function appendIntent(text: string, targetThreadId = thread.id) {
    const page = await conversationService.getThreadPage(
      principalId,
      targetThreadId,
    );
    const human = await conversationService.appendHumanMessage(
      principalId,
      targetThreadId,
      {
        text,
        clientMessageId: `host_${randomUUID()}`,
        expectedThreadVersion: page.version,
      },
    );
    return {
      human,
      ...(await pendingAdmission(human.messageId, targetThreadId)),
    };
  }

  function rebuildConversationReader() {
    conversationService = createConversationService();
    return conversationService;
  }

  async function nativeRows(operationId: string) {
    const [operations, graphs, attempts, publications] = await Promise.all([
      connection.database
        .select({ operationId: privateRuntimeOperations.operationId })
        .from(privateRuntimeOperations)
        .where(
          and(
            eq(privateRuntimeOperations.fixtureNamespace, fixtureNamespace),
            eq(privateRuntimeOperations.operationId, operationId),
          ),
        ),
      connection.database
        .select({ graphId: providerOperationGraphs.graphId })
        .from(providerOperationGraphs)
        .where(
          and(
            eq(providerOperationGraphs.fixtureNamespace, fixtureNamespace),
            eq(providerOperationGraphs.operationId, operationId),
          ),
        ),
      connection.database
        .select({ attemptId: providerExposureAttempts.attemptId })
        .from(providerExposureAttempts)
        .innerJoin(
          providerOperationGraphs,
          eq(providerExposureAttempts.graphId, providerOperationGraphs.graphId),
        )
        .where(
          and(
            eq(providerOperationGraphs.fixtureNamespace, fixtureNamespace),
            eq(providerOperationGraphs.operationId, operationId),
          ),
        ),
      connection.database
        .select({ receiptId: privateRuntimePublications.receiptId })
        .from(privateRuntimePublications)
        .where(
          and(
            eq(privateRuntimePublications.fixtureNamespace, fixtureNamespace),
            eq(privateRuntimePublications.runId, operationId),
          ),
        ),
    ]);
    return { operations, graphs, attempts, publications };
  }

  return {
    fixtureNamespace,
    principalId,
    thread,
    wire,
    requests,
    fetch,
    boundary,
    providerProfile,
    availability,
    semantic,
    providerOperationService,
    hostOptions,
    prepareProviderPlan,
    countInput,
    continuationPlanner,
    createHost,
    operationService,
    attemptService,
    appendIntent,
    pendingAdmission,
    rebuildConversationReader,
    getConversationReader: () => conversationService,
    setPlanResponder: (
      next: CreatePrivateRuntimeTurnHostOptions["prepareProviderPlan"],
    ) => {
      planResponder = next;
    },
    setFetchResponder: (next: FetchResponder) => {
      responder = next;
    },
    nativeRows,
  };
}

type TurnHostFixture = Awaited<ReturnType<typeof createTurnHostFixture>>;
type TurnHostRun = ReturnType<TurnHostFixture["createHost"]>["run"];

function createEcrProductService(
  fixture: TurnHostFixture,
  run: TurnHostRun | undefined = undefined,
) {
  const host = fixture.createHost();
  const productExecutor = createPrivateRuntimeProductExecutor({
    database: connection.database,
    fixtureNamespace: fixture.fixtureNamespace,
    run: run ?? host.run,
    runtimeRevision: fixture.hostOptions.runtimeRevision,
    policyRevision: fixture.hostOptions.policy.revision,
    safetyIdentifierSecret: "synthetic-private-runtime-product-safety-v1",
  });
  const exactSourceSelector = vi.fn(async () => {
    throw new Error("The ECR path must not use the legacy exact selector.");
  });
  const profileCompiler = vi.fn(async () => {
    throw new Error("The ECR path must not compile legacy Profile input.");
  });
  const memoryCompiler = vi.fn(async () => {
    throw new Error("The ECR path must not compile legacy Memory input.");
  });
  const legacyModelAdapterFactory = vi.fn(() => {
    throw new Error("The ECR path must not create the legacy model adapter.");
  });
  const createService = () =>
    createPrivateConversationService({
      database: connection.database,
      fixtureNamespace: fixture.fixtureNamespace,
      privateLifecycleEnabled: true,
      cursorSecret: "synthetic-private-runtime-turn-host-cursor-secret-v1",
      privateRuntimeProductExecutor: { execute: productExecutor.execute },
      privateConversationExactSourceReader: exactSourceSelector,
      personalContextCompiler: profileCompiler,
      privateMemoryCompiler: memoryCompiler,
      modelAdapterFactory: legacyModelAdapterFactory,
    });

  return {
    createService,
    service: createService(),
    host,
    productExecutor,
    exactSourceSelector,
    profileCompiler,
    memoryCompiler,
    legacyModelAdapterFactory,
  };
}

async function configureTypedPersonalProfile(fixture: TurnHostFixture) {
  const profile = freezeConversationRuntimeProviderProfile({
    ...fixture.providerProfile.profile,
    modelProfile: {
      ...fixture.providerProfile.profile.modelProfile,
      responseFormat: "emorapy_private_result_v1",
    },
  });
  const semantic = await fixture.attemptService.registerProfileGate({
    profile,
    decision: {
      reasonCode: "synthetic_typed_personal_profile_approval",
      decisionDigest: digest(
        `synthetic-typed-profile:${fixture.fixtureNamespace}`,
      ),
    },
  });
  expect(semantic.status).toBe("registered");
  if (semantic.status !== "registered") {
    throw new Error("Expected the explicit synthetic typed profile gate.");
  }

  fixture.providerProfile = profile;
  fixture.semantic = semantic;
  fixture.hostOptions.providerProfile = profile;
  fixture.setPlanResponder(({ turn }) => ({
    status: "ready",
    authorization: {
      state: "authorized",
      revision: 1,
      decisionDigest: digest(
        `synthetic-typed-authorization:${turn.operationId}`,
      ),
    },
    runPolicy: {
      schemaVersion: "ecr_runtime_run_policy/1",
      revision: "synthetic-host-run-policy-v1",
      maxProviderAttempts: 1,
      deadlineAt: new Date(Date.now() + 5 * 60_000).toISOString(),
      approvedProfileDigests: [profile.digest],
    },
    reservation: {
      inputTokens: 5_000,
      outputTokens: 1_000,
      nanoUsd: 100_000,
    },
    worstCase: {
      inputTokens: 500,
      outputTokens: profile.profile.modelProfile.maxOutputTokens,
      nanoUsd: 50_000,
    },
    availability: {
      gateId: fixture.availability.gateId,
      revision: fixture.availability.revision,
    },
    semantic: {
      breakerId: semantic.breakerId,
      revision: semantic.revision,
    },
  }));
  return profile;
}

function holdPrivateRuntimePublisher() {
  let signalPublisherEntered!: () => void;
  const publisherEntered = new Promise<void>((resolve) => {
    signalPublisherEntered = resolve;
  });
  let releasePublisher!: () => void;
  const publisherGate = new Promise<void>((resolve) => {
    releasePublisher = resolve;
  });
  let restored = false;
  let snapshotManifestDigest: string | null = null;
  const originalFactory =
    privateRuntimePublicationStoreModule.createPrivateRuntimePublicationStore;
  const spy = vi
    .spyOn(
      privateRuntimePublicationStoreModule,
      "createPrivateRuntimePublicationStore",
    )
    .mockImplementation((options) => {
      const store = originalFactory(options);
      return {
        ...store,
        async publish(input) {
          if (
            typeof input === "object" &&
            input !== null &&
            "snapshot" in input
          ) {
            const snapshot = input.snapshot;
            if (
              typeof snapshot === "object" &&
              snapshot !== null &&
              "manifestDigest" in snapshot &&
              typeof snapshot.manifestDigest === "string"
            ) {
              snapshotManifestDigest = snapshot.manifestDigest;
            }
          }
          signalPublisherEntered();
          await publisherGate;
          return store.publish(input);
        },
      };
    });

  return {
    publisherEntered,
    releasePublisher,
    snapshotManifestDigest: () => snapshotManifestDigest,
    restore: () => {
      if (restored) return;
      spy.mockRestore();
      restored = true;
    },
  };
}

async function waitForPrivateRuntimePublisher(publisherEntered: Promise<void>) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    await Promise.race([
      publisherEntered,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("Host did not reach the real publisher.")),
          10_000,
        );
      }),
    ]);
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

async function waitForPrivateRuntimeLeaseExpiry(
  fixture: Awaited<ReturnType<typeof createTurnHostFixture>>,
  operationId: string,
) {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const [lease] = await connection.database
      .select({
        expired: sql<boolean>`${privateRuntimeOperations.leaseExpiresAt} <= clock_timestamp()`,
      })
      .from(privateRuntimeOperations)
      .where(
        and(
          eq(
            privateRuntimeOperations.fixtureNamespace,
            fixture.fixtureNamespace,
          ),
          eq(privateRuntimeOperations.operationId, operationId),
        ),
      )
      .limit(1);
    if (lease?.expired === true) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("PostgreSQL did not observe the lease expiry in time.");
}

function createPrivateRuntimeDispatchPause(
  target:
    "final_reply" | "second_summary" | "first_summary" | "second_conversation",
) {
  const originalFactory =
    conversationRuntimeAttemptServiceModule.createConversationRuntimeAttemptService;
  let signalEntered!: () => void;
  const entered = new Promise<void>((resolve) => {
    signalEntered = resolve;
  });
  let releaseDispatch!: () => void;
  const dispatchGate = new Promise<void>((resolve) => {
    releaseDispatch = resolve;
  });
  let summaryDispatchCount = 0;
  let conversationDispatchCount = 0;
  let pausedDispatchCount = 0;
  const factorySpy = vi
    .spyOn(
      conversationRuntimeAttemptServiceModule,
      "createConversationRuntimeAttemptService",
    )
    .mockImplementation((options) => {
      const service = originalFactory(options);
      const beginDispatch = service.beginDispatch;
      return {
        ...service,
        async beginDispatch(input: Parameters<typeof beginDispatch>[0]) {
          const requestKind =
            typeof input === "object" &&
            input !== null &&
            "requestKind" in input
              ? input.requestKind
              : null;
          if (requestKind === "conversation") conversationDispatchCount += 1;
          if (requestKind === "summary") summaryDispatchCount += 1;
          let shouldPause = false;
          if (target === "final_reply") {
            shouldPause = requestKind === "conversation";
          } else if (target === "second_summary") {
            shouldPause =
              requestKind === "summary" && summaryDispatchCount === 2;
          } else if (target === "first_summary") {
            shouldPause =
              requestKind === "summary" && summaryDispatchCount === 1;
          } else if (target === "second_conversation") {
            shouldPause =
              requestKind === "conversation" && conversationDispatchCount === 2;
          }
          if (shouldPause) {
            pausedDispatchCount += 1;
            signalEntered();
            await dispatchGate;
          }
          return beginDispatch(input);
        },
      };
    });

  return {
    entered,
    async waitUntilEntered() {
      let timer: ReturnType<typeof setTimeout> | null = null;
      try {
        await Promise.race([
          entered,
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new Error("Host did not reach the target B1.")),
              10_000,
            );
          }),
        ]);
      } finally {
        if (timer !== null) clearTimeout(timer);
      }
    },
    release() {
      releaseDispatch();
    },
    restore() {
      factorySpy.mockRestore();
    },
    pausedDispatchCount() {
      return pausedDispatchCount;
    },
  };
}

function createPrivateRuntimeAttemptRecoveryPause() {
  const originalFactory =
    conversationRuntimeAttemptServiceModule.createConversationRuntimeAttemptService;
  let signalEntered!: () => void;
  const entered = new Promise<void>((resolve) => {
    signalEntered = resolve;
  });
  let releaseRecovery!: () => void;
  const recoveryGate = new Promise<void>((resolve) => {
    releaseRecovery = resolve;
  });
  let recoverCalls = 0;
  const factorySpy = vi
    .spyOn(
      conversationRuntimeAttemptServiceModule,
      "createConversationRuntimeAttemptService",
    )
    .mockImplementation((options) => {
      const service = originalFactory(options);
      const recover = service.recover;
      return {
        ...service,
        async recover(input: Parameters<typeof recover>[0]) {
          recoverCalls += 1;
          signalEntered();
          await recoveryGate;
          return recover(input);
        },
      };
    });

  return {
    async waitUntilEntered() {
      let timer: ReturnType<typeof setTimeout> | null = null;
      try {
        await Promise.race([
          entered,
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () =>
                reject(
                  new Error("Host did not reach native attempt recovery."),
                ),
              10_000,
            );
          }),
        ]);
      } finally {
        if (timer !== null) clearTimeout(timer);
      }
    },
    release() {
      releaseRecovery();
    },
    recoverCalls() {
      return recoverCalls;
    },
    restore() {
      factorySpy.mockRestore();
    },
  };
}

function createPrivateRuntimeExecutionReconcilePause(
  operationId: string,
  pauseBeforeReconcile = true,
) {
  const originalFactory =
    privateRuntimeExecutionStoreModule.createPrivateRuntimeExecutionStore;
  let signalEntered!: () => void;
  const entered = new Promise<void>((resolve) => {
    signalEntered = resolve;
  });
  let releaseReconcile!: () => void;
  const reconcileGate = new Promise<void>((resolve) => {
    releaseReconcile = resolve;
  });
  let paused = false;
  let restored = false;
  let capturedInput: PrivateRuntimeExecutionReconcileOperationInput | null =
    null;
  let capturedTurn: OwnedContinuationTurn | null = null;
  let capturedResult: PrivateRuntimeExecutionReconcileOperationResult | null =
    null;
  const factorySpy = vi
    .spyOn(
      privateRuntimeExecutionStoreModule,
      "createPrivateRuntimeExecutionStore",
    )
    .mockImplementation((options) => {
      const store = originalFactory(options);
      const acquire = store.acquire;
      const reconcileOperation = store.reconcileOperation;
      return {
        ...store,
        async acquire(input: Parameters<typeof acquire>[0]) {
          const result = await acquire(input);
          if (
            result.status === "acquired" &&
            result.turn.operationId === operationId
          ) {
            capturedTurn = structuredClone(result.turn);
          }
          return result;
        },
        async reconcileOperation(
          input: Parameters<typeof reconcileOperation>[0],
        ) {
          if (input.operationId === operationId && !paused) {
            paused = true;
            capturedInput = structuredClone(input);
            signalEntered();
            if (pauseBeforeReconcile) await reconcileGate;
          }
          const result = await reconcileOperation(input);
          if (input.operationId === operationId) capturedResult = result;
          return result;
        },
      };
    });

  return {
    async waitUntilEntered() {
      let timer: ReturnType<typeof setTimeout> | null = null;
      try {
        await Promise.race([
          entered,
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () =>
                reject(new Error("Host did not reach safety reconciliation.")),
              10_000,
            );
          }),
        ]);
      } finally {
        if (timer !== null) clearTimeout(timer);
      }
    },
    release() {
      releaseReconcile();
    },
    input() {
      return capturedInput === null ? null : structuredClone(capturedInput);
    },
    turn() {
      return capturedTurn === null ? null : structuredClone(capturedTurn);
    },
    result() {
      return capturedResult === null ? null : structuredClone(capturedResult);
    },
    restore() {
      if (restored) return;
      factorySpy.mockRestore();
      restored = true;
    },
  };
}

async function readPrivateRuntimeRecoveryEvidence(
  fixture: Awaited<ReturnType<typeof createTurnHostFixture>>,
  operationId: string,
) {
  const [operation] = await connection.database
    .select()
    .from(privateRuntimeOperations)
    .where(
      and(
        eq(privateRuntimeOperations.fixtureNamespace, fixture.fixtureNamespace),
        eq(privateRuntimeOperations.operationId, operationId),
      ),
    )
    .limit(1);
  const threadId = operation?.threadId ?? fixture.thread.id;
  const [head] = await connection.database
    .select()
    .from(privateRuntimeThreadHeads)
    .where(
      and(
        eq(
          privateRuntimeThreadHeads.fixtureNamespace,
          fixture.fixtureNamespace,
        ),
        eq(privateRuntimeThreadHeads.ownerUserId, fixture.principalId),
        eq(privateRuntimeThreadHeads.threadId, threadId),
      ),
    )
    .limit(1);
  const [run] = await connection.database
    .select()
    .from(privateModelRuns)
    .where(
      and(
        eq(privateModelRuns.fixtureNamespace, fixture.fixtureNamespace),
        eq(privateModelRuns.id, operationId),
      ),
    )
    .limit(1);
  const native = await fixture.nativeRows(operationId);
  const graph = native.graphs[0];
  const reservation = graph
    ? (
        await connection.database
          .select()
          .from(providerBudgetReservations)
          .where(
            and(
              eq(
                providerBudgetReservations.fixtureNamespace,
                fixture.fixtureNamespace,
              ),
              eq(providerBudgetReservations.graphId, graph.graphId),
            ),
          )
          .limit(1)
      )[0]
    : undefined;
  const attempt = await fixture.attemptService.readLatest({ operationId });
  return { operation, head, run, native, graph, reservation, attempt };
}

async function configureCompactionHostScenario(
  fixture: Awaited<ReturnType<typeof createTurnHostFixture>>,
) {
  const suffix = randomUUID().replaceAll("-", "");
  const firstMarker = "compaction-history-one-" + suffix;
  const secondMarker = "compaction-history-two-" + suffix;
  const tailMarker = "compaction-tail-" + suffix;
  const triggerMarker = "compaction-trigger-" + suffix;
  const firstHistoryText =
    firstMarker +
    " " +
    "Approved project context remains useful. ".repeat(64).trimEnd();
  const secondHistoryText =
    secondMarker +
    " " +
    "The earlier decision applies to future work. ".repeat(64).trimEnd();
  const tailText =
    tailMarker + " The latest historical note stays in the tail.";
  const triggerText =
    triggerMarker + " Use the earlier decisions and latest note to answer.";
  const firstHistory = await fixture.appendIntent(firstHistoryText);
  const secondHistory = await fixture.appendIntent(secondHistoryText);
  const tail = await fixture.appendIntent(tailText);
  const trigger = await fixture.appendIntent(triggerText);
  const summaryText = "Synthetic summary of the earlier project decisions.";
  const finalReply =
    "The summary and retained tail answer the current request.";
  const nextReply =
    "The next turn still has the compacted history and prior reply.";

  const summaryModelName = "synthetic-summary-" + suffix;
  const summaryModelProfile = {
    ...fixture.wire.profile,
    requestedModel: summaryModelName,
    revision: "synthetic-summary-model-v1-" + suffix,
    maxOutputTokens: 64,
  };
  const summaryProfile = freezeConversationRuntimeProviderProfile({
    ...fixture.providerProfile.profile,
    modelProfile: summaryModelProfile,
    allowedReturnedModels: [summaryModelName],
  });
  const summarySemantic = await fixture.attemptService.registerProfileGate({
    profile: summaryProfile,
    decision: {
      reasonCode: "synthetic_host_summary_profile_approval",
      decisionDigest: digest(
        "synthetic-summary-profile:" + fixture.fixtureNamespace,
      ),
    },
  });
  expect(summarySemantic.status).toBe("registered");
  if (summarySemantic.status !== "registered") {
    throw new Error("Expected the separate synthetic summary profile gate.");
  }

  fixture.hostOptions.budgetProfile = {
    ...fixture.hostOptions.budgetProfile,
    window: 8_192,
    maxInputTokens: 7_000,
    compactionTriggerTokens: 7_000,
  };
  fixture.hostOptions.compaction = {
    ...fixture.hostOptions.compaction,
    summaryProfile,
    budgetProfile: {
      ...fixture.hostOptions.compaction.budgetProfile,
      modelProfileRevision: summaryModelProfile.revision,
      window: 16_384,
      maxInputTokens: 15_000,
      outputReserve: summaryModelProfile.maxOutputTokens,
      compactionTriggerTokens: 15_000,
    },
    retention: {
      revision: "synthetic-host-compaction-retention-v1",
      reserveTokens: 128,
      keepRecentTokens: 96,
    },
    maxPasses: 1,
  };
  const countMeasurements: Array<
    Readonly<{
      requestBytes: number;
      inputTokens: number;
      requestDigest: string;
      projectionDigest: string;
    }>
  > = [];
  fixture.hostOptions.countInput = vi.fn(async (projection) => {
    // Synthetic byte estimate only; it is not Provider token or cost evidence.
    const requestBytes = Buffer.byteLength(
      JSON.stringify(projection.request),
      "utf8",
    );
    const inputTokens = requestBytes + 512;
    countMeasurements.push({
      requestBytes,
      inputTokens,
      requestDigest: projection.requestDigest,
      projectionDigest: projection.projectionDigest,
    });
    return {
      status: "counted" as const,
      requestDigest: projection.requestDigest,
      projectionDigest: projection.projectionDigest,
      inputTokens,
      method: "conservative_estimate" as const,
    };
  });
  fixture.setPlanResponder((input) => ({
    status: "ready",
    authorization: {
      state: "authorized",
      revision: 1,
      decisionDigest: digest(
        "synthetic-compaction-authorization:" + input.turn.operationId,
      ),
    },
    runPolicy: {
      schemaVersion: "ecr_runtime_run_policy/1",
      revision: "synthetic-compaction-run-policy-v1",
      maxProviderAttempts: 2,
      deadlineAt: new Date(Date.now() + 5 * 60_000).toISOString(),
      approvedProfileDigests: [
        summaryProfile.digest,
        fixture.providerProfile.digest,
      ].sort(),
    },
    reservation: {
      inputTokens: 30_000,
      outputTokens:
        summaryModelProfile.maxOutputTokens +
        fixture.wire.profile.maxOutputTokens,
      nanoUsd: 200_000,
    },
    worstCase: {
      inputTokens: input.countEvidence.inputTokens,
      outputTokens: input.maxOutputTokens,
      nanoUsd: 100_000,
    },
    availability: {
      gateId: fixture.availability.gateId,
      revision: fixture.availability.revision,
    },
    semantic:
      input.purpose === "compaction"
        ? {
            breakerId: summarySemantic.breakerId,
            revision: summarySemantic.revision,
          }
        : {
            breakerId: fixture.semantic.breakerId,
            revision: fixture.semantic.revision,
          },
  }));
  fixture.setFetchResponder(({ callIndex }) => {
    if (callIndex === 1) {
      return jsonResponse(
        successfulResponse(
          summaryModelName,
          summaryText,
          "resp_private_runtime_summary_" + suffix,
        ),
      );
    }
    if (callIndex === 2) {
      return jsonResponse(
        successfulResponse(
          fixture.wire.profile.requestedModel,
          finalReply,
          "resp_private_runtime_compacted_reply_" + suffix,
        ),
      );
    }
    if (callIndex === 3) {
      return jsonResponse(
        successfulResponse(
          fixture.wire.profile.requestedModel,
          nextReply,
          "resp_private_runtime_compacted_next_" + suffix,
        ),
      );
    }
    throw new Error("Unexpected additional compaction Provider request.");
  });
  return {
    suffix,
    firstMarker,
    secondMarker,
    tailMarker,
    triggerMarker,
    firstHistoryText,
    secondHistoryText,
    tailText,
    triggerText,
    firstHistory,
    secondHistory,
    tail,
    trigger,
    summaryText,
    finalReply,
    nextReply,
    summaryModelName,
    summaryModelProfile,
    summaryProfile,
    summarySemantic,
    countMeasurements,
  };
}

async function configureCompactionHostForCurrentRun(
  fixture: Awaited<ReturnType<typeof createTurnHostFixture>>,
  responses: Readonly<{
    summaryTexts: readonly string[];
    replyTexts: readonly string[];
    maxProviderAttempts?: number;
    maxPasses?: number;
    maxSummaryInputTokens?: number;
    maxConversationInputTokens?: number;
    reservationOutputTokens?: number;
    countUnavailableAtCall?: number;
    afterSummaryResponse?: (summaryIndex: number) => Promise<void> | void;
  }>,
) {
  const suffix = randomUUID().replaceAll("-", "");
  const summaryModelName = `synthetic-summary-${suffix}`;
  const summaryModelProfile = {
    ...fixture.wire.profile,
    requestedModel: summaryModelName,
    revision: `synthetic-summary-model-v1-${suffix}`,
    maxOutputTokens: 256,
  };
  const summaryProfile = freezeConversationRuntimeProviderProfile({
    ...fixture.providerProfile.profile,
    modelProfile: summaryModelProfile,
    allowedReturnedModels: [summaryModelName],
  });
  const summarySemantic = await fixture.attemptService.registerProfileGate({
    profile: summaryProfile,
    decision: {
      reasonCode: "synthetic_host_summary_profile_approval",
      decisionDigest: digest(
        `synthetic-summary-profile:${fixture.fixtureNamespace}:${suffix}`,
      ),
    },
  });
  expect(summarySemantic.status).toBe("registered");
  if (summarySemantic.status !== "registered") {
    throw new Error("Expected the synthetic summary profile gate.");
  }

  const maxSummaryInputTokens = responses.maxSummaryInputTokens ?? 15_000;
  const maxConversationInputTokens =
    responses.maxConversationInputTokens ?? 7_000;
  fixture.hostOptions.budgetProfile = {
    ...fixture.hostOptions.budgetProfile,
    window: 8_192,
    maxInputTokens: maxConversationInputTokens,
    compactionTriggerTokens: maxConversationInputTokens,
  };
  fixture.hostOptions.compaction = {
    ...fixture.hostOptions.compaction,
    summaryProfile,
    budgetProfile: {
      ...fixture.hostOptions.compaction.budgetProfile,
      modelProfileRevision: summaryModelProfile.revision,
      window: 16_384,
      maxInputTokens: maxSummaryInputTokens,
      outputReserve: summaryModelProfile.maxOutputTokens,
      compactionTriggerTokens: maxSummaryInputTokens,
    },
    retention: {
      revision: `synthetic-host-compaction-retention-v1-${suffix}`,
      reserveTokens: 128,
      keepRecentTokens: 96,
    },
    maxPasses: responses.maxPasses ?? 1,
  };
  const countMeasurements: Array<
    Readonly<{
      requestBytes: number;
      inputTokens: number;
      requestDigest: string;
      projectionDigest: string;
    }>
  > = [];
  fixture.hostOptions.countInput = vi.fn(async (projection) => {
    // Synthetic UTF-8 byte estimate only; this is not live token or cost evidence.
    const requestBytes = Buffer.byteLength(
      JSON.stringify(projection.request),
      "utf8",
    );
    const inputTokens = requestBytes + 512;
    countMeasurements.push({
      requestBytes,
      inputTokens,
      requestDigest: projection.requestDigest,
      projectionDigest: projection.projectionDigest,
    });
    if (responses.countUnavailableAtCall === countMeasurements.length) {
      return { status: "unavailable" as const };
    }
    return {
      status: "counted" as const,
      requestDigest: projection.requestDigest,
      projectionDigest: projection.projectionDigest,
      inputTokens,
      method: "conservative_estimate" as const,
    };
  });

  const maxProviderAttempts = responses.maxProviderAttempts ?? 3;
  fixture.setPlanResponder((input) => ({
    status: "ready",
    authorization: {
      state: "authorized",
      revision: 1,
      decisionDigest: digest(
        `synthetic-compaction-authorization:${input.turn.operationId}`,
      ),
    },
    runPolicy: {
      schemaVersion: "ecr_runtime_run_policy/1",
      revision: `synthetic-compaction-run-policy-v1-${suffix}`,
      maxProviderAttempts,
      deadlineAt: new Date(Date.now() + 5 * 60_000).toISOString(),
      approvedProfileDigests: [
        summaryProfile.digest,
        fixture.providerProfile.digest,
      ].sort(),
    },
    reservation: {
      inputTokens: 50_000,
      outputTokens:
        responses.reservationOutputTokens ??
        summaryModelProfile.maxOutputTokens * 2 +
          fixture.wire.profile.maxOutputTokens,
      nanoUsd: 500_000,
    },
    worstCase: {
      inputTokens: input.countEvidence.inputTokens,
      outputTokens: input.maxOutputTokens,
      nanoUsd: 100_000,
    },
    availability: {
      gateId: fixture.availability.gateId,
      revision: fixture.availability.revision,
    },
    semantic:
      input.purpose === "compaction"
        ? {
            breakerId: summarySemantic.breakerId,
            revision: summarySemantic.revision,
          }
        : {
            breakerId: fixture.semantic.breakerId,
            revision: fixture.semantic.revision,
          },
  }));
  fixture.continuationPlanner.mockImplementation((input) => ({
    status: "ready",
    worstCase: {
      inputTokens: input.countEvidence.inputTokens,
      outputTokens: input.maxOutputTokens,
      nanoUsd: 50_000,
    },
    availability: {
      gateId: fixture.availability.gateId,
      revision: fixture.availability.revision,
    },
    semantic:
      input.purpose === "compaction"
        ? {
            breakerId: summarySemantic.breakerId,
            revision: summarySemantic.revision,
          }
        : {
            breakerId: fixture.semantic.breakerId,
            revision: fixture.semantic.revision,
          },
  }));

  let summaryIndex = 0;
  let replyIndex = 0;
  let countCallsAtFirstSummaryRequest: number | null = null;
  fixture.setFetchResponder(async ({ body }) => {
    const request = JSON.parse(body) as { model?: unknown };
    if (request.model === summaryModelName) {
      const text = responses.summaryTexts[summaryIndex];
      summaryIndex += 1;
      if (text === undefined) {
        throw new Error("Unexpected additional summary Provider request.");
      }
      if (summaryIndex === 1) {
        countCallsAtFirstSummaryRequest = countMeasurements.length;
      }
      const response = jsonResponse(
        successfulResponse(
          summaryModelName,
          text,
          `resp_private_runtime_summary_${suffix}_${summaryIndex}`,
        ),
      );
      await responses.afterSummaryResponse?.(summaryIndex);
      return response;
    }
    if (request.model === fixture.wire.profile.requestedModel) {
      const text = responses.replyTexts[replyIndex];
      replyIndex += 1;
      if (text === undefined) {
        throw new Error("Unexpected additional conversation Provider request.");
      }
      return jsonResponse(
        successfulResponse(
          fixture.wire.profile.requestedModel,
          text,
          `resp_private_runtime_reply_${suffix}_${replyIndex}`,
        ),
      );
    }
    throw new Error("Unexpected Provider model in compaction consumer.");
  });

  return {
    suffix,
    summaryModelName,
    summaryModelProfile,
    summaryProfile,
    summarySemantic,
    countMeasurements,
    readCountCallsAtFirstSummaryRequest: () => countCallsAtFirstSummaryRequest,
  };
}

async function createRealSplitTurnHistoryScenario() {
  const fixture = await createTurnHostFixture();
  const suffix = randomUUID().replaceAll("-", "");
  const firstHumanText =
    `split-history-one-${suffix} ` +
    "The first approved decision remains relevant. ".repeat(64).trimEnd();
  const firstAssistantText =
    `published-assistant-one-${suffix} ` +
    "I recorded the first decision and its rationale. ".repeat(8).trimEnd();
  const secondHumanText =
    `split-history-two-${suffix} ` +
    "The later decision adds a constraint for the same work. "
      .repeat(64)
      .trimEnd();
  const secondAssistantText =
    `published-assistant-two-${suffix} ` +
    "I recorded the later constraint and how it changes the plan. "
      .repeat(8)
      .trimEnd();
  const triggerText = `split-current-trigger-${suffix} Apply both decisions and keep the latest context.`;
  const historySummary = `History summary for ${suffix}: the approved decision remains relevant.`;
  const turnPrefixSummary = `Turn-prefix summary for ${suffix}: the later constraint changes the plan.`;
  const finalReply = `The two summaries and retained trigger answer ${suffix}.`;

  fixture.setFetchResponder(({ callIndex }) => {
    const text =
      callIndex === 1
        ? firstAssistantText
        : callIndex === 2
          ? secondAssistantText
          : undefined;
    if (text === undefined) {
      throw new Error("Unexpected Provider request while creating history.");
    }
    return jsonResponse(
      successfulResponse(
        fixture.wire.profile.requestedModel,
        text,
        `resp_private_runtime_history_${suffix}_${callIndex}`,
      ),
    );
  });

  const firstIntent = await fixture.appendIntent(firstHumanText);
  const firstResult = await fixture.createHost().run({
    admission: firstIntent.admission,
    workerId: `private-host-split-history-one-${suffix}`,
    safetyIdentifier: `private-host-split-history-one-safety-${suffix}`,
  });
  expect(firstResult.status).toBe("published");
  if (firstResult.status !== "published") {
    throw new Error("Expected the first real history turn to publish.");
  }
  const firstReadback = await fixture
    .getConversationReader()
    .getThreadPage(fixture.principalId, fixture.thread.id);
  expect(firstReadback.messages).toContainEqual(
    expect.objectContaining({
      authorType: "private_ai",
      id: firstResult.outputMessageId,
      content: firstAssistantText,
    }),
  );

  const secondIntent = await fixture.appendIntent(secondHumanText);
  const secondResult = await fixture.createHost().run({
    admission: secondIntent.admission,
    workerId: `private-host-split-history-two-${suffix}`,
    safetyIdentifier: `private-host-split-history-two-safety-${suffix}`,
  });
  expect(secondResult.status).toBe("published");
  if (secondResult.status !== "published") {
    throw new Error("Expected the second real history turn to publish.");
  }
  fixture.rebuildConversationReader();
  const secondReadback = await fixture
    .getConversationReader()
    .getThreadPage(fixture.principalId, fixture.thread.id);
  expect(secondReadback.messages).toContainEqual(
    expect.objectContaining({
      authorType: "private_ai",
      id: secondResult.outputMessageId,
      content: secondAssistantText,
    }),
  );

  const trigger = await fixture.appendIntent(triggerText);
  return {
    fixture,
    suffix,
    firstHumanText,
    firstAssistantText,
    secondHumanText,
    secondAssistantText,
    triggerText,
    historySummary,
    turnPrefixSummary,
    finalReply,
    firstIntent,
    firstResult,
    secondIntent,
    trigger,
  };
}

async function createMultiPassHostScenario(
  options: Readonly<{
    maxPasses?: number;
    maxProviderAttempts?: number;
    includeSecondHistory?: boolean;
    compactionTriggerTokens?: number;
    runtimeRevision?: string;
  }> = {},
) {
  const fixture = await createTurnHostFixture(options.runtimeRevision);
  if (options.runtimeRevision === privateRuntimeMemoryFeatureRevision) {
    await configureTypedPersonalProfile(fixture);
  }
  const suffix = randomUUID().replaceAll("-", "");
  const firstMarker = `multi-pass-history-one-${suffix}`;
  const secondMarker = `multi-pass-history-two-${suffix}`;
  const tailMarker = `multi-pass-tail-${suffix}`;
  const triggerMarker = `multi-pass-trigger-${suffix}`;
  const firstHistoryText =
    firstMarker +
    " " +
    "Approved project context remains useful. ".repeat(64).trimEnd();
  const secondHistoryText =
    secondMarker +
    " " +
    "The earlier decision applies to future work. ".repeat(80).trimEnd();
  const tailText = `${tailMarker} Keep this latest historical note.`;
  const triggerText = `${triggerMarker} Use the earlier decision and latest note.`;
  const firstHistory = await fixture.appendIntent(firstHistoryText);
  const secondHistory =
    options.includeSecondHistory === false
      ? null
      : await fixture.appendIntent(secondHistoryText);
  const tail =
    options.includeSecondHistory === false
      ? null
      : await fixture.appendIntent(tailText);
  const trigger = await fixture.appendIntent(triggerText);
  const firstSummaryText =
    `First-pass summary ${suffix}: ` +
    "The earliest verified project decision remains useful. ".repeat(12);
  const secondSummaryText = `Second-pass summary ${suffix}: retain the remaining project context.`;
  const replyText = `Reply after two summaries ${suffix}.`;
  const nextReplyText = `Reply on the next turn ${suffix}.`;
  const compaction = await configureCompactionHostForCurrentRun(fixture, {
    summaryTexts: [firstSummaryText, secondSummaryText],
    replyTexts: [replyText, nextReplyText],
    ...(options.maxProviderAttempts === undefined
      ? {}
      : { maxProviderAttempts: options.maxProviderAttempts }),
    ...(options.maxPasses === undefined
      ? {}
      : { maxPasses: options.maxPasses }),
  });
  if (options.compactionTriggerTokens !== undefined) {
    fixture.hostOptions.budgetProfile = {
      ...fixture.hostOptions.budgetProfile,
      maxInputTokens: options.compactionTriggerTokens,
      compactionTriggerTokens: options.compactionTriggerTokens,
    };
  }
  const runInput = {
    admission: trigger.admission,
    workerId: `private-host-multi-pass-${suffix}`,
    safetyIdentifier: `private-host-multi-pass-safety-${suffix}`,
  };
  return {
    fixture,
    suffix,
    firstMarker,
    secondMarker,
    tailMarker,
    triggerMarker,
    firstHistory,
    secondHistory,
    tail,
    trigger,
    firstHistoryText,
    secondHistoryText,
    tailText,
    triggerText,
    firstSummaryText,
    secondSummaryText,
    replyText,
    nextReplyText,
    compaction,
    runInput,
  };
}

async function readMultiPassCheckpoint(
  fixture: Awaited<ReturnType<typeof createTurnHostFixture>>,
) {
  const [checkpoint] = await connection.database
    .select({
      id: privateRuntimeCheckpoints.id,
      revision: privateRuntimeCheckpoints.revision,
      throughSeq: privateRuntimeCheckpoints.throughSeq,
      summary: privateRuntimeCheckpoints.summary,
      sourceRefs: privateRuntimeCheckpoints.sourceRefs,
      generationProof: privateRuntimeCheckpoints.generationProof,
    })
    .from(privateRuntimeCheckpoints)
    .where(
      and(
        eq(
          privateRuntimeCheckpoints.fixtureNamespace,
          fixture.fixtureNamespace,
        ),
        eq(privateRuntimeCheckpoints.ownerUserId, fixture.principalId),
        eq(privateRuntimeCheckpoints.threadId, fixture.thread.id),
      ),
    )
    .limit(1);
  return checkpoint ?? null;
}

function configureTwoAttemptToolHost(
  fixture: Awaited<ReturnType<typeof createTurnHostFixture>>,
  syntheticCounter?: CreatePrivateRuntimeTurnHostOptions["countInput"],
) {
  const countMeasurements: Array<
    Readonly<{
      requestDigest: string;
      projectionDigest: string;
      requestBytes: number;
      inputTokens: number;
    }>
  > = [];
  fixture.hostOptions.countInput = vi.fn(
    async (
      projection: Parameters<
        CreatePrivateRuntimeTurnHostOptions["countInput"]
      >[0],
    ) => {
      const serializedRequest = JSON.stringify(projection.request);
      const requestBytes = Buffer.byteLength(serializedRequest, "utf8");
      const counted = syntheticCounter
        ? await syntheticCounter(projection)
        : {
            status: "counted" as const,
            requestDigest: projection.requestDigest,
            projectionDigest: projection.projectionDigest,
            inputTokens: requestBytes + 512,
            method: "conservative_estimate" as const,
          };
      if (counted.status !== "counted") return counted;
      countMeasurements.push({
        requestDigest: counted.requestDigest,
        projectionDigest: counted.projectionDigest,
        requestBytes,
        inputTokens: counted.inputTokens,
      });
      return counted;
    },
  );

  const maxInputTokensPerAttempt = 7_000;
  const maxOutputTokensPerAttempt = fixture.wire.profile.maxOutputTokens;
  fixture.setPlanResponder(({ turn }) => ({
    status: "ready",
    authorization: {
      state: "authorized",
      revision: 1,
      decisionDigest: digest(`synthetic-authorization:${turn.operationId}`),
    },
    runPolicy: {
      schemaVersion: "ecr_runtime_run_policy/1",
      revision: "synthetic-host-run-policy-v1",
      maxProviderAttempts: 2,
      deadlineAt: new Date(Date.now() + 5 * 60_000).toISOString(),
      approvedProfileDigests: [fixture.providerProfile.digest],
    },
    reservation: {
      inputTokens: maxInputTokensPerAttempt * 2,
      outputTokens: maxOutputTokensPerAttempt * 2,
      nanoUsd: 100_000,
    },
    worstCase: {
      inputTokens: maxInputTokensPerAttempt,
      outputTokens: maxOutputTokensPerAttempt,
      nanoUsd: 50_000,
    },
    availability: {
      gateId: fixture.availability.gateId,
      revision: fixture.availability.revision,
    },
    semantic: {
      breakerId: fixture.semantic.breakerId,
      revision: fixture.semantic.revision,
    },
  }));
  const continuationPlanner = vi.fn<
    CreatePrivateRuntimeTurnHostOptions["prepareContinuationPlan"]
  >(() => ({
    status: "ready",
    worstCase: {
      inputTokens: maxInputTokensPerAttempt,
      outputTokens: maxOutputTokensPerAttempt,
      nanoUsd: 50_000,
    },
    availability: {
      gateId: fixture.availability.gateId,
      revision: fixture.availability.revision,
    },
    semantic: {
      breakerId: fixture.semantic.breakerId,
      revision: fixture.semantic.revision,
    },
  }));
  fixture.hostOptions.tools = {
    ...fixture.hostOptions.tools,
    maxToolCalls: 1,
  };
  fixture.hostOptions.prepareContinuationPlan = continuationPlanner;
  return { countMeasurements, continuationPlanner };
}

function configureReservationDeniedToolHost(
  fixture: Awaited<ReturnType<typeof createTurnHostFixture>>,
  query: string,
) {
  const { continuationPlanner } = configureTwoAttemptToolHost(fixture);
  continuationPlanner.mockImplementation(() => ({
    status: "ready",
    worstCase: {
      inputTokens: 8_000,
      outputTokens: fixture.wire.profile.maxOutputTokens,
      nanoUsd: 50_000,
    },
    availability: {
      gateId: fixture.availability.gateId,
      revision: fixture.availability.revision,
    },
    semantic: {
      breakerId: fixture.semantic.breakerId,
      revision: fixture.semantic.revision,
    },
  }));
  fixture.setFetchResponder(({ callIndex }) =>
    jsonResponse(
      callIndex === 1
        ? searchHistoryToolResponse(
            fixture.wire.profile.requestedModel,
            `resp_private_runtime_budget_${callIndex}`,
            `call_private_runtime_${randomUUID()}`,
            query,
          )
        : successfulResponse(
            fixture.wire.profile.requestedModel,
            "A fresh human turn publishes after the blocked tool operation.",
            `resp_private_runtime_budget_${callIndex}`,
          ),
    ),
  );
  return { continuationPlanner };
}

type SerializedMessage = Readonly<{
  role: string;
  content: Readonly<Record<string, unknown>>;
}>;

function serializedMessages(body: string): readonly SerializedMessage[] {
  const parsed: unknown = JSON.parse(body);
  if (typeof parsed !== "object" || parsed === null || !("input" in parsed)) {
    throw new Error("Expected a serialized Responses input array.");
  }
  const input = (parsed as { input?: unknown }).input;
  if (!Array.isArray(input)) {
    throw new Error("Expected a serialized Responses input array.");
  }
  return input.flatMap((item): SerializedMessage[] => {
    if (
      typeof item !== "object" ||
      item === null ||
      !("type" in item) ||
      item.type !== "message" ||
      !("role" in item) ||
      typeof item.role !== "string" ||
      !("content" in item) ||
      typeof item.content !== "string"
    ) {
      return [];
    }
    const content: unknown = JSON.parse(item.content);
    if (
      typeof content !== "object" ||
      content === null ||
      Array.isArray(content)
    ) {
      throw new Error("Expected a serialized message content object.");
    }
    return [{ role: item.role, content: content as Record<string, unknown> }];
  });
}

function serializedInputItems(body: string): readonly unknown[] {
  const parsed: unknown = JSON.parse(body);
  if (typeof parsed !== "object" || parsed === null || !("input" in parsed)) {
    throw new Error("Expected a serialized Responses input array.");
  }
  const input = (parsed as { input?: unknown }).input;
  if (!Array.isArray(input)) {
    throw new Error("Expected a serialized Responses input array.");
  }
  return input;
}

function firstToolOutput(body: string): Readonly<{
  callId: string;
  result: Readonly<{
    status: string;
    items: readonly unknown[];
    reason?: string | null;
  }>;
  text: string;
}> {
  const { callId, result } = firstToolResult(body);
  const firstItem = result.items[0];
  if (
    typeof firstItem !== "object" ||
    firstItem === null ||
    Array.isArray(firstItem) ||
    !("text" in firstItem) ||
    typeof firstItem.text !== "string"
  ) {
    throw new Error("Expected source text in the successful C4 result.");
  }
  return { callId, result, text: firstItem.text };
}

function firstToolResult(body: string): Readonly<{
  callId: string;
  result: Readonly<{
    status: string;
    items: readonly unknown[];
    reason?: string | null;
  }>;
}> {
  const item = serializedInputItems(body).find(
    (candidate) =>
      typeof candidate === "object" &&
      candidate !== null &&
      !Array.isArray(candidate) &&
      "type" in candidate &&
      candidate.type === "function_call_output",
  );
  if (
    typeof item !== "object" ||
    item === null ||
    Array.isArray(item) ||
    !("call_id" in item) ||
    typeof item.call_id !== "string" ||
    !("output" in item) ||
    typeof item.output !== "string"
  ) {
    throw new Error("Expected the replayed native tool output.");
  }
  const parsedOutput: unknown = JSON.parse(item.output);
  if (
    typeof parsedOutput !== "object" ||
    parsedOutput === null ||
    !("status" in parsedOutput) ||
    typeof parsedOutput.status !== "string" ||
    !("items" in parsedOutput) ||
    !Array.isArray(parsedOutput.items)
  ) {
    throw new Error("Expected a serialized C4 tool result.");
  }
  const result = parsedOutput as Readonly<{
    status: string;
    items: readonly unknown[];
    reason?: string | null;
  }>;
  return { callId: item.call_id, result };
}

describe("private runtime turn host", () => {
  beforeAll(() => {
    connection = createDatabaseConnection(environment);
  });

  afterAll(async () => {
    await connection.close();
  });

  it("continues compaction in a second pass within the original run", async () => {
    const scenario = await createMultiPassHostScenario({
      maxPasses: 2,
      maxProviderAttempts: 3,
    });
    const {
      fixture,
      suffix,
      firstHistory,
      secondHistory,
      tail,
      trigger,
      firstHistoryText,
      secondHistoryText,
      tailText,
      triggerText,
      firstSummaryText,
      secondSummaryText,
      replyText,
      compaction,
      runInput,
    } = scenario;
    if (secondHistory === null || tail === null) {
      throw new Error("Expected the multi-pass history and retained tail.");
    }
    const sourceSequences = await connection.database
      .select({
        id: privateMessages.id,
        sequence: privateMessages.threadSequence,
      })
      .from(privateMessages)
      .where(
        and(
          eq(privateMessages.fixtureNamespace, fixture.fixtureNamespace),
          eq(privateMessages.threadId, fixture.thread.id),
        ),
      )
      .orderBy(asc(privateMessages.threadSequence));
    const firstHistorySeq = sourceSequences.find(
      ({ id }) => id === firstHistory.human.messageId,
    )?.sequence;
    const secondHistorySeq = sourceSequences.find(
      ({ id }) => id === secondHistory.human.messageId,
    )?.sequence;
    expect(firstHistorySeq).toBeDefined();
    expect(secondHistorySeq).toBeDefined();
    if (firstHistorySeq === undefined || secondHistorySeq === undefined) {
      throw new Error("Expected canonical history sequence identities.");
    }
    const planCountBeforeCompaction =
      fixture.prepareProviderPlan.mock.calls.length;
    const requestCountBeforeCompaction = fixture.requests.length;
    const baseRetentionRevision =
      fixture.hostOptions.compaction?.retention.revision;
    if (!baseRetentionRevision) {
      throw new Error("Expected the configured base retention revision.");
    }

    const compactionPlanSpy = vi.spyOn(
      openclawCompactionPlanner,
      "planConversationCompaction",
    );
    const result = await fixture.createHost().run(runInput);
    const compactionPlans = await Promise.all(
      compactionPlanSpy.mock.results.map(async (entry) => entry.value),
    );
    compactionPlanSpy.mockRestore();
    const plannedCompactionPlans = compactionPlans.filter(
      (plan) => plan.status === "planned",
    );
    expect(plannedCompactionPlans).toHaveLength(2);
    expect(plannedCompactionPlans[0]?.retention.revision).toBe(
      baseRetentionRevision,
    );
    expect(plannedCompactionPlans[0]?.retention).toMatchObject({
      keepRecentTokens: 96,
      reserveTokens: 128,
    });
    expect(plannedCompactionPlans[1]?.retention.keepRecentTokens).toBeLessThan(
      plannedCompactionPlans[0]?.retention.keepRecentTokens ??
        Number.MAX_SAFE_INTEGER,
    );
    expect(plannedCompactionPlans[1]?.retention.revision).toBe(
      `${baseRetentionRevision}/residual-v1/${plannedCompactionPlans[1]?.retention.keepRecentTokens}`,
    );
    expect(plannedCompactionPlans[1]?.retention.reserveTokens).toBe(128);
    const observedCounts = compaction.countMeasurements.map(
      ({ inputTokens }) => inputTokens,
    );
    expect(
      result.status,
      `Expected two compaction passes then a reply; observed ${result.status === "not_completed" ? `${result.stage}/${result.reason} attempt=${result.attemptId} outcome=${result.providerOutcomeKind}` : result.status}; counts=${observedCounts.join(",")}; fetches=${fixture.fetch.mock.calls.length}.`,
    ).toBe("published");
    if (result.status !== "published") {
      throw new Error("Expected a reply after two compaction passes.");
    }

    expect(observedCounts[0]).toBeGreaterThan(7_000);
    expect(observedCounts[2]).toBeGreaterThan(7_000);
    expect(observedCounts[4]).toBeLessThanOrEqual(7_000);
    expect(fixture.fetch).toHaveBeenCalledTimes(
      requestCountBeforeCompaction + 3,
    );
    expect(fixture.prepareProviderPlan).toHaveBeenCalledTimes(
      planCountBeforeCompaction + 1,
    );
    expect(fixture.continuationPlanner).toHaveBeenCalledTimes(2);
    expect(
      fixture.continuationPlanner.mock.calls.map(([input]) => input.purpose),
    ).toEqual(["compaction", "reply"]);
    const compactionRequests = fixture.requests.slice(
      requestCountBeforeCompaction,
    );
    expect(
      compactionRequests.map(({ body }) => JSON.parse(body).model),
    ).toEqual([
      compaction.summaryModelName,
      compaction.summaryModelName,
      fixture.wire.profile.requestedModel,
    ]);
    const firstSummaryRequest = compactionRequests[0];
    const secondSummaryRequest = compactionRequests[1];
    const replyRequest = compactionRequests[2];
    if (!firstSummaryRequest || !secondSummaryRequest || !replyRequest) {
      throw new Error("Expected both summary passes and the final reply.");
    }
    expect(firstSummaryRequest.body).toContain(firstHistoryText);
    expect(firstSummaryRequest.body).not.toContain(secondHistoryText);
    expect(firstSummaryRequest.body).not.toContain(triggerText);
    expect(secondSummaryRequest.body).toContain(firstSummaryText);
    expect(secondSummaryRequest.body).toContain(secondHistoryText);
    expect(secondSummaryRequest.body).not.toContain(firstHistoryText);
    expect(secondSummaryRequest.body).not.toContain(triggerText);
    expect(replyRequest.body).toContain(triggerText);
    expect(replyRequest.body).toContain(tailText);
    expect(replyRequest.body).not.toContain(firstHistoryText);
    expect(replyRequest.body).not.toContain(secondHistoryText);

    const registration = await fixture.operationService.read({
      operationId: trigger.admission.operationId,
    });
    expect(registration.status).toBe("found");
    if (registration.status !== "found") {
      throw new Error("Expected the single multi-pass registration.");
    }
    expect(registration.receipt.firstNode.purpose).toBe("compaction");
    expect(registration.receipt.firstNode.binding.requestKind).toBe("summary");
    const nodeBindings = await connection.database
      .select({
        graphId: providerRuntimeNodeBindings.graphId,
        nodeId: providerRuntimeNodeBindings.nodeId,
        snapshotId: providerRuntimeNodeBindings.snapshotId,
        purpose: providerRuntimeNodeBindings.purpose,
        ordinal: providerRuntimeNodeBindings.ordinal,
        profile: providerRuntimeNodeBindings.profile,
        requestBinding: providerRuntimeNodeBindings.requestBinding,
        worstCaseOutputTokens: providerOperationNodes.worstCaseOutputTokens,
      })
      .from(providerRuntimeNodeBindings)
      .innerJoin(
        providerOperationNodes,
        eq(providerRuntimeNodeBindings.nodeId, providerOperationNodes.nodeId),
      )
      .where(
        and(
          eq(
            providerRuntimeNodeBindings.fixtureNamespace,
            fixture.fixtureNamespace,
          ),
          eq(providerRuntimeNodeBindings.graphId, registration.receipt.graphId),
        ),
      )
      .orderBy(asc(providerRuntimeNodeBindings.ordinal));
    expect(nodeBindings.map(({ purpose }) => purpose)).toEqual([
      "compaction",
      "compaction",
      "reply",
    ]);
    expect(nodeBindings.map(({ ordinal }) => ordinal)).toEqual([1, 2, 3]);
    expect(nodeBindings.map(({ graphId }) => graphId)).toEqual([
      registration.receipt.graphId,
      registration.receipt.graphId,
      registration.receipt.graphId,
    ]);
    expect(new Set(nodeBindings.map(({ snapshotId }) => snapshotId)).size).toBe(
      3,
    );
    expect(nodeBindings[0]?.snapshotId).toBe(
      registration.receipt.firstNode.snapshotId,
    );

    const [reservation] = await connection.database
      .select()
      .from(providerBudgetReservations)
      .where(
        and(
          eq(
            providerBudgetReservations.fixtureNamespace,
            fixture.fixtureNamespace,
          ),
          eq(providerBudgetReservations.graphId, registration.receipt.graphId),
        ),
      )
      .limit(1);
    expect(reservation).toMatchObject({
      state: "reserved",
      reservedInputTokens: 50_000,
      reservedOutputTokens:
        compaction.summaryModelProfile.maxOutputTokens * 2 +
        fixture.wire.profile.maxOutputTokens,
      reservedNanoUsd: 500_000,
      revision: 4,
    });

    const latestAttempt = await fixture.attemptService.readLatest({
      operationId: trigger.admission.operationId,
    });
    expect(latestAttempt).toMatchObject({
      status: "found",
      receipt: { admission: { operationId: registration.receipt.operationId } },
    });
    if (latestAttempt.status !== "found") {
      throw new Error("Expected the final multi-pass reply attempt.");
    }
    expect(latestAttempt.receipt.admission.ordinal).toBe(3);
    expect(latestAttempt.receipt.admission.nodeId).toBe(
      nodeBindings[2]?.nodeId,
    );

    const firstSummaryAttempt = await fixture.attemptService.read({
      operationId: trigger.admission.operationId,
      nodeId: nodeBindings[0]!.nodeId,
    });
    const secondSummaryAttempt = await fixture.attemptService.read({
      operationId: trigger.admission.operationId,
      nodeId: nodeBindings[1]!.nodeId,
    });
    expect(firstSummaryAttempt).toMatchObject({
      status: "found",
      receipt: {
        admission: { ordinal: 1, purpose: "compaction" },
        firstTerminal: {
          sequence: 1,
          kind: "result",
          payload: { outcomeKind: "summary" },
        },
      },
    });
    expect(secondSummaryAttempt).toMatchObject({
      status: "found",
      receipt: {
        admission: { ordinal: 2, purpose: "compaction" },
        firstTerminal: {
          sequence: 1,
          kind: "result",
          payload: { outcomeKind: "summary" },
        },
      },
    });
    if (
      firstSummaryAttempt.status !== "found" ||
      secondSummaryAttempt.status !== "found"
    ) {
      throw new Error("Expected both durable summary first-terminal results.");
    }

    const secondSummaryPlannerInput =
      fixture.continuationPlanner.mock.calls[0]?.[0];
    const replyPlannerInput = fixture.continuationPlanner.mock.calls[1]?.[0];
    const secondSummaryBody = JSON.parse(secondSummaryRequest.body) as {
      max_output_tokens?: unknown;
    };
    const replyBody = JSON.parse(replyRequest.body) as {
      max_output_tokens?: unknown;
    };
    expect(secondSummaryPlannerInput).toMatchObject({
      purpose: "compaction",
      requestKind: "summary",
      profile: { digest: compaction.summaryProfile.digest },
      maxOutputTokens: secondSummaryBody.max_output_tokens,
    });
    expect(replyPlannerInput).toMatchObject({
      purpose: "reply",
      requestKind: "conversation",
      profile: { digest: fixture.providerProfile.digest },
      maxOutputTokens: replyBody.max_output_tokens,
    });
    expect(nodeBindings[1]?.requestBinding).toMatchObject({
      profileDigest: compaction.summaryProfile.digest,
      requestKind: "summary",
      maxOutputTokens: secondSummaryBody.max_output_tokens,
    });
    expect(nodeBindings[1]?.worstCaseOutputTokens).toBe(
      secondSummaryBody.max_output_tokens,
    );
    expect(nodeBindings[2]?.requestBinding).toMatchObject({
      profileDigest: fixture.providerProfile.digest,
      requestKind: "conversation",
      maxOutputTokens: replyBody.max_output_tokens,
    });
    expect(nodeBindings[2]?.worstCaseOutputTokens).toBe(
      replyBody.max_output_tokens,
    );

    const [checkpoint] = await connection.database
      .select({
        id: privateRuntimeCheckpoints.id,
        revision: privateRuntimeCheckpoints.revision,
        throughSeq: privateRuntimeCheckpoints.throughSeq,
        summary: privateRuntimeCheckpoints.summary,
        sourceRefs: privateRuntimeCheckpoints.sourceRefs,
        generationProof: privateRuntimeCheckpoints.generationProof,
      })
      .from(privateRuntimeCheckpoints)
      .where(
        and(
          eq(
            privateRuntimeCheckpoints.fixtureNamespace,
            fixture.fixtureNamespace,
          ),
          eq(privateRuntimeCheckpoints.ownerUserId, fixture.principalId),
          eq(privateRuntimeCheckpoints.threadId, fixture.thread.id),
        ),
      )
      .limit(1);
    expect(checkpoint).toBeDefined();
    if (!checkpoint) throw new Error("Expected the two-pass checkpoint.");
    expect(checkpoint.revision).toBe(2n);
    expect(checkpoint.throughSeq).toBe(BigInt(secondHistorySeq));
    expect(checkpoint.throughSeq).toBeGreaterThan(BigInt(firstHistorySeq));
    expect(checkpoint.summary).toBe(secondSummaryText);
    expect(checkpoint.sourceRefs).toHaveLength(2);
    expect(checkpoint.sourceRefs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ sourceId: firstHistory.human.messageId }),
        expect.objectContaining({ sourceId: secondHistory.human.messageId }),
      ]),
    );
    expect(checkpoint.generationProof).toMatchObject({
      schemaVersion: "ecr_private_checkpoint_generation/1",
      operationId: trigger.admission.operationId,
      sourceSnapshotId: nodeBindings[1]?.snapshotId,
      previousCheckpoint: {
        id: checkpoint.id,
        revision: "1",
      },
      phases: [
        expect.objectContaining({
          phase: "history",
          nodeId: nodeBindings[1]?.nodeId,
          attemptId: secondSummaryAttempt.receipt.admission.attemptId,
          admissionEventDigest: secondSummaryAttempt.receipt.eventDigest,
          resultEventDigest:
            secondSummaryAttempt.receipt.firstTerminal?.eventDigest,
          resultDigest:
            secondSummaryAttempt.receipt.firstTerminal?.payload.resultDigest,
        }),
      ],
    });
    expect(secondSummaryRequest.clientRequestId).toBe(
      secondSummaryAttempt.receipt.admission.clientRequestId,
    );
    expect(replyRequest.clientRequestId).toBe(
      latestAttempt.receipt.admission.clientRequestId,
    );

    const publicationStore = createPrivateRuntimePublicationStore({
      database: connection.database,
      fixtureNamespace: fixture.fixtureNamespace,
      supportedPublicationRuntimeRevisions: ["runtime-v1"],
    });
    const publicationRead = await publicationStore.read({
      principalId: fixture.principalId,
      threadId: fixture.thread.id,
      operationId: trigger.admission.operationId,
    });
    expect(publicationRead.status).toBe("found");
    if (publicationRead.status !== "found") {
      throw new Error("Expected the final conversation publication binding.");
    }
    expect(publicationRead.provider).toMatchObject({
      node: { nodeId: latestAttempt.receipt.nodeId },
      attempt: { attemptId: latestAttempt.receipt.attemptId },
    });

    const replay = await fixture.createHost().run(runInput);
    expect(replay).toMatchObject({
      status: "replayed",
      operationId: trigger.admission.operationId,
      outputMessageId: result.outputMessageId,
    });
    expect(fixture.fetch).toHaveBeenCalledTimes(
      requestCountBeforeCompaction + 3,
    );

    const nextTurn = await fixture.appendIntent(
      `Next-turn marker ${suffix} uses the generated checkpoint and prior answer.`,
    );
    const nextResult = await fixture.createHost().run({
      admission: nextTurn.admission,
      workerId: `private-host-multi-pass-next-${suffix}`,
      safetyIdentifier: `private-host-multi-pass-next-safety-${suffix}`,
    });
    expect(nextResult.status).toBe("published");
    expect(fixture.fetch).toHaveBeenCalledTimes(
      requestCountBeforeCompaction + 4,
    );
    const nextRequest = fixture.requests[requestCountBeforeCompaction + 3];
    if (!nextRequest) throw new Error("Expected the next-turn request.");
    expect(nextRequest.body).toContain(secondSummaryText);
    expect(nextRequest.body).toContain(tailText);
    expect(nextRequest.body).toContain(replyText);
    const nextMessages = serializedMessages(nextRequest.body);
    const nextContext = nextMessages.find(
      ({ content }) => content.kind === "runtime_context",
    );
    expect(nextContext?.content).toMatchObject({
      checkpoint: {
        id: checkpoint.id,
        revision: checkpoint.revision.toString(),
        throughSeq: checkpoint.throughSeq.toString(),
        summary: secondSummaryText,
      },
    });
    expect(
      nextMessages.some(
        ({ role, content }) =>
          role === "assistant" &&
          content.kind === "assistant_message" &&
          content.text === replyText,
      ),
    ).toBe(true);
  });

  it.each([
    {
      label: "the configured pass limit",
      options: { maxPasses: 1, maxProviderAttempts: 3 },
      stop: { stage: "context", reason: "needs_compaction" },
    },
    {
      label: "the original run attempt limit",
      options: { maxPasses: 2, maxProviderAttempts: 2 },
      stop: { stage: "policy", reason: "attempt_limit" },
    },
  ])(
    "stops after a committed first pass at $label",
    async ({ options, stop }) => {
      const scenario = await createMultiPassHostScenario(options);
      const { fixture, trigger, firstSummaryText, runInput, compaction } =
        scenario;
      const result = await fixture.createHost().run(runInput);
      expect(result).toMatchObject({
        status: "not_completed",
        operationId: trigger.admission.operationId,
        ...stop,
      });
      expect(fixture.fetch).toHaveBeenCalledTimes(1);

      const latest = await fixture.attemptService.readLatest({
        operationId: trigger.admission.operationId,
      });
      expect(latest.status).toBe("found");
      if (latest.status !== "found") {
        throw new Error("Expected the committed first summary attempt.");
      }
      expect(latest.receipt).toMatchObject({
        admission: { ordinal: 1, purpose: "compaction" },
        firstTerminal: {
          sequence: 1,
          kind: "result",
          payload: { outcomeKind: "summary" },
        },
      });
      const checkpointBeforeReplay = await readMultiPassCheckpoint(fixture);
      expect(checkpointBeforeReplay).toMatchObject({
        revision: 1n,
        summary: firstSummaryText,
        generationProof: {
          schemaVersion: "ecr_private_checkpoint_generation/1",
          operationId: trigger.admission.operationId,
        },
      });
      expect(compaction.countMeasurements.length).toBeGreaterThanOrEqual(3);

      const rows = await fixture.nativeRows(trigger.admission.operationId);
      expect(rows.attempts).toHaveLength(1);
      expect(rows.publications).toHaveLength(0);
      const stopped = await readPrivateRuntimeRecoveryEvidence(
        fixture,
        trigger.admission.operationId,
      );
      if (
        !stopped.operation ||
        !stopped.head ||
        !stopped.run ||
        !stopped.reservation
      ) {
        throw new Error("Expected the owned summary-stop evidence.");
      }
      expect(stopped.operation).toMatchObject({ state: "failed" });
      if (stopped.operation.fence === null) {
        throw new Error("Expected the stopped summary operation fence.");
      }
      expect(stopped.head.fence).toBe(stopped.operation.fence + 1n);
      expect(stopped.run).toMatchObject({
        status: "withheld",
        failureKind: "runtime_interrupted",
        inputManifestHash: expect.stringMatching(/^[a-f0-9]{64}$/),
        completedAt: stopped.operation.updatedAt,
      });
      expect(stopped.attempt).toEqual(latest);
      expect(stopped.native.attempts).toHaveLength(1);
      expect(stopped.native.publications).toEqual([]);
      expect(stopped.reservation.state).toBe("reserved");
      expect(await readMultiPassCheckpoint(fixture)).toEqual(
        checkpointBeforeReplay,
      );
      const countMeasurementsBeforeReplay = compaction.countMeasurements.length;
      const replay = await fixture.createHost().run(runInput);
      expect(replay).toMatchObject({
        status: "not_completed",
        stage: "recovery",
        reason: "runtime_interrupted",
        attemptId: latest.receipt.admission.attemptId,
      });
      expect(fixture.fetch).toHaveBeenCalledTimes(1);
      expect(compaction.countMeasurements).toHaveLength(
        countMeasurementsBeforeReplay,
      );
      expect(await readMultiPassCheckpoint(fixture)).toEqual(
        checkpointBeforeReplay,
      );
      expect(
        await readPrivateRuntimeRecoveryEvidence(
          fixture,
          trigger.admission.operationId,
        ),
      ).toEqual(stopped);
    },
  );

  it("halves retention to zero and stops when no newer prefix can be summarized", async () => {
    const scenario = await createMultiPassHostScenario({
      maxPasses: 2,
      maxProviderAttempts: 3,
      includeSecondHistory: false,
      compactionTriggerTokens: 1_000,
    });
    const { fixture, trigger, firstSummaryText, runInput, compaction } =
      scenario;
    const baseCompaction = fixture.hostOptions.compaction;
    if (baseCompaction === undefined) {
      throw new Error("Expected the synthetic compaction configuration.");
    }
    fixture.hostOptions.compaction = {
      ...baseCompaction,
      retention: { ...baseCompaction.retention, keepRecentTokens: 1 },
    };
    const planSpy = vi.spyOn(
      openclawCompactionPlanner,
      "planConversationCompaction",
    );
    const result = await fixture.createHost().run(runInput);
    const plannedRetentionTargets = planSpy.mock.calls.map(
      ([, retention]) => retention.keepRecentTokens,
    );
    planSpy.mockRestore();

    expect(result).toMatchObject({
      status: "not_completed",
      operationId: trigger.admission.operationId,
      stage: "context",
      reason: "no_new_prefix",
    });
    expect(plannedRetentionTargets[0]).toBe(1);
    expect(plannedRetentionTargets.slice(1).at(-1)).toBe(0);
    expect(
      plannedRetentionTargets
        .slice(1)
        .every((target, index, targets) =>
          index === 0 ? target < 1 : target < (targets[index - 1] ?? 1),
        ),
    ).toBe(true);
    expect(compaction.countMeasurements).toHaveLength(3);
    expect(fixture.fetch).toHaveBeenCalledTimes(1);

    const latest = await fixture.attemptService.readLatest({
      operationId: trigger.admission.operationId,
    });
    expect(latest.status).toBe("found");
    if (latest.status !== "found") {
      throw new Error("Expected the single committed summary attempt.");
    }
    expect(latest.receipt).toMatchObject({
      admission: { ordinal: 1, purpose: "compaction" },
      firstTerminal: {
        sequence: 1,
        kind: "result",
        payload: { outcomeKind: "summary" },
      },
    });
    const checkpointBeforeReplay = await readMultiPassCheckpoint(fixture);
    expect(checkpointBeforeReplay).toMatchObject({
      revision: 1n,
      summary: firstSummaryText,
      generationProof: {
        schemaVersion: "ecr_private_checkpoint_generation/1",
        operationId: trigger.admission.operationId,
      },
    });
    const rows = await fixture.nativeRows(trigger.admission.operationId);
    expect(rows.attempts).toHaveLength(1);
    expect(rows.publications).toHaveLength(0);

    const replay = await fixture.createHost().run(runInput);
    expect(replay).toMatchObject({
      status: "not_completed",
      stage: "recovery",
      reason: "runtime_interrupted",
      attemptId: latest.receipt.admission.attemptId,
    });
    expect(fixture.fetch).toHaveBeenCalledTimes(1);
    expect(await readMultiPassCheckpoint(fixture)).toEqual(
      checkpointBeforeReplay,
    );
  });

  it("compacts oversized canonical history before publishing the current reply", async () => {
    const fixture = await createTurnHostFixture();
    const operationalBudget = createSyntheticOperationalBudgetEnvironment();
    fixture.hostOptions.operationalBudget = operationalBudget;
    const suffix = randomUUID().replaceAll("-", "");
    const summaryModelName = `synthetic-summary-${suffix}`;
    const summaryModelProfile = {
      ...fixture.wire.profile,
      requestedModel: summaryModelName,
      revision: `synthetic-summary-model-v1-${suffix}`,
      maxOutputTokens: 64,
    };
    const summaryProfile = freezeConversationRuntimeProviderProfile({
      ...fixture.providerProfile.profile,
      modelProfile: summaryModelProfile,
      allowedReturnedModels: [summaryModelName],
    });
    const summarySemantic = await fixture.attemptService.registerProfileGate({
      profile: summaryProfile,
      decision: {
        reasonCode: "synthetic_host_summary_profile_approval",
        decisionDigest: digest(
          `synthetic-summary-profile:${fixture.fixtureNamespace}`,
        ),
      },
    });
    expect(summarySemantic.status).toBe("registered");
    if (summarySemantic.status !== "registered") {
      throw new Error("Expected the separate synthetic summary profile gate.");
    }
    const firstMarker = `history-marker-one-${suffix}`;
    const secondMarker = `history-marker-two-${suffix}`;
    const tailMarker = `retained-tail-marker-${suffix}`;
    const triggerMarker = `current-trigger-marker-${suffix}`;
    const firstHistoryText = `${firstMarker} ${"Approved project context remains useful. ".repeat(64).trimEnd()}`;
    const secondHistoryText = `${secondMarker} ${"The earlier decision applies to future work. ".repeat(64).trimEnd()}`;
    const tailText = `${tailMarker} The latest historical note stays in the tail.`;
    const triggerText = `${triggerMarker} Use the earlier decisions and the latest note to answer.`;
    const firstHistory = await fixture.appendIntent(firstHistoryText);
    const secondHistory = await fixture.appendIntent(secondHistoryText);
    const tail = await fixture.appendIntent(tailText);
    const trigger = await fixture.appendIntent(triggerText);
    const summaryText =
      "Durable summary: the first two project decisions remain available.";
    const finalReply =
      "The compacted decisions and retained latest note answer the current request.";
    const nextReply =
      "The next turn still has the compacted history and prior reply.";
    const countMeasurements: Array<
      Readonly<{ requestBytes: number; inputTokens: number }>
    > = [];

    fixture.hostOptions.budgetProfile = {
      ...fixture.hostOptions.budgetProfile,
      window: 8_192,
      maxInputTokens: 7_000,
      compactionTriggerTokens: 7_000,
    };
    fixture.hostOptions.compaction = {
      ...fixture.hostOptions.compaction,
      summaryProfile,
      budgetProfile: {
        ...fixture.hostOptions.compaction.budgetProfile,
        modelProfileRevision: summaryModelProfile.revision,
        window: 16_384,
        maxInputTokens: 15_000,
        outputReserve: summaryModelProfile.maxOutputTokens,
        compactionTriggerTokens: 15_000,
      },
      retention: {
        revision: "synthetic-host-compaction-retention-v1",
        reserveTokens: 128,
        keepRecentTokens: 96,
      },
      maxPasses: 1,
    };
    fixture.hostOptions.countInput = vi.fn(async (projection) => {
      // Synthetic fake-provider estimate only; this is not live token or cost evidence.
      const requestBytes = Buffer.byteLength(
        JSON.stringify(projection.request),
        "utf8",
      );
      const inputTokens = requestBytes + 512;
      countMeasurements.push({ requestBytes, inputTokens });
      return {
        status: "counted" as const,
        requestDigest: projection.requestDigest,
        projectionDigest: projection.projectionDigest,
        inputTokens,
        method: "conservative_estimate" as const,
      };
    });
    fixture.setPlanResponder((planInput) => ({
      status: "ready",
      authorization: {
        state: "authorized",
        revision: 1,
        decisionDigest: digest(
          `synthetic-compaction-authorization:${planInput.turn.operationId}`,
        ),
      },
      runPolicy: {
        schemaVersion: "ecr_runtime_run_policy/1",
        revision: "synthetic-compaction-run-policy-v1",
        maxProviderAttempts: 2,
        deadlineAt: new Date(Date.now() + 5 * 60_000).toISOString(),
        approvedProfileDigests: [
          summaryProfile.digest,
          fixture.providerProfile.digest,
        ].sort(),
      },
      reservation: {
        inputTokens: 30_000,
        outputTokens:
          summaryModelProfile.maxOutputTokens +
          fixture.wire.profile.maxOutputTokens,
        nanoUsd: 200_000,
      },
      worstCase: {
        inputTokens: planInput.countEvidence.inputTokens,
        outputTokens: planInput.maxOutputTokens,
        nanoUsd: 100_000,
      },
      availability: {
        gateId: fixture.availability.gateId,
        revision: fixture.availability.revision,
      },
      semantic:
        planInput.purpose === "compaction"
          ? {
              breakerId: summarySemantic.breakerId,
              revision: summarySemantic.revision,
            }
          : {
              breakerId: fixture.semantic.breakerId,
              revision: fixture.semantic.revision,
            },
    }));
    fixture.continuationPlanner.mockImplementation((plannerInput) => ({
      status: "ready",
      worstCase: {
        inputTokens: plannerInput.countEvidence.inputTokens,
        outputTokens: plannerInput.maxOutputTokens,
        nanoUsd: 50_000,
      },
      availability: {
        gateId: fixture.availability.gateId,
        revision: fixture.availability.revision,
      },
      semantic: {
        breakerId: fixture.semantic.breakerId,
        revision: fixture.semantic.revision,
      },
    }));
    fixture.setFetchResponder(({ callIndex }) => {
      if (callIndex === 1) {
        return jsonResponse(
          successfulResponse(
            summaryModelName,
            summaryText,
            `resp_private_runtime_summary_${suffix}`,
          ),
        );
      }
      if (callIndex === 2) {
        return jsonResponse(
          successfulResponse(
            fixture.wire.profile.requestedModel,
            finalReply,
            `resp_private_runtime_compacted_reply_${suffix}`,
          ),
        );
      }
      if (callIndex === 3) {
        return jsonResponse(
          successfulResponse(
            fixture.wire.profile.requestedModel,
            nextReply,
            `resp_private_runtime_compacted_next_${suffix}`,
          ),
        );
      }
      throw new Error("Unexpected additional compaction Provider request.");
    });

    const sourceSequences = await connection.database
      .select({
        id: privateMessages.id,
        sequence: privateMessages.threadSequence,
      })
      .from(privateMessages)
      .where(
        and(
          eq(privateMessages.fixtureNamespace, fixture.fixtureNamespace),
          eq(privateMessages.threadId, fixture.thread.id),
        ),
      )
      .orderBy(asc(privateMessages.threadSequence));
    const expectedCutpoint = sourceSequences.find(
      ({ id }) => id === firstHistory.human.messageId,
    )?.sequence;
    expect(expectedCutpoint).toBeDefined();
    if (expectedCutpoint === undefined) {
      throw new Error("Expected the first source's canonical sequence.");
    }

    const runInput = {
      admission: trigger.admission,
      workerId: `private-host-compaction-worker-${suffix}`,
      safetyIdentifier: `private-host-compaction-safety-${suffix}`,
    };
    const result = await fixture.createHost().run(runInput);
    const firstCount = countMeasurements[0];
    expect(firstCount?.inputTokens).toBeGreaterThan(7_000);
    const latestAttempt = await fixture.attemptService.readLatest({
      operationId: trigger.admission.operationId,
    });
    const latestPayload =
      latestAttempt.status === "found"
        ? latestAttempt.receipt.firstTerminal?.payload
        : null;
    const providerFailureReason =
      latestPayload !== null &&
      latestPayload !== undefined &&
      latestPayload.source === "provider" &&
      "reason" in latestPayload
        ? latestPayload.reason
        : null;
    expect(
      result.status,
      `Expected summary → checkpoint → reply. Synthetic first request was ${firstCount?.inputTokens} estimated tokens (${firstCount?.requestBytes} UTF-8 request bytes + 512 margin); expected safe-prefix boundary is seq ${expectedCutpoint}; observed ${result.status === "not_completed" ? `${result.stage}/${result.reason} attempt=${result.attemptId} outcome=${result.providerOutcomeKind}` : result.status}; Provider fetches=${fixture.fetch.mock.calls.length}; latest native provider reason=${providerFailureReason}.`,
    ).toBe("published");
    if (result.status !== "published") {
      throw new Error("Expected the compaction consumer to publish its reply.");
    }

    expect(fixture.fetch).toHaveBeenCalledTimes(2);
    expect(fixture.prepareProviderPlan).toHaveBeenCalledTimes(1);
    const summaryPlanInput = fixture.prepareProviderPlan.mock.calls[0]?.[0];
    expect(summaryPlanInput).toMatchObject({
      purpose: "compaction",
      requestKind: "summary",
      profile: { digest: summaryProfile.digest },
    });
    if (!summaryPlanInput) {
      throw new Error("Expected the frozen summary plan input.");
    }
    expect(summaryPlanInput.maxOutputTokens).toBeGreaterThan(0);
    expect(summaryPlanInput.maxOutputTokens).toBeLessThanOrEqual(
      summaryModelProfile.maxOutputTokens,
    );
    const summaryRequest = fixture.requests[0];
    const replyRequest = fixture.requests[1];
    if (!summaryRequest || !replyRequest) {
      throw new Error("Expected summary followed by conversation request.");
    }
    const summaryBody = JSON.parse(summaryRequest.body) as {
      model?: unknown;
      max_output_tokens?: unknown;
      tools?: unknown;
      tool_choice?: unknown;
      text?: { format?: { type?: unknown } };
      input?: unknown;
    };
    expect(summaryBody).toMatchObject({
      model: summaryModelName,
      max_output_tokens: summaryPlanInput.maxOutputTokens,
      tools: [],
      tool_choice: "none",
      text: { format: { type: "text" } },
    });
    expect(summaryRequest.body).toContain(firstMarker);
    expect(summaryRequest.body).toContain(firstHistoryText);
    expect(summaryRequest.body).not.toContain(secondMarker);
    expect(summaryRequest.body).not.toContain(secondHistoryText);
    expect(summaryRequest.body).not.toContain(tailMarker);
    expect(summaryRequest.body).not.toContain(triggerMarker);

    const registration = await fixture.operationService.read({
      operationId: trigger.admission.operationId,
    });
    expect(registration.status).toBe("found");
    if (registration.status !== "found") {
      throw new Error("Expected the native compaction registration.");
    }
    expect(registration.receipt.firstNode.purpose).toBe("compaction");
    expect(registration.receipt.firstNode.binding.requestKind).toBe("summary");
    const summaryAttempt = await fixture.attemptService.read({
      operationId: trigger.admission.operationId,
      nodeId: registration.receipt.firstNode.nodeId,
    });
    expect(summaryAttempt).toMatchObject({
      status: "found",
      receipt: {
        admission: {
          ordinal: 1,
          purpose: "compaction",
        },
        firstTerminal: {
          sequence: 1,
          kind: "result",
          payload: { outcomeKind: "summary" },
        },
      },
    });
    if (summaryAttempt.status !== "found") {
      throw new Error("Expected the durable summary first-terminal result.");
    }
    expect(summaryRequest.clientRequestId).toBe(
      summaryAttempt.receipt.admission.clientRequestId,
    );

    const [checkpoint] = await connection.database
      .select({
        id: privateRuntimeCheckpoints.id,
        revision: privateRuntimeCheckpoints.revision,
        throughSeq: privateRuntimeCheckpoints.throughSeq,
        summary: privateRuntimeCheckpoints.summary,
        sourceRefs: privateRuntimeCheckpoints.sourceRefs,
      })
      .from(privateRuntimeCheckpoints)
      .where(
        and(
          eq(
            privateRuntimeCheckpoints.fixtureNamespace,
            fixture.fixtureNamespace,
          ),
          eq(privateRuntimeCheckpoints.ownerUserId, fixture.principalId),
          eq(privateRuntimeCheckpoints.threadId, fixture.thread.id),
        ),
      )
      .limit(1);
    expect(checkpoint).toBeDefined();
    if (!checkpoint) throw new Error("Expected the committed checkpoint.");
    expect(checkpoint.throughSeq).toBe(BigInt(expectedCutpoint));
    expect(checkpoint.summary).toBe(summaryText);
    expect(checkpoint.sourceRefs).toHaveLength(1);
    expect(checkpoint.sourceRefs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ sourceId: firstHistory.human.messageId }),
      ]),
    );

    const nodeBindings = await connection.database
      .select({
        nodeId: providerRuntimeNodeBindings.nodeId,
        purpose: providerRuntimeNodeBindings.purpose,
        ordinal: providerRuntimeNodeBindings.ordinal,
        profile: providerRuntimeNodeBindings.profile,
        requestBinding: providerRuntimeNodeBindings.requestBinding,
        worstCaseOutputTokens: providerOperationNodes.worstCaseOutputTokens,
      })
      .from(providerRuntimeNodeBindings)
      .innerJoin(
        providerOperationNodes,
        eq(providerRuntimeNodeBindings.nodeId, providerOperationNodes.nodeId),
      )
      .where(
        and(
          eq(
            providerRuntimeNodeBindings.fixtureNamespace,
            fixture.fixtureNamespace,
          ),
          eq(providerRuntimeNodeBindings.graphId, registration.receipt.graphId),
        ),
      )
      .orderBy(asc(providerRuntimeNodeBindings.ordinal));
    expect(nodeBindings.map(({ purpose }) => purpose)).toEqual([
      "compaction",
      "reply",
    ]);
    expect(nodeBindings[0]?.profile).toMatchObject({
      digest: summaryProfile.digest,
      profile: {
        modelProfile: {
          requestedModel: summaryModelName,
          revision: summaryModelProfile.revision,
        },
      },
    });
    expect(nodeBindings[0]?.requestBinding).toMatchObject({
      profileDigest: summaryProfile.digest,
      requestKind: "summary",
      maxOutputTokens: summaryPlanInput.maxOutputTokens,
    });
    expect(nodeBindings[0]?.worstCaseOutputTokens).toBe(
      summaryPlanInput.maxOutputTokens,
    );
    const replyPlanInput = fixture.continuationPlanner.mock.calls[0]?.[0];
    expect(replyPlanInput).toMatchObject({
      purpose: "reply",
      requestKind: "conversation",
      profile: { digest: fixture.providerProfile.digest },
      maxOutputTokens: fixture.wire.profile.maxOutputTokens,
    });
    expect(nodeBindings[1]?.requestBinding).toMatchObject({
      profileDigest: fixture.providerProfile.digest,
      requestKind: "conversation",
      maxOutputTokens: fixture.wire.profile.maxOutputTokens,
    });
    expect(nodeBindings[1]?.worstCaseOutputTokens).toBe(
      fixture.wire.profile.maxOutputTokens,
    );
    const finalAttempt = await fixture.attemptService.readLatest({
      operationId: trigger.admission.operationId,
    });
    expect(finalAttempt).toMatchObject({
      status: "found",
      receipt: { admission: { ordinal: 2, purpose: "reply" } },
    });
    if (finalAttempt.status !== "found") {
      throw new Error("Expected the final reply attempt.");
    }
    const quotaDecisionsBeforeReplay = await connection.database
      .select({
        attemptNumber: runtimeModelBudgetDecisions.attemptNumber,
        state: runtimeModelBudgetDecisions.state,
        reservedNanoUsd: runtimeModelBudgetDecisions.reservedNanoUsd,
      })
      .from(runtimeModelBudgetDecisions)
      .where(
        and(
          eq(
            runtimeModelBudgetDecisions.environmentName,
            operationalBudget.environmentName,
          ),
          eq(
            runtimeModelBudgetDecisions.operationId,
            trigger.admission.operationId,
          ),
        ),
      )
      .orderBy(asc(runtimeModelBudgetDecisions.attemptNumber));
    expect(quotaDecisionsBeforeReplay).toEqual([
      { attemptNumber: 1, state: "reserved", reservedNanoUsd: 100_000 },
      { attemptNumber: 2, state: "reserved", reservedNanoUsd: 50_000 },
    ]);
    expect(replyRequest.clientRequestId).toBe(
      finalAttempt.receipt.admission.clientRequestId,
    );
    expect(JSON.parse(replyRequest.body)).toMatchObject({
      model: fixture.wire.profile.requestedModel,
      max_output_tokens: fixture.wire.profile.maxOutputTokens,
    });
    const publicationStore = createPrivateRuntimePublicationStore({
      database: connection.database,
      fixtureNamespace: fixture.fixtureNamespace,
      supportedPublicationRuntimeRevisions: ["runtime-v1"],
    });
    const publicationRead = await publicationStore.read({
      principalId: fixture.principalId,
      threadId: fixture.thread.id,
      operationId: trigger.admission.operationId,
    });
    expect(publicationRead.status).toBe("found");
    if (publicationRead.status !== "found") {
      throw new Error("Expected the native final publication binding.");
    }
    expect(publicationRead.provider).toMatchObject({
      node: { nodeId: finalAttempt.receipt.nodeId },
      attempt: { attemptId: finalAttempt.receipt.attemptId },
    });

    expect(replyRequest.body).toContain(secondHistoryText);
    expect(replyRequest.body).toContain(tailText);
    expect(replyRequest.body).toContain(triggerText);
    expect(replyRequest.body).not.toContain(firstHistoryText);
    const replyMessages = serializedMessages(replyRequest.body);
    const replyContext = replyMessages.find(
      ({ content }) => content.kind === "runtime_context",
    );
    expect(replyContext?.content).toMatchObject({
      checkpoint: {
        id: checkpoint.id,
        revision: checkpoint.revision.toString(),
        throughSeq: checkpoint.throughSeq.toString(),
        summary: summaryText,
      },
      replyToTrigger: { sourceId: trigger.human.messageId },
    });
    const replyHumanSources = replyMessages
      .filter(({ content }) => content.kind === "human_message")
      .map(({ content }) => content.sourceId);
    expect(replyHumanSources).toEqual([
      secondHistory.human.messageId,
      tail.human.messageId,
      trigger.human.messageId,
    ]);
    expect(
      replyHumanSources.filter((id) => id === trigger.human.messageId),
    ).toHaveLength(1);

    const replay = await fixture.createHost().run(runInput);
    expect(replay).toMatchObject({
      status: "replayed",
      operationId: trigger.admission.operationId,
      outputMessageId: result.outputMessageId,
    });
    expect(fixture.fetch).toHaveBeenCalledTimes(2);
    const quotaDecisionsAfterReplay = await connection.database
      .select({
        attemptNumber: runtimeModelBudgetDecisions.attemptNumber,
        state: runtimeModelBudgetDecisions.state,
        reservedNanoUsd: runtimeModelBudgetDecisions.reservedNanoUsd,
      })
      .from(runtimeModelBudgetDecisions)
      .where(
        and(
          eq(
            runtimeModelBudgetDecisions.environmentName,
            operationalBudget.environmentName,
          ),
          eq(
            runtimeModelBudgetDecisions.operationId,
            trigger.admission.operationId,
          ),
        ),
      )
      .orderBy(asc(runtimeModelBudgetDecisions.attemptNumber));
    expect(quotaDecisionsAfterReplay).toEqual(quotaDecisionsBeforeReplay);

    const nextTurn = await fixture.appendIntent(
      `Next-turn marker ${suffix} uses the checkpoint and prior answer.`,
    );
    const nextResult = await fixture.createHost().run({
      admission: nextTurn.admission,
      workerId: `private-host-compaction-next-worker-${suffix}`,
      safetyIdentifier: `private-host-compaction-next-safety-${suffix}`,
    });
    expect(nextResult.status).toBe("published");
    expect(fixture.fetch).toHaveBeenCalledTimes(3);
    const nextRequest = fixture.requests[2];
    if (!nextRequest) throw new Error("Expected the following turn request.");
    const nextMessages = serializedMessages(nextRequest.body);
    const nextContext = nextMessages.find(
      ({ content }) => content.kind === "runtime_context",
    );
    expect(nextContext?.content).toMatchObject({
      checkpoint: { summary: summaryText },
    });
    expect(
      nextMessages.some(
        ({ role, content }) =>
          role === "assistant" &&
          content.kind === "assistant_message" &&
          content.text === finalReply,
      ),
    ).toBe(true);
    expect(
      nextMessages.some(
        ({ content }) =>
          content.kind === "human_message" &&
          content.sourceId === nextTurn.human.messageId,
      ),
    ).toBe(true);
  });

  it.each([
    { initial: "nonempty", hasInitialMemory: true },
    { initial: "empty", hasInitialMemory: false },
  ])(
    "keeps the captured v3 Memory set through summary refresh and selects additions next turn ($initial)",
    async ({ hasInitialMemory }) => {
      const fixture = await createTurnHostFixture(
        privateRuntimeMemoryFeatureRevision,
      );
      await configureTypedPersonalProfile(fixture);
      const typedProfile = fixture.providerProfile;
      const compaction = await configureCompactionHostScenario(fixture);
      const { trigger, suffix } = compaction;
      fixture.continuationPlanner.mockImplementation((plannerInput) => ({
        status: "ready",
        worstCase: {
          inputTokens: plannerInput.countEvidence.inputTokens,
          outputTokens: plannerInput.maxOutputTokens,
          nanoUsd: 50_000,
        },
        availability: {
          gateId: fixture.availability.gateId,
          revision: fixture.availability.revision,
        },
        semantic: {
          breakerId: fixture.semantic.breakerId,
          revision: fixture.semantic.revision,
        },
      }));
      const runInput = {
        admission: trigger.admission,
        workerId: `v3-summary-worker-${suffix}`,
        safetyIdentifier: `v3-summary-safety-${suffix}`,
      };
      const capturedMemoryFixture = await createActive107MemoryFixture(
        connection,
        connection,
        fixture.fixtureNamespace,
      );
      expect(capturedMemoryFixture.harness.maya.id).toBe(fixture.principalId);
      if (!hasInitialMemory) {
        const withdrawal = await capturedMemoryFixture.learning.withdraw(
          capturedMemoryFixture.harness.maya.id,
          capturedMemoryFixture.harness.caseId,
          capturedMemoryFixture.memory.id,
          {
            expectedMemoryVersion: capturedMemoryFixture.memory.version,
            idempotencyKey: `summary_empty_memory_${randomUUID().replaceAll("-", "")}`,
          },
        );
        expect(withdrawal.learning.memory?.status).toBe("withdrawn");
      }
      const capturedMemory = hasInitialMemory
        ? capturedMemoryFixture.memory
        : null;

      const countRequestBodies: string[] = [];
      const originalCountInput = fixture.hostOptions.countInput;
      fixture.hostOptions.countInput = async (input) => {
        countRequestBodies.push(JSON.stringify(input.request));
        return originalCountInput(input);
      };

      const addedMemoryHolder: {
        value: Awaited<ReturnType<typeof createActive107MemoryFixture>> | null;
      } = { value: null };
      fixture.setFetchResponder(async ({ body, callIndex }) => {
        const model = (JSON.parse(body) as { model?: unknown }).model;
        if (model === compaction.summaryModelName) {
          if (callIndex === 1) {
            addedMemoryHolder.value = await createActive107MemoryFixture(
              connection,
              connection,
              fixture.fixtureNamespace,
              {
                keyPrefix: `summary-refresh-memory-${randomUUID().replaceAll("-", "")}`,
                principals: [
                  capturedMemoryFixture.harness.maya,
                  capturedMemoryFixture.harness.daniel,
                ],
              },
            );
          } else if (!addedMemoryHolder.value) {
            throw new Error(
              "Expected the first summary to approve the new Memory.",
            );
          }
          return jsonResponse(
            successfulResponse(
              compaction.summaryModelName,
              compaction.summaryText,
              `resp_private_runtime_v3_summary_${callIndex}_${suffix}`,
            ),
          );
        }
        if (model === typedProfile.profile.modelProfile.requestedModel) {
          const visibleText =
            callIndex === 2 ? compaction.finalReply : compaction.nextReply;
          return jsonResponse(
            successfulResponse(
              typedProfile.profile.modelProfile.requestedModel,
              JSON.stringify({
                userVisibleText: visibleText,
                safetyCheckRequested: false,
              }),
              `resp_private_runtime_v3_reply_${callIndex}_${suffix}`,
            ),
          );
        }
        throw new Error("Unexpected Provider model in the v3 compaction test.");
      });

      const result = await fixture.createHost().run(runInput);
      const resultDescription =
        result.status === "not_completed"
          ? `${result.stage}/${result.reason} outcome=${result.providerOutcomeKind}`
          : result.status;
      expect(
        result.status,
        `Expected v3 compaction publication; result=${resultDescription}; count calls=${countRequestBodies.length}; Provider calls=${fixture.fetch.mock.calls.length}.`,
      ).toBe("published");
      if (result.status !== "published") {
        throw new Error("Expected the v3 summary and reply to publish.");
      }
      const addedMemory = addedMemoryHolder.value;
      expect(addedMemory).not.toBeNull();
      if (!addedMemory) {
        throw new Error(
          "Expected a new approved Memory during the summary call.",
        );
      }
      expect(fixture.fetch).toHaveBeenCalledTimes(2);
      expect(countRequestBodies).toHaveLength(3);

      const summaryRequest = fixture.requests[0];
      const replyRequest = fixture.requests[1];
      if (!summaryRequest || !replyRequest) {
        throw new Error("Expected the summary and compacted reply requests.");
      }
      expect(summaryRequest.body).not.toContain(
        capturedMemoryFixture.memory.exactText,
      );
      expect(summaryRequest.body).not.toContain(addedMemory.memory.exactText);
      if (capturedMemory) {
        expect(replyRequest.body).toContain(capturedMemory.exactText);
      } else {
        expect(replyRequest.body).not.toContain(addedMemory.memory.id);
      }

      const runtimeContextFromBody = (body: string) => {
        const message = serializedMessages(body).find(
          ({ content }) => content.kind === "runtime_context",
        );
        if (!message) throw new Error("Expected a runtime_context message.");
        return message.content;
      };
      const capturedProjection = capturedMemory
        ? {
            id: capturedMemory.id,
            version: capturedMemory.version,
            ownerId: fixture.principalId,
            exactText: capturedMemory.exactText,
            status: "owner_approved",
          }
        : null;
      const assertMemorySet = (
        body: string,
        expected: readonly Readonly<Record<string, unknown>>[],
      ) => {
        const blocks = runtimeContextFromBody(body).blocks;
        if (
          typeof blocks !== "object" ||
          blocks === null ||
          Array.isArray(blocks) ||
          !("memories" in blocks) ||
          !Array.isArray(blocks.memories)
        ) {
          throw new Error("Expected the runtime_context Memory block list.");
        }
        const memories = blocks.memories;
        expect(memories).toHaveLength(expected.length);
        expect(memories).toEqual(
          expect.arrayContaining(
            expected.map((projection) => expect.objectContaining(projection)),
          ),
        );
      };
      assertMemorySet(
        replyRequest.body,
        capturedProjection ? [capturedProjection] : [],
      );
      const initialReplyCount = countRequestBodies[0];
      const summaryCount = countRequestBodies[1];
      const refreshedReplyCount = countRequestBodies[2];
      if (!initialReplyCount || !summaryCount || !refreshedReplyCount) {
        throw new Error(
          "Expected initial, summary, and refreshed reply counts.",
        );
      }
      assertMemorySet(
        initialReplyCount,
        capturedProjection ? [capturedProjection] : [],
      );
      expect(summaryCount).not.toContain(capturedMemoryFixture.memory.id);
      expect(summaryCount).not.toContain(addedMemory.memory.exactText);
      assertMemorySet(
        refreshedReplyCount,
        capturedProjection ? [capturedProjection] : [],
      );

      const firstTurnDependencies = await connection.database
        .select()
        .from(privateModelMemoryDependencies)
        .where(
          eq(
            privateModelMemoryDependencies.runId,
            trigger.admission.operationId,
          ),
        );
      expect(firstTurnDependencies).toEqual(
        capturedMemory
          ? [
              {
                runId: trigger.admission.operationId,
                itemId: capturedMemory.id,
                itemVersion: capturedMemory.version,
                fixtureNamespace: fixture.fixtureNamespace,
              },
            ]
          : [],
      );

      const nextTurn = await fixture.appendIntent(
        `Next turn sees newly approved Memory ${suffix}.`,
      );
      const nextResult = await fixture.createHost().run({
        admission: nextTurn.admission,
        workerId: `v3-summary-next-worker-${suffix}`,
        safetyIdentifier: `v3-summary-next-safety-${suffix}`,
      });
      const nextResultDescription =
        nextResult.status === "not_completed"
          ? `${nextResult.stage}/${nextResult.reason} outcome=${nextResult.providerOutcomeKind}`
          : nextResult.status;
      expect(
        nextResult.status,
        `Expected the next v3 turn to publish; result=${nextResultDescription}; count calls=${countRequestBodies.length}; Provider calls=${fixture.fetch.mock.calls.length}.`,
      ).toBe("published");
      expect(fixture.fetch.mock.calls.length).toBeGreaterThan(2);
      expect(countRequestBodies.length).toBeGreaterThan(3);
      const nextRequest = fixture.requests[fixture.requests.length - 1];
      if (!nextRequest)
        throw new Error("Expected the next-turn Provider request.");
      expect(JSON.parse(nextRequest.body)).toMatchObject({
        model: typedProfile.profile.modelProfile.requestedModel,
      });
      if (capturedMemory) {
        expect(nextRequest.body).toContain(capturedMemory.exactText);
      }
      expect(nextRequest.body).toContain(addedMemory.memory.exactText);
      const nextProjection = {
        id: addedMemory.memory.id,
        version: addedMemory.memory.version,
        ownerId: fixture.principalId,
        exactText: addedMemory.memory.exactText,
        status: "owner_approved",
      };
      const expectedNextMemories = capturedProjection
        ? [capturedProjection, nextProjection]
        : [nextProjection];
      assertMemorySet(nextRequest.body, expectedNextMemories);
      const nextTurnCount = countRequestBodies
        .slice(3)
        .find(
          (body) =>
            body.includes(addedMemory.memory.id) &&
            (!capturedMemory || body.includes(capturedMemory.id)),
        );
      if (!nextTurnCount) {
        throw new Error(
          "Expected a next-turn reply count containing both Memory items.",
        );
      }
      assertMemorySet(nextTurnCount, expectedNextMemories);
      const nextTurnDependencies = await connection.database
        .select()
        .from(privateModelMemoryDependencies)
        .where(
          eq(
            privateModelMemoryDependencies.runId,
            nextTurn.admission.operationId,
          ),
        );
      expect(nextTurnDependencies).toHaveLength(expectedNextMemories.length);
      expect(nextTurnDependencies.map(({ itemId }) => itemId).sort()).toEqual(
        expectedNextMemories.map(({ id }) => id).sort(),
      );
    },
  );

  it("keeps a full long canonical prefix through compaction and publishes the reply", async () => {
    const fixture = await createTurnHostFixture(
      privateRuntimeMemoryFeatureRevision,
    );
    const replyProfile = await configureTypedPersonalProfile(fixture);
    fixture.hostOptions.operationalBudget =
      createSyntheticOperationalBudgetEnvironment();
    fixture.hostOptions.sourceContentReadBatchSize = 64;

    const suffix = randomUUID().replaceAll("-", "");
    const longPrefixTexts = Array.from({ length: 44 }, (_, index) => {
      const marker = `long-prefix-${suffix}-${String(index + 1).padStart(2, "0")}`;
      return `${marker} ${"support detail ".repeat(250)}`.trimEnd();
    });
    const longPrefixBytes = longPrefixTexts.reduce(
      (total, text) => total + Buffer.byteLength(text, "utf8"),
      0,
    );
    expect(longPrefixTexts.every((text) => text.length < 4_000)).toBe(true);
    expect(longPrefixBytes).toBeGreaterThan(160_000);

    const longPrefixIntents = [];
    for (const text of longPrefixTexts) {
      longPrefixIntents.push(await fixture.appendIntent(text));
    }
    const retainedTailTexts = [
      `retained-tail-one-${suffix} Keep this recent note.`,
      `retained-tail-two-${suffix} Keep the next recent note too.`,
    ];
    const retainedTailIntents: Array<
      Awaited<ReturnType<typeof fixture.appendIntent>>
    > = [];
    for (const text of retainedTailTexts) {
      retainedTailIntents.push(await fixture.appendIntent(text));
    }
    const triggerText = `long-prefix-trigger-${suffix} Use the earlier details and both recent notes.`;
    const trigger = await fixture.appendIntent(triggerText);

    const canonicalBefore = await connection.database
      .select({
        id: privateMessages.id,
        authorType: privateMessages.authorType,
        content: privateMessages.content,
        sequence: privateMessages.threadSequence,
      })
      .from(privateMessages)
      .where(
        and(
          eq(privateMessages.fixtureNamespace, fixture.fixtureNamespace),
          eq(privateMessages.threadId, fixture.thread.id),
        ),
      )
      .orderBy(asc(privateMessages.threadSequence));
    const originalTexts = [
      ...longPrefixTexts,
      ...retainedTailTexts,
      triggerText,
    ];
    expect(canonicalBefore.map(({ authorType }) => authorType)).toEqual(
      originalTexts.map(() => "human"),
    );
    expect(canonicalBefore.map(({ content }) => content)).toEqual(
      originalTexts,
    );

    const compaction = await configureCompactionHostForCurrentRun(fixture, {
      summaryTexts: [
        `First bounded summary ${suffix}: the early verified details remain available.`,
        `Next bounded summary ${suffix}: retain the remaining verified details.`,
      ],
      replyTexts: [
        JSON.stringify({
          userVisibleText: `Published long-prefix reply ${suffix}.`,
          safetyCheckRequested: false,
        }),
      ],
      maxProviderAttempts: 3,
      maxPasses: 1,
    });
    fixture.hostOptions.budgetProfile = {
      ...fixture.hostOptions.budgetProfile,
      window: 65_536,
      maxInputTokens: 48_000,
      compactionTriggerTokens: 40_000,
    };
    fixture.hostOptions.compaction = {
      ...fixture.hostOptions.compaction,
      budgetProfile: {
        ...fixture.hostOptions.compaction.budgetProfile,
        window: 262_144,
        maxInputTokens: 200_000,
        compactionTriggerTokens: 190_000,
        outputReserve: compaction.summaryModelProfile.maxOutputTokens,
        safetyMargin: 512,
      },
      maxPasses: 1,
    };
    fixture.setPlanResponder((planInput) => ({
      status: "ready",
      authorization: {
        state: "authorized",
        revision: 1,
        decisionDigest: digest(
          `synthetic-long-prefix-authorization:${planInput.turn.operationId}`,
        ),
      },
      runPolicy: {
        schemaVersion: "ecr_runtime_run_policy/1",
        revision: `synthetic-long-prefix-run-policy-v1-${suffix}`,
        maxProviderAttempts: 3,
        deadlineAt: new Date(Date.now() + 5 * 60_000).toISOString(),
        approvedProfileDigests: [
          compaction.summaryProfile.digest,
          replyProfile.digest,
        ].sort(),
      },
      reservation: {
        inputTokens: 800_000,
        outputTokens:
          compaction.summaryModelProfile.maxOutputTokens * 2 +
          replyProfile.profile.modelProfile.maxOutputTokens,
        nanoUsd: 500_000,
      },
      worstCase: {
        inputTokens: planInput.countEvidence.inputTokens,
        outputTokens: planInput.maxOutputTokens,
        nanoUsd: 100_000,
      },
      availability: {
        gateId: fixture.availability.gateId,
        revision: fixture.availability.revision,
      },
      semantic:
        planInput.purpose === "compaction"
          ? {
              breakerId: compaction.summarySemantic.breakerId,
              revision: compaction.summarySemantic.revision,
            }
          : {
              breakerId: fixture.semantic.breakerId,
              revision: fixture.semantic.revision,
            },
    }));

    const result = await fixture.createHost().run({
      admission: trigger.admission,
      workerId: `private-host-long-prefix-worker-${suffix}`,
      safetyIdentifier: `private-host-long-prefix-safety-${suffix}`,
    });
    const nativeRows = await fixture.nativeRows(trigger.admission.operationId);
    const latestAttempt = await fixture.attemptService.readLatest({
      operationId: trigger.admission.operationId,
    });
    const latestTerminal =
      latestAttempt.status === "found"
        ? latestAttempt.receipt.firstTerminal
        : null;
    const latestPayload = latestTerminal?.payload;
    const latestNativeEvidence =
      latestAttempt.status === "found"
        ? {
            purpose: latestAttempt.receipt.admission.purpose,
            ordinal: latestAttempt.receipt.admission.ordinal,
            terminalSequence: latestTerminal?.sequence ?? null,
            terminalKind: latestTerminal?.kind ?? null,
            outcomeKind:
              latestPayload !== null &&
              latestPayload !== undefined &&
              "outcomeKind" in latestPayload
                ? latestPayload.outcomeKind
                : null,
            providerReason:
              latestPayload !== null &&
              latestPayload !== undefined &&
              latestPayload.source === "provider" &&
              "reason" in latestPayload
                ? latestPayload.reason
                : null,
          }
        : { status: latestAttempt.status };
    const resultEvidence =
      result.status === "not_completed"
        ? {
            status: result.status,
            stage: result.stage,
            reason: result.reason,
            attemptId: result.attemptId,
            providerOutcomeKind: result.providerOutcomeKind,
          }
        : { status: result.status };
    const diagnostic = {
      result: resultEvidence,
      rawLongPrefixBytes: longPrefixBytes,
      countMeasurements: compaction.countMeasurements.map(
        ({ requestBytes, inputTokens }) => ({ requestBytes, inputTokens }),
      ),
      providerSdkRequests: fixture.requests.length,
      native: {
        operationRows: nativeRows.operations.length,
        graphRows: nativeRows.graphs.length,
        attemptRows: nativeRows.attempts.length,
        publicationRows: nativeRows.publications.length,
        latestAttempt: latestNativeEvidence,
      },
    };
    expect(result.status, JSON.stringify(diagnostic)).toBe("published");
    if (result.status !== "published") {
      throw new Error("Expected the long-prefix reply to be published.");
    }

    const countEvidenceByDigest = new Map(
      compaction.countMeasurements.map((measurement) => [
        measurement.requestDigest,
        measurement,
      ]),
    );
    expect(
      compaction.countMeasurements.every(
        ({ requestBytes, inputTokens }) => inputTokens === requestBytes + 512,
      ),
    ).toBe(true);
    const plannerInputs = [
      ...fixture.prepareProviderPlan.mock.calls.map(([planInput]) => planInput),
      ...fixture.continuationPlanner.mock.calls.map(([planInput]) => planInput),
    ];
    const summaryPlannerInputs = plannerInputs.filter(
      ({ purpose }) => purpose === "compaction",
    );
    const summaryRequests = fixture.requests.filter(({ body }) => {
      const request = JSON.parse(body) as { model?: unknown };
      return request.model === compaction.summaryModelName;
    });
    const replyRequests = fixture.requests.filter(({ body }) => {
      const request = JSON.parse(body) as { model?: unknown };
      return request.model === replyProfile.profile.modelProfile.requestedModel;
    });
    expect(summaryRequests.length).toBeGreaterThan(0);
    expect(replyRequests).toHaveLength(1);
    expect(summaryPlannerInputs).toHaveLength(summaryRequests.length);
    for (const planInput of summaryPlannerInputs) {
      const measured = countEvidenceByDigest.get(
        planInput.countEvidence.requestDigest,
      );
      expect(measured).toMatchObject({
        requestDigest: planInput.countEvidence.requestDigest,
        projectionDigest: planInput.countEvidence.projectionDigest,
        inputTokens: planInput.countEvidence.inputTokens,
      });
    }

    const summarizedPrefixFlags = longPrefixTexts.map((text) =>
      summaryRequests.some(({ body }) => body.includes(text)),
    );
    let summarizedPrefixLength = 0;
    while (
      summarizedPrefixLength < summarizedPrefixFlags.length &&
      summarizedPrefixFlags[summarizedPrefixLength]
    ) {
      summarizedPrefixLength += 1;
    }
    expect(summarizedPrefixLength).toBeGreaterThan(0);
    expect(
      summarizedPrefixFlags
        .slice(summarizedPrefixLength)
        .every((covered) => !covered),
    ).toBe(true);

    const replyRequest = replyRequests[0];
    if (!replyRequest) throw new Error("Expected the canonical reply request.");
    expect(replyRequest.body).toContain(triggerText);
    for (const tailText of retainedTailTexts) {
      expect(replyRequest.body).toContain(tailText);
      expect(summaryRequests.some(({ body }) => body.includes(tailText))).toBe(
        false,
      );
    }
    for (const [index, text] of longPrefixTexts.entries()) {
      if (index < summarizedPrefixLength) {
        expect(replyRequest.body).not.toContain(text);
      } else {
        expect(replyRequest.body).toContain(text);
      }
    }

    const registration = await fixture.operationService.read({
      operationId: trigger.admission.operationId,
    });
    expect(registration.status).toBe("found");
    if (registration.status !== "found") {
      throw new Error("Expected the long-prefix native registration.");
    }
    const nodeBindings = await connection.database
      .select({
        nodeId: providerRuntimeNodeBindings.nodeId,
        purpose: providerRuntimeNodeBindings.purpose,
        ordinal: providerRuntimeNodeBindings.ordinal,
        requestBinding: providerRuntimeNodeBindings.requestBinding,
        snapshotId: providerRuntimeNodeBindings.snapshotId,
      })
      .from(providerRuntimeNodeBindings)
      .innerJoin(
        providerOperationNodes,
        eq(providerRuntimeNodeBindings.nodeId, providerOperationNodes.nodeId),
      )
      .where(
        and(
          eq(
            providerRuntimeNodeBindings.fixtureNamespace,
            fixture.fixtureNamespace,
          ),
          eq(providerRuntimeNodeBindings.graphId, registration.receipt.graphId),
        ),
      )
      .orderBy(asc(providerRuntimeNodeBindings.ordinal));
    expect(nodeBindings.map(({ purpose }) => purpose)).toEqual([
      ...summaryRequests.map(() => "compaction"),
      "reply",
    ]);
    expect(nodeBindings.map(({ ordinal }) => ordinal)).toEqual(
      nodeBindings.map((_, index) => index + 1),
    );
    for (const [index, node] of nodeBindings.entries()) {
      expect(node.requestBinding).toMatchObject({
        requestKind: node.purpose === "compaction" ? "summary" : "conversation",
        profileDigest:
          node.purpose === "compaction"
            ? compaction.summaryProfile.digest
            : replyProfile.digest,
      });
      const attempt = await fixture.attemptService.read({
        operationId: trigger.admission.operationId,
        nodeId: node.nodeId,
      });
      expect(attempt).toMatchObject({
        status: "found",
        receipt: {
          admission: {
            ordinal: index + 1,
            purpose: node.purpose,
          },
          firstTerminal: {
            sequence: 1,
            kind: "result",
            payload: {
              source: "provider",
              outcomeKind: node.purpose === "compaction" ? "summary" : "reply",
            },
          },
        },
      });
    }

    const checkpoint = await readMultiPassCheckpoint(fixture);
    expect(checkpoint).not.toBeNull();
    if (!checkpoint)
      throw new Error("Expected the generated long-prefix checkpoint.");
    expect(checkpoint.generationProof).toMatchObject({
      schemaVersion: "ecr_private_checkpoint_generation/1",
      operationId: trigger.admission.operationId,
      phases: expect.any(Array),
    });
    const checkpointSourceIds = Array.isArray(checkpoint.sourceRefs)
      ? checkpoint.sourceRefs.flatMap((sourceRef) =>
          typeof sourceRef === "object" &&
          sourceRef !== null &&
          "sourceId" in sourceRef &&
          typeof sourceRef.sourceId === "string"
            ? [sourceRef.sourceId]
            : [],
        )
      : [];
    const expectedCoveredIds = longPrefixIntents
      .slice(0, summarizedPrefixLength)
      .map(({ human }) => human.messageId);
    expect(checkpointSourceIds).toEqual(expectedCoveredIds);
    const expectedThroughSeq = canonicalBefore.find(
      ({ id }) => id === expectedCoveredIds.at(-1),
    )?.sequence;
    expect(expectedThroughSeq).toBeDefined();
    if (expectedThroughSeq === undefined) {
      throw new Error("Expected the last summarized canonical sequence.");
    }
    expect(checkpoint.throughSeq).toBe(BigInt(expectedThroughSeq));
    expect(checkpoint.throughSeq).toBeLessThan(
      BigInt(
        canonicalBefore.find(
          ({ id }) => id === retainedTailIntents[0]?.human.messageId,
        )?.sequence ?? 0,
      ),
    );

    const canonicalAfter = await connection.database
      .select({
        id: privateMessages.id,
        authorType: privateMessages.authorType,
        content: privateMessages.content,
      })
      .from(privateMessages)
      .where(
        and(
          eq(privateMessages.fixtureNamespace, fixture.fixtureNamespace),
          eq(privateMessages.threadId, fixture.thread.id),
        ),
      )
      .orderBy(asc(privateMessages.threadSequence));
    expect(
      canonicalAfter
        .filter(({ authorType }) => authorType === "human")
        .map(({ id, content }) => ({ id, content })),
    ).toEqual(canonicalBefore.map(({ id, content }) => ({ id, content })));
    expect(canonicalAfter.at(-1)).toMatchObject({
      authorType: "private_ai",
      content: `Published long-prefix reply ${suffix}.`,
      id: result.outputMessageId,
    });
    expect(nativeRows.publications).toHaveLength(1);
  });

  it("recovers an interrupted final reply after committing a generated summary checkpoint", async () => {
    const fixture = await createTurnHostFixture();
    fixture.hostOptions.leaseDurationMs = 1_000;
    const scenario = await configureCompactionHostScenario(fixture);
    const runInput = {
      admission: scenario.trigger.admission,
      workerId: `private-host-summary-interruption-${scenario.suffix}`,
      safetyIdentifier: `private-host-summary-interruption-safety-${scenario.suffix}`,
    };
    const originalCompactionAuthorizer =
      privateRuntimeDispatchAuthorityModule.authorizePrivateRuntimeCompactionDispatchUsing;
    let summaryInputManifestDigest: string | null = null;
    let compactionAuthorizeCallCount = 0;
    const compactionAuthorizeSpy = vi
      .spyOn(
        privateRuntimeDispatchAuthorityModule,
        "authorizePrivateRuntimeCompactionDispatchUsing",
      )
      .mockImplementation(async (transaction, untrustedInput, identity) => {
        if (
          typeof untrustedInput === "object" &&
          untrustedInput !== null &&
          !Array.isArray(untrustedInput) &&
          "source" in untrustedInput &&
          "phase" in untrustedInput
        ) {
          summaryInputManifestDigest =
            privateRuntimeCompactionInputManifestDigest({
              source: untrustedInput.source,
              phase: untrustedInput.phase,
            });
        }
        return originalCompactionAuthorizer(
          transaction,
          untrustedInput,
          identity,
        );
      });
    const authorizeSpy = vi
      .spyOn(
        privateRuntimeDispatchAuthorityModule,
        "authorizePrivateRuntimeDispatchUsing",
      )
      .mockImplementation(async () => ({ status: "unavailable" }));
    const originalExecutionStoreFactory =
      privateRuntimeExecutionStoreModule.createPrivateRuntimeExecutionStore;
    const executionStore = originalExecutionStoreFactory({
      database: connection.database,
      fixtureNamespace: fixture.fixtureNamespace,
      leaseDurationMs: fixture.hostOptions.leaseDurationMs,
    });
    const ownerStopPause = createPrivateRuntimeExecutionReconcilePause(
      scenario.trigger.admission.operationId,
    );
    let result: PrivateRuntimeTurnHostResult | null = null;
    let hostFailure: unknown;
    let evidenceBeforeRecovery: Awaited<
      ReturnType<typeof readPrivateRuntimeRecoveryEvidence>
    > | null = null;
    const hostRun = fixture
      .createHost()
      .run(runInput)
      .then(
        (hostResult) => {
          result = hostResult;
        },
        (error: unknown) => {
          hostFailure = error;
        },
      );
    try {
      await ownerStopPause.waitUntilEntered();
      compactionAuthorizeCallCount = compactionAuthorizeSpy.mock.calls.length;
      expect(authorizeSpy).toHaveBeenCalledTimes(1);
      evidenceBeforeRecovery = await readPrivateRuntimeRecoveryEvidence(
        fixture,
        scenario.trigger.admission.operationId,
      );
      if (
        !evidenceBeforeRecovery.operation ||
        !evidenceBeforeRecovery.head ||
        !evidenceBeforeRecovery.run ||
        !evidenceBeforeRecovery.reservation
      ) {
        throw new Error("Expected the pending summary B2 recovery evidence.");
      }
      expect(evidenceBeforeRecovery.run).toMatchObject({
        status: "withheld",
        failureKind: "pending_execution",
        inputManifestHash: expect.stringMatching(/^[a-f0-9]{64}$/),
        completedAt: null,
      });
      expect(
        await executionStore.reconcileOperation({
          principalId: fixture.principalId,
          threadId: fixture.thread.id,
          operationId: scenario.trigger.admission.operationId,
        }),
      ).toEqual({ status: "not_ready" });
      await waitForPrivateRuntimeLeaseExpiry(
        fixture,
        scenario.trigger.admission.operationId,
      );
      expect(
        await executionStore.reconcileOperation({
          principalId: fixture.principalId,
          threadId: fixture.thread.id,
          operationId: scenario.trigger.admission.operationId,
        }),
      ).toEqual({
        status: "finalized",
        operationId: scenario.trigger.admission.operationId,
        failureKind: "runtime_interrupted",
      });
    } finally {
      ownerStopPause.release();
      ownerStopPause.restore();
      authorizeSpy.mockRestore();
      compactionAuthorizeSpy.mockRestore();
      await hostRun;
    }
    if (hostFailure !== undefined) throw hostFailure;
    if (result === null || evidenceBeforeRecovery === null) {
      throw new Error("Expected the interrupted final reply result.");
    }

    expect(compactionAuthorizeCallCount).toBe(1);
    expect(summaryInputManifestDigest).toMatch(/^[a-f0-9]{64}$/);
    if (summaryInputManifestDigest === null) {
      throw new Error("Expected the actual summary input manifest digest.");
    }
    const expectedSummaryInputManifestDigest = summaryInputManifestDigest;
    expect(fixture.prepareProviderPlan).toHaveBeenCalledTimes(1);
    expect(fixture.fetch).toHaveBeenCalledTimes(1);
    expect(fixture.requests).toHaveLength(1);
    expect(result).toMatchObject({
      status: "not_completed",
      operationId: scenario.trigger.admission.operationId,
      stage: "dispatch",
      reason: "unavailable",
      providerOutcomeKind: "summary",
    });

    const checkpoint = await readMultiPassCheckpoint(fixture);
    expect(checkpoint).toMatchObject({
      summary: scenario.summaryText,
      generationProof: {
        schemaVersion: "ecr_private_checkpoint_generation/1",
        operationId: scenario.trigger.admission.operationId,
      },
    });
    if (checkpoint === null) {
      throw new Error("Expected the committed generated checkpoint.");
    }
    const checkpointBeforeRecovery = checkpoint;
    const checkpointSourceRows = await connection.database
      .select({
        id: privateMessages.id,
        sequence: privateMessages.threadSequence,
      })
      .from(privateMessages)
      .where(
        and(
          eq(privateMessages.fixtureNamespace, fixture.fixtureNamespace),
          eq(privateMessages.threadId, fixture.thread.id),
        ),
      );
    const expectedCheckpointThroughSeq = checkpointSourceRows.find(
      ({ id }) => id === scenario.firstHistory.human.messageId,
    )?.sequence;
    expect(expectedCheckpointThroughSeq).toBeDefined();
    if (expectedCheckpointThroughSeq === undefined) {
      throw new Error("Expected the canonical summarized source sequence.");
    }
    expect(checkpointBeforeRecovery.throughSeq).toBe(
      BigInt(expectedCheckpointThroughSeq),
    );
    expect(checkpointBeforeRecovery.sourceRefs).toHaveLength(1);
    expect(checkpointBeforeRecovery.sourceRefs).toEqual([
      expect.objectContaining({
        sourceId: scenario.firstHistory.human.messageId,
      }),
    ]);

    const registration = await fixture.operationService.read({
      operationId: scenario.trigger.admission.operationId,
    });
    expect(registration.status).toBe("found");
    if (registration.status !== "found") {
      throw new Error("Expected the native summary registration.");
    }
    expect(registration.receipt.firstNode).toMatchObject({
      purpose: "compaction",
      binding: { requestKind: "summary" },
    });
    const nodeBindings = await connection.database
      .select({
        nodeId: providerRuntimeNodeBindings.nodeId,
        ordinal: providerRuntimeNodeBindings.ordinal,
        purpose: providerRuntimeNodeBindings.purpose,
        requestBinding: providerRuntimeNodeBindings.requestBinding,
      })
      .from(providerRuntimeNodeBindings)
      .where(
        and(
          eq(
            providerRuntimeNodeBindings.fixtureNamespace,
            fixture.fixtureNamespace,
          ),
          eq(providerRuntimeNodeBindings.graphId, registration.receipt.graphId),
        ),
      )
      .orderBy(asc(providerRuntimeNodeBindings.ordinal));
    expect(nodeBindings.map(({ ordinal }) => ordinal)).toEqual([1, 2]);
    expect(nodeBindings.map(({ purpose }) => purpose)).toEqual([
      "compaction",
      "reply",
    ]);
    const summaryNode = nodeBindings[0];
    const finalReplyNode = nodeBindings[1];
    if (!summaryNode || !finalReplyNode) {
      throw new Error(
        "Expected the committed summary and appended reply nodes.",
      );
    }
    expect(finalReplyNode.requestBinding).toMatchObject({
      requestKind: "conversation",
    });
    const summaryAttempt = await fixture.attemptService.read({
      operationId: scenario.trigger.admission.operationId,
      nodeId: summaryNode.nodeId,
    });
    expect(summaryAttempt.status).toBe("found");
    if (summaryAttempt.status !== "found") {
      throw new Error("Expected the native summary attempt.");
    }
    expect(summaryAttempt.receipt.firstTerminal).toMatchObject({
      sequence: 1,
      kind: "result",
      payload: {
        source: "provider",
        outcomeKind: "summary",
      },
    });
    const [replyAttempt] = await connection.database
      .select({ attemptId: providerExposureAttempts.attemptId })
      .from(providerExposureAttempts)
      .where(
        and(
          eq(providerExposureAttempts.graphId, registration.receipt.graphId),
          eq(providerExposureAttempts.nodeId, finalReplyNode.nodeId),
        ),
      )
      .limit(1);
    expect(replyAttempt).toBeUndefined();
    const history = await fixture
      .getConversationReader()
      .getThreadPage(fixture.principalId, fixture.thread.id);
    expect(
      history.messages.filter(({ authorType }) => authorType === "private_ai"),
    ).toEqual([]);

    if (
      !evidenceBeforeRecovery.operation ||
      !evidenceBeforeRecovery.head ||
      !evidenceBeforeRecovery.run ||
      !evidenceBeforeRecovery.graph ||
      !evidenceBeforeRecovery.reservation
    ) {
      throw new Error("Expected the complete summary B2 recovery evidence.");
    }
    expect(evidenceBeforeRecovery.run).toMatchObject({
      status: "withheld",
      failureKind: "pending_execution",
      inputManifestHash: expectedSummaryInputManifestDigest,
      completedAt: null,
    });
    expect(evidenceBeforeRecovery.run.inputManifestHash).not.toBe(
      summaryAttempt.receipt.admission.authorityProof.requestDigest,
    );
    expect(evidenceBeforeRecovery.attempt).toEqual(summaryAttempt);
    expect(evidenceBeforeRecovery.native.attempts).toHaveLength(1);
    expect(evidenceBeforeRecovery.native.publications).toEqual([]);

    const evidenceAfterRecovery = await readPrivateRuntimeRecoveryEvidence(
      fixture,
      scenario.trigger.admission.operationId,
    );
    if (
      !evidenceAfterRecovery.operation ||
      !evidenceAfterRecovery.head ||
      !evidenceAfterRecovery.run ||
      !evidenceAfterRecovery.reservation
    ) {
      throw new Error("Expected the finalized interruption evidence.");
    }
    expect(evidenceAfterRecovery.operation).toMatchObject({
      state: "failed",
      workerId: runInput.workerId,
      fence: evidenceBeforeRecovery.operation.fence,
    });
    expect(evidenceAfterRecovery.head.fence).toBe(
      evidenceBeforeRecovery.head.fence + 1n,
    );
    expect(evidenceAfterRecovery.run).toMatchObject({
      status: "withheld",
      failureKind: "runtime_interrupted",
      inputManifestHash: expectedSummaryInputManifestDigest,
      startedAt: evidenceBeforeRecovery.run.startedAt,
    });
    expect(evidenceAfterRecovery.run.completedAt).toEqual(
      evidenceAfterRecovery.operation.updatedAt,
    );
    expect(evidenceAfterRecovery.native.attempts).toEqual(
      evidenceBeforeRecovery.native.attempts,
    );
    expect(evidenceAfterRecovery.native.publications).toEqual([]);
    expect(evidenceAfterRecovery.attempt).toEqual(summaryAttempt);
    expect(evidenceAfterRecovery.reservation).toEqual(
      evidenceBeforeRecovery.reservation,
    );
    expect(await readMultiPassCheckpoint(fixture)).toEqual(
      checkpointBeforeRecovery,
    );
    expect(fixture.fetch).toHaveBeenCalledTimes(1);

    const immediateReplay = await executionStore.reconcileOperation({
      principalId: fixture.principalId,
      threadId: fixture.thread.id,
      operationId: scenario.trigger.admission.operationId,
    });
    expect(immediateReplay).toEqual({
      status: "replayed",
      operationId: scenario.trigger.admission.operationId,
      failureKind: "runtime_interrupted",
    });
    const evidenceAfterReplay = await readPrivateRuntimeRecoveryEvidence(
      fixture,
      scenario.trigger.admission.operationId,
    );
    expect(evidenceAfterReplay.operation).toEqual(
      evidenceAfterRecovery.operation,
    );
    expect(evidenceAfterReplay.head).toEqual(evidenceAfterRecovery.head);
    expect(evidenceAfterReplay.run).toEqual(evidenceAfterRecovery.run);
    expect(evidenceAfterReplay.native).toEqual(evidenceAfterRecovery.native);
    expect(evidenceAfterReplay.attempt).toEqual(evidenceAfterRecovery.attempt);
    expect(evidenceAfterReplay.reservation).toEqual(
      evidenceAfterRecovery.reservation,
    );
    expect(fixture.fetch).toHaveBeenCalledTimes(1);

    const nextIntentText = `Post-interruption checkpoint read ${scenario.suffix}`;
    const nextIntent = await fixture.appendIntent(nextIntentText);
    expect(nextIntent.admission.operationId).not.toBe(
      scenario.trigger.admission.operationId,
    );
    const fetchCountBeforeNextTurn = fixture.fetch.mock.calls.length;
    const requestCountBeforeNextTurn = fixture.requests.length;
    const nextResult = await fixture.createHost().run({
      admission: nextIntent.admission,
      workerId: `private-host-after-summary-interruption-${scenario.suffix}`,
      safetyIdentifier: `private-host-after-summary-interruption-safety-${scenario.suffix}`,
    });
    expect(nextResult).toMatchObject({
      status: "published",
      operationId: nextIntent.admission.operationId,
    });
    if (nextResult.status !== "published") {
      throw new Error("Expected the next human turn to publish normally.");
    }
    expect(fixture.fetch).toHaveBeenCalledTimes(fetchCountBeforeNextTurn + 1);
    expect(fixture.requests).toHaveLength(requestCountBeforeNextTurn + 1);
    const nextRequest = fixture.requests[1];
    if (!nextRequest) {
      throw new Error("Expected the next human Provider request.");
    }
    expect(JSON.parse(nextRequest.body)).toMatchObject({
      model: fixture.wire.profile.requestedModel,
    });
    const nextMessages = serializedMessages(nextRequest.body);
    const nextRuntimeContext = nextMessages.find(
      ({ content }) => content.kind === "runtime_context",
    );
    expect(nextRuntimeContext?.content).toMatchObject({
      checkpoint: {
        id: checkpointBeforeRecovery.id,
        revision: checkpointBeforeRecovery.revision.toString(),
        throughSeq: checkpointBeforeRecovery.throughSeq.toString(),
        summary: scenario.summaryText,
      },
      replyToTrigger: { sourceId: nextIntent.human.messageId },
    });
    expect(nextRequest.body).not.toContain(scenario.firstHistoryText);
    expect(nextRequest.body).toContain(scenario.secondHistoryText);
    expect(nextRequest.body).toContain(scenario.tailText);
    expect(nextRequest.body).toContain(scenario.triggerText);
    expect(nextRequest.body).toContain(nextIntentText);
    expect(await readMultiPassCheckpoint(fixture)).toEqual(
      checkpointBeforeRecovery,
    );

    const replayAfterNextTurn = await executionStore.reconcileOperation({
      principalId: fixture.principalId,
      threadId: fixture.thread.id,
      operationId: scenario.trigger.admission.operationId,
    });
    expect(replayAfterNextTurn).toEqual({
      status: "replayed",
      operationId: scenario.trigger.admission.operationId,
      failureKind: "runtime_interrupted",
    });
    const evidenceAfterNextTurn = await readPrivateRuntimeRecoveryEvidence(
      fixture,
      scenario.trigger.admission.operationId,
    );
    expect(evidenceAfterNextTurn.operation).toEqual(
      evidenceAfterRecovery.operation,
    );
    expect(evidenceAfterNextTurn.run).toEqual(evidenceAfterRecovery.run);
    expect(evidenceAfterNextTurn.reservation).toEqual(
      evidenceAfterRecovery.reservation,
    );
    expect(fixture.fetch).toHaveBeenCalledTimes(2);
  });

  it("finalizes a known summary when its generated checkpoint commit is unavailable", async () => {
    const fixture = await createTurnHostFixture();
    fixture.hostOptions.leaseDurationMs = 1_000;
    const scenario = await configureCompactionHostScenario(fixture);
    const runInput = {
      admission: scenario.trigger.admission,
      workerId: `private-host-uncommitted-summary-${scenario.suffix}`,
      safetyIdentifier: `private-host-uncommitted-summary-safety-${scenario.suffix}`,
    };
    const originalCheckpointStoreFactory =
      privateRuntimeCheckpointStoreModule.createPrivateRuntimeCheckpointStore;
    let generatedCommitCallCount = 0;
    const checkpointStoreFactorySpy = vi
      .spyOn(
        privateRuntimeCheckpointStoreModule,
        "createPrivateRuntimeCheckpointStore",
      )
      .mockImplementation((options) => {
        const store = originalCheckpointStoreFactory(options);
        return {
          ...store,
          async commitGenerated() {
            generatedCommitCallCount += 1;
            return { status: "unavailable" };
          },
        };
      });
    let hostResult: PrivateRuntimeTurnHostResult;
    try {
      hostResult = await fixture.createHost().run(runInput);
    } finally {
      checkpointStoreFactorySpy.mockRestore();
    }

    expect(generatedCommitCallCount).toBe(1);
    expect(hostResult).toMatchObject({
      status: "not_completed",
      operationId: scenario.trigger.admission.operationId,
    });
    expect(fixture.fetch).toHaveBeenCalledTimes(1);
    expect(await readMultiPassCheckpoint(fixture)).toBeNull();
    const latestAttempt = await fixture.attemptService.readLatest({
      operationId: scenario.trigger.admission.operationId,
    });
    expect(latestAttempt.status).toBe("found");
    if (latestAttempt.status !== "found") {
      throw new Error("Expected the real summary B2 result.");
    }
    expect(latestAttempt.receipt).toMatchObject({
      admission: { ordinal: 1, purpose: "compaction" },
      firstTerminal: {
        sequence: 1,
        kind: "result",
        payload: { outcomeKind: "summary" },
      },
      nativeState: {
        providerOutcome: "runtime_known",
        validationOutcome: "validated",
        publicationOutcome: "withheld",
      },
      publicationBinding: null,
    });
    const beforeRecovery = await readPrivateRuntimeRecoveryEvidence(
      fixture,
      scenario.trigger.admission.operationId,
    );
    if (
      !beforeRecovery.operation ||
      !beforeRecovery.head ||
      !beforeRecovery.run ||
      !beforeRecovery.reservation
    ) {
      throw new Error("Expected the stopped summary execution state.");
    }
    expect(beforeRecovery.operation.state).toBe("failed");
    if (!(beforeRecovery.operation.leaseExpiresAt instanceof Date)) {
      throw new Error("Expected the operation lease expiry.");
    }
    expect(beforeRecovery.operation.updatedAt.getTime()).toBeLessThan(
      beforeRecovery.operation.leaseExpiresAt.getTime(),
    );
    expect(beforeRecovery.run).toMatchObject({
      status: "withheld",
      failureKind: "runtime_interrupted",
      inputManifestHash: expect.stringMatching(/^[a-f0-9]{64}$/),
      completedAt: beforeRecovery.operation.updatedAt,
    });
    expect(beforeRecovery.attempt).toEqual(latestAttempt);
    expect(beforeRecovery.native.attempts).toHaveLength(1);
    expect(beforeRecovery.native.publications).toEqual([]);

    const executionStore = createPrivateRuntimeExecutionStore({
      database: connection.database,
      fixtureNamespace: fixture.fixtureNamespace,
      leaseDurationMs: 1_000,
    });
    const recovery = await executionStore.reconcileOperation({
      principalId: fixture.principalId,
      threadId: fixture.thread.id,
      operationId: scenario.trigger.admission.operationId,
    });
    expect(recovery).toEqual({
      status: "replayed",
      operationId: scenario.trigger.admission.operationId,
      failureKind: "runtime_interrupted",
    });
    const afterRecovery = await readPrivateRuntimeRecoveryEvidence(
      fixture,
      scenario.trigger.admission.operationId,
    );
    expect(afterRecovery.operation).toMatchObject({
      state: "failed",
      fence: beforeRecovery.operation.fence,
    });
    expect(afterRecovery.operation).toEqual(beforeRecovery.operation);
    expect(afterRecovery.head).toEqual(beforeRecovery.head);
    expect(afterRecovery.run).toMatchObject({
      status: "withheld",
      failureKind: "runtime_interrupted",
      inputManifestHash: beforeRecovery.run.inputManifestHash,
      startedAt: beforeRecovery.run.startedAt,
    });
    expect(afterRecovery.run?.completedAt).toEqual(
      afterRecovery.operation?.updatedAt,
    );
    expect(afterRecovery.attempt).toEqual(latestAttempt);
    expect(afterRecovery.native.attempts).toEqual(
      beforeRecovery.native.attempts,
    );
    expect(afterRecovery.native.publications).toEqual([]);
    expect(afterRecovery.reservation).toEqual(beforeRecovery.reservation);
    expect(await readMultiPassCheckpoint(fixture)).toBeNull();
    expect(fixture.fetch).toHaveBeenCalledTimes(1);

    const replay = await executionStore.reconcileOperation({
      principalId: fixture.principalId,
      threadId: fixture.thread.id,
      operationId: scenario.trigger.admission.operationId,
    });
    expect(replay).toEqual({
      status: "replayed",
      operationId: scenario.trigger.admission.operationId,
      failureKind: "runtime_interrupted",
    });
    const afterReplay = await readPrivateRuntimeRecoveryEvidence(
      fixture,
      scenario.trigger.admission.operationId,
    );
    expect(afterReplay.operation).toEqual(afterRecovery.operation);
    expect(afterReplay.head).toEqual(afterRecovery.head);
    expect(afterReplay.run).toEqual(afterRecovery.run);
    expect(afterReplay.native).toEqual(afterRecovery.native);
    expect(afterReplay.attempt).toEqual(afterRecovery.attempt);
    expect(afterReplay.reservation).toEqual(afterRecovery.reservation);
    expect(fixture.fetch).toHaveBeenCalledTimes(1);
  });

  it("does not let a pass-one summary recover an unknown pass-two tail", async () => {
    const scenario = await createMultiPassHostScenario({
      maxPasses: 2,
      maxProviderAttempts: 3,
    });
    const {
      fixture,
      trigger,
      firstHistory,
      firstHistoryText,
      firstSummaryText,
      compaction,
    } = scenario;
    fixture.hostOptions.leaseDurationMs = 1_000;
    fixture.setFetchResponder(({ callIndex }) => {
      if (callIndex === 1) {
        return jsonResponse(
          successfulResponse(
            compaction.summaryModelName,
            firstSummaryText,
            `resp_private_runtime_recovery_pass_one_${scenario.suffix}`,
          ),
        );
      }
      if (callIndex === 2) {
        throw new TypeError("Synthetic connection loss after pass-two B1.");
      }
      throw new Error("An unknown pass-two result must not be retried.");
    });

    const result = await fixture.createHost().run(scenario.runInput);
    expect(result).toMatchObject({
      status: "not_completed",
      operationId: trigger.admission.operationId,
      stage: "loop",
      providerOutcomeKind: "outcome_unknown",
    });
    if (result.status !== "not_completed") {
      throw new Error(
        "Expected the pass-two summary result to remain unknown.",
      );
    }
    expect(fixture.fetch).toHaveBeenCalledTimes(2);
    const checkpointBeforeRecovery = await readMultiPassCheckpoint(fixture);
    expect(checkpointBeforeRecovery).toMatchObject({
      revision: 1n,
      summary: firstSummaryText,
      generationProof: {
        schemaVersion: "ecr_private_checkpoint_generation/1",
        operationId: trigger.admission.operationId,
      },
    });
    if (checkpointBeforeRecovery === null) {
      throw new Error("Expected the committed pass-one checkpoint.");
    }
    expect(checkpointBeforeRecovery.sourceRefs).toEqual([
      expect.objectContaining({ sourceId: firstHistory.human.messageId }),
    ]);
    const latestAttempt = await fixture.attemptService.readLatest({
      operationId: trigger.admission.operationId,
    });
    expect(latestAttempt.status).toBe("found");
    if (latestAttempt.status !== "found") {
      throw new Error("Expected the durable pass-two attempt.");
    }
    expect(latestAttempt.receipt).toMatchObject({
      admission: { ordinal: 2, purpose: "compaction" },
      nativeState: {
        providerOutcome: "delivery_unknown",
        validationOutcome: "rejected",
        publicationOutcome: "withheld",
      },
      firstTerminal: {
        sequence: 1,
        kind: "result",
        payload: { source: "provider", outcomeKind: "outcome_unknown" },
      },
      publicationBinding: null,
    });
    const beforeRecovery = await readPrivateRuntimeRecoveryEvidence(
      fixture,
      trigger.admission.operationId,
    );
    if (
      !beforeRecovery.operation ||
      !beforeRecovery.head ||
      !beforeRecovery.run ||
      !beforeRecovery.reservation
    ) {
      throw new Error("Expected the pending unknown-tail state.");
    }
    expect(beforeRecovery.run).toMatchObject({
      status: "withheld",
      failureKind: "pending_execution",
      inputManifestHash: expect.stringMatching(/^[a-f0-9]{64}$/),
      completedAt: null,
    });
    expect(beforeRecovery.attempt).toEqual(latestAttempt);
    expect(beforeRecovery.native.attempts).toHaveLength(2);
    expect(beforeRecovery.native.publications).toEqual([]);

    const hostReplay = await fixture.createHost().run(scenario.runInput);
    expect(hostReplay).toMatchObject({
      status: "not_completed",
      stage: "recovery",
      reason: "existing_registration",
      attemptId: latestAttempt.receipt.admission.attemptId,
      providerOutcomeKind: "outcome_unknown",
    });
    expect(fixture.fetch).toHaveBeenCalledTimes(2);

    await waitForPrivateRuntimeLeaseExpiry(
      fixture,
      trigger.admission.operationId,
    );
    const recovery = await createPrivateRuntimeExecutionStore({
      database: connection.database,
      fixtureNamespace: fixture.fixtureNamespace,
      leaseDurationMs: 1_000,
    }).reconcileOperation({
      principalId: fixture.principalId,
      threadId: fixture.thread.id,
      operationId: trigger.admission.operationId,
    });
    expect(recovery).toEqual({
      status: "finalized",
      operationId: trigger.admission.operationId,
      failureKind: "delivery_unknown",
    });
    const afterRecovery = await readPrivateRuntimeRecoveryEvidence(
      fixture,
      trigger.admission.operationId,
    );
    expect(afterRecovery.operation).toMatchObject({
      state: "failed",
      workerId: beforeRecovery.operation.workerId,
      fence: beforeRecovery.operation.fence,
    });
    expect(afterRecovery.head?.fence).toBe(beforeRecovery.head.fence + 1n);
    expect(afterRecovery.run).toMatchObject({
      status: "withheld",
      failureKind: "delivery_unknown",
      inputManifestHash: beforeRecovery.run.inputManifestHash,
      startedAt: beforeRecovery.run.startedAt,
    });
    expect(afterRecovery.run?.completedAt).toEqual(
      afterRecovery.operation?.updatedAt,
    );
    expect(afterRecovery.native).toEqual(beforeRecovery.native);
    expect(afterRecovery.attempt).toEqual(beforeRecovery.attempt);
    expect(afterRecovery.reservation).toEqual(beforeRecovery.reservation);
    expect(await readMultiPassCheckpoint(fixture)).toEqual(
      checkpointBeforeRecovery,
    );
    expect(fixture.fetch).toHaveBeenCalledTimes(2);

    const executionStore = createPrivateRuntimeExecutionStore({
      database: connection.database,
      fixtureNamespace: fixture.fixtureNamespace,
      leaseDurationMs: 1_000,
    });
    const immediateReplay = await executionStore.reconcileOperation({
      principalId: fixture.principalId,
      threadId: fixture.thread.id,
      operationId: trigger.admission.operationId,
    });
    expect(immediateReplay).toEqual({
      status: "replayed",
      operationId: trigger.admission.operationId,
      failureKind: "delivery_unknown",
    });
    const afterImmediateReplay = await readPrivateRuntimeRecoveryEvidence(
      fixture,
      trigger.admission.operationId,
    );
    expect(afterImmediateReplay.operation).toEqual(afterRecovery.operation);
    expect(afterImmediateReplay.head).toEqual(afterRecovery.head);
    expect(afterImmediateReplay.run).toEqual(afterRecovery.run);
    expect(afterImmediateReplay.native).toEqual(afterRecovery.native);
    expect(afterImmediateReplay.attempt).toEqual(afterRecovery.attempt);
    expect(afterImmediateReplay.reservation).toEqual(afterRecovery.reservation);
    expect(fixture.fetch).toHaveBeenCalledTimes(2);

    let nextSummaryIndex = 0;
    let nextReplyIndex = 0;
    fixture.setFetchResponder(({ body }) => {
      const request = JSON.parse(body) as { model?: unknown };
      if (request.model === compaction.summaryModelName) {
        nextSummaryIndex += 1;
        return jsonResponse(
          successfulResponse(
            compaction.summaryModelName,
            `New-intent summary ${scenario.suffix} ${nextSummaryIndex}.`,
            `resp_private_runtime_after_unknown_summary_${scenario.suffix}_${nextSummaryIndex}`,
          ),
        );
      }
      if (request.model === fixture.wire.profile.requestedModel) {
        nextReplyIndex += 1;
        return jsonResponse(
          successfulResponse(
            fixture.wire.profile.requestedModel,
            `New-intent reply ${scenario.suffix} ${nextReplyIndex}.`,
            `resp_private_runtime_after_unknown_reply_${scenario.suffix}_${nextReplyIndex}`,
          ),
        );
      }
      throw new Error("Unexpected Provider model for the new human intent.");
    });
    const nextIntentText = `New human after unknown summary ${scenario.suffix}.`;
    const nextIntent = await fixture.appendIntent(nextIntentText);
    expect(nextIntent.admission.operationId).not.toBe(
      trigger.admission.operationId,
    );
    const fetchesBeforeNextIntent = fixture.fetch.mock.calls.length;
    const requestsBeforeNextIntent = fixture.requests.length;
    const nextResult = await fixture.createHost().run({
      admission: nextIntent.admission,
      workerId: `private-host-after-unknown-summary-${scenario.suffix}`,
      safetyIdentifier: `private-host-after-unknown-summary-safety-${scenario.suffix}`,
    });
    expect(nextResult).toMatchObject({
      status: "published",
      operationId: nextIntent.admission.operationId,
    });
    expect(fixture.fetch.mock.calls.length).toBeGreaterThan(
      fetchesBeforeNextIntent,
    );
    const nextConversationRequest = fixture.requests
      .slice(requestsBeforeNextIntent)
      .findLast(
        ({ body }) =>
          (JSON.parse(body) as { model?: unknown }).model ===
          fixture.wire.profile.requestedModel,
      );
    if (!nextConversationRequest) {
      throw new Error("Expected a new-intent conversation Provider request.");
    }
    expect(nextConversationRequest.body).toContain(nextIntentText);
    expect(nextConversationRequest.body).not.toContain(firstHistoryText);
    const nextContext = serializedMessages(nextConversationRequest.body).find(
      ({ content }) => content.kind === "runtime_context",
    );
    expect(nextContext?.content).toMatchObject({
      replyToTrigger: { sourceId: nextIntent.human.messageId },
    });

    const evidenceAfterNewIntent = await readPrivateRuntimeRecoveryEvidence(
      fixture,
      trigger.admission.operationId,
    );
    expect(evidenceAfterNewIntent.operation).toEqual(afterRecovery.operation);
    expect(evidenceAfterNewIntent.run).toEqual(afterRecovery.run);
    expect(evidenceAfterNewIntent.native).toEqual(afterRecovery.native);
    expect(evidenceAfterNewIntent.attempt).toEqual(afterRecovery.attempt);
    expect(evidenceAfterNewIntent.reservation).toEqual(
      afterRecovery.reservation,
    );
    const fetchesAfterNewIntent = fixture.fetch.mock.calls.length;

    const oldOperationReplay = await executionStore.reconcileOperation({
      principalId: fixture.principalId,
      threadId: fixture.thread.id,
      operationId: trigger.admission.operationId,
    });
    expect(oldOperationReplay).toEqual({
      status: "replayed",
      operationId: trigger.admission.operationId,
      failureKind: "delivery_unknown",
    });
    const evidenceAfterOldReplay = await readPrivateRuntimeRecoveryEvidence(
      fixture,
      trigger.admission.operationId,
    );
    expect(evidenceAfterOldReplay.operation).toEqual(afterRecovery.operation);
    expect(evidenceAfterOldReplay.run).toEqual(afterRecovery.run);
    expect(evidenceAfterOldReplay.native).toEqual(afterRecovery.native);
    expect(evidenceAfterOldReplay.attempt).toEqual(afterRecovery.attempt);
    expect(evidenceAfterOldReplay.reservation).toEqual(
      afterRecovery.reservation,
    );
    expect(evidenceAfterOldReplay.head).toEqual(evidenceAfterNewIntent.head);
    expect(fixture.fetch.mock.calls.length).toBe(fetchesAfterNewIntent);
  });

  it("finalizes a recovery first terminal after a held Provider reply without publishing the late reply", async () => {
    const fixture = await createTurnHostFixture();
    fixture.hostOptions.leaseDurationMs = 1_000;
    const intent = await fixture.appendIntent(
      `Held Provider reply ${randomUUID()}`,
    );
    const runInput = {
      admission: intent.admission,
      workerId: `private-host-held-recovery-${randomUUID()}`,
      safetyIdentifier: `private-host-held-recovery-safety-${randomUUID()}`,
    };
    let markFetchStarted: () => void = () => undefined;
    let releaseFetch: () => void = () => undefined;
    const fetchStarted = new Promise<void>((resolve) => {
      markFetchStarted = resolve;
    });
    const fetchRelease = new Promise<void>((resolve) => {
      releaseFetch = resolve;
    });
    fixture.setFetchResponder(async ({ callIndex }) => {
      markFetchStarted();
      await fetchRelease;
      return jsonResponse(
        successfulResponse(
          fixture.wire.profile.requestedModel,
          "A late Provider reply after recovery must not publish.",
          `resp_private_runtime_late_recovery_${callIndex}`,
        ),
      );
    });

    let hostRun: Promise<PrivateRuntimeTurnHostResult> | null = null;
    let hostResult: PrivateRuntimeTurnHostResult | null = null;
    let evidenceAfterFinalization: Awaited<
      ReturnType<typeof readPrivateRuntimeRecoveryEvidence>
    > | null = null;
    let failure: unknown;
    try {
      hostRun = fixture.createHost().run(runInput);
      let fetchTimeout: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          fetchStarted,
          new Promise<never>((_, reject) => {
            fetchTimeout = setTimeout(
              () => reject(new Error("Host did not enter Provider fetch.")),
              10_000,
            );
          }),
        ]);
      } finally {
        if (fetchTimeout) clearTimeout(fetchTimeout);
      }

      const beforeRecovery = await readPrivateRuntimeRecoveryEvidence(
        fixture,
        intent.admission.operationId,
      );
      if (
        !beforeRecovery.operation ||
        !beforeRecovery.head ||
        !beforeRecovery.run ||
        !beforeRecovery.reservation ||
        !(beforeRecovery.operation.leaseExpiresAt instanceof Date) ||
        beforeRecovery.attempt.status !== "found"
      ) {
        throw new Error("Expected the held Provider dispatch state.");
      }
      expect(beforeRecovery.operation).toMatchObject({
        state: "effect_pending",
        workerId: runInput.workerId,
      });
      expect(beforeRecovery.run).toMatchObject({
        status: "withheld",
        failureKind: "pending_execution",
        completedAt: null,
      });
      expect(beforeRecovery.attempt.receipt.firstTerminal).toBeNull();
      expect(beforeRecovery.native.attempts).toHaveLength(1);
      expect(beforeRecovery.native.publications).toEqual([]);
      expect(fixture.fetch).toHaveBeenCalledTimes(1);

      const executionStore = createPrivateRuntimeExecutionStore({
        database: connection.database,
        fixtureNamespace: fixture.fixtureNamespace,
        leaseDurationMs: 1_000,
      });
      const liveRecovery = await executionStore.reconcileOperation({
        principalId: fixture.principalId,
        threadId: fixture.thread.id,
        operationId: intent.admission.operationId,
      });
      expect(liveRecovery).toEqual({ status: "not_ready" });
      const afterLiveRecovery = await readPrivateRuntimeRecoveryEvidence(
        fixture,
        intent.admission.operationId,
      );
      expect(afterLiveRecovery.operation).toEqual(beforeRecovery.operation);
      expect(afterLiveRecovery.head).toEqual(beforeRecovery.head);
      expect(afterLiveRecovery.run).toEqual(beforeRecovery.run);
      expect(afterLiveRecovery.native).toEqual(beforeRecovery.native);
      expect(afterLiveRecovery.attempt).toEqual(beforeRecovery.attempt);
      expect(afterLiveRecovery.reservation).toEqual(beforeRecovery.reservation);

      await waitForPrivateRuntimeLeaseExpiry(
        fixture,
        intent.admission.operationId,
      );
      const beforeMissingTerminalRecovery =
        await readPrivateRuntimeRecoveryEvidence(
          fixture,
          intent.admission.operationId,
        );
      expect(beforeMissingTerminalRecovery.operation).toEqual(
        beforeRecovery.operation,
      );
      expect(beforeMissingTerminalRecovery.head).toEqual(beforeRecovery.head);
      expect(beforeMissingTerminalRecovery.run).toEqual(beforeRecovery.run);
      expect(beforeMissingTerminalRecovery.attempt).toEqual(
        beforeRecovery.attempt,
      );
      expect(beforeMissingTerminalRecovery.reservation).toEqual(
        beforeRecovery.reservation,
      );
      const missingTerminalRecovery = await executionStore.reconcileOperation({
        principalId: fixture.principalId,
        threadId: fixture.thread.id,
        operationId: intent.admission.operationId,
      });
      expect(missingTerminalRecovery).toEqual({
        status: "attempt_recovery_required",
        operationId: intent.admission.operationId,
        nodeId: beforeRecovery.attempt.receipt.nodeId,
        attemptId: beforeRecovery.attempt.receipt.attemptId,
        admissionEventDigest: beforeRecovery.attempt.receipt.eventDigest,
      });
      const afterMissingTerminalRecovery =
        await readPrivateRuntimeRecoveryEvidence(
          fixture,
          intent.admission.operationId,
        );
      expect(afterMissingTerminalRecovery.operation).toEqual(
        beforeMissingTerminalRecovery.operation,
      );
      expect(afterMissingTerminalRecovery.head).toEqual(
        beforeMissingTerminalRecovery.head,
      );
      expect(afterMissingTerminalRecovery.run).toEqual(
        beforeMissingTerminalRecovery.run,
      );
      expect(afterMissingTerminalRecovery.native).toEqual(
        beforeMissingTerminalRecovery.native,
      );
      expect(afterMissingTerminalRecovery.attempt).toEqual(
        beforeMissingTerminalRecovery.attempt,
      );
      expect(afterMissingTerminalRecovery.reservation).toEqual(
        beforeMissingTerminalRecovery.reservation,
      );

      const recoveryFirstTerminal = await fixture.attemptService.recover({
        operationId: intent.admission.operationId,
        nodeId: beforeRecovery.attempt.receipt.nodeId,
        attemptId: beforeRecovery.attempt.receipt.attemptId,
        admissionEventDigest: beforeRecovery.attempt.receipt.eventDigest,
      });
      expect(recoveryFirstTerminal).toMatchObject({
        status: "recorded",
        disposition: "first_terminal",
        event: {
          sequence: 1,
          kind: "result",
          payload: {
            source: "recovery",
            reason: "recovery_without_result",
          },
        },
        receipt: {
          nativeState: {
            providerOutcome: "delivery_unknown",
            validationOutcome: "rejected",
            publicationOutcome: "withheld",
          },
          firstTerminal: {
            sequence: 1,
            kind: "result",
            payload: {
              source: "recovery",
              reason: "recovery_without_result",
            },
          },
          publicationBinding: null,
        },
      });
      const afterNativeRecovery = await readPrivateRuntimeRecoveryEvidence(
        fixture,
        intent.admission.operationId,
      );
      expect(afterNativeRecovery.operation).toEqual(beforeRecovery.operation);
      expect(afterNativeRecovery.head).toEqual(beforeRecovery.head);
      expect(afterNativeRecovery.run).toEqual(beforeRecovery.run);
      expect(afterNativeRecovery.reservation).toEqual(
        beforeRecovery.reservation,
      );
      expect(afterNativeRecovery.attempt).toMatchObject({
        status: "found",
        receipt: {
          firstTerminal: {
            sequence: 1,
            payload: {
              source: "recovery",
              reason: "recovery_without_result",
            },
          },
          nativeState: {
            providerOutcome: "delivery_unknown",
            validationOutcome: "rejected",
            publicationOutcome: "withheld",
          },
        },
      });
      expect(afterNativeRecovery.native.publications).toEqual([]);

      const finalized = await executionStore.reconcileOperation({
        principalId: fixture.principalId,
        threadId: fixture.thread.id,
        operationId: intent.admission.operationId,
      });
      expect(finalized).toEqual({
        status: "finalized",
        operationId: intent.admission.operationId,
        failureKind: "delivery_unknown",
      });
      evidenceAfterFinalization = await readPrivateRuntimeRecoveryEvidence(
        fixture,
        intent.admission.operationId,
      );
      expect(evidenceAfterFinalization.operation).toMatchObject({
        state: "failed",
        workerId: runInput.workerId,
        fence: beforeRecovery.operation.fence,
      });
      expect(evidenceAfterFinalization.head?.fence).toBe(
        beforeRecovery.head.fence + 1n,
      );
      expect(evidenceAfterFinalization.run).toMatchObject({
        status: "withheld",
        failureKind: "delivery_unknown",
        inputManifestHash: beforeRecovery.run.inputManifestHash,
        startedAt: beforeRecovery.run.startedAt,
      });
      expect(evidenceAfterFinalization.run?.completedAt).toEqual(
        evidenceAfterFinalization.operation?.updatedAt,
      );
      expect(evidenceAfterFinalization.attempt).toEqual(
        afterNativeRecovery.attempt,
      );
      expect(evidenceAfterFinalization.native).toEqual(
        afterNativeRecovery.native,
      );
      expect(evidenceAfterFinalization.reservation).toEqual(
        beforeRecovery.reservation,
      );
      expect(evidenceAfterFinalization.native.publications).toEqual([]);
      expect(
        (
          await fixture
            .getConversationReader()
            .getThreadPage(fixture.principalId, fixture.thread.id)
        ).messages.filter(({ authorType }) => authorType === "private_ai"),
      ).toEqual([]);
    } catch (error) {
      failure = error;
    } finally {
      releaseFetch();
      if (hostRun !== null) {
        try {
          hostResult = await hostRun;
        } catch (error) {
          if (failure === undefined) failure = error;
        }
      }
    }
    if (failure !== undefined) throw failure;

    expect(hostResult).toMatchObject({
      status: "not_completed",
      operationId: intent.admission.operationId,
      stage: "loop",
      reason: "candidate_mismatch",
      attemptId: expect.any(String),
      providerOutcomeKind: "reply",
    });
    expect(fixture.fetch).toHaveBeenCalledTimes(1);
    const latestAfterLateReply = await fixture.attemptService.readLatest({
      operationId: intent.admission.operationId,
    });
    expect(latestAfterLateReply).toMatchObject({
      status: "found",
      receipt: {
        firstTerminal: {
          sequence: 1,
          kind: "result",
          payload: {
            source: "recovery",
            reason: "recovery_without_result",
          },
        },
        nativeState: {
          providerOutcome: "delivery_unknown",
          validationOutcome: "rejected",
          publicationOutcome: "withheld",
        },
        publicationBinding: null,
      },
    });
    if (latestAfterLateReply.status !== "found") {
      throw new Error("Expected the recovery first terminal after late reply.");
    }
    const lateObservationEvents = await connection.database
      .select()
      .from(providerRuntimeAttemptEvents)
      .where(
        and(
          eq(
            providerRuntimeAttemptEvents.fixtureNamespace,
            fixture.fixtureNamespace,
          ),
          eq(
            providerRuntimeAttemptEvents.attemptId,
            latestAfterLateReply.receipt.attemptId,
          ),
        ),
      );
    expect(
      lateObservationEvents.map(({ sequence }) => sequence).sort(),
    ).toEqual([0, 1, 2]);
    expect(lateObservationEvents).toHaveLength(3);
    expect(
      lateObservationEvents.find(({ sequence }) => sequence === 2),
    ).toMatchObject({
      kind: "observation",
      payload: { source: "provider", outcomeKind: "reply" },
    });
    if (evidenceAfterFinalization === null) {
      throw new Error("Expected the finalized unknown operation evidence.");
    }
    const afterLateReply = await readPrivateRuntimeRecoveryEvidence(
      fixture,
      intent.admission.operationId,
    );
    expect(afterLateReply.operation).toEqual(
      evidenceAfterFinalization.operation,
    );
    expect(afterLateReply.head).toEqual(evidenceAfterFinalization.head);
    expect(afterLateReply.run).toEqual(evidenceAfterFinalization.run);
    expect(afterLateReply.attempt).toEqual(latestAfterLateReply);
    expect(afterLateReply.attempt).toEqual(evidenceAfterFinalization.attempt);
    expect(afterLateReply.native.attempts).toEqual(
      evidenceAfterFinalization.native.attempts,
    );
    expect(afterLateReply.native.publications).toEqual([]);
    expect(afterLateReply.reservation).toEqual(
      evidenceAfterFinalization.reservation,
    );
    expect(
      (
        await fixture
          .getConversationReader()
          .getThreadPage(fixture.principalId, fixture.thread.id)
      ).messages.filter(({ authorType }) => authorType === "private_ai"),
    ).toEqual([]);
  });

  it.each([
    { target: "final_reply", label: "final reply" },
    { target: "second_summary", label: "next-pass summary" },
  ] as const)(
    "rejects a late $label B1 after summary recovery",
    async ({ target }) => {
      let fixture: Awaited<ReturnType<typeof createTurnHostFixture>>;
      let runInput: PrivateRuntimeTurnHostRunInput;
      let operationId: string;
      let expectedSummary: string;
      if (target === "final_reply") {
        fixture = await createTurnHostFixture();
        fixture.hostOptions.leaseDurationMs = 1_000;
        const scenario = await configureCompactionHostScenario(fixture);
        operationId = scenario.trigger.admission.operationId;
        expectedSummary = scenario.summaryText;
        runInput = {
          admission: scenario.trigger.admission,
          workerId: `private-host-late-reply-b1-${scenario.suffix}`,
          safetyIdentifier: `private-host-late-reply-b1-safety-${scenario.suffix}`,
        };
      } else {
        const scenario = await createMultiPassHostScenario({
          maxPasses: 2,
          maxProviderAttempts: 3,
        });
        fixture = scenario.fixture;
        fixture.hostOptions.leaseDurationMs = 1_000;
        operationId = scenario.trigger.admission.operationId;
        expectedSummary = scenario.firstSummaryText;
        runInput = {
          admission: scenario.trigger.admission,
          workerId: `private-host-late-summary-b1-${scenario.suffix}`,
          safetyIdentifier: `private-host-late-summary-b1-safety-${scenario.suffix}`,
        };
      }

      const gate = createPrivateRuntimeDispatchPause(
        target === "final_reply" ? "final_reply" : "second_summary",
      );
      let hostRun: Promise<PrivateRuntimeTurnHostResult> | null = null;
      let hostResult: PrivateRuntimeTurnHostResult | null = null;
      let recoveryResult: unknown;
      let evidenceAfterRecovery: Awaited<
        ReturnType<typeof readPrivateRuntimeRecoveryEvidence>
      > | null = null;
      let checkpointBeforeRecovery: Awaited<
        ReturnType<typeof readMultiPassCheckpoint>
      > | null = null;
      try {
        hostRun = fixture.createHost().run(runInput);
        await gate.waitUntilEntered();
        expect(gate.pausedDispatchCount()).toBe(1);

        const registration = await fixture.operationService.read({
          operationId,
        });
        expect(registration.status).toBe("found");
        if (registration.status !== "found") {
          throw new Error("Expected the live summary operation graph.");
        }
        const nodeBindings = await connection.database
          .select({
            nodeId: providerRuntimeNodeBindings.nodeId,
            ordinal: providerRuntimeNodeBindings.ordinal,
            purpose: providerRuntimeNodeBindings.purpose,
            requestBinding: providerRuntimeNodeBindings.requestBinding,
          })
          .from(providerRuntimeNodeBindings)
          .where(
            and(
              eq(
                providerRuntimeNodeBindings.fixtureNamespace,
                fixture.fixtureNamespace,
              ),
              eq(
                providerRuntimeNodeBindings.graphId,
                registration.receipt.graphId,
              ),
            ),
          )
          .orderBy(asc(providerRuntimeNodeBindings.ordinal));
        expect(nodeBindings.map(({ ordinal }) => ordinal)).toEqual([1, 2]);
        expect(nodeBindings.map(({ purpose }) => purpose)).toEqual(
          target === "final_reply"
            ? ["compaction", "reply"]
            : ["compaction", "compaction"],
        );
        const tailNode = nodeBindings[1];
        if (!tailNode) throw new Error("Expected the unissued tail node.");
        const tailAttempt = await fixture.attemptService.read({
          operationId,
          nodeId: tailNode.nodeId,
        });
        expect(tailAttempt.status).toBe("not_found");
        const predecessorNode = nodeBindings[0];
        if (!predecessorNode) {
          throw new Error("Expected the first summary node.");
        }
        const predecessorAttempt = await fixture.attemptService.read({
          operationId,
          nodeId: predecessorNode.nodeId,
        });
        expect(predecessorAttempt).toMatchObject({
          status: "found",
          receipt: {
            admission: { ordinal: 1, purpose: "compaction" },
            firstTerminal: {
              sequence: 1,
              kind: "result",
              payload: { outcomeKind: "summary" },
            },
            nativeState: {
              providerOutcome: "runtime_known",
              validationOutcome: "validated",
              publicationOutcome: "withheld",
            },
          },
        });
        checkpointBeforeRecovery = await readMultiPassCheckpoint(fixture);
        expect(checkpointBeforeRecovery).toMatchObject({
          revision: 1n,
          summary: expectedSummary,
          generationProof: {
            schemaVersion: "ecr_private_checkpoint_generation/1",
            operationId,
          },
        });
        if (checkpointBeforeRecovery === null) {
          throw new Error("Expected the committed first summary checkpoint.");
        }
        const evidenceBeforeRecovery = await readPrivateRuntimeRecoveryEvidence(
          fixture,
          operationId,
        );
        if (
          !evidenceBeforeRecovery.operation ||
          !evidenceBeforeRecovery.head ||
          !evidenceBeforeRecovery.run ||
          !evidenceBeforeRecovery.reservation
        ) {
          throw new Error("Expected the live pre-recovery state.");
        }
        expect(evidenceBeforeRecovery.native.attempts).toHaveLength(1);
        expect(evidenceBeforeRecovery.native.publications).toEqual([]);

        await waitForPrivateRuntimeLeaseExpiry(fixture, operationId);
        recoveryResult = await createPrivateRuntimeExecutionStore({
          database: connection.database,
          fixtureNamespace: fixture.fixtureNamespace,
          leaseDurationMs: 1_000,
        }).reconcileOperation({
          principalId: fixture.principalId,
          threadId: fixture.thread.id,
          operationId,
        });
        expect(recoveryResult).toEqual({
          status: "finalized",
          operationId,
          failureKind: "runtime_interrupted",
        });
        evidenceAfterRecovery = await readPrivateRuntimeRecoveryEvidence(
          fixture,
          operationId,
        );
        expect(evidenceAfterRecovery.operation).toMatchObject({
          state: "failed",
          workerId: runInput.workerId,
          fence: evidenceBeforeRecovery.operation.fence,
        });
        expect(evidenceAfterRecovery.head?.fence).toBe(
          evidenceBeforeRecovery.head.fence + 1n,
        );
        expect(evidenceAfterRecovery.run).toMatchObject({
          status: "withheld",
          failureKind: "runtime_interrupted",
          inputManifestHash: evidenceBeforeRecovery.run.inputManifestHash,
          startedAt: evidenceBeforeRecovery.run.startedAt,
        });
        expect(evidenceAfterRecovery.run?.completedAt).toEqual(
          evidenceAfterRecovery.operation?.updatedAt,
        );
        expect(evidenceAfterRecovery.attempt).toEqual(
          evidenceBeforeRecovery.attempt,
        );
        expect(evidenceAfterRecovery.native.attempts).toEqual(
          evidenceBeforeRecovery.native.attempts,
        );
        expect(evidenceAfterRecovery.native.publications).toEqual([]);
        expect(evidenceAfterRecovery.reservation).toEqual(
          evidenceBeforeRecovery.reservation,
        );
        expect(await readMultiPassCheckpoint(fixture)).toEqual(
          checkpointBeforeRecovery,
        );
        expect(fixture.fetch).toHaveBeenCalledTimes(1);

        gate.release();
        hostResult = await hostRun;
      } finally {
        gate.release();
        try {
          if (hostRun !== null && hostResult === null) {
            hostResult = await hostRun;
          }
        } finally {
          gate.restore();
        }
      }

      expect(hostResult).toMatchObject({
        status: "not_completed",
        operationId,
        stage: "dispatch",
      });
      if (hostResult?.status === "published") {
        throw new Error("A fenced late B1 must not publish a reply.");
      }
      expect(gate.pausedDispatchCount()).toBe(1);
      expect(fixture.fetch).toHaveBeenCalledTimes(1);
      expect(fixture.requests).toHaveLength(1);
      const evidenceAfterLateB1 = await readPrivateRuntimeRecoveryEvidence(
        fixture,
        operationId,
      );
      expect(evidenceAfterLateB1.operation).toEqual(
        evidenceAfterRecovery?.operation,
      );
      expect(evidenceAfterLateB1.head).toEqual(evidenceAfterRecovery?.head);
      expect(evidenceAfterLateB1.run).toEqual(evidenceAfterRecovery?.run);
      expect(evidenceAfterLateB1.native).toEqual(evidenceAfterRecovery?.native);
      expect(evidenceAfterLateB1.attempt).toEqual(
        evidenceAfterRecovery?.attempt,
      );
      expect(evidenceAfterLateB1.reservation).toEqual(
        evidenceAfterRecovery?.reservation,
      );
      expect(await readMultiPassCheckpoint(fixture)).toEqual(
        checkpointBeforeRecovery,
      );
      const rowsAfterLateB1 = await fixture.nativeRows(operationId);
      expect(rowsAfterLateB1.attempts).toHaveLength(1);
      expect(rowsAfterLateB1.publications).toEqual([]);
    },
  );

  it.each([
    {
      scenario: "tool_to_compaction",
      label: "tool-to-compaction",
      pauseTarget: "first_summary",
      maxToolCalls: 1,
      expectedProviderCalls: 1,
      expectedAttemptCount: 1,
      expectedSummaryCalls: 0,
      tailOrdinal: 2,
    },
    {
      scenario: "summary_to_tool_continuation",
      label: "summary-to-tool-continuation",
      pauseTarget: "second_conversation",
      maxToolCalls: 1,
      expectedProviderCalls: 2,
      expectedAttemptCount: 2,
      expectedSummaryCalls: 1,
      tailOrdinal: 3,
    },
  ] as const)(
    "recovers an expired unissued $label B1 and rejects the late dispatch",
    async ({
      scenario,
      pauseTarget,
      maxToolCalls,
      expectedProviderCalls,
      expectedAttemptCount,
      expectedSummaryCalls,
      tailOrdinal,
    }) => {
      const fixture = await createTurnHostFixture();
      fixture.hostOptions.leaseDurationMs = 1_000;
      const profile = await configureTypedPersonalProfile(fixture);
      fixture.hostOptions.operationalBudget =
        createSyntheticOperationalBudgetEnvironment();

      const suffix = randomUUID().replaceAll("-", "");
      const query = `s54j-source-${suffix}`;
      const sourceText = (
        `Authorized historical source ${query}. ` +
        "The verified project record remains available for this request. ".repeat(
          48,
        )
      ).trim();
      const source = await fixture.appendIntent(sourceText);
      const trigger = await fixture.appendIntent(
        `Search the authorized record for ${query} and answer briefly.`,
      );
      const callId = `call_s54j_tool_${suffix}`;
      const summaryText = `Known summary for ${suffix}: the source confirms ${query}.`;
      const compaction = await configureCompactionHostForCurrentRun(fixture, {
        summaryTexts: [summaryText],
        replyTexts: [
          JSON.stringify({
            userVisibleText: `The authorized record confirms ${query}.`,
            safetyCheckRequested: false,
          }),
        ],
        maxProviderAttempts: 3,
        maxPasses: 1,
        maxConversationInputTokens: 7_000,
      });
      fixture.hostOptions.compaction = {
        ...fixture.hostOptions.compaction,
        retention: {
          ...fixture.hostOptions.compaction.retention,
          keepRecentTokens: 0,
        },
      };
      fixture.hostOptions.tools = {
        ...fixture.hostOptions.tools,
        maxToolCalls,
      };

      const measuredRequests: Array<
        Readonly<{
          model: string;
          body: string;
          inputTokens: number | null;
        }>
      > = [];
      const originalCountInput = fixture.hostOptions.countInput;
      fixture.hostOptions.countInput = vi.fn(async (projection) => {
        const body = JSON.stringify(projection.request);
        const request = JSON.parse(body) as { model?: unknown };
        const counted = await originalCountInput(projection);
        measuredRequests.push({
          model: typeof request.model === "string" ? request.model : "unknown",
          body,
          inputTokens:
            counted.status === "counted" ? counted.inputTokens : null,
        });
        return counted;
      });

      const conversationBodies: string[] = [];
      const summaryBodies: string[] = [];
      fixture.setFetchResponder(({ body }) => {
        const model = (JSON.parse(body) as { model?: unknown }).model;
        if (model === compaction.summaryModelName) {
          summaryBodies.push(body);
          return jsonResponse(
            successfulResponse(
              compaction.summaryModelName,
              summaryText,
              `resp_s54j_summary_${suffix}`,
            ),
          );
        }
        if (model !== profile.profile.modelProfile.requestedModel) {
          throw new Error("Unexpected model in the S5.4j consumer.");
        }
        conversationBodies.push(body);
        if (conversationBodies.length !== 1) {
          throw new Error("The paused tool continuation must not reach SDK.");
        }
        const response = searchHistoryToolResponse(
          profile.profile.modelProfile.requestedModel,
          `resp_s54j_tool_${suffix}`,
          callId,
          query,
        );
        return jsonResponse({
          ...response,
          output: [
            {
              id: `message_s54j_tool_${suffix}`,
              type: "message",
              role: "assistant",
              status: "completed",
              content: [
                {
                  type: "output_text",
                  text: "I will search the authorized record.",
                  annotations: [],
                },
              ],
            },
            ...response.output,
          ],
        });
      });

      const runInput = {
        admission: trigger.admission,
        workerId: `private-host-s54j-${scenario}-${suffix}`,
        safetyIdentifier: `private-host-s54j-safety-${scenario}-${suffix}`,
      };
      const gate = createPrivateRuntimeDispatchPause(pauseTarget);
      let hostResult: PrivateRuntimeTurnHostResult | null = null;
      let hostFailure: unknown;
      let hostRun: Promise<void> | null = null;
      let evidenceAfterRecovery: Awaited<
        ReturnType<typeof readPrivateRuntimeRecoveryEvidence>
      > | null = null;
      let checkpointBeforeRecovery: Awaited<
        ReturnType<typeof readMultiPassCheckpoint>
      > | null = null;
      let countCallsBeforeRecovery = 0;
      let nativeBeforeRecovery: Awaited<
        ReturnType<typeof fixture.nativeRows>
      > | null = null;
      try {
        hostRun = fixture
          .createHost()
          .run(runInput)
          .then(
            (result) => {
              hostResult = result;
            },
            (error: unknown) => {
              hostFailure = error;
            },
          );
        await gate.waitUntilEntered();
        expect(gate.pausedDispatchCount()).toBe(1);
        expect(fixture.fetch).toHaveBeenCalledTimes(expectedProviderCalls);
        expect(conversationBodies).toHaveLength(1);
        expect(summaryBodies).toHaveLength(expectedSummaryCalls);

        const effectiveInputCapacity = Math.min(
          fixture.hostOptions.budgetProfile.maxInputTokens,
          fixture.hostOptions.budgetProfile.window -
            fixture.hostOptions.budgetProfile.outputReserve -
            fixture.hostOptions.budgetProfile.safetyMargin,
          fixture.hostOptions.budgetProfile.compactionTriggerTokens,
        );
        const initialConversationCount = measuredRequests.find(
          ({ model, body }) =>
            model === profile.profile.modelProfile.requestedModel &&
            !body.includes(callId),
        );
        const toolPressureCount = measuredRequests.find(
          ({ model, body }) =>
            model === profile.profile.modelProfile.requestedModel &&
            body.includes(callId),
        );
        expect(initialConversationCount?.inputTokens).toBeDefined();
        expect(initialConversationCount?.inputTokens).toBeLessThanOrEqual(
          effectiveInputCapacity,
        );
        expect(toolPressureCount?.inputTokens).toBeDefined();
        expect(toolPressureCount?.inputTokens).toBeGreaterThan(
          effectiveInputCapacity,
        );
        if (!toolPressureCount) {
          throw new Error(
            "Expected a measured request with the real tool result.",
          );
        }
        const toolOutput = firstToolOutput(toolPressureCount.body);
        expect(toolOutput.callId).toBe(callId);
        expect(toolOutput.result.status).toBe("ok");
        expect(toolOutput.result.items).toContainEqual(
          expect.objectContaining({
            ref: expect.objectContaining({ sourceId: source.human.messageId }),
            text: Array.from(sourceText).slice(0, 500).join(""),
            isExcerpt: true,
          }),
        );

        const registration = await fixture.operationService.read({
          operationId: trigger.admission.operationId,
        });
        expect(registration.status).toBe("found");
        if (registration.status !== "found") {
          throw new Error("Expected the native graph at the paused B1.");
        }
        const nodeBindings = await connection.database
          .select({
            nodeId: providerRuntimeNodeBindings.nodeId,
            ordinal: providerRuntimeNodeBindings.ordinal,
            purpose: providerRuntimeNodeBindings.purpose,
          })
          .from(providerRuntimeNodeBindings)
          .where(
            and(
              eq(
                providerRuntimeNodeBindings.fixtureNamespace,
                fixture.fixtureNamespace,
              ),
              eq(
                providerRuntimeNodeBindings.graphId,
                registration.receipt.graphId,
              ),
            ),
          )
          .orderBy(asc(providerRuntimeNodeBindings.ordinal));
        expect(
          nodeBindings.map(({ ordinal, purpose }) => [purpose, ordinal]),
        ).toEqual(
          scenario === "tool_to_compaction"
            ? [
                ["reply", 1],
                ["compaction", 2],
              ]
            : [
                ["reply", 1],
                ["compaction", 2],
                ["tool_continuation", 3],
              ],
        );
        const tailNode = nodeBindings.at(-1);
        if (!tailNode || tailNode.ordinal !== tailOrdinal) {
          throw new Error("Expected the edge-specific unissued tail node.");
        }
        const tailAttempt = await fixture.attemptService.read({
          operationId: trigger.admission.operationId,
          nodeId: tailNode.nodeId,
        });
        expect(tailAttempt.status).toBe("not_found");

        const firstNode = nodeBindings[0];
        if (!firstNode)
          throw new Error("Expected the first tool attempt node.");
        const toolAttempt = await fixture.attemptService.read({
          operationId: trigger.admission.operationId,
          nodeId: firstNode.nodeId,
        });
        expect(toolAttempt.status).toBe("found");
        if (toolAttempt.status !== "found") {
          throw new Error("Expected the real first tool terminal.");
        }
        expect(toolAttempt.receipt).toMatchObject({
          admission: { ordinal: 1, purpose: "reply" },
          nativeState: {
            providerOutcome: "runtime_known",
            validationOutcome: "validated",
            publicationOutcome: "withheld",
          },
          firstTerminal: {
            sequence: 1,
            kind: "result",
            payload: {
              source: "provider",
              outcomeKind: "tool_continuation",
            },
          },
        });

        if (scenario === "summary_to_tool_continuation") {
          const summaryNode = nodeBindings[1];
          if (!summaryNode)
            throw new Error("Expected the summary predecessor.");
          const summaryAttempt = await fixture.attemptService.read({
            operationId: trigger.admission.operationId,
            nodeId: summaryNode.nodeId,
          });
          expect(summaryAttempt.status).toBe("found");
          if (summaryAttempt.status !== "found") {
            throw new Error("Expected the committed summary first terminal.");
          }
          expect(summaryAttempt.receipt).toMatchObject({
            admission: { ordinal: 2, purpose: "compaction" },
            nativeState: {
              providerOutcome: "runtime_known",
              validationOutcome: "validated",
              publicationOutcome: "withheld",
            },
            firstTerminal: {
              sequence: 1,
              kind: "result",
              payload: { outcomeKind: "summary" },
            },
          });
          checkpointBeforeRecovery = await readMultiPassCheckpoint(fixture);
          expect(checkpointBeforeRecovery).toMatchObject({
            revision: 1n,
            summary: summaryText,
            generationProof: {
              schemaVersion: "ecr_private_checkpoint_generation/1",
              operationId: trigger.admission.operationId,
              summaryDigest: privateRuntimeCheckpointSummaryDigest(summaryText),
            },
          });
          if (checkpointBeforeRecovery === null) {
            throw new Error("Expected revision-one summary generation proof.");
          }
          const generationProof =
            privateRuntimeCheckpointGenerationProofSchema.parse(
              checkpointBeforeRecovery.generationProof,
            );
          expect(generationProof.phases.at(-1)).toMatchObject({
            nodeId: summaryNode.nodeId,
            attemptId: summaryAttempt.receipt.admission.attemptId,
          });
        } else {
          checkpointBeforeRecovery = await readMultiPassCheckpoint(fixture);
          expect(checkpointBeforeRecovery).toBeNull();
        }

        const beforeRecovery = await readPrivateRuntimeRecoveryEvidence(
          fixture,
          trigger.admission.operationId,
        );
        if (
          !beforeRecovery.operation ||
          !beforeRecovery.head ||
          !beforeRecovery.run ||
          !beforeRecovery.reservation
        ) {
          throw new Error("Expected the leased pending operation state.");
        }
        expect(beforeRecovery.operation.state).toBe("effect_pending");
        expect(beforeRecovery.run).toMatchObject({
          status: "withheld",
          failureKind: "pending_execution",
          inputManifestHash: expect.stringMatching(/^[a-f0-9]{64}$/),
          completedAt: null,
        });
        expect(beforeRecovery.native.attempts).toHaveLength(
          expectedAttemptCount,
        );
        expect(beforeRecovery.native.publications).toEqual([]);
        const beforeFence = beforeRecovery.operation.fence;
        if (beforeFence === null) {
          throw new Error("Expected the acquired operation fence.");
        }
        countCallsBeforeRecovery = measuredRequests.length;
        nativeBeforeRecovery = beforeRecovery.native;

        await waitForPrivateRuntimeLeaseExpiry(
          fixture,
          trigger.admission.operationId,
        );
        const [expiredLease] = await connection.database
          .select({
            expired: sql<boolean>`${privateRuntimeOperations.leaseExpiresAt} <= clock_timestamp()`,
          })
          .from(privateRuntimeOperations)
          .where(
            and(
              eq(
                privateRuntimeOperations.fixtureNamespace,
                fixture.fixtureNamespace,
              ),
              eq(
                privateRuntimeOperations.operationId,
                trigger.admission.operationId,
              ),
            ),
          )
          .limit(1);
        expect(expiredLease?.expired).toBe(true);

        const recovery = await createPrivateRuntimeExecutionStore({
          database: connection.database,
          fixtureNamespace: fixture.fixtureNamespace,
          leaseDurationMs: fixture.hostOptions.leaseDurationMs,
        }).reconcileOperation({
          principalId: fixture.principalId,
          threadId: fixture.thread.id,
          operationId: trigger.admission.operationId,
        });
        expect(recovery).toEqual({
          status: "finalized",
          operationId: trigger.admission.operationId,
          failureKind: "runtime_interrupted",
        });
        evidenceAfterRecovery = await readPrivateRuntimeRecoveryEvidence(
          fixture,
          trigger.admission.operationId,
        );
        expect(evidenceAfterRecovery.operation).toMatchObject({
          state: "failed",
          workerId: runInput.workerId,
          fence: beforeFence,
        });
        expect(evidenceAfterRecovery.head?.fence).toBe(
          beforeRecovery.head.fence + 1n,
        );
        expect(evidenceAfterRecovery.run).toMatchObject({
          status: "withheld",
          failureKind: "runtime_interrupted",
          inputManifestHash: beforeRecovery.run.inputManifestHash,
          startedAt: beforeRecovery.run.startedAt,
          completedAt: evidenceAfterRecovery.operation?.updatedAt,
        });
        expect(evidenceAfterRecovery.attempt).toEqual(beforeRecovery.attempt);
        expect(evidenceAfterRecovery.native).toEqual(beforeRecovery.native);
        expect(evidenceAfterRecovery.reservation).toEqual(
          beforeRecovery.reservation,
        );
        expect(await readMultiPassCheckpoint(fixture)).toEqual(
          checkpointBeforeRecovery,
        );
        expect(fixture.fetch).toHaveBeenCalledTimes(expectedProviderCalls);
        expect(measuredRequests).toHaveLength(countCallsBeforeRecovery);
      } finally {
        gate.release();
        try {
          if (hostRun !== null) await hostRun;
        } finally {
          gate.restore();
        }
      }

      if (hostFailure !== undefined) throw hostFailure;
      if (hostResult === null || evidenceAfterRecovery === null) {
        throw new Error("Expected the late B1 host to settle after recovery.");
      }
      expect(hostResult).toMatchObject({
        status: "not_completed",
        operationId: trigger.admission.operationId,
        stage: "dispatch",
        reason: "denied",
      });
      expect(gate.pausedDispatchCount()).toBe(1);
      expect(fixture.fetch).toHaveBeenCalledTimes(expectedProviderCalls);
      expect(fixture.requests).toHaveLength(expectedProviderCalls);
      expect(measuredRequests).toHaveLength(countCallsBeforeRecovery);
      const evidenceAfterLateB1 = await readPrivateRuntimeRecoveryEvidence(
        fixture,
        trigger.admission.operationId,
      );
      expect(evidenceAfterLateB1).toEqual(evidenceAfterRecovery);
      expect(await readMultiPassCheckpoint(fixture)).toEqual(
        checkpointBeforeRecovery,
      );

      const replay = await fixture.createHost().run(runInput);
      expect(replay).toMatchObject({
        status: "not_completed",
        operationId: trigger.admission.operationId,
        stage: "recovery",
        reason: "runtime_interrupted",
      });
      if (replay.status !== "not_completed") {
        throw new Error("Expected the same failed operation to replay.");
      }
      expect(fixture.fetch).toHaveBeenCalledTimes(expectedProviderCalls);
      expect(fixture.requests).toHaveLength(expectedProviderCalls);
      expect(measuredRequests).toHaveLength(countCallsBeforeRecovery);
      const evidenceAfterReplay = await readPrivateRuntimeRecoveryEvidence(
        fixture,
        trigger.admission.operationId,
      );
      expect(evidenceAfterReplay).toEqual(evidenceAfterRecovery);
      expect(await readMultiPassCheckpoint(fixture)).toEqual(
        checkpointBeforeRecovery,
      );
      const nativeAfterReplay = await fixture.nativeRows(
        trigger.admission.operationId,
      );
      expect(nativeAfterReplay.attempts).toHaveLength(expectedAttemptCount);
      expect(nativeAfterReplay.publications).toEqual([]);
      expect(nativeBeforeRecovery?.attempts).toEqual(
        nativeAfterReplay.attempts,
      );
    },
  );

  it("runs real published history through history and turn-prefix summaries", async () => {
    const {
      fixture,
      suffix,
      firstHumanText,
      firstAssistantText,
      secondHumanText,
      secondAssistantText,
      triggerText,
      historySummary,
      turnPrefixSummary,
      finalReply,
      firstIntent,
      firstResult,
      secondIntent,
      trigger,
    } = await createRealSplitTurnHistoryScenario();
    const compaction = await configureCompactionHostForCurrentRun(fixture, {
      summaryTexts: [historySummary, turnPrefixSummary],
      replyTexts: [finalReply],
      maxProviderAttempts: 3,
    });
    const runInput = {
      admission: trigger.admission,
      workerId: `private-host-split-turn-${suffix}`,
      safetyIdentifier: `private-host-split-turn-safety-${suffix}`,
    };
    const result = await fixture.createHost().run(runInput);
    const latestAttempt = await fixture.attemptService.readLatest({
      operationId: trigger.admission.operationId,
    });
    const latestDiagnostic =
      latestAttempt.status === "found"
        ? {
            ordinal: latestAttempt.receipt.admission.ordinal,
            purpose: latestAttempt.receipt.admission.purpose,
            providerOutcome: latestAttempt.receipt.nativeState.providerOutcome,
            validationOutcome:
              latestAttempt.receipt.nativeState.validationOutcome,
            publicationOutcome:
              latestAttempt.receipt.nativeState.publicationOutcome,
            terminalKind: latestAttempt.receipt.firstTerminal?.kind ?? null,
          }
        : { status: latestAttempt.status };
    expect(
      result.status,
      `Expected history → turn_prefix → reply; calls=${fixture.requests.length}; ` +
        `counts=${compaction.countMeasurements
          .map(({ inputTokens }) => inputTokens)
          .join(
            ",",
          )}; result=${result.status === "not_completed" ? `${result.stage}/${result.reason}/${result.providerOutcomeKind}` : result.status}; latest=${JSON.stringify(latestDiagnostic)}`,
    ).toBe("published");
    if (result.status !== "published") {
      throw new Error("Expected the split-turn host to publish its reply.");
    }

    expect(fixture.fetch).toHaveBeenCalledTimes(5);
    expect(compaction.readCountCallsAtFirstSummaryRequest()).toBe(3);
    expect(compaction.countMeasurements).toHaveLength(4);
    expect(
      new Set(
        compaction.countMeasurements.map(
          ({ projectionDigest }) => projectionDigest,
        ),
      ).size,
    ).toBe(4);
    expect(fixture.prepareProviderPlan).toHaveBeenCalledTimes(3);
    expect(compaction.countMeasurements[0]?.inputTokens).toBeGreaterThan(7_000);
    const historyPlan = fixture.prepareProviderPlan.mock.calls[2]?.[0];
    if (!historyPlan) throw new Error("Expected the single run plan.");
    expect(historyPlan).toMatchObject({
      purpose: "compaction",
      requestKind: "summary",
      profile: { digest: compaction.summaryProfile.digest },
      maxOutputTokens: 102,
    });
    const continuationPlans = fixture.continuationPlanner.mock.calls.map(
      ([input]) => input,
    );
    expect(
      continuationPlans.map(({ purpose, maxOutputTokens }) => [
        purpose,
        maxOutputTokens,
      ]),
    ).toEqual([
      ["compaction", 102],
      ["reply", fixture.wire.profile.maxOutputTokens],
    ]);

    const firstSummaryRequest = fixture.requests[2];
    const secondSummaryRequest = fixture.requests[3];
    const replyRequest = fixture.requests[4];
    if (!firstSummaryRequest || !secondSummaryRequest || !replyRequest) {
      throw new Error("Expected both summary phases and the final reply.");
    }
    const summaryBodies = [firstSummaryRequest.body, secondSummaryRequest.body];
    const summaryLimits = summaryBodies.map((body) => {
      const request = JSON.parse(body) as {
        model?: unknown;
        max_output_tokens?: unknown;
        tools?: unknown;
        tool_choice?: unknown;
        text?: { format?: { type?: unknown } };
      };
      expect(request).toMatchObject({
        model: compaction.summaryModelName,
        tools: [],
        tool_choice: "none",
        text: { format: { type: "text" } },
      });
      return request.max_output_tokens;
    });
    expect(summaryLimits).toEqual([102, 102]);
    expect(firstSummaryRequest.body).toContain(firstHumanText);
    expect(firstSummaryRequest.body).toContain(firstAssistantText);
    expect(firstSummaryRequest.body).not.toContain(secondHumanText);
    expect(firstSummaryRequest.body).not.toContain(secondAssistantText);
    expect(firstSummaryRequest.body).not.toContain(triggerText);
    expect(secondSummaryRequest.body).toContain(secondHumanText);
    expect(secondSummaryRequest.body).not.toContain(secondAssistantText);
    expect(secondSummaryRequest.body).not.toContain(firstHumanText);
    expect(secondSummaryRequest.body).not.toContain(firstAssistantText);
    expect(secondSummaryRequest.body).not.toContain(triggerText);

    const registration = await fixture.operationService.read({
      operationId: trigger.admission.operationId,
    });
    expect(registration.status).toBe("found");
    if (registration.status !== "found") {
      throw new Error("Expected the split-turn native registration.");
    }
    expect(registration.receipt.firstNode).toMatchObject({
      purpose: "compaction",
      binding: { requestKind: "summary" },
    });
    const bindings = await connection.database
      .select({
        nodeId: providerRuntimeNodeBindings.nodeId,
        snapshotId: providerRuntimeNodeBindings.snapshotId,
        purpose: providerRuntimeNodeBindings.purpose,
        ordinal: providerRuntimeNodeBindings.ordinal,
        requestBinding: providerRuntimeNodeBindings.requestBinding,
        worstCaseOutputTokens: providerOperationNodes.worstCaseOutputTokens,
      })
      .from(providerRuntimeNodeBindings)
      .innerJoin(
        providerOperationNodes,
        eq(providerRuntimeNodeBindings.nodeId, providerOperationNodes.nodeId),
      )
      .where(
        and(
          eq(
            providerRuntimeNodeBindings.fixtureNamespace,
            fixture.fixtureNamespace,
          ),
          eq(providerRuntimeNodeBindings.graphId, registration.receipt.graphId),
        ),
      )
      .orderBy(asc(providerRuntimeNodeBindings.ordinal));
    expect(bindings.map(({ purpose, ordinal }) => [purpose, ordinal])).toEqual([
      ["compaction", 1],
      ["compaction", 2],
      ["reply", 3],
    ]);
    expect(new Set(bindings.map(({ nodeId }) => nodeId)).size).toBe(3);
    expect(bindings[0]?.snapshotId).toBe(bindings[1]?.snapshotId);
    expect(bindings[2]?.snapshotId).not.toBe(bindings[0]?.snapshotId);
    expect(
      bindings.map(({ worstCaseOutputTokens }) => worstCaseOutputTokens),
    ).toEqual([102, 102, fixture.wire.profile.maxOutputTokens]);
    expect(
      bindings.map(({ requestBinding }) =>
        typeof requestBinding === "object" &&
        requestBinding !== null &&
        "maxOutputTokens" in requestBinding
          ? requestBinding.maxOutputTokens
          : null,
      ),
    ).toEqual([102, 102, fixture.wire.profile.maxOutputTokens]);

    const sourceRows = await connection.database
      .select({
        id: privateMessages.id,
        sequence: privateMessages.threadSequence,
      })
      .from(privateMessages)
      .where(
        and(
          eq(privateMessages.fixtureNamespace, fixture.fixtureNamespace),
          eq(privateMessages.threadId, fixture.thread.id),
        ),
      );
    const secondHumanRow = sourceRows.find(
      ({ id }) => id === secondIntent.human.messageId,
    );
    expect(secondHumanRow).toBeDefined();
    if (!secondHumanRow) {
      throw new Error("Expected the second human source cutpoint.");
    }
    const [checkpoint] = await connection.database
      .select({
        id: privateRuntimeCheckpoints.id,
        revision: privateRuntimeCheckpoints.revision,
        throughSeq: privateRuntimeCheckpoints.throughSeq,
        sourceRefs: privateRuntimeCheckpoints.sourceRefs,
        summary: privateRuntimeCheckpoints.summary,
        generationProof: privateRuntimeCheckpoints.generationProof,
      })
      .from(privateRuntimeCheckpoints)
      .where(
        and(
          eq(
            privateRuntimeCheckpoints.fixtureNamespace,
            fixture.fixtureNamespace,
          ),
          eq(privateRuntimeCheckpoints.ownerUserId, fixture.principalId),
          eq(privateRuntimeCheckpoints.threadId, fixture.thread.id),
        ),
      )
      .limit(1);
    expect(checkpoint).toBeDefined();
    if (!checkpoint) throw new Error("Expected the split-turn checkpoint.");
    expect(checkpoint.throughSeq).toBe(BigInt(secondHumanRow.sequence));
    expect(checkpoint.sourceRefs).toHaveLength(3);
    expect(checkpoint.sourceRefs).toEqual(
      expect.arrayContaining(
        [
          firstIntent.human.messageId,
          firstResult.outputMessageId,
          secondIntent.human.messageId,
        ].map((sourceId) => expect.objectContaining({ sourceId })),
      ),
    );
    const combinedSummary = `${historySummary}\n\n---\n\n**Turn Context (split turn):**\n\n${turnPrefixSummary}`;
    expect(checkpoint.summary).toBe(combinedSummary);
    expect(checkpoint.generationProof).toMatchObject({
      previousCheckpoint: null,
      phases: [{ phase: "history" }, { phase: "turn_prefix" }],
    });

    const summaryAttempts = await Promise.all(
      bindings.slice(0, 2).map(({ nodeId }) =>
        fixture.attemptService.read({
          operationId: trigger.admission.operationId,
          nodeId,
        }),
      ),
    );
    expect(
      summaryAttempts.map((attempt) =>
        attempt.status === "found"
          ? {
              ordinal: attempt.receipt.admission.ordinal,
              purpose: attempt.receipt.admission.purpose,
              attemptId: attempt.receipt.admission.attemptId,
              firstTerminal: attempt.receipt.firstTerminal
                ? {
                    sequence: attempt.receipt.firstTerminal.sequence,
                    kind: attempt.receipt.firstTerminal.kind,
                    payload: attempt.receipt.firstTerminal.payload,
                  }
                : null,
            }
          : attempt.status,
      ),
    ).toMatchObject([
      {
        ordinal: 1,
        purpose: "compaction",
        firstTerminal: {
          sequence: 1,
          kind: "result",
          payload: { outcomeKind: "summary" },
        },
      },
      {
        ordinal: 2,
        purpose: "compaction",
        firstTerminal: {
          sequence: 1,
          kind: "result",
          payload: { outcomeKind: "summary" },
        },
      },
    ]);
    const summaryAttemptIds = summaryAttempts.map((attempt) =>
      attempt.status === "found" ? attempt.receipt.admission.attemptId : null,
    );
    expect(new Set(summaryAttemptIds).size).toBe(2);
    const finalAttempt = await fixture.attemptService.readLatest({
      operationId: trigger.admission.operationId,
    });
    expect(finalAttempt).toMatchObject({
      status: "found",
      receipt: { admission: { ordinal: 3, purpose: "reply" } },
    });
    if (finalAttempt.status !== "found") {
      throw new Error("Expected the final split-turn reply attempt.");
    }
    expect(replyRequest.clientRequestId).toBe(
      finalAttempt.receipt.admission.clientRequestId,
    );
    const replyMessages = serializedMessages(replyRequest.body);
    expect(
      replyMessages.find(({ content }) => content.kind === "runtime_context")
        ?.content,
    ).toMatchObject({ checkpoint: { summary: combinedSummary } });
    expect(replyRequest.body).toContain(secondAssistantText);
    expect(replyRequest.body).toContain(triggerText);
    expect(replyRequest.body).not.toContain(firstHumanText);
    expect(replyRequest.body).not.toContain(firstAssistantText);
    expect(replyRequest.body).not.toContain(secondHumanText);

    const publicationStore = createPrivateRuntimePublicationStore({
      database: connection.database,
      fixtureNamespace: fixture.fixtureNamespace,
      supportedPublicationRuntimeRevisions: ["runtime-v1"],
    });
    const publicationRead = await publicationStore.read({
      principalId: fixture.principalId,
      threadId: fixture.thread.id,
      operationId: trigger.admission.operationId,
    });
    expect(publicationRead.status).toBe("found");
    if (publicationRead.status !== "found") {
      throw new Error("Expected the split-turn final publication binding.");
    }
    expect(publicationRead.provider).toMatchObject({
      node: { nodeId: finalAttempt.receipt.nodeId },
      attempt: { attemptId: finalAttempt.receipt.attemptId },
    });
    fixture.rebuildConversationReader();
    const replay = await fixture.createHost().run(runInput);
    expect(replay).toMatchObject({
      status: "replayed",
      operationId: trigger.admission.operationId,
      outputMessageId: result.outputMessageId,
    });
    expect(fixture.fetch).toHaveBeenCalledTimes(5);
  });

  it("stops before either summary dispatch when the later phase count is unavailable", async () => {
    const scenario = await createRealSplitTurnHistoryScenario();
    const { fixture, suffix, trigger } = scenario;
    const fetchesBefore = fixture.fetch.mock.calls.length;
    const compaction = await configureCompactionHostForCurrentRun(fixture, {
      summaryTexts: [scenario.historySummary, scenario.turnPrefixSummary],
      replyTexts: [scenario.finalReply],
      maxProviderAttempts: 3,
      countUnavailableAtCall: 3,
    });

    const result = await fixture.createHost().run({
      admission: trigger.admission,
      workerId: `private-host-later-phase-count-unavailable-${suffix}`,
      safetyIdentifier: `private-host-later-phase-count-unavailable-safety-${suffix}`,
    });
    expect(result).toMatchObject({
      status: "not_completed",
      operationId: trigger.admission.operationId,
      stage: "context",
      reason: "unavailable",
    });
    expect(compaction.countMeasurements).toHaveLength(3);
    expect(compaction.readCountCallsAtFirstSummaryRequest()).toBeNull();
    expect(fixture.fetch).toHaveBeenCalledTimes(fetchesBefore);

    const native = await fixture.nativeRows(trigger.admission.operationId);
    expect(native.graphs).toEqual([]);
    expect(native.attempts).toEqual([]);
    expect(native.publications).toEqual([]);
    const checkpoints = await connection.database
      .select({ id: privateRuntimeCheckpoints.id })
      .from(privateRuntimeCheckpoints)
      .where(
        and(
          eq(
            privateRuntimeCheckpoints.fixtureNamespace,
            fixture.fixtureNamespace,
          ),
          eq(privateRuntimeCheckpoints.ownerUserId, fixture.principalId),
          eq(privateRuntimeCheckpoints.threadId, fixture.thread.id),
        ),
      );
    expect(checkpoints).toEqual([]);
  });

  it("stops the later summary phase when a source is withdrawn after the first response", async () => {
    const scenario = await createRealSplitTurnHistoryScenario();
    const { fixture, suffix, firstIntent, trigger } = scenario;
    const authority = await readPrivateContextAuthorityUsing(
      connection.database,
      {
        fixtureNamespace: fixture.fixtureNamespace,
        ownerUserId: fixture.principalId,
        threadId: fixture.thread.id,
      },
    );
    const source = authority.messages.find(
      ({ id }) => id === firstIntent.human.messageId,
    );
    if (!source) throw new Error("Expected the first history source row.");
    const fetchesBefore = fixture.fetch.mock.calls.length;
    let withdrawalResult: unknown;
    let countCallsAtFirstResponse = 0;
    let compaction: Awaited<
      ReturnType<typeof configureCompactionHostForCurrentRun>
    > | null = null;
    compaction = await configureCompactionHostForCurrentRun(fixture, {
      summaryTexts: [scenario.historySummary, scenario.turnPrefixSummary],
      replyTexts: [scenario.finalReply],
      maxProviderAttempts: 3,
      afterSummaryResponse: async (summaryIndex) => {
        if (summaryIndex !== 1) {
          throw new Error(
            "The first phase response should trigger withdrawal.",
          );
        }
        countCallsAtFirstResponse = compaction?.countMeasurements.length ?? -1;
        withdrawalResult = await fixture
          .getConversationReader()
          .withdrawMessageFutureUse(
            fixture.principalId,
            source.id,
            {
              effectPreviewVersion:
                privateFutureUseWithdrawalEffectPreviewVersion,
              expectedThreadId: fixture.thread.id,
              expectedMessageVersion: source.version,
              expectedFutureModelUseState: "eligible",
              expectedFutureModelUseVersion: source.futureModelUseVersion,
              expectedEligibilityEpoch: authority.authority.eligibilityEpoch,
            },
            `private_host_phase_withdraw_${suffix}`,
          );
      },
    });

    const result = await fixture.createHost().run({
      admission: trigger.admission,
      workerId: `private-host-phase-withdrawal-${suffix}`,
      safetyIdentifier: `private-host-phase-withdrawal-safety-${suffix}`,
    });
    expect(withdrawalResult).toMatchObject({
      receipt: { commandType: "private_message.withdraw_future_use" },
    });
    expect(countCallsAtFirstResponse).toBe(3);
    expect(compaction.readCountCallsAtFirstSummaryRequest()).toBe(3);
    expect(fixture.fetch).toHaveBeenCalledTimes(fetchesBefore + 1);
    expect(result).toMatchObject({
      status: "not_completed",
      operationId: trigger.admission.operationId,
      stage: "context",
      reason: "unavailable",
      providerOutcomeKind: "summary",
    });

    const latest = await fixture.attemptService.readLatest({
      operationId: trigger.admission.operationId,
    });
    expect(latest).toMatchObject({
      status: "found",
      receipt: {
        admission: { ordinal: 1, purpose: "compaction" },
        nativeState: {
          providerOutcome: "runtime_known",
          validationOutcome: "validated",
          publicationOutcome: "withheld",
        },
        firstTerminal: {
          sequence: 1,
          payload: { outcomeKind: "summary" },
        },
      },
    });
    const native = await fixture.nativeRows(trigger.admission.operationId);
    expect(native.operations).toHaveLength(1);
    expect(native.graphs).toHaveLength(1);
    expect(native.attempts).toHaveLength(1);
    expect(native.publications).toEqual([]);
    const checkpoints = await connection.database
      .select({ id: privateRuntimeCheckpoints.id })
      .from(privateRuntimeCheckpoints)
      .where(
        and(
          eq(
            privateRuntimeCheckpoints.fixtureNamespace,
            fixture.fixtureNamespace,
          ),
          eq(privateRuntimeCheckpoints.ownerUserId, fixture.principalId),
          eq(privateRuntimeCheckpoints.threadId, fixture.thread.id),
        ),
      );
    expect(checkpoints).toEqual([]);
  });

  it("stops without a summary when no earlier cut can fit the measured phase", async () => {
    const scenario = await createRealSplitTurnHistoryScenario();
    const { fixture, suffix, trigger } = scenario;
    const fetchesBefore = fixture.fetch.mock.calls.length;
    const compaction = await configureCompactionHostForCurrentRun(fixture, {
      summaryTexts: [scenario.historySummary, scenario.turnPrefixSummary],
      replyTexts: [scenario.finalReply],
      maxProviderAttempts: 3,
      maxSummaryInputTokens: 1_000,
      maxConversationInputTokens: 1_000,
    });

    const result = await fixture.createHost().run({
      admission: trigger.admission,
      workerId: `private-host-summary-capacity-no-cut-${suffix}`,
      safetyIdentifier: `private-host-summary-capacity-no-cut-safety-${suffix}`,
    });
    expect(result).toMatchObject({
      status: "not_completed",
      operationId: trigger.admission.operationId,
      stage: "context",
      reason: "summary_capacity",
    });
    expect(compaction.countMeasurements.length).toBeGreaterThan(3);
    expect(
      compaction.countMeasurements.every(
        ({ inputTokens }) => inputTokens > 1_000,
      ),
    ).toBe(true);
    expect(compaction.readCountCallsAtFirstSummaryRequest()).toBeNull();
    expect(fixture.fetch).toHaveBeenCalledTimes(fetchesBefore);
    const native = await fixture.nativeRows(trigger.admission.operationId);
    expect(native.graphs).toEqual([]);
    expect(native.attempts).toEqual([]);
    expect(native.publications).toEqual([]);
    const checkpoints = await connection.database
      .select({ id: privateRuntimeCheckpoints.id })
      .from(privateRuntimeCheckpoints)
      .where(
        and(
          eq(
            privateRuntimeCheckpoints.fixtureNamespace,
            fixture.fixtureNamespace,
          ),
          eq(privateRuntimeCheckpoints.ownerUserId, fixture.principalId),
          eq(privateRuntimeCheckpoints.threadId, fixture.thread.id),
        ),
      );
    expect(checkpoints).toEqual([]);
  });

  it("extends an existing generated checkpoint and reloads it on the next turn", async () => {
    const fixture = await createTurnHostFixture();
    const scenario = await configureCompactionHostScenario(fixture);
    const firstRunInput = {
      admission: scenario.trigger.admission,
      workerId: `private-host-incremental-initial-${scenario.suffix}`,
      safetyIdentifier: `private-host-incremental-initial-safety-${scenario.suffix}`,
    };
    const firstResult = await fixture.createHost().run(firstRunInput);
    expect(firstResult.status).toBe("published");
    if (firstResult.status !== "published") {
      throw new Error("Expected the initial generated checkpoint turn.");
    }

    const readCheckpoint = async () => {
      const [checkpoint] = await connection.database
        .select({
          id: privateRuntimeCheckpoints.id,
          revision: privateRuntimeCheckpoints.revision,
          throughSeq: privateRuntimeCheckpoints.throughSeq,
          sourceRefs: privateRuntimeCheckpoints.sourceRefs,
          summary: privateRuntimeCheckpoints.summary,
          generationProof: privateRuntimeCheckpoints.generationProof,
        })
        .from(privateRuntimeCheckpoints)
        .where(
          and(
            eq(
              privateRuntimeCheckpoints.fixtureNamespace,
              fixture.fixtureNamespace,
            ),
            eq(privateRuntimeCheckpoints.ownerUserId, fixture.principalId),
            eq(privateRuntimeCheckpoints.threadId, fixture.thread.id),
          ),
        )
        .limit(1);
      return checkpoint;
    };
    const previousCheckpoint = await readCheckpoint();
    expect(previousCheckpoint).toBeDefined();
    if (!previousCheckpoint) {
      throw new Error("Expected the first generated checkpoint row.");
    }
    expect(previousCheckpoint.summary).toBe(scenario.summaryText);
    expect(previousCheckpoint.generationProof).toMatchObject({
      schemaVersion: "ecr_private_checkpoint_generation/1",
      previousCheckpoint: null,
      phases: [{ phase: "history" }],
    });
    const previousProof = previousCheckpoint.generationProof as {
      summaryDigest?: unknown;
    };
    if (typeof previousProof.summaryDigest !== "string") {
      throw new Error("Expected the first generated summary digest.");
    }

    fixture.setPlanResponder((input) => ({
      status: "ready",
      authorization: {
        state: "authorized",
        revision: 1,
        decisionDigest: digest(
          `synthetic-incremental-authorization:${input.turn.operationId}`,
        ),
      },
      runPolicy: {
        schemaVersion: "ecr_runtime_run_policy/1",
        revision: `synthetic-incremental-run-policy-v1-${scenario.suffix}`,
        maxProviderAttempts: 3,
        deadlineAt: new Date(Date.now() + 5 * 60_000).toISOString(),
        approvedProfileDigests: [
          scenario.summaryProfile.digest,
          fixture.providerProfile.digest,
        ].sort(),
      },
      reservation: {
        inputTokens: 50_000,
        outputTokens:
          scenario.summaryModelProfile.maxOutputTokens * 2 +
          fixture.wire.profile.maxOutputTokens,
        nanoUsd: 500_000,
      },
      worstCase: {
        inputTokens: input.countEvidence.inputTokens,
        outputTokens: input.maxOutputTokens,
        nanoUsd: 100_000,
      },
      availability: {
        gateId: fixture.availability.gateId,
        revision: fixture.availability.revision,
      },
      semantic:
        input.purpose === "compaction"
          ? {
              breakerId: scenario.summarySemantic.breakerId,
              revision: scenario.summarySemantic.revision,
            }
          : {
              breakerId: fixture.semantic.breakerId,
              revision: fixture.semantic.revision,
            },
    }));
    fixture.continuationPlanner.mockImplementation((input) => ({
      status: "ready",
      worstCase: {
        inputTokens: input.countEvidence.inputTokens,
        outputTokens: input.maxOutputTokens,
        nanoUsd: 50_000,
      },
      availability: {
        gateId: fixture.availability.gateId,
        revision: fixture.availability.revision,
      },
      semantic:
        input.purpose === "compaction"
          ? {
              breakerId: scenario.summarySemantic.breakerId,
              revision: scenario.summarySemantic.revision,
            }
          : {
              breakerId: fixture.semantic.breakerId,
              revision: fixture.semantic.revision,
            },
    }));

    const incrementalHistorySummary = `Incremental history summary ${scenario.suffix}: new eligible context was added.`;
    const incrementalPrefixSummary = `Incremental turn summary ${scenario.suffix}: preserve the current context.`;
    const incrementalReply = `Updated generated checkpoint reply ${scenario.suffix}.`;
    const nextReply = `Next turn read the updated summary ${scenario.suffix}.`;
    let summaryIndex = 0;
    let replyIndex = 0;
    fixture.setFetchResponder(({ body }) => {
      const request = JSON.parse(body) as { model?: unknown };
      if (request.model === scenario.summaryModelName) {
        const text = [incrementalHistorySummary, incrementalPrefixSummary][
          summaryIndex
        ];
        summaryIndex += 1;
        if (text === undefined) {
          throw new Error("Unexpected incremental summary request.");
        }
        return jsonResponse(
          successfulResponse(
            scenario.summaryModelName,
            text,
            `resp_private_runtime_incremental_summary_${scenario.suffix}_${summaryIndex}`,
          ),
        );
      }
      if (request.model === fixture.wire.profile.requestedModel) {
        const text = [incrementalReply, nextReply][replyIndex];
        replyIndex += 1;
        if (text === undefined) {
          throw new Error("Unexpected incremental conversation request.");
        }
        return jsonResponse(
          successfulResponse(
            fixture.wire.profile.requestedModel,
            text,
            `resp_private_runtime_incremental_reply_${scenario.suffix}_${replyIndex}`,
          ),
        );
      }
      throw new Error("Unexpected model in the incremental consumer.");
    });

    const incrementalTriggerText =
      `incremental-trigger-${scenario.suffix} ` +
      "New evidence arrived after the saved summary and needs a durable update. "
        .repeat(48)
        .trimEnd();
    const incrementalTrigger = await fixture.appendIntent(
      incrementalTriggerText,
    );
    const countStart = scenario.countMeasurements.length;
    const incrementalRunInput = {
      admission: incrementalTrigger.admission,
      workerId: `private-host-incremental-update-${scenario.suffix}`,
      safetyIdentifier: `private-host-incremental-update-safety-${scenario.suffix}`,
    };
    const incrementalResult = await fixture
      .createHost()
      .run(incrementalRunInput);
    expect(
      incrementalResult.status,
      `Expected an incremental generated checkpoint update; estimates=${scenario.countMeasurements
        .slice(countStart)
        .map(({ inputTokens }) => inputTokens)
        .join(",")}; summaries=${summaryIndex}`,
    ).toBe("published");
    if (incrementalResult.status !== "published") {
      throw new Error("Expected the incremental checkpoint turn to publish.");
    }
    expect(scenario.countMeasurements[countStart]?.inputTokens).toBeGreaterThan(
      7_000,
    );
    expect(summaryIndex).toBeGreaterThan(0);
    expect(fixture.prepareProviderPlan).toHaveBeenCalledTimes(2);

    const summaryRequests = fixture.requests
      .slice(2)
      .filter(
        ({ body }) =>
          (JSON.parse(body) as { model?: unknown }).model ===
          scenario.summaryModelName,
      );
    expect(summaryRequests.length).toBe(summaryIndex);
    expect(
      summaryRequests.some(({ body }) => body.includes(scenario.summaryText)),
    ).toBe(true);
    expect(
      summaryRequests.some(({ body }) =>
        body.includes(scenario.secondHistoryText),
      ),
    ).toBe(true);
    expect(
      summaryRequests.every(
        ({ body }) =>
          !body.includes(scenario.firstHistoryText) &&
          !body.includes(incrementalTriggerText),
      ),
    ).toBe(true);

    const updatedCheckpoint = await readCheckpoint();
    expect(updatedCheckpoint).toBeDefined();
    if (!updatedCheckpoint) {
      throw new Error("Expected the updated generated checkpoint row.");
    }
    expect(updatedCheckpoint.id).toBe(previousCheckpoint.id);
    expect(updatedCheckpoint.revision).toBe(previousCheckpoint.revision + 1n);
    expect(updatedCheckpoint.throughSeq).toBeGreaterThan(
      previousCheckpoint.throughSeq,
    );
    expect(updatedCheckpoint.sourceRefs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sourceId: scenario.secondHistory.human.messageId,
        }),
      ]),
    );
    const expectedUpdatedSummary =
      summaryIndex === 1
        ? incrementalHistorySummary
        : `${incrementalHistorySummary}\n\n---\n\n**Turn Context (split turn):**\n\n${incrementalPrefixSummary}`;
    expect(updatedCheckpoint.summary).toBe(expectedUpdatedSummary);
    expect(updatedCheckpoint.generationProof).toMatchObject({
      schemaVersion: "ecr_private_checkpoint_generation/1",
      previousCheckpoint: {
        id: previousCheckpoint.id,
        revision: previousCheckpoint.revision.toString(),
        summaryDigest: previousProof.summaryDigest,
      },
    });

    const incrementalReplyRequest = fixture.requests.findLast(
      ({ body }) =>
        (JSON.parse(body) as { model?: unknown }).model ===
        fixture.wire.profile.requestedModel,
    );
    if (!incrementalReplyRequest) {
      throw new Error("Expected the incremental final reply request.");
    }
    expect(incrementalReplyRequest.body).toContain(expectedUpdatedSummary);
    expect(incrementalReplyRequest.body).toContain(incrementalTriggerText);
    expect(incrementalReplyRequest.body).not.toContain(
      scenario.firstHistoryText,
    );

    fixture.rebuildConversationReader();
    const fetchesBeforeReplay = fixture.fetch.mock.calls.length;
    const replay = await fixture.createHost().run(incrementalRunInput);
    expect(replay).toMatchObject({
      status: "replayed",
      operationId: incrementalTrigger.admission.operationId,
      outputMessageId: incrementalResult.outputMessageId,
    });
    expect(fixture.fetch).toHaveBeenCalledTimes(fetchesBeforeReplay);

    const nextTurn = await fixture.appendIntent(
      `Ordinary follow-up ${scenario.suffix} should read the updated summary.`,
    );
    const requestCountBeforeNextTurn = fixture.fetch.mock.calls.length;
    const nextResult = await fixture.createHost().run({
      admission: nextTurn.admission,
      workerId: `private-host-incremental-next-${scenario.suffix}`,
      safetyIdentifier: `private-host-incremental-next-safety-${scenario.suffix}`,
    });
    expect(nextResult.status).toBe("published");
    expect(fixture.fetch).toHaveBeenCalledTimes(requestCountBeforeNextTurn + 1);
    expect(fixture.prepareProviderPlan).toHaveBeenCalledTimes(3);
    const nextRequest = fixture.requests.at(-1);
    if (!nextRequest) throw new Error("Expected the ordinary follow-up wire.");
    expect(nextRequest.body).toContain(expectedUpdatedSummary);
    expect(nextRequest.body).toContain(incrementalReply);
    expect(nextRequest.body).not.toContain(scenario.firstHistoryText);
    const nextMessages = serializedMessages(nextRequest.body);
    expect(
      nextMessages.find(({ content }) => content.kind === "runtime_context")
        ?.content,
    ).toMatchObject({ checkpoint: { summary: expectedUpdatedSummary } });
  });

  it("rejects a summary count bound to another projection before Provider dispatch", async () => {
    const fixture = await createTurnHostFixture();
    const scenario = await configureCompactionHostScenario(fixture);
    const validCounter = fixture.hostOptions.countInput;
    let countCalls = 0;
    fixture.hostOptions.countInput = vi.fn(async (projection) => {
      countCalls += 1;
      const counted = await validCounter(projection);
      if (countCalls === 2 && counted.status === "counted") {
        return {
          ...counted,
          projectionDigest: digest("wrong-summary-projection"),
        };
      }
      return counted;
    });

    const result = await fixture.createHost().run({
      admission: scenario.trigger.admission,
      workerId: "private-host-count-mismatch-" + scenario.suffix,
      safetyIdentifier: "private-host-count-mismatch-safety-" + scenario.suffix,
    });
    expect(result).toMatchObject({
      status: "not_completed",
      operationId: scenario.trigger.admission.operationId,
      stage: "context",
      reason: "invalid_count",
    });
    expect(countCalls).toBe(2);
    expect(fixture.prepareProviderPlan).not.toHaveBeenCalled();
    expect(fixture.fetch).not.toHaveBeenCalled();
    const rows = await fixture.nativeRows(
      scenario.trigger.admission.operationId,
    );
    expect(rows.graphs).toHaveLength(0);
    expect(rows.attempts).toHaveLength(0);
    expect(rows.publications).toHaveLength(0);
    expect(
      await connection.database
        .select({ id: privateRuntimeCheckpoints.id })
        .from(privateRuntimeCheckpoints)
        .where(
          and(
            eq(
              privateRuntimeCheckpoints.fixtureNamespace,
              fixture.fixtureNamespace,
            ),
            eq(privateRuntimeCheckpoints.ownerUserId, fixture.principalId),
            eq(privateRuntimeCheckpoints.threadId, fixture.thread.id),
          ),
        ),
    ).toEqual([]);
  });

  it("keeps an unknown summary attempt terminal and never retries or replies", async () => {
    const fixture = await createTurnHostFixture();
    const scenario = await configureCompactionHostScenario(fixture);
    fixture.setFetchResponder(({ callIndex }) => {
      if (callIndex === 1) {
        throw new TypeError(
          "Synthetic connection loss after summary dispatch.",
        );
      }
      throw new Error("A summary-unknown run must not issue another request.");
    });
    const runInput = {
      admission: scenario.trigger.admission,
      workerId: "private-host-summary-unknown-" + scenario.suffix,
      safetyIdentifier:
        "private-host-summary-unknown-safety-" + scenario.suffix,
    };

    const result = await fixture.createHost().run(runInput);
    expect(result).toMatchObject({
      status: "not_completed",
      operationId: scenario.trigger.admission.operationId,
      stage: "loop",
      providerOutcomeKind: "outcome_unknown",
    });
    if (result.status !== "not_completed") {
      throw new Error(
        "Expected the summary transport outcome to remain unknown.",
      );
    }
    const latest = await fixture.attemptService.readLatest({
      operationId: scenario.trigger.admission.operationId,
    });
    expect(latest.status).toBe("found");
    if (latest.status !== "found") {
      throw new Error("Expected the native summary attempt at the graph tail.");
    }
    expect(latest.receipt).toMatchObject({
      admission: { ordinal: 1, purpose: "compaction" },
      nativeState: {
        providerOutcome: "delivery_unknown",
        publicationOutcome: "withheld",
      },
      firstTerminal: {
        sequence: 1,
        kind: "result",
        payload: { outcomeKind: "outcome_unknown" },
      },
    });
    expect(result.attemptId).toBe(latest.receipt.admission.attemptId);
    expect(fixture.fetch).toHaveBeenCalledTimes(1);
    const rows = await fixture.nativeRows(
      scenario.trigger.admission.operationId,
    );
    expect(rows.attempts).toHaveLength(1);
    expect(rows.publications).toHaveLength(0);
    expect(
      await connection.database
        .select({ id: privateRuntimeCheckpoints.id })
        .from(privateRuntimeCheckpoints)
        .where(
          and(
            eq(
              privateRuntimeCheckpoints.fixtureNamespace,
              fixture.fixtureNamespace,
            ),
            eq(privateRuntimeCheckpoints.ownerUserId, fixture.principalId),
            eq(privateRuntimeCheckpoints.threadId, fixture.thread.id),
          ),
        ),
    ).toEqual([]);

    const replay = await fixture.createHost().run(runInput);
    expect(replay).toMatchObject({
      status: "not_completed",
      stage: "recovery",
      reason: "existing_registration",
      attemptId: latest.receipt.admission.attemptId,
      providerOutcomeKind: "outcome_unknown",
    });
    expect(fixture.fetch).toHaveBeenCalledTimes(1);
  });

  it("does not send a reply after the summary source is withdrawn", async () => {
    const fixture = await createTurnHostFixture();
    const scenario = await configureCompactionHostScenario(fixture);
    const authority = await readPrivateContextAuthorityUsing(
      connection.database,
      {
        fixtureNamespace: fixture.fixtureNamespace,
        ownerUserId: fixture.principalId,
        threadId: fixture.thread.id,
      },
    );
    const source = authority.messages.find(
      ({ id }) => id === scenario.firstHistory.human.messageId,
    );
    if (!source)
      throw new Error("Expected the summary source row to withdraw.");
    let withdrawalResult: unknown;
    fixture.setFetchResponder(async ({ callIndex }) => {
      if (callIndex !== 1) {
        throw new Error(
          "A withdrawn summary source must prevent reply dispatch.",
        );
      }
      withdrawalResult = await fixture
        .getConversationReader()
        .withdrawMessageFutureUse(
          fixture.principalId,
          source.id,
          {
            effectPreviewVersion:
              privateFutureUseWithdrawalEffectPreviewVersion,
            expectedThreadId: fixture.thread.id,
            expectedMessageVersion: source.version,
            expectedFutureModelUseState: "eligible",
            expectedFutureModelUseVersion: source.futureModelUseVersion,
            expectedEligibilityEpoch: authority.authority.eligibilityEpoch,
          },
          "private_host_summary_withdraw_" + scenario.suffix,
        );
      return jsonResponse(
        successfulResponse(
          scenario.summaryModelName,
          scenario.summaryText,
          "resp_private_runtime_withdraw_summary_" + scenario.suffix,
        ),
      );
    });

    const result = await fixture.createHost().run({
      admission: scenario.trigger.admission,
      workerId: "private-host-summary-withdrawal-" + scenario.suffix,
      safetyIdentifier:
        "private-host-summary-withdrawal-safety-" + scenario.suffix,
    });
    expect(withdrawalResult).toMatchObject({
      receipt: { commandType: "private_message.withdraw_future_use" },
    });
    const withdrawnAuthority = await readPrivateContextAuthorityUsing(
      connection.database,
      {
        fixtureNamespace: fixture.fixtureNamespace,
        ownerUserId: fixture.principalId,
        threadId: fixture.thread.id,
      },
    );
    expect(
      withdrawnAuthority.messages.find(({ id }) => id === source.id)
        ?.futureModelUseState,
    ).toBe("withdrawn");
    expect(result).toMatchObject({
      status: "not_completed",
      operationId: scenario.trigger.admission.operationId,
      stage: "context",
      reason: "authority_changed",
      providerOutcomeKind: "summary",
    });
    expect(fixture.fetch).toHaveBeenCalledTimes(1);
    const latest = await fixture.attemptService.readLatest({
      operationId: scenario.trigger.admission.operationId,
    });
    expect(latest).toMatchObject({
      status: "found",
      receipt: {
        admission: { ordinal: 1, purpose: "compaction" },
        nativeState: {
          providerOutcome: "runtime_known",
          validationOutcome: "validated",
          publicationOutcome: "withheld",
        },
        firstTerminal: {
          sequence: 1,
          payload: { outcomeKind: "summary" },
        },
      },
    });
    const rows = await fixture.nativeRows(
      scenario.trigger.admission.operationId,
    );
    expect(rows.attempts).toHaveLength(1);
    expect(rows.publications).toHaveLength(0);
    expect(
      await connection.database
        .select({ id: privateRuntimeCheckpoints.id })
        .from(privateRuntimeCheckpoints)
        .where(
          and(
            eq(
              privateRuntimeCheckpoints.fixtureNamespace,
              fixture.fixtureNamespace,
            ),
            eq(privateRuntimeCheckpoints.ownerUserId, fixture.principalId),
            eq(privateRuntimeCheckpoints.threadId, fixture.thread.id),
          ),
        ),
    ).toEqual([]);
  });

  it("does not adopt an existing raw checkpoint when the full context still fits", async () => {
    const fixture = await createTurnHostFixture();
    const rawSourceText =
      "Original eligible context remains available in full.";
    const rawSummary = "RAW SUMMARY MUST NOT BE ADOPTED";
    const rawSource = await fixture.appendIntent(rawSourceText);
    const checkpointClaim = await fixture.appendIntent(
      "Claim the turn used to seed a source-only checkpoint.",
    );
    const executionStore = createPrivateRuntimeExecutionStore({
      database: connection.database,
      fixtureNamespace: fixture.fixtureNamespace,
      leaseDurationMs: 60_000,
    });
    expect(await executionStore.admit(checkpointClaim.admission)).toMatchObject(
      {
        status: "admitted",
      },
    );
    const checkpointWorkerId =
      "private-host-raw-checkpoint-seed-" + randomUUID();
    const acquired = await executionStore.acquire({
      principalId: fixture.principalId,
      threadId: fixture.thread.id,
      operationId: checkpointClaim.admission.operationId,
      workerId: checkpointWorkerId,
    });
    if (acquired.status !== "acquired") {
      throw new Error("Expected an active claim to seed the raw checkpoint.");
    }
    const [sourceRow] = await connection.database
      .select({ sequence: privateMessages.threadSequence })
      .from(privateMessages)
      .where(
        and(
          eq(privateMessages.fixtureNamespace, fixture.fixtureNamespace),
          eq(privateMessages.id, rawSource.human.messageId),
        ),
      )
      .limit(1);
    if (!sourceRow)
      throw new Error("Expected the raw checkpoint source sequence.");
    const checkpointStore = createPrivateRuntimeCheckpointStore({
      database: connection.database,
      fixtureNamespace: fixture.fixtureNamespace,
      supportedPublicationRuntimeRevisions: ["runtime-v1"],
    });
    const prepared = await checkpointStore.prepare({
      principalId: fixture.principalId,
      turn: acquired.turn,
      throughSeq: sourceRow.sequence.toString(),
    });
    expect(prepared.status).toBe("prepared");
    if (prepared.status !== "prepared") {
      throw new Error("Expected a source-validated raw checkpoint proposal.");
    }
    const rawCommit = await checkpointStore.commit({
      principalId: fixture.principalId,
      proposal: prepared.proposal,
      candidate: { summary: rawSummary, quality: "complete", gaps: [] },
    });
    expect(rawCommit.status).toBe("committed");
    if (rawCommit.status !== "committed") {
      throw new Error("Expected the source-only checkpoint row.");
    }
    const before = await connection.database
      .select({
        id: privateRuntimeCheckpoints.id,
        revision: privateRuntimeCheckpoints.revision,
        throughSeq: privateRuntimeCheckpoints.throughSeq,
        summary: privateRuntimeCheckpoints.summary,
        generationProof: privateRuntimeCheckpoints.generationProof,
      })
      .from(privateRuntimeCheckpoints)
      .where(
        and(
          eq(
            privateRuntimeCheckpoints.fixtureNamespace,
            fixture.fixtureNamespace,
          ),
          eq(privateRuntimeCheckpoints.ownerUserId, fixture.principalId),
          eq(privateRuntimeCheckpoints.threadId, fixture.thread.id),
        ),
      );
    expect(before).toHaveLength(1);
    expect(before[0]?.generationProof).toBeNull();

    const result = await fixture.createHost().run({
      admission: checkpointClaim.admission,
      workerId: checkpointWorkerId,
      safetyIdentifier: "private-host-raw-checkpoint-safety-" + randomUUID(),
    });
    expect(result.status).toBe("published");
    expect(fixture.fetch).toHaveBeenCalledTimes(1);
    const request = fixture.requests[0];
    if (!request) throw new Error("Expected the ordinary reply request.");
    expect(request.body).toContain(rawSourceText);
    expect(request.body).toContain(
      "Claim the turn used to seed a source-only checkpoint.",
    );
    expect(request.body).not.toContain(rawSummary);
    const requestMessages = serializedMessages(request.body);
    const runtimeContext = requestMessages.find(
      ({ content }) => content.kind === "runtime_context",
    );
    expect(runtimeContext?.content).toMatchObject({ checkpoint: null });
    expect(
      requestMessages
        .filter(({ content }) => content.kind === "human_message")
        .map(({ content }) => content.sourceId),
    ).toEqual([rawSource.human.messageId, checkpointClaim.human.messageId]);
    const after = await connection.database
      .select({
        id: privateRuntimeCheckpoints.id,
        revision: privateRuntimeCheckpoints.revision,
        throughSeq: privateRuntimeCheckpoints.throughSeq,
        summary: privateRuntimeCheckpoints.summary,
        generationProof: privateRuntimeCheckpoints.generationProof,
      })
      .from(privateRuntimeCheckpoints)
      .where(
        and(
          eq(
            privateRuntimeCheckpoints.fixtureNamespace,
            fixture.fixtureNamespace,
          ),
          eq(privateRuntimeCheckpoints.ownerUserId, fixture.principalId),
          eq(privateRuntimeCheckpoints.threadId, fixture.thread.id),
        ),
      );
    expect(after).toEqual(before);
  });

  it("runs Personal client-key intents through the ECR executor and replays the canonical result", async () => {
    const fixture = await createTurnHostFixture();
    const product = createEcrProductService(fixture);
    let service = product.service;
    const turns = [
      {
        text: `ECR product first intent ${randomUUID()}`,
        reply: "The first synthetic reply is visible to the next turn.",
      },
      {
        text: `ECR product second intent ${randomUUID()}`,
        reply: "The second synthetic reply is persisted once.",
      },
    ];
    const completed: Array<{
      sourceMessageId: string;
      runId: string;
      idempotencyKey: string;
      canonicalKey: string;
      reply: string;
    }> = [];

    for (const turn of turns) {
      const intent = await fixture.appendIntent(turn.text);
      const [canonicalBefore] = await connection.database
        .select({
          id: privateModelRuns.id,
          idempotencyKey: privateModelRuns.idempotencyKey,
          failureKind: privateModelRuns.failureKind,
        })
        .from(privateModelRuns)
        .where(
          and(
            eq(privateModelRuns.fixtureNamespace, fixture.fixtureNamespace),
            eq(privateModelRuns.ownerUserId, fixture.principalId),
            eq(privateModelRuns.threadId, fixture.thread.id),
            eq(privateModelRuns.sourceMessageId, intent.human.messageId),
            eq(privateModelRuns.taskId, "AI-PRI-CONVERSE-001"),
          ),
        )
        .limit(1);
      expect(canonicalBefore).toMatchObject({
        id: intent.admission.operationId,
        failureKind: "pending_execution",
      });
      if (!canonicalBefore) {
        throw new Error("Expected the canonical pending Personal run.");
      }
      const idempotencyKey = `private_run_${randomUUID()}`;
      const result = await service.runPrivateConversation(
        fixture.principalId,
        fixture.thread.id,
        intent.human.messageId,
        "success",
        idempotencyKey,
      );

      expect(result).toMatchObject({
        runId: intent.admission.operationId,
        idempotencyStatus: "created",
      });
      const [operation] = await connection.database
        .select({
          operationId: privateRuntimeOperations.operationId,
          operationKey: privateRuntimeOperations.operationKey,
          requestDigest: privateRuntimeOperations.requestDigest,
          runtimeRevision: privateRuntimeOperations.runtimeRevision,
          policyRevision: privateRuntimeOperations.policyRevision,
          epoch: privateRuntimeOperations.epoch,
        })
        .from(privateRuntimeOperations)
        .where(
          and(
            eq(
              privateRuntimeOperations.fixtureNamespace,
              fixture.fixtureNamespace,
            ),
            eq(privateRuntimeOperations.ownerUserId, fixture.principalId),
            eq(privateRuntimeOperations.threadId, fixture.thread.id),
            eq(
              privateRuntimeOperations.sourceMessageId,
              intent.human.messageId,
            ),
          ),
        )
        .limit(1);
      expect(operation).toMatchObject({
        operationId: intent.admission.operationId,
        operationKey: idempotencyKey,
        requestDigest: digest(
          JSON.stringify([
            "ecr_private_product_request/1",
            fixture.fixtureNamespace,
            fixture.principalId,
            fixture.thread.id,
            intent.human.messageId,
            intent.admission.operationId,
            idempotencyKey,
          ]),
        ),
        runtimeRevision: fixture.hostOptions.runtimeRevision,
        policyRevision: fixture.hostOptions.policy.revision,
        epoch: BigInt(intent.admission.expectedEpoch),
      });
      const [canonicalAfter] = await connection.database
        .select({
          id: privateModelRuns.id,
          idempotencyKey: privateModelRuns.idempotencyKey,
          status: privateModelRuns.status,
          failureKind: privateModelRuns.failureKind,
        })
        .from(privateModelRuns)
        .where(eq(privateModelRuns.id, intent.admission.operationId))
        .limit(1);
      expect(canonicalAfter).toMatchObject({
        id: intent.admission.operationId,
        idempotencyKey: canonicalBefore.idempotencyKey,
        status: "validated",
        failureKind: null,
      });
      completed.push({
        sourceMessageId: intent.human.messageId,
        runId: intent.admission.operationId,
        idempotencyKey,
        canonicalKey: canonicalBefore.idempotencyKey,
        reply: turn.reply,
      });
      expect(fixture.fetch).toHaveBeenCalledTimes(completed.length);
      expect(fixture.countInput).toHaveBeenCalledTimes(completed.length);
    }

    const [first, second] = completed;
    if (!first || !second) throw new Error("Expected both ECR product turns.");
    const secondRequest = fixture.requests[1];
    if (!secondRequest) throw new Error("Expected the second SDK request.");
    expect(
      serializedMessages(secondRequest.body)
        .filter(
          ({ content }) =>
            content.kind === "human_message" ||
            content.kind === "assistant_message",
        )
        .map(({ content }) =>
          content.kind === "human_message"
            ? {
                kind: content.kind,
                sourceId: content.sourceId,
                text: content.text,
              }
            : { kind: content.kind, text: content.text },
        ),
    ).toContainEqual({
      kind: "assistant_message",
      text: first.reply,
    });
    const reader = fixture.getConversationReader();
    const transcript = await reader.getThreadPage(
      fixture.principalId,
      fixture.thread.id,
    );
    expect(transcript.messages).toContainEqual(
      expect.objectContaining({
        id: first.sourceMessageId,
        authorType: "human",
        content: turns[0]?.text,
      }),
    );
    expect(transcript.messages).toContainEqual(
      expect.objectContaining({
        authorType: "private_ai",
        content: first.reply,
      }),
    );
    expect(transcript.messages).toContainEqual(
      expect.objectContaining({
        id: second.sourceMessageId,
        authorType: "human",
        content: turns[1]?.text,
      }),
    );
    expect(transcript.messages).toContainEqual(
      expect.objectContaining({
        authorType: "private_ai",
        content: second.reply,
      }),
    );

    service = product.createService();
    const replay = await service.runPrivateConversation(
      fixture.principalId,
      fixture.thread.id,
      second.sourceMessageId,
      "success",
      second.idempotencyKey,
    );
    expect(replay).toMatchObject({
      runId: second.runId,
      idempotencyStatus: "replayed",
    });
    expect(fixture.fetch).toHaveBeenCalledTimes(2);
    expect(fixture.countInput).toHaveBeenCalledTimes(2);
    expect(fixture.prepareProviderPlan).toHaveBeenCalledTimes(2);
    expect(product.exactSourceSelector).not.toHaveBeenCalled();
    expect(product.profileCompiler).not.toHaveBeenCalled();
    expect(product.memoryCompiler).not.toHaveBeenCalled();
    expect(product.legacyModelAdapterFactory).not.toHaveBeenCalled();
  });

  it("publishes typed Personal text, loads it next turn, and replays without recounting", async () => {
    const fixture = await createTurnHostFixture();
    const profile = await configureTypedPersonalProfile(fixture);
    const syntheticCount = createSyntheticSdkCountInput([
      profile.profile.modelProfile.requestedModel,
    ]);
    fixture.hostOptions.countInput = syntheticCount.countInput;
    const replies = [
      `typed first reply ${randomUUID()}`,
      `typed second reply ${randomUUID()}`,
    ];
    fixture.setFetchResponder(({ callIndex }) => {
      const userVisibleText = replies[callIndex - 1];
      if (!userVisibleText) throw new Error("Unexpected typed Provider call.");
      return jsonResponse(
        successfulResponse(
          profile.profile.modelProfile.requestedModel,
          JSON.stringify({ userVisibleText, safetyCheckRequested: false }),
          `resp_private_runtime_typed_ordinary_${callIndex}`,
        ),
      );
    });

    const product = createEcrProductService(fixture);
    const firstIntent = await fixture.appendIntent(
      `typed first human ${randomUUID()}`,
    );
    const firstKey = `private_run_${randomUUID()}`;
    const firstResult = await product.service.runPrivateConversation(
      fixture.principalId,
      fixture.thread.id,
      firstIntent.human.messageId,
      "success",
      firstKey,
    );
    expect(firstResult).toMatchObject({
      runId: firstIntent.admission.operationId,
      idempotencyStatus: "created",
    });

    const secondIntent = await fixture.appendIntent(
      `typed second human ${randomUUID()}`,
    );
    const secondKey = `private_run_${randomUUID()}`;
    const secondResult = await product.service.runPrivateConversation(
      fixture.principalId,
      fixture.thread.id,
      secondIntent.human.messageId,
      "success",
      secondKey,
    );
    expect(secondResult).toMatchObject({
      runId: secondIntent.admission.operationId,
      idempotencyStatus: "created",
    });
    expect(fixture.fetch).toHaveBeenCalledTimes(2);
    expect(syntheticCount.calls).toHaveLength(2);

    const secondRequest = fixture.requests[1];
    const secondCount = syntheticCount.calls[1];
    if (!secondRequest || !secondCount) {
      throw new Error(
        "Expected the second typed count and generation request.",
      );
    }
    const secondBody = JSON.parse(secondRequest.body) as {
      text?: { format?: unknown };
    };
    const secondCountBody = JSON.parse(secondCount.body) as {
      text?: { format?: unknown };
    };
    expect(secondCountBody.text?.format).toEqual(secondBody.text?.format);
    expect(
      serializedMessages(secondRequest.body)
        .filter(({ content }) => content.kind === "assistant_message")
        .map(({ content }) =>
          content.kind === "assistant_message" ? content.text : null,
        ),
    ).toContain(replies[0]);
    expect(secondRequest.body).not.toContain(
      JSON.stringify({
        userVisibleText: replies[0],
        safetyCheckRequested: false,
      }),
    );

    const transcript = await fixture
      .getConversationReader()
      .getThreadPage(fixture.principalId, fixture.thread.id);
    expect(
      transcript.messages
        .filter(({ authorType }) => authorType === "private_ai")
        .map(({ content }) => content),
    ).toEqual(replies);
    expect(JSON.stringify(transcript.messages)).not.toContain(
      JSON.stringify({
        userVisibleText: replies[0],
        safetyCheckRequested: false,
      }),
    );

    const replay = await product
      .createService()
      .runPrivateConversation(
        fixture.principalId,
        fixture.thread.id,
        secondIntent.human.messageId,
        "success",
        secondKey,
      );
    expect(replay).toMatchObject({
      runId: secondIntent.admission.operationId,
      idempotencyStatus: "replayed",
    });
    expect(fixture.fetch).toHaveBeenCalledTimes(2);
    expect(syntheticCount.calls).toHaveLength(2);
  });

  it("publishes a v3 Personal reply with the full approved Memory in count and Provider context", async () => {
    const fixture = await createTurnHostFixture(
      privateRuntimeMemoryFeatureRevision,
    );
    const profile = await configureTypedPersonalProfile(fixture);
    const approvedMemory = await createActive107MemoryFixture(
      connection,
      connection,
      fixture.fixtureNamespace,
    );
    expect(approvedMemory.harness.maya.id).toBe(fixture.principalId);

    const preference = await createPersonalContextService({
      database: connection.database,
      fixtureNamespace: fixture.fixtureNamespace,
    }).create(fixture.principalId, {
      kind: "response_length",
      value: "concise",
      idempotencyKey: `v3_host_preference_${randomUUID().replaceAll("-", "")}`,
    });
    const syntheticCount = createSyntheticSdkCountInput([
      profile.profile.modelProfile.requestedModel,
    ]);
    fixture.hostOptions.countInput = syntheticCount.countInput;
    const reply = `v3 Memory-backed reply ${randomUUID()}`;
    fixture.setFetchResponder(({ callIndex }) => {
      if (callIndex !== 1) throw new Error("Unexpected v3 Provider request.");
      return jsonResponse(
        successfulResponse(
          profile.profile.modelProfile.requestedModel,
          JSON.stringify({
            userVisibleText: reply,
            safetyCheckRequested: false,
          }),
          `resp_private_runtime_v3_memory_${callIndex}`,
        ),
      );
    });

    const intent = await fixture.appendIntent(
      `Use the approved private Memory ${randomUUID()}.`,
    );
    const expectedMemory = await loadPrivateRuntimeEffectiveMemoryProjection(
      connection.database,
      {
        fixtureNamespace: fixture.fixtureNamespace,
        ownerUserId: fixture.principalId,
        threadId: fixture.thread.id,
        expectedContinuityEpoch: String(intent.page.continuityEpoch),
        maxSourceRows: 10,
      },
    );
    expect(expectedMemory.status).toBe("allowed");
    if (expectedMemory.status !== "allowed") {
      throw new Error("Expected the complete approved Memory projection.");
    }
    expect(expectedMemory.memoryProjections).toHaveLength(1);
    expect(expectedMemory.memoryProjections[0]).toMatchObject({
      id: approvedMemory.memory.id,
      version: approvedMemory.memory.version,
      ownerId: fixture.principalId,
      exactText: approvedMemory.memory.exactText,
      status: "owner_approved",
    });
    const expectedPreferences =
      await loadPrivateRuntimeEffectivePreferenceProjection(
        connection.database,
        fixture.fixtureNamespace,
        fixture.principalId,
        fixture.thread.id,
        String(intent.page.continuityEpoch),
      );
    expect(expectedPreferences.status).toBe("allowed");
    if (expectedPreferences.status !== "allowed") {
      throw new Error("Expected the current Personal preference projection.");
    }
    expect(expectedPreferences.profileProjections).toMatchObject([
      {
        ownerId: fixture.principalId,
        entries: [
          expect.objectContaining({
            entryId: preference.item.id,
            revision: String(preference.item.version),
            value: preference.item.effect,
          }),
        ],
      },
    ]);

    const result = await fixture.createHost().run({
      admission: intent.admission,
      workerId: `private-host-v3-memory-${randomUUID()}`,
      safetyIdentifier: `private-host-v3-memory-safety-${randomUUID()}`,
    });
    if (result.status !== "published") {
      throw new Error(
        `Expected v3 publication, got ${result.status}:${result.status === "not_completed" ? `${result.stage}:${result.reason}` : "replayed"}.`,
      );
    }
    expect(result.operationId).toBe(intent.admission.operationId);
    const [persistedRun] = await connection.database
      .select({
        status: privateModelRuns.status,
        failureKind: privateModelRuns.failureKind,
      })
      .from(privateModelRuns)
      .where(eq(privateModelRuns.id, intent.admission.operationId))
      .limit(1);
    expect(persistedRun).toEqual({ status: "validated", failureKind: null });
    expect(syntheticCount.calls).toHaveLength(1);
    expect(fixture.fetch).toHaveBeenCalledTimes(1);

    const countCall = syntheticCount.calls[0];
    const generationCall = fixture.requests[0];
    if (!countCall || !generationCall) {
      throw new Error("Expected the v3 count and Provider requests.");
    }
    const runtimeContext = (body: string) => {
      const message = serializedMessages(body).find(
        ({ content }) => content.kind === "runtime_context",
      );
      if (!message) throw new Error("Expected runtime_context in the request.");
      return message.content;
    };
    const countedContext = runtimeContext(countCall.body);
    const providerContext = runtimeContext(generationCall.body);
    expect(countedContext).toEqual(providerContext);
    expect(providerContext).toMatchObject({
      blocks: {
        profiles: expectedPreferences.profileProjections,
        memories: expectedMemory.memoryProjections,
      },
    });

    const [memoryDependencies, preferenceDependencies] = await Promise.all([
      connection.database
        .select()
        .from(privateModelMemoryDependencies)
        .where(
          eq(
            privateModelMemoryDependencies.runId,
            intent.admission.operationId,
          ),
        ),
      connection.database
        .select()
        .from(personalContextModelDependencies)
        .where(
          eq(
            personalContextModelDependencies.runId,
            intent.admission.operationId,
          ),
        ),
    ]);
    expect(memoryDependencies).toEqual([
      {
        runId: intent.admission.operationId,
        itemId: expectedMemory.memoryProjections[0]?.id,
        itemVersion: expectedMemory.memoryProjections[0]?.version,
        fixtureNamespace: fixture.fixtureNamespace,
      },
    ]);
    expect(preferenceDependencies).toMatchObject([
      {
        runId: intent.admission.operationId,
        itemId: preference.item.id,
        itemVersion: preference.item.version,
        fixtureNamespace: fixture.fixtureNamespace,
      },
    ]);
  });

  it("persists a typed safety signal and lets the next Personal turn continue", async () => {
    const fixture = await createTurnHostFixture();
    const profile = await configureTypedPersonalProfile(fixture);
    const syntheticCount = createSyntheticSdkCountInput([
      profile.profile.modelProfile.requestedModel,
    ]);
    fixture.hostOptions.countInput = syntheticCount.countInput;
    const signalCanary = `typed safety text must stay private ${randomUUID()}`;
    const nextReply = `typed next reply ${randomUUID()}`;
    fixture.setFetchResponder(({ callIndex }) => {
      const value =
        callIndex === 1
          ? { userVisibleText: signalCanary, safetyCheckRequested: true }
          : { userVisibleText: nextReply, safetyCheckRequested: false };
      return jsonResponse(
        successfulResponse(
          profile.profile.modelProfile.requestedModel,
          JSON.stringify(value),
          `resp_private_runtime_typed_${callIndex}`,
        ),
      );
    });

    const product = createEcrProductService(fixture);
    const signalIntent = await fixture.appendIntent(
      `typed signal input ${randomUUID()}`,
    );
    const signalKey = `private_run_${randomUUID()}`;
    let signalResult:
      | Awaited<ReturnType<typeof product.service.runPrivateConversation>>
      | undefined;
    let signalError: unknown;
    try {
      signalResult = await product.service.runPrivateConversation(
        fixture.principalId,
        fixture.thread.id,
        signalIntent.human.messageId,
        "success",
        signalKey,
      );
    } catch (error) {
      signalError = error;
    }

    expect(fixture.fetch).toHaveBeenCalledTimes(1);
    expect(syntheticCount.calls).toHaveLength(1);
    const generationRequest = fixture.requests[0];
    const countRequest = syntheticCount.calls[0];
    if (!generationRequest || !countRequest) {
      throw new Error("Expected the typed generation and count requests.");
    }
    const generationBody = JSON.parse(generationRequest.body) as {
      text?: { format?: unknown };
    };
    const countBody = JSON.parse(countRequest.body) as {
      text?: { format?: unknown };
    };
    expect(countBody.text?.format).toEqual(generationBody.text?.format);
    expect(generationBody.text?.format).toMatchObject({
      type: "json_schema",
      name: "emorapy_private_result_v1",
      strict: true,
    });

    const registration = await fixture.operationService.read({
      operationId: signalIntent.admission.operationId,
    });
    expect(registration.status).toBe("found");
    if (registration.status !== "found") {
      throw new Error("Expected the safety signal native registration.");
    }
    const attempt = await fixture.attemptService.read({
      operationId: signalIntent.admission.operationId,
      nodeId: registration.receipt.firstNode.nodeId,
    });
    expect(attempt).toMatchObject({
      status: "found",
      receipt: {
        nativeState: {
          providerOutcome: "runtime_known",
          validationOutcome: "validated",
          publicationOutcome: "withheld",
        },
        firstTerminal: {
          sequence: 1,
          kind: "result",
          payload: {
            source: "provider",
            outcomeKind: "safety_signal",
            reason: null,
          },
        },
      },
    });
    if (attempt.status !== "found") {
      throw new Error("Expected the durable safety signal first terminal.");
    }
    expect(JSON.stringify(attempt.receipt.firstTerminal)).not.toContain(
      signalCanary,
    );
    const [signalRun] = await connection.database
      .select({
        status: privateModelRuns.status,
        failureKind: privateModelRuns.failureKind,
        inputManifestHash: privateModelRuns.inputManifestHash,
        completedAt: privateModelRuns.completedAt,
      })
      .from(privateModelRuns)
      .where(eq(privateModelRuns.id, signalIntent.admission.operationId))
      .limit(1);
    expect(signalRun).toMatchObject({
      status: "withheld",
      failureKind: "safety_signal",
      completedAt: expect.any(Date),
    });
    expect(signalRun?.inputManifestHash).toMatch(/^[a-f0-9]{64}$/);
    expect(signalError).toBeUndefined();
    expect(signalResult).toMatchObject({
      runId: signalIntent.admission.operationId,
      idempotencyStatus: "created",
    });

    const signalReplay = await product
      .createService()
      .runPrivateConversation(
        fixture.principalId,
        fixture.thread.id,
        signalIntent.human.messageId,
        "success",
        signalKey,
      );
    expect(signalReplay).toMatchObject({
      runId: signalIntent.admission.operationId,
      idempotencyStatus: "replayed",
    });
    expect(fixture.fetch).toHaveBeenCalledTimes(1);
    expect(syntheticCount.calls).toHaveLength(1);

    const nextIntent = await fixture.appendIntent(
      `typed next human ${randomUUID()}`,
    );
    const nextResult = await product.service.runPrivateConversation(
      fixture.principalId,
      fixture.thread.id,
      nextIntent.human.messageId,
      "success",
      `private_run_${randomUUID()}`,
    );
    expect(nextResult).toMatchObject({
      runId: nextIntent.admission.operationId,
      idempotencyStatus: "created",
    });
    expect(fixture.fetch).toHaveBeenCalledTimes(2);
    expect(syntheticCount.calls).toHaveLength(2);

    const nextGeneration = fixture.requests[1];
    const nextCount = syntheticCount.calls[1];
    if (!nextGeneration || !nextCount) {
      throw new Error("Expected the next typed generation and count requests.");
    }
    expect(
      (JSON.parse(nextGeneration.body) as { text?: { format?: unknown } }).text
        ?.format,
    ).toEqual(
      (JSON.parse(nextCount.body) as { text?: { format?: unknown } }).text
        ?.format,
    );
    expect(nextGeneration.body).not.toContain(signalCanary);
    const transcript = await fixture
      .getConversationReader()
      .getThreadPage(fixture.principalId, fixture.thread.id);
    expect(
      transcript.messages.filter(
        ({ authorType }) => authorType === "private_ai",
      ),
    ).toEqual([
      expect.objectContaining({ authorType: "private_ai", content: nextReply }),
    ]);
    expect(JSON.stringify(transcript.messages)).not.toContain(signalCanary);
  });

  it("finishes a held B2 safety signal through a new service without another dispatch", async () => {
    const fixture = await createTurnHostFixture();
    const profile = await configureTypedPersonalProfile(fixture);
    const syntheticCount = createSyntheticSdkCountInput([
      profile.profile.modelProfile.requestedModel,
    ]);
    fixture.hostOptions.countInput = syntheticCount.countInput;
    fixture.setFetchResponder(({ callIndex }) =>
      jsonResponse(
        successfulResponse(
          profile.profile.modelProfile.requestedModel,
          JSON.stringify({
            userVisibleText: `held signal canary ${randomUUID()}`,
            safetyCheckRequested: true,
          }),
          `resp_private_runtime_held_signal_${callIndex}`,
        ),
      ),
    );

    const intent = await fixture.appendIntent(
      `held signal input ${randomUUID()}`,
    );
    const idempotencyKey = `private_run_${randomUUID()}`;
    const pause = createPrivateRuntimeExecutionReconcilePause(
      intent.admission.operationId,
    );
    const firstProduct = createEcrProductService(fixture);
    const firstRun = firstProduct.service.runPrivateConversation(
      fixture.principalId,
      fixture.thread.id,
      intent.human.messageId,
      "success",
      idempotencyKey,
    );

    try {
      await pause.waitUntilEntered();
      const beforeRecovery = await readPrivateRuntimeRecoveryEvidence(
        fixture,
        intent.admission.operationId,
      );
      if (
        !beforeRecovery.operation ||
        !beforeRecovery.head ||
        !beforeRecovery.run ||
        !beforeRecovery.reservation ||
        beforeRecovery.attempt.status !== "found"
      ) {
        throw new Error(
          "Expected the durable B2 safety signal before recovery.",
        );
      }
      const leaseExpiresAt = beforeRecovery.operation.leaseExpiresAt;
      if (!(leaseExpiresAt instanceof Date)) {
        throw new Error("Expected the operation lease expiry timestamp.");
      }
      expect(beforeRecovery.operation).toMatchObject({
        state: "effect_pending",
      });
      expect(beforeRecovery.operation.leaseExpiresAt).toBeInstanceOf(Date);
      expect(beforeRecovery.run).toMatchObject({
        status: "withheld",
        failureKind: "pending_execution",
        inputManifestHash: expect.stringMatching(/^[a-f0-9]{64}$/),
        completedAt: null,
      });
      expect(beforeRecovery.attempt.receipt.firstTerminal).toMatchObject({
        sequence: 1,
        kind: "result",
        payload: {
          source: "provider",
          outcomeKind: "safety_signal",
          reason: null,
        },
      });
      expect(beforeRecovery.native.publications).toEqual([]);

      pause.restore();
      const resumedProduct = createEcrProductService(fixture);
      const resumedResult = await resumedProduct.service.runPrivateConversation(
        fixture.principalId,
        fixture.thread.id,
        intent.human.messageId,
        "success",
        idempotencyKey,
      );
      expect(resumedResult).toMatchObject({
        runId: intent.admission.operationId,
      });
      expect(fixture.fetch).toHaveBeenCalledTimes(1);
      expect(syntheticCount.calls).toHaveLength(1);

      pause.release();
      const firstResult = await firstRun;
      expect(firstResult).toMatchObject({
        runId: intent.admission.operationId,
      });

      const afterRecovery = await readPrivateRuntimeRecoveryEvidence(
        fixture,
        intent.admission.operationId,
      );
      if (
        !afterRecovery.operation ||
        !afterRecovery.head ||
        !afterRecovery.run ||
        !afterRecovery.reservation
      ) {
        throw new Error("Expected the recovered B2 safety signal evidence.");
      }
      expect(afterRecovery.operation.state).toBe("failed");
      expect(afterRecovery.operation.updatedAt.getTime()).toBeLessThan(
        leaseExpiresAt.getTime(),
      );
      expect(afterRecovery.run).toMatchObject({
        status: "withheld",
        failureKind: "safety_signal",
        inputManifestHash: beforeRecovery.run.inputManifestHash,
        completedAt: expect.any(Date),
      });
      expect(afterRecovery.run.completedAt).toEqual(
        afterRecovery.operation.updatedAt,
      );
      expect(afterRecovery.head.fence).toBe(beforeRecovery.head.fence + 1n);
      expect(afterRecovery.reservation).toEqual(beforeRecovery.reservation);
      expect(afterRecovery.native.attempts).toEqual(
        beforeRecovery.native.attempts,
      );
      expect(afterRecovery.native.publications).toEqual([]);
      expect(afterRecovery.attempt).toEqual(beforeRecovery.attempt);
      expect(fixture.fetch).toHaveBeenCalledTimes(1);
      expect(syntheticCount.calls).toHaveLength(1);
      const transcript = await fixture
        .getConversationReader()
        .getThreadPage(fixture.principalId, fixture.thread.id);
      expect(
        transcript.messages.filter(
          ({ authorType }) => authorType === "private_ai",
        ),
      ).toEqual([]);
    } finally {
      pause.restore();
      pause.release();
      await firstRun.catch(() => undefined);
    }
  });

  it("shares the owner model quota across lifecycle-rotated threads", async () => {
    const fixture = await createTurnHostFixture();
    const environment = createSyntheticOperationalBudgetEnvironment();
    fixture.hostOptions.operationalBudget = environment;

    const budget = createModelBudgetRepository({
      database: connection.database,
      environment,
    });
    const preReservations = await Promise.all(
      Array.from({ length: 19 }, () =>
        budget.reserve({
          operationId: randomUUID(),
          attemptNumber: 1,
          principalScope: `owner:${fixture.principalId}`,
          reservedNanoUsd: 1,
        }),
      ),
    );
    expect(preReservations.every(({ status }) => status === "reserved")).toBe(
      true,
    );

    const capturedHostRun = fixture.createHost().run;
    fixture.hostOptions.operationalBudget =
      createSyntheticOperationalBudgetEnvironment();
    const product = createEcrProductService(fixture, capturedHostRun);
    const first = await fixture.appendIntent(
      `Quota final slot on first thread ${randomUUID()}`,
    );
    const firstKey = `private_run_${randomUUID()}`;
    const firstResult = await product.service.runPrivateConversation(
      fixture.principalId,
      fixture.thread.id,
      first.human.messageId,
      "success",
      firstKey,
    );
    expect(firstResult).toMatchObject({
      runId: first.admission.operationId,
      idempotencyStatus: "created",
    });
    expect(fixture.fetch).toHaveBeenCalledTimes(1);

    const firstDecisionBeforeReplay = await connection.database
      .select()
      .from(runtimeModelBudgetDecisions)
      .where(
        and(
          eq(
            runtimeModelBudgetDecisions.environmentName,
            environment.environmentName,
          ),
          eq(
            runtimeModelBudgetDecisions.operationId,
            first.admission.operationId,
          ),
        ),
      );
    expect(firstDecisionBeforeReplay).toHaveLength(1);
    expect(firstDecisionBeforeReplay[0]).toMatchObject({
      operationId: first.admission.operationId,
      attemptNumber: 1,
      state: "reserved",
      reservedNanoUsd: 50_000,
    });
    const replay = await product.service.runPrivateConversation(
      fixture.principalId,
      fixture.thread.id,
      first.human.messageId,
      "success",
      firstKey,
    );
    expect(replay).toMatchObject({
      runId: first.admission.operationId,
      idempotencyStatus: "replayed",
    });
    expect(fixture.fetch).toHaveBeenCalledTimes(1);
    const replayDecision = await connection.database
      .select()
      .from(runtimeModelBudgetDecisions)
      .where(
        and(
          eq(
            runtimeModelBudgetDecisions.environmentName,
            environment.environmentName,
          ),
          eq(
            runtimeModelBudgetDecisions.operationId,
            first.admission.operationId,
          ),
        ),
      );
    expect(replayDecision).toEqual(firstDecisionBeforeReplay);

    const firstThreadPage = await fixture
      .getConversationReader()
      .getThreadPage(fixture.principalId, fixture.thread.id);
    const nextThread = await fixture
      .getConversationReader()
      .startNewConversation(
        fixture.principalId,
        {
          expectedActiveThreadId: fixture.thread.id,
          expectedActiveThreadVersion: firstThreadPage.version,
        },
        `quota-rotate-${randomUUID().replaceAll("-", "")}`,
      );
    const second = await fixture.appendIntent(
      `Quota exhausted on successor thread ${randomUUID()}`,
      nextThread.thread.id,
    );
    await product.service.runPrivateConversation(
      fixture.principalId,
      nextThread.thread.id,
      second.human.messageId,
      "success",
      `private_run_${randomUUID()}`,
    );

    expect(fixture.fetch).toHaveBeenCalledTimes(1);
    const secondEvidence = await readPrivateRuntimeRecoveryEvidence(
      fixture,
      second.admission.operationId,
    );
    expect(secondEvidence.run).toMatchObject({
      status: "withheld",
      failureKind: "runtime_not_dispatched",
      inputManifestHash: null,
      completedAt: expect.any(Date),
    });
    expect(secondEvidence.attempt.status).toBe("not_found");
    expect(secondEvidence.native.attempts).toEqual([]);
    expect(secondEvidence.native.publications).toEqual([]);

    const budgetDecisions = await connection.database
      .select()
      .from(runtimeModelBudgetDecisions)
      .where(
        eq(
          runtimeModelBudgetDecisions.environmentName,
          environment.environmentName,
        ),
      );
    expect(budgetDecisions).toHaveLength(20);
    const [firstDecision] = await connection.database
      .select({
        operationId: runtimeModelBudgetDecisions.operationId,
        attemptNumber: runtimeModelBudgetDecisions.attemptNumber,
        scopeHash: runtimeModelBudgetDecisions.scopeHash,
        state: runtimeModelBudgetDecisions.state,
        reservedNanoUsd: runtimeModelBudgetDecisions.reservedNanoUsd,
      })
      .from(runtimeModelBudgetDecisions)
      .where(
        and(
          eq(
            runtimeModelBudgetDecisions.environmentName,
            environment.environmentName,
          ),
          eq(
            runtimeModelBudgetDecisions.operationId,
            first.admission.operationId,
          ),
        ),
      );
    expect(firstDecision).toMatchObject({
      operationId: first.admission.operationId,
      attemptNumber: 1,
      state: "reserved",
      reservedNanoUsd: 50_000,
    });
    if (!firstDecision) {
      throw new Error("Expected the first paid operation reservation.");
    }
    const [scopeCounter] = await connection.database
      .select({ usedUnits: runtimeModelBudgetCounters.usedUnits })
      .from(runtimeModelBudgetCounters)
      .where(
        and(
          eq(
            runtimeModelBudgetCounters.environmentName,
            environment.environmentName,
          ),
          eq(runtimeModelBudgetCounters.boundary, "scope_hour"),
          eq(runtimeModelBudgetCounters.scopeHash, firstDecision.scopeHash),
        ),
      );
    expect(scopeCounter?.usedUnits).toBe(20);
  });

  it("owned-stops a paid tool predecessor when its child B1 is quota denied", async () => {
    const fixture = await createTurnHostFixture();
    fixture.hostOptions.leaseDurationMs = 30_000;
    const environment = createSyntheticOperationalBudgetEnvironment();
    fixture.hostOptions.operationalBudget = environment;
    const { countMeasurements } = configureTwoAttemptToolHost(fixture);

    const budget = createModelBudgetRepository({
      database: connection.database,
      environment,
    });
    const preReservations = await Promise.all(
      Array.from({ length: 19 }, () =>
        budget.reserve({
          operationId: randomUUID(),
          attemptNumber: 1,
          principalScope: `owner:${fixture.principalId}`,
          reservedNanoUsd: 1,
        }),
      ),
    );
    expect(preReservations.every(({ status }) => status === "reserved")).toBe(
      true,
    );

    const query = "owned continuation quota";
    fixture.setFetchResponder(({ callIndex }) =>
      jsonResponse(
        callIndex === 1
          ? searchHistoryToolResponse(
              fixture.wire.profile.requestedModel,
              `resp_owned_continuation_${callIndex}`,
              `call_owned_continuation_${randomUUID()}`,
              query,
            )
          : successfulResponse(
              fixture.wire.profile.requestedModel,
              "The child request must be denied before this fetch.",
              `resp_owned_continuation_${callIndex}`,
            ),
      ),
    );
    const intent = await fixture.appendIntent(
      `Paid tool before quota-denied child ${randomUUID()}`,
    );
    const idempotencyKey = `private_run_${randomUUID()}`;
    const originalExecutionStoreFactory =
      privateRuntimeExecutionStoreModule.createPrivateRuntimeExecutionStore;
    const reconcilePause = createPrivateRuntimeExecutionReconcilePause(
      intent.admission.operationId,
    );
    const host = fixture.createHost();
    const hostResultState: {
      result: PrivateRuntimeTurnHostResult | null;
    } = { result: null };
    const product = createEcrProductService(fixture, async (input, signal) => {
      const result = await host.run(input, signal);
      hostResultState.result = result;
      return result;
    });
    let productError: unknown = null;
    let productResult: Awaited<
      ReturnType<typeof product.service.runPrivateConversation>
    > | null = null;
    const productRun = product.service
      .runPrivateConversation(
        fixture.principalId,
        fixture.thread.id,
        intent.human.messageId,
        "success",
        idempotencyKey,
      )
      .then(
        (result) => {
          productResult = result;
        },
        (error: unknown) => {
          productError = error;
        },
      );
    try {
      await reconcilePause.waitUntilEntered();
      const reconcileInput = reconcilePause.input();
      if (!reconcileInput?.ownedContinuationStop) {
        throw new Error("Expected the host's captured owner proof.");
      }
      const beforeOwnerChecks = await readPrivateRuntimeRecoveryEvidence(
        fixture,
        intent.admission.operationId,
      );
      if (
        !beforeOwnerChecks.operation ||
        !beforeOwnerChecks.head ||
        !beforeOwnerChecks.run ||
        !beforeOwnerChecks.reservation
      ) {
        throw new Error("Expected the live paid continuation state.");
      }
      expect(beforeOwnerChecks.operation).toMatchObject({
        state: "effect_pending",
        workerId: reconcileInput.ownedContinuationStop.workerId,
      });
      expect(beforeOwnerChecks.run).toMatchObject({
        status: "withheld",
        failureKind: "pending_execution",
        inputManifestHash: expect.stringMatching(/^[a-f0-9]{64}$/),
        completedAt: null,
      });

      const independentStore = originalExecutionStoreFactory({
        database: connection.database,
        fixtureNamespace: fixture.fixtureNamespace,
        leaseDurationMs: fixture.hostOptions.leaseDurationMs,
      });
      const noProof = await independentStore.reconcileOperation({
        principalId: fixture.principalId,
        threadId: fixture.thread.id,
        operationId: intent.admission.operationId,
      });
      expect(noProof).toEqual({ status: "not_ready" });
      const wrongWorker = await independentStore.reconcileOperation({
        principalId: fixture.principalId,
        threadId: fixture.thread.id,
        operationId: intent.admission.operationId,
        ownedContinuationStop: {
          ...reconcileInput.ownedContinuationStop,
          workerId: `${reconcileInput.ownedContinuationStop.workerId}-wrong`,
        },
      });
      expect(wrongWorker).toEqual({ status: "denied" });
      const wrongFenceValue =
        reconcileInput.ownedContinuationStop.turn.authority.fence === "0"
          ? "1"
          : "0";
      const wrongFence = await independentStore.reconcileOperation({
        principalId: fixture.principalId,
        threadId: fixture.thread.id,
        operationId: intent.admission.operationId,
        ownedContinuationStop: {
          ...reconcileInput.ownedContinuationStop,
          turn: {
            ...reconcileInput.ownedContinuationStop.turn,
            authority: {
              ...reconcileInput.ownedContinuationStop.turn.authority,
              fence: wrongFenceValue,
            },
          },
        },
      });
      expect(wrongFence).toEqual({ status: "denied" });
      const afterOwnerChecks = await readPrivateRuntimeRecoveryEvidence(
        fixture,
        intent.admission.operationId,
      );
      expect(afterOwnerChecks).toEqual(beforeOwnerChecks);
      reconcilePause.release();
      await productRun;
    } finally {
      reconcilePause.release();
      reconcilePause.restore();
      await productRun;
    }

    const completedHostResult = hostResultState.result;
    if (
      completedHostResult === null ||
      completedHostResult.status !== "not_completed"
    ) {
      throw new Error("Expected the child dispatch to stop after B1 denial.");
    }
    const firstHostResult = completedHostResult;
    expect(firstHostResult).toMatchObject({
      operationId: intent.admission.operationId,
      stage: "dispatch",
      reason: "denied",
      attemptId: expect.any(String),
    });
    expect(fixture.fetch).toHaveBeenCalledTimes(1);
    expect(countMeasurements).toHaveLength(2);

    const evidence = await readPrivateRuntimeRecoveryEvidence(
      fixture,
      intent.admission.operationId,
    );
    if (
      !evidence.operation ||
      !evidence.head ||
      !evidence.run ||
      !evidence.graph ||
      !evidence.reservation
    ) {
      throw new Error("Expected the durable paid predecessor evidence.");
    }
    expect(evidence.attempt).toMatchObject({
      status: "found",
      receipt: {
        admission: { ordinal: 1, attemptId: firstHostResult.attemptId },
        firstTerminal: {
          sequence: 1,
          payload: { source: "provider", outcomeKind: "tool_continuation" },
        },
      },
    });
    expect(evidence.native.attempts).toHaveLength(1);
    expect(evidence.native.publications).toEqual([]);

    const leaseExpiresAt = evidence.operation.leaseExpiresAt;
    if (!(leaseExpiresAt instanceof Date)) {
      throw new Error("Expected the acquired operation lease expiry.");
    }
    if (evidence.operation.fence === null) {
      throw new Error("Expected a fenced completed operation.");
    }
    expect(evidence.head.fence).toBe(evidence.operation.fence + 1n);
    expect(evidence.operation.updatedAt.getTime()).toBeLessThan(
      leaseExpiresAt.getTime(),
    );

    const nodes = await connection.database
      .select({
        nodeId: providerRuntimeNodeBindings.nodeId,
        ordinal: providerRuntimeNodeBindings.ordinal,
        purpose: providerRuntimeNodeBindings.purpose,
      })
      .from(providerRuntimeNodeBindings)
      .where(eq(providerRuntimeNodeBindings.graphId, evidence.graph.graphId))
      .orderBy(asc(providerRuntimeNodeBindings.ordinal));
    expect(nodes.map(({ ordinal }) => ordinal)).toEqual([1, 2]);
    expect(nodes[0]?.purpose).toBe("reply");
    expect(nodes[1]?.purpose).toBe("tool_continuation");
    const exposures = await connection.database
      .select({ nodeId: providerExposureAttempts.nodeId })
      .from(providerExposureAttempts)
      .where(eq(providerExposureAttempts.graphId, evidence.graph.graphId));
    expect(exposures).toEqual([{ nodeId: nodes[0]?.nodeId }]);

    expect(evidence.operation.state).toBe("failed");
    expect(evidence.run).toMatchObject({
      status: "withheld",
      failureKind: "runtime_interrupted",
      inputManifestHash: expect.stringMatching(/^[a-f0-9]{64}$/),
      completedAt: expect.any(Date),
    });
    expect(productError).toBeNull();
    expect(productResult).toMatchObject({
      runId: intent.admission.operationId,
      idempotencyStatus: "created",
    });
    expect(evidence.reservation).toMatchObject({
      revision: 2,
      committedInputTokens: 7_000,
      committedOutputTokens: fixture.wire.profile.maxOutputTokens,
      committedNanoUsd: 50_000,
      reservedInputTokens: 14_000,
    });
    const canonicalReplies = await connection.database
      .select({ id: privateMessages.id })
      .from(privateMessages)
      .where(
        and(
          eq(privateMessages.fixtureNamespace, fixture.fixtureNamespace),
          eq(privateMessages.ownerUserId, fixture.principalId),
          eq(privateMessages.threadId, fixture.thread.id),
          eq(privateMessages.modelRunId, intent.admission.operationId),
          eq(privateMessages.authorType, "private_ai"),
        ),
      );
    expect(canonicalReplies).toEqual([]);

    const countCallsAfterCompletion = countMeasurements.length;
    const fetchCallsAfterCompletion = fixture.fetch.mock.calls.length;
    const replay = await product.service.runPrivateConversation(
      fixture.principalId,
      fixture.thread.id,
      intent.human.messageId,
      "success",
      idempotencyKey,
    );
    expect(replay).toMatchObject({
      runId: intent.admission.operationId,
      idempotencyStatus: "replayed",
    });
    expect(countMeasurements).toHaveLength(countCallsAfterCompletion);
    expect(fixture.fetch).toHaveBeenCalledTimes(fetchCallsAfterCompletion);
    const afterReplay = await readPrivateRuntimeRecoveryEvidence(
      fixture,
      intent.admission.operationId,
    );
    expect(afterReplay).toEqual(evidence);

    const nextIntent = await fixture.appendIntent(
      `Human after paid continuation stop ${randomUUID()}`,
    );
    const nextResult = await product.service.runPrivateConversation(
      fixture.principalId,
      fixture.thread.id,
      nextIntent.human.messageId,
      "success",
      `private_run_${randomUUID()}`,
    );
    expect(nextResult).toMatchObject({
      runId: nextIntent.admission.operationId,
      idempotencyStatus: "created",
    });
    const nextEvidence = await readPrivateRuntimeRecoveryEvidence(
      fixture,
      nextIntent.admission.operationId,
    );
    expect(nextEvidence.operation).toMatchObject({ state: "failed" });
    expect(nextEvidence.run).toMatchObject({
      status: "withheld",
      failureKind: "runtime_not_dispatched",
      inputManifestHash: null,
      completedAt: expect.any(Date),
    });
    expect(nextEvidence.attempt.status).toBe("not_found");
    expect(nextEvidence.native.attempts).toEqual([]);
    expect(nextEvidence.native.publications).toEqual([]);
    expect(fixture.fetch).toHaveBeenCalledTimes(fetchCallsAfterCompletion);
    expect(countMeasurements).toHaveLength(countCallsAfterCompletion + 1);
    const firstAfterNextIntent = await readPrivateRuntimeRecoveryEvidence(
      fixture,
      intent.admission.operationId,
    );
    expect(firstAfterNextIntent.operation).toEqual(evidence.operation);
    expect(firstAfterNextIntent.run).toEqual(evidence.run);
    expect(firstAfterNextIntent.native).toEqual(evidence.native);
    expect(firstAfterNextIntent.attempt).toEqual(evidence.attempt);
    expect(firstAfterNextIntent.reservation).toEqual(evidence.reservation);
    expect(firstAfterNextIntent.head).toEqual(nextEvidence.head);

    const budgetDecisions = await connection.database
      .select()
      .from(runtimeModelBudgetDecisions)
      .where(
        eq(
          runtimeModelBudgetDecisions.environmentName,
          environment.environmentName,
        ),
      );
    expect(budgetDecisions).toHaveLength(20);
    const [scopeCounter] = await connection.database
      .select({ usedUnits: runtimeModelBudgetCounters.usedUnits })
      .from(runtimeModelBudgetCounters)
      .where(
        and(
          eq(
            runtimeModelBudgetCounters.environmentName,
            environment.environmentName,
          ),
          eq(runtimeModelBudgetCounters.boundary, "scope_hour"),
        ),
      );
    expect(scopeCounter?.usedUnits).toBe(20);
  });

  it("reconciles an expired zero-B1 product predecessor before publishing the next human", async () => {
    const fixture = await createTurnHostFixture();
    fixture.hostOptions.leaseDurationMs = 4_000;
    const first = await fixture.appendIntent(
      `Zero-B1 product predecessor ${randomUUID()}`,
    );
    const pause = createPrivateRuntimeDispatchPause("final_reply");
    const firstProduct = createEcrProductService(fixture);
    const firstRequest = firstProduct.service.runPrivateConversation(
      fixture.principalId,
      fixture.thread.id,
      first.human.messageId,
      "success",
      `private_run_${randomUUID()}`,
    );
    let pauseRestored = false;
    const restorePause = () => {
      if (pauseRestored) return;
      pause.restore();
      pauseRestored = true;
    };

    try {
      await pause.waitUntilEntered();
      const evidenceAtB1 = await readPrivateRuntimeRecoveryEvidence(
        fixture,
        first.admission.operationId,
      );
      if (
        !evidenceAtB1.operation ||
        !evidenceAtB1.head ||
        !evidenceAtB1.run ||
        !evidenceAtB1.graph ||
        !evidenceAtB1.reservation
      ) {
        throw new Error("Expected a registered zero-B1 preparation.");
      }
      expect(evidenceAtB1.operation).toMatchObject({ state: "preparing" });
      expect(evidenceAtB1.run).toMatchObject({
        status: "withheld",
        failureKind: "pending_execution",
        inputManifestHash: null,
        completedAt: null,
      });
      expect(evidenceAtB1.native.attempts).toEqual([]);
      expect(evidenceAtB1.native.publications).toEqual([]);
      expect(evidenceAtB1.reservation).toBeDefined();
      expect(pause.pausedDispatchCount()).toBe(1);

      // The original host already captured the pause closure. Restore the
      // factory before creating another host so reentry is never held here.
      restorePause();
      const next = await fixture.appendIntent(
        `Human queued behind zero-B1 preparation ${randomUUID()}`,
      );
      const nextKey = `private_run_${randomUUID()}`;
      const liveProduct = createEcrProductService(fixture);
      await expect(
        liveProduct.service.runPrivateConversation(
          fixture.principalId,
          fixture.thread.id,
          next.human.messageId,
          "success",
          nextKey,
        ),
      ).rejects.toMatchObject({ code: "conflict" });
      const evidenceWhileLive = await readPrivateRuntimeRecoveryEvidence(
        fixture,
        first.admission.operationId,
      );
      expect(evidenceWhileLive.operation).toEqual(evidenceAtB1.operation);
      expect(evidenceWhileLive.head).toEqual(evidenceAtB1.head);
      expect(evidenceWhileLive.run).toEqual(evidenceAtB1.run);
      expect(evidenceWhileLive.reservation).toEqual(evidenceAtB1.reservation);
      expect(evidenceWhileLive.native).toEqual(evidenceAtB1.native);
      const [liveLease] = await connection.database
        .select({
          active: sql<boolean>`${privateRuntimeOperations.leaseExpiresAt} > clock_timestamp()`,
        })
        .from(privateRuntimeOperations)
        .where(
          and(
            eq(
              privateRuntimeOperations.fixtureNamespace,
              fixture.fixtureNamespace,
            ),
            eq(
              privateRuntimeOperations.operationId,
              first.admission.operationId,
            ),
          ),
        );
      expect(liveLease?.active).toBe(true);
      expect(fixture.fetch).not.toHaveBeenCalled();

      await waitForPrivateRuntimeLeaseExpiry(
        fixture,
        first.admission.operationId,
      );
      const resumedProduct = createEcrProductService(fixture);
      const resumed = await resumedProduct.service.runPrivateConversation(
        fixture.principalId,
        fixture.thread.id,
        next.human.messageId,
        "success",
        nextKey,
      );
      expect(resumed).toMatchObject({
        runId: next.admission.operationId,
        idempotencyStatus: "created",
      });
      const request = fixture.requests.at(-1);
      if (!request) throw new Error("Expected the resumed Provider request.");
      expect(request.body).toContain(`Zero-B1 product predecessor`);
      expect(request.body).toContain(`Human queued behind zero-B1 preparation`);
      expect(fixture.fetch).toHaveBeenCalledTimes(1);

      const evidenceAfterResume = await readPrivateRuntimeRecoveryEvidence(
        fixture,
        first.admission.operationId,
      );
      expect(evidenceAfterResume.operation).toMatchObject({
        state: "failed",
        workerId: evidenceAtB1.operation.workerId,
        fence: evidenceAtB1.operation.fence,
      });
      expect(evidenceAfterResume.head?.fence).toBeGreaterThan(
        evidenceAtB1.head.fence,
      );
      expect(evidenceAfterResume.run).toMatchObject({
        status: "withheld",
        failureKind: "runtime_not_dispatched",
        inputManifestHash: null,
      });
      expect(evidenceAfterResume.run?.completedAt).not.toBeNull();
      expect(evidenceAfterResume.native.attempts).toEqual([]);
      expect(evidenceAfterResume.native.publications).toEqual([]);
      expect(evidenceAfterResume.reservation).toEqual(evidenceAtB1.reservation);

      pause.release();
      await firstRequest;
      const evidenceAfterLateB1 = await readPrivateRuntimeRecoveryEvidence(
        fixture,
        first.admission.operationId,
      );
      expect(evidenceAfterLateB1.operation).toEqual(
        evidenceAfterResume.operation,
      );
      expect(evidenceAfterLateB1.head).toEqual(evidenceAfterResume.head);
      expect(evidenceAfterLateB1.run).toEqual(evidenceAfterResume.run);
      expect(evidenceAfterLateB1.reservation).toEqual(
        evidenceAfterResume.reservation,
      );
      expect(evidenceAfterLateB1.native.attempts).toEqual([]);
      expect(evidenceAfterLateB1.native.publications).toEqual([]);
      expect(fixture.fetch).toHaveBeenCalledTimes(1);
    } finally {
      pause.release();
      restorePause();
      await firstRequest.catch(() => undefined);
    }
  });

  it("keeps client keys scoped to their source and rejects a foreign owner before ECR execution", async () => {
    const fixture = await createTurnHostFixture();
    const principals = await seedFictionalPrincipals(
      connection.database,
      fixture.fixtureNamespace,
    );
    const foreignPrincipal = principals.find(
      ({ id }) => id !== fixture.principalId,
    );
    if (!foreignPrincipal) {
      throw new Error("Expected a second fictional principal in the fixture.");
    }
    const product = createEcrProductService(fixture);
    const first = await fixture.appendIntent(`Product key A ${randomUUID()}`);
    const firstKey = `private_run_${randomUUID()}`;
    const firstResult = await product.service.runPrivateConversation(
      fixture.principalId,
      fixture.thread.id,
      first.human.messageId,
      "success",
      firstKey,
    );
    expect(firstResult).toMatchObject({
      runId: first.admission.operationId,
      idempotencyStatus: "created",
    });
    const [firstOperationBefore] = await connection.database
      .select()
      .from(privateRuntimeOperations)
      .where(
        eq(privateRuntimeOperations.operationId, first.admission.operationId),
      )
      .limit(1);
    const [firstRunBefore] = await connection.database
      .select()
      .from(privateModelRuns)
      .where(eq(privateModelRuns.id, first.admission.operationId))
      .limit(1);

    await expect(
      product.service.runPrivateConversation(
        foreignPrincipal.id,
        fixture.thread.id,
        first.human.messageId,
        "success",
        `private_run_foreign_${randomUUID()}`,
      ),
    ).rejects.toMatchObject({ code: "not_found" });
    const [firstOperationAfterForeign] = await connection.database
      .select()
      .from(privateRuntimeOperations)
      .where(
        eq(privateRuntimeOperations.operationId, first.admission.operationId),
      )
      .limit(1);
    const [firstRunAfterForeign] = await connection.database
      .select()
      .from(privateModelRuns)
      .where(eq(privateModelRuns.id, first.admission.operationId))
      .limit(1);
    expect(firstOperationAfterForeign).toEqual(firstOperationBefore);
    expect(firstRunAfterForeign).toEqual(firstRunBefore);

    const second = await fixture.appendIntent(`Product key B ${randomUUID()}`);
    const secondKey = `private_run_${randomUUID()}`;
    const secondResult = await product.service.runPrivateConversation(
      fixture.principalId,
      fixture.thread.id,
      second.human.messageId,
      "success",
      secondKey,
    );
    expect(secondResult).toMatchObject({
      runId: second.admission.operationId,
      idempotencyStatus: "created",
    });
    const operationsBeforeCollision = await connection.database
      .select()
      .from(privateRuntimeOperations)
      .where(
        and(
          eq(
            privateRuntimeOperations.fixtureNamespace,
            fixture.fixtureNamespace,
          ),
          eq(privateRuntimeOperations.ownerUserId, fixture.principalId),
          eq(privateRuntimeOperations.threadId, fixture.thread.id),
        ),
      );
    const secondRunBeforeCollision = await connection.database
      .select()
      .from(privateModelRuns)
      .where(eq(privateModelRuns.id, second.admission.operationId))
      .limit(1);
    await expect(
      product.service.runPrivateConversation(
        fixture.principalId,
        fixture.thread.id,
        second.human.messageId,
        "success",
        firstKey,
      ),
    ).rejects.toMatchObject({ code: "conflict" });
    const operationsAfterCollision = await connection.database
      .select()
      .from(privateRuntimeOperations)
      .where(
        and(
          eq(
            privateRuntimeOperations.fixtureNamespace,
            fixture.fixtureNamespace,
          ),
          eq(privateRuntimeOperations.ownerUserId, fixture.principalId),
          eq(privateRuntimeOperations.threadId, fixture.thread.id),
        ),
      );
    const secondRunAfterCollision = await connection.database
      .select()
      .from(privateModelRuns)
      .where(eq(privateModelRuns.id, second.admission.operationId))
      .limit(1);
    expect(operationsAfterCollision).toEqual(operationsBeforeCollision);
    expect(secondRunAfterCollision).toEqual(secondRunBeforeCollision);
    expect(fixture.countInput).toHaveBeenCalledTimes(2);
    expect(fixture.fetch).toHaveBeenCalledTimes(2);

    const activeIntent = await fixture.appendIntent(
      `Active source key collision ${randomUUID()}`,
    );
    const activeKey = `private_run_${randomUUID()}`;
    let signalActiveFetch!: () => void;
    const activeFetchStarted = new Promise<void>((resolve) => {
      signalActiveFetch = resolve;
    });
    let releaseActiveFetch!: () => void;
    const activeFetchGate = new Promise<void>((resolve) => {
      releaseActiveFetch = resolve;
    });
    fixture.setFetchResponder(async ({ callIndex }) => {
      signalActiveFetch();
      await activeFetchGate;
      return jsonResponse(
        successfulResponse(
          fixture.wire.profile.requestedModel,
          `Active ECR source ${callIndex} completed after the collision check.`,
          `resp_private_product_active_${callIndex}`,
        ),
      );
    });
    const activeRun = product.service.runPrivateConversation(
      fixture.principalId,
      fixture.thread.id,
      activeIntent.human.messageId,
      "success",
      activeKey,
    );
    let activeResult: Awaited<typeof activeRun> | undefined;
    try {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          activeFetchStarted,
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () =>
                reject(new Error("Active ECR source did not reach SDK fetch.")),
              10_000,
            );
          }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
      }

      const operationsBeforeActiveCollision = await connection.database
        .select()
        .from(privateRuntimeOperations)
        .where(
          and(
            eq(
              privateRuntimeOperations.fixtureNamespace,
              fixture.fixtureNamespace,
            ),
            eq(privateRuntimeOperations.ownerUserId, fixture.principalId),
            eq(privateRuntimeOperations.threadId, fixture.thread.id),
          ),
        );
      const activeRunBeforeCollision = await connection.database
        .select()
        .from(privateModelRuns)
        .where(eq(privateModelRuns.id, activeIntent.admission.operationId))
        .limit(1);
      await expect(
        product.service.runPrivateConversation(
          fixture.principalId,
          fixture.thread.id,
          activeIntent.human.messageId,
          "success",
          secondKey,
        ),
      ).rejects.toMatchObject({ code: "conflict" });
      const operationsAfterActiveCollision = await connection.database
        .select()
        .from(privateRuntimeOperations)
        .where(
          and(
            eq(
              privateRuntimeOperations.fixtureNamespace,
              fixture.fixtureNamespace,
            ),
            eq(privateRuntimeOperations.ownerUserId, fixture.principalId),
            eq(privateRuntimeOperations.threadId, fixture.thread.id),
          ),
        );
      const activeRunAfterCollision = await connection.database
        .select()
        .from(privateModelRuns)
        .where(eq(privateModelRuns.id, activeIntent.admission.operationId))
        .limit(1);
      expect(operationsAfterActiveCollision).toEqual(
        operationsBeforeActiveCollision,
      );
      expect(activeRunAfterCollision).toEqual(activeRunBeforeCollision);
      expect(fixture.countInput).toHaveBeenCalledTimes(3);
      expect(fixture.fetch).toHaveBeenCalledTimes(3);
    } finally {
      releaseActiveFetch();
      activeResult = await activeRun;
    }
    expect(activeResult).toMatchObject({
      runId: activeIntent.admission.operationId,
      idempotencyStatus: "created",
    });
  });

  it("returns stale_version when a withdrawn pending human reaches host admission", async () => {
    const fixture = await createTurnHostFixture();
    const intent = await fixture.appendIntent(
      `Withdrawn before ECR service ${randomUUID()}`,
    );
    const authority = await readPrivateContextAuthorityUsing(
      connection.database,
      {
        fixtureNamespace: fixture.fixtureNamespace,
        ownerUserId: fixture.principalId,
        threadId: fixture.thread.id,
      },
    );
    const message = authority.messages.find(
      ({ id }) => id === intent.human.messageId,
    );
    if (!message) throw new Error("Expected the pending human source.");
    await fixture.getConversationReader().withdrawMessageFutureUse(
      fixture.principalId,
      message.id,
      {
        effectPreviewVersion: privateFutureUseWithdrawalEffectPreviewVersion,
        expectedThreadId: fixture.thread.id,
        expectedMessageVersion: message.version,
        expectedFutureModelUseState: "eligible",
        expectedFutureModelUseVersion: message.futureModelUseVersion,
        expectedEligibilityEpoch: authority.authority.eligibilityEpoch,
      },
      `private_product_withdraw_${randomUUID()}`,
    );

    const product = createEcrProductService(fixture);
    const beforeRun = await connection.database
      .select({
        id: privateModelRuns.id,
        status: privateModelRuns.status,
        failureKind: privateModelRuns.failureKind,
        startedAt: privateModelRuns.startedAt,
        completedAt: privateModelRuns.completedAt,
      })
      .from(privateModelRuns)
      .where(eq(privateModelRuns.id, intent.admission.operationId))
      .limit(1);
    await expect(
      product.service.runPrivateConversation(
        fixture.principalId,
        fixture.thread.id,
        intent.human.messageId,
        "success",
        `private_run_${randomUUID()}`,
      ),
    ).rejects.toMatchObject({ code: "stale_version" });
    expect(fixture.countInput).not.toHaveBeenCalled();
    expect(fixture.fetch).not.toHaveBeenCalled();
    expect(product.exactSourceSelector).not.toHaveBeenCalled();
    expect(product.profileCompiler).not.toHaveBeenCalled();
    expect(product.memoryCompiler).not.toHaveBeenCalled();
    expect(product.legacyModelAdapterFactory).not.toHaveBeenCalled();
    expect(await fixture.nativeRows(intent.admission.operationId)).toEqual({
      operations: [],
      graphs: [],
      attempts: [],
      publications: [],
    });
    const afterRun = await connection.database
      .select({
        id: privateModelRuns.id,
        status: privateModelRuns.status,
        failureKind: privateModelRuns.failureKind,
        startedAt: privateModelRuns.startedAt,
        completedAt: privateModelRuns.completedAt,
      })
      .from(privateModelRuns)
      .where(eq(privateModelRuns.id, intent.admission.operationId))
      .limit(1);
    expect(afterRun).toEqual(beforeRun);
    expect(afterRun[0]).toMatchObject({
      status: "withheld",
      failureKind: "pending_execution",
      completedAt: null,
    });
  });

  it("allows only one service instance to dispatch a pending source under different client keys", async () => {
    const fixture = await createTurnHostFixture();
    const intent = await fixture.appendIntent(`Concurrent ECR ${randomUUID()}`);
    const firstProduct = createEcrProductService(fixture);
    const secondProduct = createEcrProductService(fixture);
    let signalFetchStarted!: () => void;
    const fetchStarted = new Promise<void>((resolve) => {
      signalFetchStarted = resolve;
    });
    let releaseFetch!: () => void;
    const fetchGate = new Promise<void>((resolve) => {
      releaseFetch = resolve;
    });
    fixture.setFetchResponder(async ({ callIndex }) => {
      signalFetchStarted();
      await fetchGate;
      return jsonResponse(
        successfulResponse(
          fixture.wire.profile.requestedModel,
          "Only one independent ECR service may publish this source.",
          `resp_private_product_concurrent_${callIndex}`,
        ),
      );
    });

    const firstKey = `private_run_${randomUUID()}`;
    const firstRun = firstProduct.service.runPrivateConversation(
      fixture.principalId,
      fixture.thread.id,
      intent.human.messageId,
      "success",
      firstKey,
    );
    let firstResult: Awaited<typeof firstRun> | undefined;
    try {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          fetchStarted,
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new Error("ECR host did not reach SDK fetch.")),
              10_000,
            );
          }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
      }

      await expect(
        secondProduct.service.runPrivateConversation(
          fixture.principalId,
          fixture.thread.id,
          intent.human.messageId,
          "success",
          `private_run_${randomUUID()}`,
        ),
      ).rejects.toMatchObject({ code: "conflict" });
      expect(fixture.countInput).toHaveBeenCalledTimes(1);
      expect(fixture.fetch).toHaveBeenCalledTimes(1);
      const operations = await connection.database
        .select({ operationId: privateRuntimeOperations.operationId })
        .from(privateRuntimeOperations)
        .where(
          and(
            eq(
              privateRuntimeOperations.fixtureNamespace,
              fixture.fixtureNamespace,
            ),
            eq(
              privateRuntimeOperations.sourceMessageId,
              intent.human.messageId,
            ),
          ),
        );
      expect(operations).toEqual([
        { operationId: intent.admission.operationId },
      ]);
    } finally {
      releaseFetch();
      firstResult = await firstRun;
    }
    expect(firstResult).toMatchObject({
      runId: intent.admission.operationId,
      idempotencyStatus: "created",
    });
    expect(fixture.fetch).toHaveBeenCalledTimes(1);
    expect(fixture.countInput).toHaveBeenCalledTimes(1);
  });

  it("keeps the legacy and ECR claim lanes mutually exclusive in both directions", async () => {
    const ecrWinsFixture = await createTurnHostFixture();
    const ecrWinsIntent = await ecrWinsFixture.appendIntent(
      `ECR lane wins ${randomUUID()}`,
    );
    const ecrWinsHost = ecrWinsFixture.createHost();
    const admissionStore = createPrivateRuntimeExecutionStore({
      database: connection.database,
      fixtureNamespace: ecrWinsFixture.fixtureNamespace,
      leaseDurationMs: ecrWinsFixture.hostOptions.leaseDurationMs,
    });
    let signalFirstAdmission!: () => void;
    const firstAdmissionStarted = new Promise<void>((resolve) => {
      signalFirstAdmission = resolve;
    });
    let releaseFirstAdmission!: () => void;
    const firstAdmissionGate = new Promise<void>((resolve) => {
      releaseFirstAdmission = resolve;
    });
    const pausedAfterEcrAdmission: TurnHostRun = async (input) => {
      const admitted = await admissionStore.admit(input.admission);
      expect(admitted.status).toBe("admitted");
      signalFirstAdmission();
      await firstAdmissionGate;
      return ecrWinsHost.run(input);
    };
    const ecrWinsProduct = createEcrProductService(
      ecrWinsFixture,
      pausedAfterEcrAdmission,
    );
    const ecrWinsPromise = ecrWinsProduct.service.runPrivateConversation(
      ecrWinsFixture.principalId,
      ecrWinsFixture.thread.id,
      ecrWinsIntent.human.messageId,
      "success",
      `private_run_ecr_wins_${randomUUID()}`,
    );
    let ecrWinsResult: Awaited<typeof ecrWinsPromise> | undefined;
    try {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          firstAdmissionStarted,
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new Error("ECR did not reach native admission.")),
              10_000,
            );
          }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
      }
      const legacyService = createPrivateConversationService({
        database: connection.database,
        fixtureNamespace: ecrWinsFixture.fixtureNamespace,
        privateLifecycleEnabled: true,
        cursorSecret: "synthetic-private-runtime-turn-host-cursor-secret-v1",
      });
      await expect(
        legacyService.runPrivateConversation(
          ecrWinsFixture.principalId,
          ecrWinsFixture.thread.id,
          ecrWinsIntent.human.messageId,
          "success",
          `private_run_legacy_loses_${randomUUID()}`,
        ),
      ).rejects.toMatchObject({ code: "conflict" });
      const ecrBeforeAcquire = await readPrivateRuntimeRecoveryEvidence(
        ecrWinsFixture,
        ecrWinsIntent.admission.operationId,
      );
      expect(ecrBeforeAcquire.operation).toMatchObject({ state: "queued" });
      expect(ecrBeforeAcquire.run).toMatchObject({
        failureKind: "pending_execution",
        startedAt: null,
      });
      expect(ecrBeforeAcquire.native.graphs).toEqual([]);
      expect(ecrBeforeAcquire.native.attempts).toEqual([]);
      expect(ecrWinsFixture.fetch).not.toHaveBeenCalled();
      expect(ecrWinsFixture.countInput).not.toHaveBeenCalled();
      const [runtimeOperation] = await connection.database
        .select({
          operationId: privateRuntimeOperations.operationId,
          operationKey: privateRuntimeOperations.operationKey,
        })
        .from(privateRuntimeOperations)
        .where(
          eq(
            privateRuntimeOperations.operationId,
            ecrWinsIntent.admission.operationId,
          ),
        )
        .limit(1);
      expect(runtimeOperation).toMatchObject({
        operationId: ecrWinsIntent.admission.operationId,
      });
    } finally {
      releaseFirstAdmission();
      ecrWinsResult = await ecrWinsPromise;
    }
    expect(ecrWinsResult).toMatchObject({
      runId: ecrWinsIntent.admission.operationId,
      idempotencyStatus: "created",
    });

    const legacyWinsFixture = await createTurnHostFixture();
    const legacyWinsIntent = await legacyWinsFixture.appendIntent(
      `Legacy lane wins ${randomUUID()}`,
    );
    let signalLegacyInvoke!: () => void;
    const legacyInvokeStarted = new Promise<void>((resolve) => {
      signalLegacyInvoke = resolve;
    });
    let releaseLegacyInvoke!: () => void;
    const legacyInvokeGate = new Promise<void>((resolve) => {
      releaseLegacyInvoke = resolve;
    });
    const gatedLegacyModelFactory: NonNullable<
      Parameters<
        typeof createPrivateConversationService
      >[0]["modelAdapterFactory"]
    > = (modelFixture) => {
      const adapter = createFakeModelAdapter({ fixture: modelFixture });
      return {
        async invoke(request, abortSignal, invocationOptions) {
          signalLegacyInvoke();
          await legacyInvokeGate;
          return adapter.invoke(request, abortSignal, invocationOptions);
        },
      };
    };
    const legacyService = createPrivateConversationService({
      database: connection.database,
      fixtureNamespace: legacyWinsFixture.fixtureNamespace,
      privateLifecycleEnabled: true,
      cursorSecret: "synthetic-private-runtime-turn-host-cursor-secret-v1",
      modelAdapterFactory: gatedLegacyModelFactory,
    });
    const baseRun = legacyWinsFixture.createHost().run;
    let signalBeforeEcrAdmission!: () => void;
    const beforeEcrAdmission = new Promise<void>((resolve) => {
      signalBeforeEcrAdmission = resolve;
    });
    let releaseEcrAdmission!: () => void;
    const ecrAdmissionGate = new Promise<void>((resolve) => {
      releaseEcrAdmission = resolve;
    });
    const delayedHostRun: TurnHostRun = async (input) => {
      signalBeforeEcrAdmission();
      await ecrAdmissionGate;
      return baseRun(input);
    };
    const legacyWinsProduct = createEcrProductService(
      legacyWinsFixture,
      delayedHostRun,
    );
    const ecrRequest = legacyWinsProduct.service.runPrivateConversation(
      legacyWinsFixture.principalId,
      legacyWinsFixture.thread.id,
      legacyWinsIntent.human.messageId,
      "success",
      `private_run_ecr_loses_${randomUUID()}`,
    );
    let legacyWinsPromise: Promise<unknown> | null = null;
    try {
      let ecrBarrierTimer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          beforeEcrAdmission,
          new Promise<never>((_, reject) => {
            ecrBarrierTimer = setTimeout(
              () => reject(new Error("ECR did not finish metadata preflight.")),
              10_000,
            );
          }),
        ]);
      } finally {
        if (ecrBarrierTimer) clearTimeout(ecrBarrierTimer);
      }
      legacyWinsPromise = legacyService.runPrivateConversation(
        legacyWinsFixture.principalId,
        legacyWinsFixture.thread.id,
        legacyWinsIntent.human.messageId,
        "success",
        `private_run_legacy_wins_${randomUUID()}`,
      );
      let legacyTimer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          legacyInvokeStarted,
          new Promise<never>((_, reject) => {
            legacyTimer = setTimeout(
              () => reject(new Error("Legacy lane did not claim the run.")),
              10_000,
            );
          }),
        ]);
      } finally {
        if (legacyTimer) clearTimeout(legacyTimer);
      }
      releaseEcrAdmission();
      await expect(ecrRequest).rejects.toMatchObject({
        code: "conflict",
      });
      expect(legacyWinsFixture.countInput).not.toHaveBeenCalled();
      expect(legacyWinsFixture.fetch).not.toHaveBeenCalled();
      const runtimeRows = await legacyWinsFixture.nativeRows(
        legacyWinsIntent.admission.operationId,
      );
      expect(runtimeRows.operations).toEqual([]);
      expect(runtimeRows.graphs).toEqual([]);
      expect(runtimeRows.attempts).toEqual([]);
      expect(runtimeRows.publications).toEqual([]);
    } finally {
      releaseEcrAdmission();
      releaseLegacyInvoke();
      await Promise.all([
        ecrRequest.catch(() => undefined),
        legacyWinsPromise?.catch(() => undefined) ?? Promise.resolve(),
      ]);
    }
    const legacyWinsHistory = await legacyWinsFixture
      .getConversationReader()
      .getRunHistoryPage(
        legacyWinsFixture.principalId,
        legacyWinsFixture.thread.id,
      );
    expect(legacyWinsHistory.runs).toContainEqual(
      expect.objectContaining({
        id: legacyWinsIntent.admission.operationId,
        sourceMessageId: legacyWinsIntent.human.messageId,
        status: "validated",
        failureKind: null,
      }),
    );
  });

  it("reads back a failed ECR count under the same key and lets a new human turn proceed", async () => {
    const fixture = await createTurnHostFixture();
    const failedCount = createSyntheticSdkCountInput(
      [fixture.wire.profile.requestedModel],
      {
        respond: () =>
          new Response(
            JSON.stringify({
              error: { message: "synthetic product count unavailable" },
            }),
            {
              status: 429,
              headers: { "content-type": "application/json" },
            },
          ),
      },
    );
    fixture.hostOptions.countInput = failedCount.countInput;
    const product = createEcrProductService(fixture);
    const intent = await fixture.appendIntent(
      `ECR count failure ${randomUUID()}`,
    );
    const idempotencyKey = `private_run_${randomUUID()}`;
    const failed = await product.service.runPrivateConversation(
      fixture.principalId,
      fixture.thread.id,
      intent.human.messageId,
      "success",
      idempotencyKey,
    );
    expect(failed).toMatchObject({
      runId: intent.admission.operationId,
      idempotencyStatus: "created",
      conversationStatusRun: {
        status: "withheld",
        failureKind: "runtime_not_dispatched",
      },
    });
    const stopped = await readPrivateRuntimeRecoveryEvidence(
      fixture,
      intent.admission.operationId,
    );
    expect(stopped.operation).toMatchObject({ state: "failed" });
    expect(stopped.run).toMatchObject({
      status: "withheld",
      failureKind: "runtime_not_dispatched",
      inputManifestHash: null,
      completedAt: expect.any(Date),
    });
    expect(stopped.attempt.status).toBe("not_found");
    expect(stopped.native.graphs).toHaveLength(0);
    expect(stopped.native.attempts).toEqual([]);
    expect(stopped.native.publications).toEqual([]);
    expect(failedCount.fetch).toHaveBeenCalledTimes(1);
    expect(fixture.fetch).not.toHaveBeenCalled();

    const replay = await product
      .createService()
      .runPrivateConversation(
        fixture.principalId,
        fixture.thread.id,
        intent.human.messageId,
        "success",
        idempotencyKey,
      );
    expect(replay).toMatchObject({
      runId: intent.admission.operationId,
      idempotencyStatus: "replayed",
      conversationStatusRun: {
        status: "withheld",
        failureKind: "runtime_not_dispatched",
      },
    });
    const operationsBeforeOtherKey = await connection.database
      .select({
        operationId: privateRuntimeOperations.operationId,
        operationKey: privateRuntimeOperations.operationKey,
        requestDigest: privateRuntimeOperations.requestDigest,
      })
      .from(privateRuntimeOperations)
      .where(
        eq(privateRuntimeOperations.sourceMessageId, intent.human.messageId),
      );
    const runsBeforeOtherKey = await connection.database
      .select({
        id: privateModelRuns.id,
        idempotencyKey: privateModelRuns.idempotencyKey,
        status: privateModelRuns.status,
        failureKind: privateModelRuns.failureKind,
      })
      .from(privateModelRuns)
      .where(
        and(
          eq(privateModelRuns.fixtureNamespace, fixture.fixtureNamespace),
          eq(privateModelRuns.ownerUserId, fixture.principalId),
          eq(privateModelRuns.threadId, fixture.thread.id),
          eq(privateModelRuns.sourceMessageId, intent.human.messageId),
          eq(privateModelRuns.taskId, "AI-PRI-CONVERSE-001"),
        ),
      );
    await expect(
      product.service.runPrivateConversation(
        fixture.principalId,
        fixture.thread.id,
        intent.human.messageId,
        "success",
        `private_run_other_key_${randomUUID()}`,
      ),
    ).rejects.toMatchObject({ code: "conflict" });
    const operationsAfterOtherKey = await connection.database
      .select({
        operationId: privateRuntimeOperations.operationId,
        operationKey: privateRuntimeOperations.operationKey,
        requestDigest: privateRuntimeOperations.requestDigest,
      })
      .from(privateRuntimeOperations)
      .where(
        eq(privateRuntimeOperations.sourceMessageId, intent.human.messageId),
      );
    const runsAfterOtherKey = await connection.database
      .select({
        id: privateModelRuns.id,
        idempotencyKey: privateModelRuns.idempotencyKey,
        status: privateModelRuns.status,
        failureKind: privateModelRuns.failureKind,
      })
      .from(privateModelRuns)
      .where(
        and(
          eq(privateModelRuns.fixtureNamespace, fixture.fixtureNamespace),
          eq(privateModelRuns.ownerUserId, fixture.principalId),
          eq(privateModelRuns.threadId, fixture.thread.id),
          eq(privateModelRuns.sourceMessageId, intent.human.messageId),
          eq(privateModelRuns.taskId, "AI-PRI-CONVERSE-001"),
        ),
      );
    expect(operationsAfterOtherKey).toEqual(operationsBeforeOtherKey);
    expect(runsAfterOtherKey).toEqual(runsBeforeOtherKey);
    expect(failedCount.fetch).toHaveBeenCalledTimes(1);
    expect(fixture.fetch).not.toHaveBeenCalled();

    const nextCount = createSyntheticSdkCountInput([
      fixture.wire.profile.requestedModel,
    ]);
    fixture.hostOptions.countInput = nextCount.countInput;
    const nextProduct = createEcrProductService(fixture);
    const next = await fixture.appendIntent(
      `Human after ECR count failure ${randomUUID()}`,
    );
    const nextResult = await nextProduct.service.runPrivateConversation(
      fixture.principalId,
      fixture.thread.id,
      next.human.messageId,
      "success",
      `private_run_${randomUUID()}`,
    );
    expect(nextResult).toMatchObject({
      runId: next.admission.operationId,
      idempotencyStatus: "created",
    });
    const [nextRun] = await connection.database
      .select({
        status: privateModelRuns.status,
        failureKind: privateModelRuns.failureKind,
      })
      .from(privateModelRuns)
      .where(eq(privateModelRuns.id, next.admission.operationId))
      .limit(1);
    expect(nextRun).toEqual({ status: "validated", failureKind: null });
    expect(nextCount.fetch).toHaveBeenCalledTimes(1);
    expect(fixture.fetch).toHaveBeenCalledTimes(1);
  });

  it("runs two canonical Personal intents and replays the second without another Provider call", async () => {
    const fixture = await createTurnHostFixture();
    const {
      fetch,
      requests,
      thread,
      createHost,
      appendIntent,
      getConversationReader,
      rebuildConversationReader,
      prepareProviderPlan,
    } = fixture;
    const firstReply = "The first synthetic reply is visible to the next turn.";
    const secondReply = "The second synthetic reply is persisted once.";
    let host = createHost();

    const firstHumanText = `First human intent ${randomUUID()}`;
    const first = await appendIntent(firstHumanText);
    const firstHuman = first.human;
    const firstWorkerId = `private-host-worker-${randomUUID()}`;
    const firstSafetyIdentifier = `private-host-safety-${randomUUID()}`;
    const firstResult = await host.run({
      admission: first.admission,
      workerId: firstWorkerId,
      safetyIdentifier: firstSafetyIdentifier,
    });
    expect(firstResult).toMatchObject({
      status: "published",
      operationId: first.admission.operationId,
    });
    if (firstResult.status !== "published") {
      throw new Error("Expected the first canonical turn to be published.");
    }
    expect(fetch).toHaveBeenCalledTimes(1);

    const firstReadback = await getConversationReader().getThreadPage(
      fixture.principalId,
      thread.id,
    );
    expect(firstReadback.messages).toContainEqual(
      expect.objectContaining({
        authorType: "human",
        id: firstHuman.messageId,
        content: firstHumanText,
      }),
    );
    expect(firstReadback.messages).toContainEqual(
      expect.objectContaining({
        authorType: "private_ai",
        content: firstReply,
      }),
    );
    const firstRunHistory = await getConversationReader().getRunHistoryPage(
      fixture.principalId,
      thread.id,
    );
    expect(firstRunHistory.runs).toContainEqual(
      expect.objectContaining({
        id: first.admission.operationId,
        sourceMessageId: firstHuman.messageId,
        taskId: "AI-PRI-CONVERSE-001",
        status: "validated",
        failureKind: null,
      }),
    );

    rebuildConversationReader();
    host = createHost();
    const secondHumanText = `Second human intent ${randomUUID()}`;
    const second = await appendIntent(secondHumanText);
    const secondHuman = second.human;
    const secondWorkerId = `private-host-worker-${randomUUID()}`;
    const secondSafetyIdentifier = `private-host-safety-${randomUUID()}`;
    const secondRunInput = {
      admission: second.admission,
      workerId: secondWorkerId,
      safetyIdentifier: secondSafetyIdentifier,
    };
    const secondResult = await host.run(secondRunInput);
    expect(secondResult).toMatchObject({
      status: "published",
      operationId: second.admission.operationId,
    });
    if (secondResult.status !== "published") {
      throw new Error("Expected the second canonical turn to be published.");
    }
    expect(fetch).toHaveBeenCalledTimes(2);

    const secondRequest = requests[1];
    if (!secondRequest) throw new Error("Expected the second SDK request.");
    const secondMessages = serializedMessages(secondRequest.body);
    expect(
      secondMessages
        .filter(
          ({ content }) =>
            content.kind === "human_message" ||
            content.kind === "assistant_message",
        )
        .map(({ role, content }) =>
          content.kind === "human_message"
            ? {
                role,
                kind: content.kind,
                sourceId: content.sourceId,
                text: content.text,
              }
            : { role, kind: content.kind, text: content.text },
        ),
    ).toEqual([
      {
        role: "user",
        kind: "human_message",
        sourceId: firstHuman.messageId,
        text: firstHumanText,
      },
      {
        role: "assistant",
        kind: "assistant_message",
        text: firstReply,
      },
      {
        role: "user",
        kind: "human_message",
        sourceId: secondHuman.messageId,
        text: secondHumanText,
      },
    ]);

    const secondReadback = await getConversationReader().getThreadPage(
      fixture.principalId,
      thread.id,
    );
    const secondRunHistory = await getConversationReader().getRunHistoryPage(
      fixture.principalId,
      thread.id,
    );
    expect(secondReadback.messages).toContainEqual(
      expect.objectContaining({
        authorType: "private_ai",
        content: firstReply,
      }),
    );
    expect(secondReadback.messages).toContainEqual(
      expect.objectContaining({
        authorType: "human",
        id: secondHuman.messageId,
        content: secondHumanText,
      }),
    );
    expect(secondReadback.messages).toContainEqual(
      expect.objectContaining({
        authorType: "private_ai",
        content: secondReply,
      }),
    );
    expect(secondRunHistory.runs).toContainEqual(
      expect.objectContaining({
        id: second.admission.operationId,
        sourceMessageId: secondHuman.messageId,
        taskId: "AI-PRI-CONVERSE-001",
        status: "validated",
        failureKind: null,
      }),
    );

    rebuildConversationReader();
    host = createHost();
    const replayResult = await host.run(secondRunInput);
    expect(replayResult).toMatchObject({
      status: "replayed",
      operationId: second.admission.operationId,
      outputMessageId: secondResult.outputMessageId,
    });
    if (replayResult.status !== "replayed") {
      throw new Error("Expected the second canonical turn to replay.");
    }
    expect(fetch).toHaveBeenCalledTimes(2);

    const finalReadback = await getConversationReader().getThreadPage(
      fixture.principalId,
      thread.id,
    );
    const assistantRows = finalReadback.messages.filter(
      ({ authorType }) => authorType === "private_ai",
    );
    expect(assistantRows.map(({ content }) => content)).toEqual([
      firstReply,
      secondReply,
    ]);
    const finalRunHistory = await getConversationReader().getRunHistoryPage(
      fixture.principalId,
      thread.id,
    );
    expect(
      finalRunHistory.runs.filter(
        ({ sourceMessageId, taskId }) =>
          taskId === "AI-PRI-CONVERSE-001" &&
          [firstHuman.messageId, secondHuman.messageId].includes(
            sourceMessageId,
          ),
      ),
    ).toHaveLength(2);
    expect(prepareProviderPlan).toHaveBeenCalledTimes(2);
  });

  it("executes a real scoped lookup, replays its output, publishes and recovers the final reply", async () => {
    const fixture = await createTurnHostFixture();
    const profile = await configureTypedPersonalProfile(fixture);
    const syntheticCount = createSyntheticSdkCountInput(
      [profile.profile.modelProfile.requestedModel],
      {
        respond: (call) =>
          jsonResponse({
            object: "response.input_tokens",
            input_tokens: Buffer.byteLength(call.body, "utf8") + 512,
          }),
      },
    );
    const operationalBudget = createSyntheticOperationalBudgetEnvironment();
    fixture.hostOptions.operationalBudget = operationalBudget;
    const query = `project-marker-${randomUUID().replaceAll("-", "")}`;
    const sourceText = `Earlier project decision: ${query} was approved for the private runtime.`;
    await fixture.appendIntent(sourceText);
    const trigger = await fixture.appendIntent(
      "Look up the earlier project decision and report its exact marker.",
    );
    const { countMeasurements, continuationPlanner } =
      configureTwoAttemptToolHost(fixture, syntheticCount.countInput);

    const callId = `call_private_runtime_${randomUUID()}`;
    const firstResponseId = `resp_private_runtime_tool_${randomUUID()}`;
    let toolExcerpt: string | null = null;
    const finalReply = () => {
      if (toolExcerpt === null) {
        throw new Error(
          "The fake Provider did not receive source tool output.",
        );
      }
      return `The earlier project decision was: ${toolExcerpt}`;
    };
    fixture.setFetchResponder(({ body, callIndex }) => {
      if (callIndex === 1) {
        const response = searchHistoryToolResponse(
          profile.profile.modelProfile.requestedModel,
          firstResponseId,
          callId,
          query,
        );
        return jsonResponse({
          ...response,
          output: [
            {
              id: `message_${firstResponseId}`,
              type: "message",
              role: "assistant",
              status: "completed",
              content: [
                {
                  type: "output_text",
                  text: "I will search the private history for that marker.",
                  annotations: [],
                },
              ],
            },
            ...response.output,
          ],
        });
      }
      if (callIndex === 2) {
        toolExcerpt = firstToolOutput(body).text;
        return jsonResponse(
          successfulResponse(
            profile.profile.modelProfile.requestedModel,
            JSON.stringify({
              userVisibleText: finalReply(),
              safetyCheckRequested: false,
            }),
            `resp_private_runtime_tool_reply_${callIndex}`,
          ),
        );
      }
      return jsonResponse(
        successfulResponse(
          profile.profile.modelProfile.requestedModel,
          JSON.stringify({
            userVisibleText:
              "The next turn can read the canonical tool-grounded answer.",
            safetyCheckRequested: false,
          }),
          `resp_private_runtime_tool_reply_${callIndex}`,
        ),
      );
    });

    const runInput = {
      admission: trigger.admission,
      workerId: `private-host-worker-${randomUUID()}`,
      safetyIdentifier: `private-host-safety-${randomUUID()}`,
    };
    const result = await fixture.createHost().run(runInput);
    expect(fixture.fetch).toHaveBeenCalled();

    const registration = await fixture.operationService.read({
      operationId: trigger.admission.operationId,
    });
    expect(registration.status).toBe("found");
    if (registration.status !== "found") {
      throw new Error("Expected the native tool-call registration.");
    }
    const firstAttempt = await fixture.attemptService.read({
      operationId: trigger.admission.operationId,
      nodeId: registration.receipt.firstNode.nodeId,
    });
    expect(firstAttempt).toMatchObject({
      status: "found",
      receipt: {
        nativeState: {
          providerOutcome: "runtime_known",
          validationOutcome: "validated",
          publicationOutcome: "withheld",
        },
        firstTerminal: {
          sequence: 1,
          kind: "result",
          payload: {
            source: "provider",
            outcomeKind: "tool_continuation",
          },
        },
      },
    });
    if (firstAttempt.status !== "found") {
      throw new Error("Expected the durable first-terminal tool result.");
    }
    expect(fixture.requests[0]?.clientRequestId).toBe(
      firstAttempt.receipt.admission.clientRequestId,
    );
    expect(firstAttempt.receipt.firstTerminal).toMatchObject({
      payload: {
        observation: {
          attemptId: firstAttempt.receipt.admission.attemptId,
        },
      },
    });
    expect(registration.receipt.firstNode.logicalNodeKey).toBe(
      "first-conversation-response",
    );

    if (result.status === "not_completed") {
      expect(result).toMatchObject({
        operationId: trigger.admission.operationId,
        stage: "loop",
        providerOutcomeKind: "tool_continuation",
        attemptId: firstAttempt.receipt.attemptId,
      });
      expect(fixture.fetch).toHaveBeenCalledTimes(1);
    } else {
      expect(result).toMatchObject({
        status: "published",
        operationId: trigger.admission.operationId,
      });
      expect(fixture.fetch).toHaveBeenCalledTimes(2);
    }

    expect(result.status).toBe("published");

    expect(fixture.fetch).toHaveBeenCalledTimes(2);
    expect(syntheticCount.calls).toHaveLength(2);
    expect(continuationPlanner).toHaveBeenCalledTimes(1);
    expect(countMeasurements).toHaveLength(2);
    expect(countMeasurements[1]?.inputTokens).toBeGreaterThan(
      countMeasurements[0]?.inputTokens ?? 0,
    );
    expect(countMeasurements[1]?.requestDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(countMeasurements[1]?.projectionDigest).toMatch(/^[a-f0-9]{64}$/);

    const firstRequest = fixture.requests[0];
    const secondRequest = fixture.requests[1];
    const firstCount = syntheticCount.calls[0];
    const secondCount = syntheticCount.calls[1];
    if (!firstRequest || !secondRequest || !firstCount || !secondCount) {
      throw new Error("Expected the first two SDK requests.");
    }
    expect(
      (JSON.parse(firstCount.body) as { text?: { format?: unknown } }).text
        ?.format,
    ).toEqual(
      (JSON.parse(firstRequest.body) as { text?: { format?: unknown } }).text
        ?.format,
    );
    expect(
      (JSON.parse(secondCount.body) as { text?: { format?: unknown } }).text
        ?.format,
    ).toEqual(
      (JSON.parse(secondRequest.body) as { text?: { format?: unknown } }).text
        ?.format,
    );
    expect(firstRequest.clientRequestId).not.toBeNull();
    expect(secondRequest.clientRequestId).not.toBeNull();
    expect(secondRequest.clientRequestId).not.toBe(
      firstRequest.clientRequestId,
    );
    const latestAttempt = await fixture.attemptService.readLatest({
      operationId: trigger.admission.operationId,
    });
    expect(latestAttempt.status).toBe("found");
    if (latestAttempt.status !== "found") {
      throw new Error("Expected the second native attempt.");
    }
    expect(latestAttempt.receipt.admission).toMatchObject({
      ordinal: 2,
      purpose: "tool_continuation",
    });
    expect(latestAttempt.receipt.admission.snapshotId).not.toBe(
      registration.receipt.firstNode.snapshotId,
    );
    expect(secondRequest.clientRequestId).toBe(
      latestAttempt.receipt.admission.clientRequestId,
    );
    expect(latestAttempt.receipt.firstTerminal).toMatchObject({
      sequence: 1,
      kind: "result",
      payload: {
        outcomeKind: "reply",
        observation: {
          attemptId: latestAttempt.receipt.admission.attemptId,
        },
      },
    });
    const firstInput = serializedInputItems(firstRequest.body);
    const secondInput = serializedInputItems(secondRequest.body);
    expect(secondInput.slice(0, firstInput.length)).toEqual(firstInput);
    const replayTail = secondInput.slice(firstInput.length);
    expect(replayTail).toHaveLength(4);
    expect(
      replayTail.map((item) =>
        typeof item === "object" &&
        item !== null &&
        !Array.isArray(item) &&
        "type" in item
          ? item.type
          : null,
      ),
    ).toEqual([
      "message",
      "reasoning",
      "function_call",
      "function_call_output",
    ]);
    expect(JSON.stringify(replayTail[0])).toContain(
      "I will search the private history for that marker.",
    );
    const replayReasoning = replayTail.find(
      (item) =>
        typeof item === "object" &&
        item !== null &&
        !Array.isArray(item) &&
        "type" in item &&
        item.type === "reasoning",
    );
    expect(replayReasoning).toMatchObject({
      id: `rs_${firstResponseId}`,
      type: "reasoning",
      encrypted_content: "opaque-encrypted-private-runtime-tool-replay",
    });
    const replayedCall = replayTail.find(
      (item) =>
        typeof item === "object" &&
        item !== null &&
        !Array.isArray(item) &&
        "type" in item &&
        item.type === "function_call",
    );
    expect(replayedCall).toMatchObject({
      type: "function_call",
      call_id: callId,
      name: "search_history",
      arguments: JSON.stringify({ query, cursor: null }),
    });
    const replayedToolOutput = firstToolOutput(secondRequest.body);
    expect(replayedToolOutput.callId).toBe(callId);
    expect(replayedToolOutput.result.status).toBe("ok");
    expect(replayedToolOutput.text).toContain(query);
    expect(toolExcerpt).toBe(replayedToolOutput.text);
    expect(
      JSON.stringify(secondRequest.body).match(
        /opaque-encrypted-private-runtime-tool-replay/g,
      ),
    ).toHaveLength(1);

    const quotaDecisionsBeforeReplay = await connection.database
      .select({
        attemptNumber: runtimeModelBudgetDecisions.attemptNumber,
        state: runtimeModelBudgetDecisions.state,
        reservedNanoUsd: runtimeModelBudgetDecisions.reservedNanoUsd,
      })
      .from(runtimeModelBudgetDecisions)
      .where(
        and(
          eq(
            runtimeModelBudgetDecisions.environmentName,
            operationalBudget.environmentName,
          ),
          eq(
            runtimeModelBudgetDecisions.operationId,
            trigger.admission.operationId,
          ),
        ),
      )
      .orderBy(asc(runtimeModelBudgetDecisions.attemptNumber));
    expect(quotaDecisionsBeforeReplay).toEqual([
      { attemptNumber: 1, state: "reserved", reservedNanoUsd: 50_000 },
      { attemptNumber: 2, state: "reserved", reservedNanoUsd: 50_000 },
    ]);

    const published = await fixture.createHost().run(runInput);
    expect(published).toMatchObject({
      status: "replayed",
      operationId: trigger.admission.operationId,
    });
    expect(fixture.fetch).toHaveBeenCalledTimes(2);
    const quotaDecisionsAfterReplay = await connection.database
      .select({
        attemptNumber: runtimeModelBudgetDecisions.attemptNumber,
        state: runtimeModelBudgetDecisions.state,
        reservedNanoUsd: runtimeModelBudgetDecisions.reservedNanoUsd,
      })
      .from(runtimeModelBudgetDecisions)
      .where(
        and(
          eq(
            runtimeModelBudgetDecisions.environmentName,
            operationalBudget.environmentName,
          ),
          eq(
            runtimeModelBudgetDecisions.operationId,
            trigger.admission.operationId,
          ),
        ),
      )
      .orderBy(asc(runtimeModelBudgetDecisions.attemptNumber));
    expect(quotaDecisionsAfterReplay).toEqual(quotaDecisionsBeforeReplay);
    if (published.status !== "published" && published.status !== "replayed") {
      throw new Error("Expected the tool-grounded canonical reply.");
    }
    const publicationStore = createPrivateRuntimePublicationStore({
      database: connection.database,
      fixtureNamespace: fixture.fixtureNamespace,
      supportedPublicationRuntimeRevisions: ["runtime-v1"],
    });
    const publicationRead = await publicationStore.read({
      principalId: fixture.principalId,
      threadId: fixture.thread.id,
      operationId: trigger.admission.operationId,
    });
    expect(publicationRead.status).toBe("found");
    if (publicationRead.status !== "found") {
      throw new Error("Expected final provider publication binding readback.");
    }
    expect(publicationRead.provider.node.nodeId).toBe(
      latestAttempt.receipt.admission.nodeId,
    );
    expect(publicationRead.provider.attempt.admission.attemptId).toBe(
      latestAttempt.receipt.admission.attemptId,
    );
    expect(latestAttempt.receipt.publicationBinding).toMatchObject({
      publicationReceiptId: published.receipt.receiptId,
      resultEventDigest: latestAttempt.receipt.firstTerminal?.eventDigest,
    });
    const canonicalReply = finalReply();
    const afterPublish = await fixture
      .getConversationReader()
      .getThreadPage(fixture.principalId, fixture.thread.id);
    expect(afterPublish.messages).toContainEqual(
      expect.objectContaining({
        authorType: "private_ai",
        content: canonicalReply,
      }),
    );

    const nextIntent = await fixture.appendIntent(
      `Next turn reads the published answer ${randomUUID()}`,
    );
    const nextResult = await fixture.createHost().run({
      admission: nextIntent.admission,
      workerId: `private-host-worker-${randomUUID()}`,
      safetyIdentifier: `private-host-safety-${randomUUID()}`,
    });
    expect(nextResult).toMatchObject({ status: "published" });
    expect(fixture.fetch).toHaveBeenCalledTimes(3);
    const nextRequest = fixture.requests[2];
    if (!nextRequest) throw new Error("Expected the next-turn SDK request.");
    expect(serializedMessages(nextRequest.body)).toContainEqual(
      expect.objectContaining({
        role: "assistant",
        content: expect.objectContaining({
          kind: "assistant_message",
          text: canonicalReply,
        }),
      }),
    );
    expect(fixture.prepareProviderPlan).toHaveBeenCalledTimes(2);
  });

  it.each([
    {
      scenario: "direct_frame_ready",
      historyRepeat: 44,
      expectsSummary: false,
    },
    { scenario: "residual_pressure", historyRepeat: 48, expectsSummary: true },
  ])(
    "publishes after a real scoped tool result pushes the replayed request over capacity ($scenario)",
    async ({ historyRepeat, expectsSummary }) => {
      const fixture = await createTurnHostFixture();
      const profile = await configureTypedPersonalProfile(fixture);
      fixture.hostOptions.operationalBudget =
        createSyntheticOperationalBudgetEnvironment();

      const suffix = randomUUID().replaceAll("-", "");
      const query = `capacity-history-${suffix}`;
      const summaryText = `A bounded summary for ${suffix}.`;
      const sourceText = (
        `Authorized historical source ${query}. ` +
        "The retained project record contains verified details. ".repeat(
          historyRepeat,
        )
      ).trim();
      const source = await fixture.appendIntent(sourceText);
      const triggerText =
        "Search the earlier authorized record and return its marker.";
      const trigger = await fixture.appendIntent(triggerText);

      const compaction = await configureCompactionHostForCurrentRun(fixture, {
        summaryTexts: [summaryText],
        replyTexts: [
          JSON.stringify({
            userVisibleText: `The authorized record is ${query}.`,
            safetyCheckRequested: false,
          }),
        ],
        maxProviderAttempts: 3,
        maxPasses: 1,
      });
      fixture.hostOptions.compaction = {
        ...fixture.hostOptions.compaction,
        retention: {
          ...fixture.hostOptions.compaction.retention,
          revision: `${fixture.hostOptions.compaction.retention.revision}/tool-capacity-v1`,
          keepRecentTokens: 0,
        },
      };
      fixture.hostOptions.tools = {
        ...fixture.hostOptions.tools,
        maxToolCalls: 1,
      };

      const countRequestBodies: string[] = [];
      const actualByteCounter = fixture.hostOptions.countInput;
      fixture.hostOptions.countInput = vi.fn(async (projection) => {
        countRequestBodies.push(JSON.stringify(projection.request));
        return actualByteCounter(projection);
      });

      const callId = `call_capacity_${suffix}`;
      const responseId = `resp_capacity_${suffix}`;
      const finalReply = `The authorized record is ${query}.`;
      const conversationRequestBodies: string[] = [];
      const summaryRequestBodies: string[] = [];
      fixture.setFetchResponder(({ body }) => {
        const model = (JSON.parse(body) as { model?: unknown }).model;
        if (model === compaction.summaryModelName) {
          summaryRequestBodies.push(body);
          return jsonResponse(
            successfulResponse(
              compaction.summaryModelName,
              summaryText,
              `resp_capacity_summary_${suffix}`,
            ),
          );
        }
        if (model !== profile.profile.modelProfile.requestedModel) {
          throw new Error("Unexpected model in the tool-capacity consumer.");
        }
        conversationRequestBodies.push(body);
        if (conversationRequestBodies.length === 1) {
          const response = searchHistoryToolResponse(
            profile.profile.modelProfile.requestedModel,
            responseId,
            callId,
            query,
          );
          return jsonResponse({
            ...response,
            output: [
              {
                id: `message_${responseId}`,
                type: "message",
                role: "assistant",
                status: "completed",
                content: [
                  {
                    type: "output_text",
                    text: "I will search the authorized historical record.",
                    annotations: [],
                  },
                ],
              },
              ...response.output,
            ],
          });
        }
        return jsonResponse(
          successfulResponse(
            profile.profile.modelProfile.requestedModel,
            JSON.stringify({
              userVisibleText: finalReply,
              safetyCheckRequested: false,
            }),
            `resp_capacity_reply_${suffix}`,
          ),
        );
      });

      const conversationBudget = fixture.hostOptions.budgetProfile;
      const effectiveInputCapacity = Math.min(
        conversationBudget.maxInputTokens,
        conversationBudget.window -
          conversationBudget.outputReserve -
          conversationBudget.safetyMargin,
        conversationBudget.compactionTriggerTokens,
      );
      const runInput = {
        admission: trigger.admission,
        workerId: `private-host-tool-capacity-${suffix}`,
        safetyIdentifier: `private-host-tool-capacity-safety-${suffix}`,
      };
      const canonicalMessagesBefore = await connection.database
        .select({ id: privateMessages.id, content: privateMessages.content })
        .from(privateMessages)
        .where(
          and(
            eq(privateMessages.fixtureNamespace, fixture.fixtureNamespace),
            eq(privateMessages.threadId, fixture.thread.id),
          ),
        )
        .orderBy(asc(privateMessages.threadSequence));
      expect(canonicalMessagesBefore.map(({ id }) => id)).toEqual([
        source.human.messageId,
        trigger.human.messageId,
      ]);
      const result = await fixture.createHost().run(runInput);
      const registration = await fixture.operationService.read({
        operationId: trigger.admission.operationId,
      });
      const firstAttempt =
        registration.status === "found"
          ? await fixture.attemptService.read({
              operationId: trigger.admission.operationId,
              nodeId: registration.receipt.firstNode.nodeId,
            })
          : null;
      const native = await fixture.nativeRows(trigger.admission.operationId);
      const checkpoint = await readMultiPassCheckpoint(fixture);
      const toolOutputBody = countRequestBodies[1];
      const diagnostic = JSON.stringify({
        result:
          result.status === "not_completed"
            ? {
                status: result.status,
                stage: result.stage,
                reason: result.reason,
                providerOutcomeKind: result.providerOutcomeKind,
                attemptId: result.attemptId,
              }
            : { status: result.status },
        effectiveInputCapacity,
        counts: compaction.countMeasurements.map(
          ({ requestBytes, inputTokens }) => ({
            requestBytes,
            inputTokens,
          }),
        ),
        sdkRequests: fixture.requests.length,
        native: {
          operations: native.operations.length,
          graphs: native.graphs.length,
          attempts: native.attempts.length,
          publications: native.publications.length,
        },
        checkpoints: checkpoint === null ? 0 : 1,
      });

      if (result.status === "not_completed") {
        expect(result, diagnostic).toMatchObject({
          operationId: trigger.admission.operationId,
          stage: "context",
          reason: "needs_compaction",
          providerOutcomeKind: "tool_continuation",
        });
        expect(fixture.fetch).toHaveBeenCalledTimes(1);
        expect(native.publications).toHaveLength(0);
        expect(native.attempts).toHaveLength(1);
        expect(checkpoint).toBeNull();
      } else {
        expect(result).toMatchObject({
          status: "published",
          operationId: trigger.admission.operationId,
        });
      }

      expect(fixture.hostOptions.compaction.retention.keepRecentTokens).toBe(0);
      expect(compaction.countMeasurements.length).toBeGreaterThanOrEqual(2);
      expect(compaction.countMeasurements[0]?.inputTokens).toBeLessThanOrEqual(
        effectiveInputCapacity,
      );
      expect(compaction.countMeasurements[1]?.inputTokens).toBeGreaterThan(
        effectiveInputCapacity,
      );
      expect(registration.status).toBe("found");
      if (registration.status !== "found") {
        throw new Error("Expected the real tool operation registration.");
      }
      expect(firstAttempt?.status).toBe("found");
      if (firstAttempt?.status !== "found") {
        throw new Error("Expected the durable tool first-terminal result.");
      }
      expect(firstAttempt.receipt.firstTerminal).toMatchObject({
        sequence: 1,
        kind: "result",
        payload: {
          source: "provider",
          outcomeKind: "tool_continuation",
        },
      });
      expect(native).toMatchObject({
        operations: [{ operationId: trigger.admission.operationId }],
        graphs: [{ graphId: expect.any(String) }],
      });
      expect(native.attempts).toContainEqual({
        attemptId: firstAttempt.receipt.attemptId,
      });
      expect(firstAttempt.receipt).toMatchObject({
        nativeState: {
          providerOutcome: "runtime_known",
          validationOutcome: "validated",
          publicationOutcome: "withheld",
        },
      });
      expect(countRequestBodies.length).toBeGreaterThanOrEqual(2);
      expect(fixture.requests[0]?.body).toContain(sourceText);
      expect(fixture.requests[0]?.body).toContain(triggerText);
      expect(countRequestBodies[0]).toContain(sourceText);
      expect(countRequestBodies[0]).toContain(triggerText);
      expect(countRequestBodies[1]).toContain(triggerText);
      if (!toolOutputBody) {
        throw new Error("Expected the replayed tool output to be counted.");
      }
      const toolOutput = firstToolOutput(toolOutputBody);
      expect(toolOutput.result.status).toBe("ok");
      const authorizedToolItem = toolOutput.result.items.find((item) => {
        if (
          typeof item !== "object" ||
          item === null ||
          Array.isArray(item) ||
          !("ref" in item)
        ) {
          return false;
        }
        const ref = item.ref;
        return (
          typeof ref === "object" &&
          ref !== null &&
          !Array.isArray(ref) &&
          "sourceId" in ref &&
          ref.sourceId === source.human.messageId
        );
      });
      expect(authorizedToolItem).toMatchObject({
        ref: { sourceId: source.human.messageId },
        text: Array.from(sourceText).slice(0, 500).join(""),
        isExcerpt: true,
      });
      expect(toolOutput.callId).toBe(callId);
      expect(fixture.prepareProviderPlan).toHaveBeenCalledTimes(1);

      if (result.status === "published") {
        expect(conversationRequestBodies.length).toBeGreaterThanOrEqual(2);
        const finalConversationBody = conversationRequestBodies.at(-1);
        if (!finalConversationBody) {
          throw new Error("Expected the final conversation request.");
        }
        expect(finalConversationBody).toContain(triggerText);
        expect(firstToolOutput(finalConversationBody)).toEqual(toolOutput);
        const canonicalMessagesAfter = await connection.database
          .select({
            id: privateMessages.id,
            authorType: privateMessages.authorType,
            content: privateMessages.content,
          })
          .from(privateMessages)
          .where(
            and(
              eq(privateMessages.fixtureNamespace, fixture.fixtureNamespace),
              eq(privateMessages.threadId, fixture.thread.id),
            ),
          )
          .orderBy(asc(privateMessages.threadSequence));
        expect(canonicalMessagesAfter.slice(0, 2).map(({ id }) => id)).toEqual(
          canonicalMessagesBefore.map(({ id }) => id),
        );
        expect(
          canonicalMessagesAfter.slice(0, 2).map(({ content }) => content),
        ).toEqual(canonicalMessagesBefore.map(({ content }) => content));
        expect(canonicalMessagesAfter).toContainEqual(
          expect.objectContaining({
            authorType: "private_ai",
            content: finalReply,
          }),
        );
        expect(result.outputMessageId).toBeDefined();

        const checkpoint = await readMultiPassCheckpoint(fixture);
        expect(summaryRequestBodies).toHaveLength(expectsSummary ? 1 : 0);
        expect(fixture.requests).toHaveLength(expectsSummary ? 3 : 2);
        expect(native.attempts).toHaveLength(expectsSummary ? 3 : 2);
        const freshFrameCount = compaction.countMeasurements[2]?.inputTokens;
        expect(freshFrameCount).toBeDefined();
        if (freshFrameCount === undefined) {
          throw new Error("Expected the fresh-frame count measurement.");
        }
        if (expectsSummary) {
          expect(freshFrameCount).toBeGreaterThan(effectiveInputCapacity);
          expect(
            compaction.countMeasurements.at(-1)?.inputTokens,
          ).toBeLessThanOrEqual(effectiveInputCapacity);
        } else {
          expect(freshFrameCount).toBeLessThanOrEqual(effectiveInputCapacity);
        }
        if (!expectsSummary) {
          expect(checkpoint, diagnostic).toBeNull();
        } else {
          expect(checkpoint, diagnostic).not.toBeNull();
        }
        if (expectsSummary && checkpoint === null) {
          throw new Error("Expected the completed tool turn checkpoint.");
        }
        if (expectsSummary) {
          const summaryBody = summaryRequestBodies[0];
          if (!summaryBody) {
            throw new Error("Expected the real compaction summary request.");
          }
          expect(summaryBody).toContain(sourceText);
          expect(summaryBody).not.toContain(triggerText);
        }
        if (checkpoint !== null) {
          const sourceAndTriggerSequences = await connection.database
            .select({
              id: privateMessages.id,
              sequence: privateMessages.threadSequence,
            })
            .from(privateMessages)
            .where(
              and(
                eq(privateMessages.fixtureNamespace, fixture.fixtureNamespace),
                eq(privateMessages.threadId, fixture.thread.id),
                inArray(privateMessages.id, [
                  source.human.messageId,
                  trigger.human.messageId,
                ]),
              ),
            );
          const sourceSequence = sourceAndTriggerSequences.find(
            ({ id }) => id === source.human.messageId,
          )?.sequence;
          const triggerSequence = sourceAndTriggerSequences.find(
            ({ id }) => id === trigger.human.messageId,
          )?.sequence;
          expect(sourceSequence).toBeDefined();
          expect(triggerSequence).toBeDefined();
          if (sourceSequence === undefined || triggerSequence === undefined) {
            throw new Error(
              "Expected the original source and current trigger rows.",
            );
          }
          expect(checkpoint.throughSeq).toBe(BigInt(sourceSequence));
          expect(checkpoint.throughSeq).toBeLessThan(BigInt(triggerSequence));
          const checkpointSourceRefs = sourceRefSchema
            .array()
            .parse(checkpoint.sourceRefs);
          expect(checkpointSourceRefs.map(({ sourceId }) => sourceId)).toEqual([
            source.human.messageId,
          ]);

          expect(serializedInputItems(finalConversationBody)).toContainEqual(
            expect.objectContaining({
              type: "message",
              role: "assistant",
              content: expect.arrayContaining([
                expect.objectContaining({
                  type: "output_text",
                  text: "I will search the authorized historical record.",
                }),
              ]),
            }),
          );
          expect(finalConversationBody).not.toContain(sourceText);
          expect(finalConversationBody).toContain(summaryText);
        } else {
          const finalConversationBody = conversationRequestBodies.at(-1);
          if (!finalConversationBody) {
            throw new Error("Expected the final conversation request.");
          }
          expect(finalConversationBody).toContain(sourceText);
          expect(finalConversationBody).toContain(triggerText);
          expect(firstToolOutput(finalConversationBody).result.status).toBe(
            "ok",
          );
          expect(serializedInputItems(finalConversationBody)).toContainEqual(
            expect.objectContaining({
              type: "message",
              role: "assistant",
              content: expect.arrayContaining([
                expect.objectContaining({
                  type: "output_text",
                  text: "I will search the authorized historical record.",
                }),
              ]),
            }),
          );
        }

        const registrationGraphNodes = await connection.database
          .select({
            graphId: providerRuntimeNodeBindings.graphId,
            ordinal: providerRuntimeNodeBindings.ordinal,
            purpose: providerRuntimeNodeBindings.purpose,
          })
          .from(providerRuntimeNodeBindings)
          .where(
            and(
              eq(
                providerRuntimeNodeBindings.fixtureNamespace,
                fixture.fixtureNamespace,
              ),
              eq(
                providerRuntimeNodeBindings.graphId,
                registration.receipt.graphId,
              ),
            ),
          )
          .orderBy(asc(providerRuntimeNodeBindings.ordinal));
        expect(
          registrationGraphNodes.map(({ purpose, ordinal }) => [
            purpose,
            ordinal,
          ]),
        ).toEqual(
          expectsSummary
            ? [
                ["reply", 1],
                ["compaction", 2],
                ["tool_continuation", 3],
              ]
            : [
                ["reply", 1],
                ["tool_continuation", 2],
              ],
        );
        expect(
          new Set(registrationGraphNodes.map(({ graphId }) => graphId)).size,
        ).toBe(1);
        const reservations = await connection.database
          .select()
          .from(providerBudgetReservations)
          .where(
            and(
              eq(
                providerBudgetReservations.fixtureNamespace,
                fixture.fixtureNamespace,
              ),
              eq(
                providerBudgetReservations.graphId,
                registration.receipt.graphId,
              ),
            ),
          );
        expect(reservations).toHaveLength(1);
      }

      expect(result.status, diagnostic).toBe("published");
    },
  );

  it.each([
    {
      scenario: "two pressured tool batches publish",
      maxPasses: 2,
      maxToolCalls: 2,
      expected: "published",
    },
    {
      scenario: "the pass limit retains the first checkpoint",
      maxPasses: 1,
      maxToolCalls: 2,
      expected: "pass_limit",
    },
    {
      scenario: "the tool limit blocks a second search",
      maxPasses: 2,
      maxToolCalls: 1,
      expected: "tool_limit",
    },
  ] as const)(
    "keeps same-run pressure and quotas across episodes ($scenario)",
    async ({ maxPasses, maxToolCalls, expected }) => {
      const fixture = await createTurnHostFixture();
      const profile = await configureTypedPersonalProfile(fixture);
      fixture.hostOptions.operationalBudget =
        createSyntheticOperationalBudgetEnvironment();

      const suffix = randomUUID().replaceAll("-", "");
      const firstQuery = `s54h-first-source-${suffix}`;
      const secondQuery = `s54h-second-source-${suffix}`;
      const firstSourceText = (
        `First authorized project source ${firstQuery}. ` +
        "The initial verified project decision remains relevant. ".repeat(24)
      ).trim();
      const secondSourceText = (
        `Second authorized project source ${secondQuery}. ` +
        "The later verified project detail remains relevant. ".repeat(24)
      ).trim();
      const triggerText =
        "Search both earlier project sources, preserve the exact findings, and answer briefly.";
      const firstSource = await fixture.appendIntent(firstSourceText);
      const secondSource = await fixture.appendIntent(secondSourceText);
      const trigger = await fixture.appendIntent(triggerText);

      const firstCallId = `call_s54h_first_${suffix}`;
      const secondCallId = `call_s54h_second_${suffix}`;
      const firstSummaryText = `First bounded summary ${suffix}: the initial decision is verified.`;
      const secondSummaryText = `Second bounded summary ${suffix}: both source decisions remain available.`;
      const finalReply = `The first source confirms ${firstQuery}; the second confirms ${secondQuery}.`;
      const compaction = await configureCompactionHostForCurrentRun(fixture, {
        summaryTexts: [firstSummaryText, secondSummaryText],
        replyTexts: [
          JSON.stringify({
            userVisibleText: finalReply,
            safetyCheckRequested: false,
          }),
        ],
        maxProviderAttempts: 5,
        maxPasses,
        maxConversationInputTokens: 7_000,
        reservationOutputTokens:
          profile.profile.modelProfile.maxOutputTokens * 3 + 256 * 2,
      });
      fixture.hostOptions.compaction = {
        ...fixture.hostOptions.compaction,
        retention: {
          ...fixture.hostOptions.compaction.retention,
          keepRecentTokens: 300,
        },
      };
      fixture.hostOptions.tools = {
        ...fixture.hostOptions.tools,
        maxToolCalls,
      };

      const countEvents: Array<
        Readonly<{
          model: string;
          requestBytes: number;
          inputTokens: number | null;
          status: string;
          hasFirstTool: boolean;
          hasSecondTool: boolean;
        }>
      > = [];
      const underlyingCount = fixture.hostOptions.countInput;
      fixture.hostOptions.countInput = vi.fn(async (projection) => {
        const serialized = JSON.stringify(projection.request);
        const requestBytes = Buffer.byteLength(serialized, "utf8");
        const parsedRequest: unknown = JSON.parse(serialized);
        const model =
          typeof parsedRequest === "object" &&
          parsedRequest !== null &&
          "model" in parsedRequest &&
          typeof parsedRequest.model === "string"
            ? parsedRequest.model
            : "unknown";
        const result = await underlyingCount(projection);
        countEvents.push({
          model,
          requestBytes,
          inputTokens: result.status === "counted" ? result.inputTokens : null,
          status: result.status,
          hasFirstTool: serialized.includes(firstCallId),
          hasSecondTool: serialized.includes(secondCallId),
        });
        return result;
      });

      const conversationRequestBodies: string[] = [];
      const summaryRequestBodies: string[] = [];
      let conversationResponseIndex = 0;
      let summaryResponseIndex = 0;
      const respondWithSearch = (
        model: string,
        callId: string,
        query: string,
        responseId: string,
        text: string,
      ) => {
        const response = searchHistoryToolResponse(
          model,
          responseId,
          callId,
          query,
        );
        return jsonResponse({
          ...response,
          output: [
            {
              id: `message_${responseId}`,
              type: "message",
              role: "assistant",
              status: "completed",
              content: [{ type: "output_text", text, annotations: [] }],
            },
            ...response.output,
          ],
        });
      };
      fixture.setFetchResponder(({ body }) => {
        const model = (JSON.parse(body) as { model?: unknown }).model;
        if (model === compaction.summaryModelName) {
          summaryRequestBodies.push(body);
          summaryResponseIndex += 1;
          const summaryText =
            summaryResponseIndex === 1 ? firstSummaryText : secondSummaryText;
          return jsonResponse(
            successfulResponse(
              compaction.summaryModelName,
              summaryText,
              `resp_s54h_summary_${suffix}_${summaryResponseIndex}`,
            ),
          );
        }
        if (model !== profile.profile.modelProfile.requestedModel) {
          throw new Error("Unexpected model in the S5.4h consumer.");
        }
        conversationRequestBodies.push(body);
        conversationResponseIndex += 1;
        if (conversationResponseIndex === 1) {
          return respondWithSearch(
            profile.profile.modelProfile.requestedModel,
            firstCallId,
            firstQuery,
            `resp_s54h_first_${suffix}`,
            "I will search the first authorized project source.",
          );
        }
        if (conversationResponseIndex === 2) {
          return respondWithSearch(
            profile.profile.modelProfile.requestedModel,
            secondCallId,
            secondQuery,
            `resp_s54h_second_${suffix}`,
            "I will search the second authorized project source.",
          );
        }
        if (conversationResponseIndex === 3) {
          return jsonResponse(
            successfulResponse(
              profile.profile.modelProfile.requestedModel,
              JSON.stringify({
                userVisibleText: finalReply,
                safetyCheckRequested: false,
              }),
              `resp_s54h_reply_${suffix}`,
            ),
          );
        }
        throw new Error("Unexpected additional conversation request.");
      });

      const conversationBudget = fixture.hostOptions.budgetProfile;
      const effectiveInputCapacity = Math.min(
        conversationBudget.maxInputTokens,
        conversationBudget.window -
          conversationBudget.outputReserve -
          conversationBudget.safetyMargin,
        conversationBudget.compactionTriggerTokens,
      );
      const canonicalBefore = await connection.database
        .select({ id: privateMessages.id, content: privateMessages.content })
        .from(privateMessages)
        .where(
          and(
            eq(privateMessages.fixtureNamespace, fixture.fixtureNamespace),
            eq(privateMessages.threadId, fixture.thread.id),
          ),
        )
        .orderBy(asc(privateMessages.threadSequence));
      expect(canonicalBefore.map(({ id }) => id)).toEqual([
        firstSource.human.messageId,
        secondSource.human.messageId,
        trigger.human.messageId,
      ]);

      const executedSearchQueries: string[] = [];
      const originalReadToolsFactory =
        scopedReadToolsModule.createScopedConversationReadTools;
      const readToolsFactorySpy = vi
        .spyOn(scopedReadToolsModule, "createScopedConversationReadTools")
        .mockImplementation((options) => {
          const realTools = originalReadToolsFactory(options);
          return {
            ...realTools,
            async searchHistory(arguments_, server) {
              executedSearchQueries.push(arguments_.query);
              return realTools.searchHistory(arguments_, server);
            },
          };
        });
      const runInput = {
        admission: trigger.admission,
        workerId: `private-host-s54h-${suffix}`,
        safetyIdentifier: `private-host-s54h-safety-${suffix}`,
      };
      let result: PrivateRuntimeTurnHostResult;
      try {
        result = await fixture.createHost().run(runInput);
      } finally {
        readToolsFactorySpy.mockRestore();
      }
      const native = await fixture.nativeRows(trigger.admission.operationId);
      const checkpoint = await readMultiPassCheckpoint(fixture);
      const registration = await fixture.operationService.read({
        operationId: trigger.admission.operationId,
      });
      const checkpointSourceRefIds =
        checkpoint === null
          ? null
          : sourceRefSchema
              .array()
              .parse(checkpoint.sourceRefs)
              .map(({ sourceId }) => sourceId);
      const requestModels = fixture.requests.map(({ body }) => {
        const model = (JSON.parse(body) as { model?: unknown }).model;
        return typeof model === "string" ? model : "unknown";
      });
      const diagnostic = JSON.stringify({
        result:
          result.status === "not_completed"
            ? {
                status: result.status,
                stage: result.stage,
                reason: result.reason,
                attemptId: result.attemptId,
                providerOutcomeKind: result.providerOutcomeKind,
              }
            : { status: result.status },
        effectiveInputCapacity,
        countEvents,
        requestModels,
        summaryRequests: summaryRequestBodies.length,
        native: {
          operations: native.operations.length,
          graphs: native.graphs.length,
          attempts: native.attempts.length,
          publications: native.publications.length,
        },
        checkpoint:
          checkpoint === null
            ? null
            : {
                revision: checkpoint.revision.toString(),
                throughSeq: checkpoint.throughSeq.toString(),
                sourceRefs: checkpointSourceRefIds,
              },
        graphId:
          registration.status === "found" ? registration.receipt.graphId : null,
      });
      const expectedConversationRequests = expected === "published" ? 3 : 2;
      const expectedSummaryRequests = expected === "published" ? 2 : 1;
      expect(conversationResponseIndex, diagnostic).toBe(
        expectedConversationRequests,
      );
      expect(summaryRequestBodies, diagnostic).toHaveLength(
        expectedSummaryRequests,
      );
      expect(fixture.requests, diagnostic).toHaveLength(
        expectedConversationRequests + expectedSummaryRequests,
      );
      expect(executedSearchQueries, diagnostic).toEqual(
        expected === "tool_limit" ? [firstQuery] : [firstQuery, secondQuery],
      );
      expect(native.operations, diagnostic).toHaveLength(1);
      expect(native.graphs, diagnostic).toHaveLength(1);
      expect(native.attempts, diagnostic).toHaveLength(
        expected === "published" ? 5 : 3,
      );
      expect(native.publications, diagnostic).toHaveLength(
        expected === "published" ? 1 : 0,
      );
      expect(requestModels, diagnostic).toEqual(
        expected === "published"
          ? [
              profile.profile.modelProfile.requestedModel,
              compaction.summaryModelName,
              profile.profile.modelProfile.requestedModel,
              compaction.summaryModelName,
              profile.profile.modelProfile.requestedModel,
            ]
          : [
              profile.profile.modelProfile.requestedModel,
              compaction.summaryModelName,
              profile.profile.modelProfile.requestedModel,
            ],
      );
      const initialConversationCount = countEvents.find(
        ({ model, hasFirstTool, hasSecondTool }) =>
          model === profile.profile.modelProfile.requestedModel &&
          !hasFirstTool &&
          !hasSecondTool,
      );
      expect(
        initialConversationCount?.inputTokens,
        diagnostic,
      ).toBeLessThanOrEqual(effectiveInputCapacity);
      const firstToolPressureCount = countEvents.find(
        ({ model, inputTokens, hasFirstTool, hasSecondTool }) =>
          model === profile.profile.modelProfile.requestedModel &&
          inputTokens !== null &&
          inputTokens > effectiveInputCapacity &&
          hasFirstTool &&
          !hasSecondTool,
      );
      expect(firstToolPressureCount, diagnostic).toBeDefined();
      const secondToolPressureCount = countEvents.find(
        ({ model, inputTokens, hasFirstTool, hasSecondTool }) =>
          model === profile.profile.modelProfile.requestedModel &&
          inputTokens !== null &&
          inputTokens > effectiveInputCapacity &&
          hasFirstTool &&
          hasSecondTool,
      );
      if (expected !== "tool_limit") {
        expect(secondToolPressureCount, diagnostic).toBeDefined();
      } else {
        expect(secondToolPressureCount, diagnostic).toBeUndefined();
      }
      expect(registration.status, diagnostic).toBe("found");
      if (registration.status !== "found") {
        throw new Error("Expected one registration for the same run.");
      }
      const graphNodes = await connection.database
        .select({
          nodeId: providerRuntimeNodeBindings.nodeId,
          graphId: providerRuntimeNodeBindings.graphId,
          ordinal: providerRuntimeNodeBindings.ordinal,
          purpose: providerRuntimeNodeBindings.purpose,
          snapshotId: providerRuntimeNodeBindings.snapshotId,
        })
        .from(providerRuntimeNodeBindings)
        .where(
          and(
            eq(
              providerRuntimeNodeBindings.fixtureNamespace,
              fixture.fixtureNamespace,
            ),
            eq(
              providerRuntimeNodeBindings.graphId,
              registration.receipt.graphId,
            ),
          ),
        )
        .orderBy(asc(providerRuntimeNodeBindings.ordinal));
      expect(
        graphNodes.map(({ purpose, ordinal }) => [purpose, ordinal]),
        diagnostic,
      ).toEqual(
        expected === "published"
          ? [
              ["reply", 1],
              ["compaction", 2],
              ["tool_continuation", 3],
              ["compaction", 4],
              ["tool_continuation", 5],
            ]
          : [
              ["reply", 1],
              ["compaction", 2],
              ["tool_continuation", 3],
            ],
      );
      expect(
        new Set(graphNodes.map(({ graphId }) => graphId)).size,
        diagnostic,
      ).toBe(1);
      const reservations = await connection.database
        .select()
        .from(providerBudgetReservations)
        .where(
          and(
            eq(
              providerBudgetReservations.fixtureNamespace,
              fixture.fixtureNamespace,
            ),
            eq(
              providerBudgetReservations.graphId,
              registration.receipt.graphId,
            ),
          ),
        );
      expect(reservations, diagnostic).toHaveLength(1);

      expect(checkpoint, diagnostic).not.toBeNull();
      if (checkpoint === null) {
        throw new Error("Expected the first generated checkpoint to remain.");
      }
      expect(checkpoint.revision, diagnostic).toBe(
        expected === "published" ? 2n : 1n,
      );
      const sourceSequences = await connection.database
        .select({
          id: privateMessages.id,
          sequence: privateMessages.threadSequence,
        })
        .from(privateMessages)
        .where(
          and(
            eq(privateMessages.fixtureNamespace, fixture.fixtureNamespace),
            eq(privateMessages.threadId, fixture.thread.id),
            inArray(privateMessages.id, [
              firstSource.human.messageId,
              secondSource.human.messageId,
              trigger.human.messageId,
            ]),
          ),
        );
      const firstSequence = sourceSequences.find(
        ({ id }) => id === firstSource.human.messageId,
      )?.sequence;
      const secondSequence = sourceSequences.find(
        ({ id }) => id === secondSource.human.messageId,
      )?.sequence;
      const triggerSequence = sourceSequences.find(
        ({ id }) => id === trigger.human.messageId,
      )?.sequence;
      expect(firstSequence, diagnostic).toBeDefined();
      expect(secondSequence, diagnostic).toBeDefined();
      expect(triggerSequence, diagnostic).toBeDefined();
      if (
        firstSequence === undefined ||
        secondSequence === undefined ||
        triggerSequence === undefined
      ) {
        throw new Error("Expected all three original canonical source rows.");
      }
      expect(checkpoint.throughSeq, diagnostic).toBe(
        BigInt(expected === "published" ? secondSequence : firstSequence),
      );
      expect(checkpoint.throughSeq, diagnostic).toBeLessThan(
        BigInt(triggerSequence),
      );
      const checkpointSourceRefs = sourceRefSchema
        .array()
        .parse(checkpoint.sourceRefs);
      expect(
        checkpointSourceRefs.map(({ sourceId }) => sourceId),
        diagnostic,
      ).toEqual(
        expected === "published"
          ? [firstSource.human.messageId, secondSource.human.messageId]
          : [firstSource.human.messageId],
      );
      const firstSummaryBody = summaryRequestBodies[0];
      if (!firstSummaryBody) {
        throw new Error("Expected the first real summary request.");
      }
      expect(firstSummaryBody).toContain(firstSourceText);
      expect(firstSummaryBody).not.toContain(triggerText);
      if (expected === "published") {
        const secondSummaryBody = summaryRequestBodies[1];
        if (!secondSummaryBody) {
          throw new Error("Expected the incremental second summary request.");
        }
        expect(secondSummaryBody).toContain(firstSummaryText);
        expect(secondSummaryBody).toContain(secondSourceText);
        expect(secondSummaryBody).not.toContain(firstSourceText);
        expect(secondSummaryBody).not.toContain(triggerText);
        expect(checkpoint.summary).toBe(secondSummaryText);
        expect(checkpoint.generationProof).toMatchObject({
          operationId: trigger.admission.operationId,
          previousCheckpoint: expect.objectContaining({ revision: "1" }),
        });
      } else {
        expect(checkpoint.summary).toBe(firstSummaryText);
        if (expected === "pass_limit") {
          expect(result).toMatchObject({
            stage: "context",
            reason: "needs_compaction",
          });
        }
      }
      expect(
        new Set(graphNodes.map(({ snapshotId }) => snapshotId)).size,
        diagnostic,
      ).toBe(graphNodes.length);

      if (expected === "published") {
        expect(result, diagnostic).toMatchObject({
          status: "published",
          operationId: trigger.admission.operationId,
        });
        if (result.status !== "published") {
          throw new Error("Expected the published result for this case.");
        }
        expect(fixture.prepareProviderPlan).toHaveBeenCalledTimes(1);
        expect(fixture.fetch).toHaveBeenCalledTimes(5);
        expect(executedSearchQueries).toEqual([firstQuery, secondQuery]);
        const secondConversationBody = conversationRequestBodies[1];
        const finalConversationBody = conversationRequestBodies[2];
        if (!secondConversationBody || !finalConversationBody) {
          throw new Error("Expected both tool continuations and final reply.");
        }
        expect(secondConversationBody).toContain(firstSummaryText);
        expect(firstToolResult(secondConversationBody).callId).toBe(
          firstCallId,
        );
        expect(finalConversationBody).toContain(secondSummaryText);
        expect(finalConversationBody).toContain(triggerText);
        expect(finalConversationBody).not.toContain(firstSourceText);
        expect(finalConversationBody).not.toContain(secondSourceText);
        expect(serializedInputItems(finalConversationBody)).toContainEqual(
          expect.objectContaining({
            type: "message",
            role: "assistant",
            content: expect.arrayContaining([
              expect.objectContaining({
                type: "output_text",
                text: "I will search the first authorized project source.",
              }),
            ]),
          }),
        );
        expect(serializedInputItems(finalConversationBody)).toContainEqual(
          expect.objectContaining({
            type: "message",
            role: "assistant",
            content: expect.arrayContaining([
              expect.objectContaining({
                type: "output_text",
                text: "I will search the second authorized project source.",
              }),
            ]),
          }),
        );
        const finalToolOutputs = serializedInputItems(
          finalConversationBody,
        ).filter(
          (item) =>
            typeof item === "object" &&
            item !== null &&
            !Array.isArray(item) &&
            "type" in item &&
            item.type === "function_call_output",
        );
        expect(finalToolOutputs).toHaveLength(2);
        for (const [callId, source, sourceText] of [
          [firstCallId, firstSource, firstSourceText],
          [secondCallId, secondSource, secondSourceText],
        ] as const) {
          const output = finalToolOutputs.find(
            (item) =>
              typeof item === "object" &&
              item !== null &&
              !Array.isArray(item) &&
              "call_id" in item &&
              item.call_id === callId,
          );
          expect(output).toBeDefined();
          if (
            typeof output !== "object" ||
            output === null ||
            Array.isArray(output) ||
            !("output" in output) ||
            typeof output.output !== "string"
          ) {
            throw new Error("Expected the serialized completed tool result.");
          }
          const parsedOutput: unknown = JSON.parse(output.output);
          expect(parsedOutput).toMatchObject({ status: "ok" });
          expect(parsedOutput).toMatchObject({
            items: expect.arrayContaining([
              expect.objectContaining({
                ref: expect.objectContaining({
                  sourceId: source.human.messageId,
                }),
                text: Array.from(sourceText).slice(0, 500).join(""),
                isExcerpt: true,
              }),
            ]),
          });
        }
        const canonicalAfter = await connection.database
          .select({
            id: privateMessages.id,
            authorType: privateMessages.authorType,
            content: privateMessages.content,
          })
          .from(privateMessages)
          .where(
            and(
              eq(privateMessages.fixtureNamespace, fixture.fixtureNamespace),
              eq(privateMessages.threadId, fixture.thread.id),
            ),
          )
          .orderBy(asc(privateMessages.threadSequence));
        expect(
          canonicalAfter
            .slice(0, 3)
            .map(({ id, content }) => ({ id, content })),
        ).toEqual(canonicalBefore);
        expect(canonicalAfter).toContainEqual(
          expect.objectContaining({
            authorType: "private_ai",
            id: result.outputMessageId,
            content: finalReply,
          }),
        );
      } else {
        expect(result, diagnostic).toMatchObject({
          status: "not_completed",
          operationId: trigger.admission.operationId,
        });
        expect(native.publications).toHaveLength(0);
        expect(fixture.fetch).toHaveBeenCalledTimes(3);
        const canonicalAfterStop = await connection.database
          .select({ id: privateMessages.id, content: privateMessages.content })
          .from(privateMessages)
          .where(
            and(
              eq(privateMessages.fixtureNamespace, fixture.fixtureNamespace),
              eq(privateMessages.threadId, fixture.thread.id),
            ),
          )
          .orderBy(asc(privateMessages.threadSequence));
        expect(canonicalAfterStop).toEqual(canonicalBefore);
      }
    },
  );

  it.each([
    { scenario: "summary_unknown" },
    { scenario: "withdraw_before_summary_b1" },
    { scenario: "known_summary_commit_unavailable" },
  ] as const)(
    "does not resend a tool-pressure run after a summary phase stops ($scenario)",
    async ({ scenario }) => {
      const fixture = await createTurnHostFixture();
      const profile = await configureTypedPersonalProfile(fixture);
      fixture.hostOptions.operationalBudget =
        createSyntheticOperationalBudgetEnvironment();
      const suffix = randomUUID().replaceAll("-", "");
      const query = `s54i-unknown-source-${suffix}`;
      const sourceText = (
        `Authorized historical source ${query}. ` +
        "The verified project record remains available for this request. ".repeat(
          48,
        )
      ).trim();
      const source = await fixture.appendIntent(sourceText);
      const trigger = await fixture.appendIntent(
        `Search the authorized historical record for ${query} and answer.`,
      );
      const callId = `call_s54i_unknown_${suffix}`;
      const summaryText = `Synthetic summary for ${suffix}.`;
      const compaction = await configureCompactionHostForCurrentRun(fixture, {
        summaryTexts: [summaryText],
        replyTexts: [
          JSON.stringify({
            userVisibleText: `The authorized record confirms ${query}.`,
            safetyCheckRequested: false,
          }),
        ],
        maxProviderAttempts: 3,
        maxPasses: 1,
      });
      fixture.hostOptions.compaction = {
        ...fixture.hostOptions.compaction,
        retention: {
          ...fixture.hostOptions.compaction.retention,
          keepRecentTokens: 0,
        },
      };
      fixture.hostOptions.tools = {
        ...fixture.hostOptions.tools,
        maxToolCalls: 1,
      };

      const countRequestBodies: string[] = [];
      const countedInput = fixture.hostOptions.countInput;
      fixture.hostOptions.countInput = vi.fn(async (projection) => {
        countRequestBodies.push(JSON.stringify(projection.request));
        return countedInput(projection);
      });
      const conversationRequestBodies: string[] = [];
      const summaryRequestBodies: string[] = [];
      fixture.setFetchResponder(({ body }) => {
        const model = (JSON.parse(body) as { model?: unknown }).model;
        if (model === compaction.summaryModelName) {
          summaryRequestBodies.push(body);
          if (scenario === "summary_unknown") {
            throw new TypeError(
              "Synthetic connection loss after summary dispatch.",
            );
          }
          if (scenario === "withdraw_before_summary_b1") {
            throw new Error(
              "The withdrawn summary must not reach the Provider.",
            );
          }
          return jsonResponse(
            successfulResponse(
              compaction.summaryModelName,
              summaryText,
              `resp_s54i_summary_${suffix}`,
            ),
          );
        }
        if (model !== profile.profile.modelProfile.requestedModel) {
          throw new Error("Unexpected model in the S5.4i unknown consumer.");
        }
        conversationRequestBodies.push(body);
        if (conversationRequestBodies.length !== 1) {
          throw new Error(
            "The unknown summary run must not resend the tool request.",
          );
        }
        const response = searchHistoryToolResponse(
          profile.profile.modelProfile.requestedModel,
          `resp_s54i_tool_${suffix}`,
          callId,
          query,
        );
        return jsonResponse({
          ...response,
          output: [
            {
              id: `message_s54i_tool_${suffix}`,
              type: "message",
              role: "assistant",
              status: "completed",
              content: [
                {
                  type: "output_text",
                  text: "I will search the authorized record.",
                  annotations: [],
                },
              ],
            },
            ...response.output,
          ],
        });
      });

      const runInput = {
        admission: trigger.admission,
        workerId: `private-host-s54i-unknown-${suffix}`,
        safetyIdentifier: `private-host-s54i-unknown-safety-${suffix}`,
      };
      let summaryPlanHookCalls = 0;
      let summaryPlanWasReady = false;
      let withdrawalResult: unknown;
      let restoreContinuationPlanner: (() => void) | null = null;
      if (scenario === "withdraw_before_summary_b1") {
        const authority = await readPrivateContextAuthorityUsing(
          connection.database,
          {
            fixtureNamespace: fixture.fixtureNamespace,
            ownerUserId: fixture.principalId,
            threadId: fixture.thread.id,
          },
        );
        const sourceAuthority = authority.messages.find(
          ({ id }) => id === source.human.messageId,
        );
        if (!sourceAuthority) {
          throw new Error("Expected the real historical source authority.");
        }
        const originalContinuationPlanner =
          fixture.continuationPlanner.getMockImplementation();
        if (!originalContinuationPlanner) {
          throw new Error("Expected the configured continuation planner.");
        }
        fixture.continuationPlanner.mockImplementation(async (input) => {
          const plan = await originalContinuationPlanner(input);
          if (input.requestKind === "summary" && input.nextOrdinal === 2) {
            summaryPlanHookCalls += 1;
            summaryPlanWasReady = plan.status === "ready";
            withdrawalResult = await fixture
              .getConversationReader()
              .withdrawMessageFutureUse(
                fixture.principalId,
                sourceAuthority.id,
                {
                  effectPreviewVersion:
                    privateFutureUseWithdrawalEffectPreviewVersion,
                  expectedThreadId: fixture.thread.id,
                  expectedMessageVersion: sourceAuthority.version,
                  expectedFutureModelUseState: "eligible",
                  expectedFutureModelUseVersion:
                    sourceAuthority.futureModelUseVersion,
                  expectedEligibilityEpoch:
                    authority.authority.eligibilityEpoch,
                },
                `private_host_s54i_withdraw_${suffix}`,
              );
          }
          return plan;
        });
        restoreContinuationPlanner = () =>
          fixture.continuationPlanner.mockImplementation(
            originalContinuationPlanner,
          );
      }
      let generatedCommitCallCount = 0;
      const originalCheckpointStoreFactory =
        privateRuntimeCheckpointStoreModule.createPrivateRuntimeCheckpointStore;
      const checkpointFactorySpy =
        scenario === "known_summary_commit_unavailable"
          ? vi
              .spyOn(
                privateRuntimeCheckpointStoreModule,
                "createPrivateRuntimeCheckpointStore",
              )
              .mockImplementation((options) => {
                const originalStore = originalCheckpointStoreFactory(options);
                return {
                  ...originalStore,
                  async commitGenerated() {
                    generatedCommitCallCount += 1;
                    return { status: "unavailable" };
                  },
                };
              })
          : null;
      let result: PrivateRuntimeTurnHostResult;
      try {
        result = await fixture.createHost().run(runInput);
      } finally {
        checkpointFactorySpy?.mockRestore();
        restoreContinuationPlanner?.();
      }
      const effectiveInputCapacity = Math.min(
        fixture.hostOptions.budgetProfile.maxInputTokens,
        fixture.hostOptions.budgetProfile.window -
          fixture.hostOptions.budgetProfile.outputReserve -
          fixture.hostOptions.budgetProfile.safetyMargin,
        fixture.hostOptions.budgetProfile.compactionTriggerTokens,
      );
      const toolPressureIndex = countRequestBodies.findIndex(
        (body, index) =>
          body.includes(callId) &&
          (compaction.countMeasurements[index]?.inputTokens ?? 0) >
            effectiveInputCapacity,
      );
      expect(toolPressureIndex).toBeGreaterThanOrEqual(0);
      if (toolPressureIndex < 0) {
        throw new Error("Expected a measured tool-output pressure request.");
      }
      expect(compaction.countMeasurements[0]?.inputTokens).toBeLessThanOrEqual(
        effectiveInputCapacity,
      );
      const pressuredRequestBody = countRequestBodies[toolPressureIndex];
      if (!pressuredRequestBody) {
        throw new Error("Expected the serialized measured request body.");
      }
      expect(pressuredRequestBody).toContain(source.human.messageId);
      expect(pressuredRequestBody).toContain(query);
      const pressuredToolOutput = firstToolOutput(pressuredRequestBody);
      expect(pressuredToolOutput.callId).toBe(callId);
      expect(pressuredToolOutput.result.status).toBe("ok");
      expect(pressuredToolOutput.result.items).toContainEqual(
        expect.objectContaining({
          ref: expect.objectContaining({ sourceId: source.human.messageId }),
          text: Array.from(sourceText).slice(0, 500).join(""),
          isExcerpt: true,
        }),
      );
      expect(conversationRequestBodies).toHaveLength(1);
      expect(summaryRequestBodies).toHaveLength(
        scenario === "withdraw_before_summary_b1" ? 0 : 1,
      );
      if (scenario === "withdraw_before_summary_b1") {
        expect(summaryPlanHookCalls).toBe(1);
        expect(summaryPlanWasReady).toBe(true);
        expect(withdrawalResult).toMatchObject({
          receipt: { commandType: "private_message.withdraw_future_use" },
        });
        const withdrawnAuthority = await readPrivateContextAuthorityUsing(
          connection.database,
          {
            fixtureNamespace: fixture.fixtureNamespace,
            ownerUserId: fixture.principalId,
            threadId: fixture.thread.id,
          },
        );
        expect(
          withdrawnAuthority.messages.find(
            ({ id }) => id === source.human.messageId,
          )?.futureModelUseState,
        ).toBe("withdrawn");
      }
      if (scenario === "known_summary_commit_unavailable") {
        expect(generatedCommitCallCount).toBe(1);
      }

      const registration = await fixture.operationService.read({
        operationId: trigger.admission.operationId,
      });
      expect(registration.status).toBe("found");
      if (registration.status !== "found") {
        throw new Error(
          "Expected the real tool/summary operation registration.",
        );
      }
      const graphId = registration.receipt.graphId;
      const graphNodes = await connection.database
        .select({
          nodeId: providerRuntimeNodeBindings.nodeId,
          ordinal: providerRuntimeNodeBindings.ordinal,
          purpose: providerRuntimeNodeBindings.purpose,
        })
        .from(providerRuntimeNodeBindings)
        .where(
          and(
            eq(
              providerRuntimeNodeBindings.fixtureNamespace,
              fixture.fixtureNamespace,
            ),
            eq(providerRuntimeNodeBindings.graphId, graphId),
          ),
        )
        .orderBy(asc(providerRuntimeNodeBindings.ordinal));
      expect(
        graphNodes.map(({ purpose, ordinal }) => [purpose, ordinal]),
      ).toEqual([
        ["reply", 1],
        ["compaction", 2],
      ]);
      const firstNode = graphNodes[0];
      const secondNode = graphNodes[1];
      if (!firstNode || !secondNode) {
        throw new Error("Expected both native graph node bindings.");
      }
      const toolAttempt = await fixture.attemptService.read({
        operationId: trigger.admission.operationId,
        nodeId: firstNode.nodeId,
      });
      expect(toolAttempt.status).toBe("found");
      if (toolAttempt.status !== "found") {
        throw new Error("Expected the real tool result as the first terminal.");
      }
      expect(toolAttempt.receipt).toMatchObject({
        admission: { ordinal: 1, purpose: "reply" },
        nativeState: {
          providerOutcome: "runtime_known",
          validationOutcome: "validated",
          publicationOutcome: "withheld",
        },
        firstTerminal: {
          sequence: 1,
          payload: { outcomeKind: "tool_continuation" },
        },
      });
      const summaryAttempt = await fixture.attemptService.read({
        operationId: trigger.admission.operationId,
        nodeId: secondNode.nodeId,
      });
      if (scenario === "withdraw_before_summary_b1") {
        expect(summaryAttempt.status).toBe("not_found");
      } else {
        expect(summaryAttempt.status).toBe("found");
        if (summaryAttempt.status !== "found") {
          throw new Error("Expected the dispatched summary attempt.");
        }
        expect(summaryAttempt.receipt).toMatchObject({
          admission: { ordinal: 2, purpose: "compaction" },
          nativeState: {
            providerOutcome:
              scenario === "summary_unknown"
                ? "delivery_unknown"
                : "runtime_known",
            ...(scenario === "known_summary_commit_unavailable"
              ? { validationOutcome: "validated" }
              : {}),
            publicationOutcome: "withheld",
          },
          firstTerminal: {
            sequence: 1,
            kind: "result",
            payload: {
              outcomeKind:
                scenario === "summary_unknown" ? "outcome_unknown" : "summary",
            },
          },
        });
      }
      const nativeBeforeReplay = await fixture.nativeRows(
        trigger.admission.operationId,
      );
      expect(nativeBeforeReplay.operations).toHaveLength(1);
      expect(nativeBeforeReplay.graphs).toHaveLength(1);
      expect(nativeBeforeReplay.attempts).toHaveLength(
        scenario === "withdraw_before_summary_b1" ? 1 : 2,
      );
      expect(nativeBeforeReplay.publications).toEqual([]);
      expect(await readMultiPassCheckpoint(fixture)).toBeNull();
      const failureDiagnostic = JSON.stringify({
        scenario,
        result:
          result.status === "not_completed"
            ? {
                status: result.status,
                stage: result.stage,
                reason: result.reason,
                attemptId: result.attemptId,
                providerOutcomeKind: result.providerOutcomeKind,
              }
            : { status: result.status },
        requests: {
          conversation: conversationRequestBodies.length,
          summary: summaryRequestBodies.length,
        },
        graphNodes: graphNodes.map(({ ordinal, purpose }) => [
          purpose,
          ordinal,
        ]),
        native: {
          operations: nativeBeforeReplay.operations.length,
          graphs: nativeBeforeReplay.graphs.length,
          attempts: nativeBeforeReplay.attempts.length,
          publications: nativeBeforeReplay.publications.length,
        },
        checkpoint: await readMultiPassCheckpoint(fixture),
      });
      if (scenario === "summary_unknown") {
        expect(result, failureDiagnostic).toMatchObject({
          status: "not_completed",
          operationId: trigger.admission.operationId,
          stage: "loop",
          providerOutcomeKind: "outcome_unknown",
        });
      } else if (scenario === "withdraw_before_summary_b1") {
        expect(result, failureDiagnostic).toMatchObject({
          status: "not_completed",
          operationId: trigger.admission.operationId,
          stage: "dispatch",
          reason: "denied",
        });
      } else {
        expect(result, failureDiagnostic).toMatchObject({
          status: "not_completed",
          operationId: trigger.admission.operationId,
          stage: "context",
          reason: "unavailable",
          providerOutcomeKind: "summary",
        });
      }
      const fetchCallsBeforeReplay = fixture.fetch.mock.calls.length;
      const evidenceBeforeReplay = await readPrivateRuntimeRecoveryEvidence(
        fixture,
        trigger.admission.operationId,
      );

      const replay = await fixture.createHost().run(runInput);
      expect(replay).toMatchObject({
        status: "not_completed",
        operationId: trigger.admission.operationId,
        stage: "recovery",
      });
      if (replay.status !== "not_completed") {
        throw new Error("Expected the failed operation replay result.");
      }
      if (scenario !== "withdraw_before_summary_b1") {
        if (summaryAttempt.status !== "found") {
          throw new Error(
            "Expected the summary attempt retained across replay.",
          );
        }
        expect(replay.attemptId).toBe(
          summaryAttempt.receipt.admission.attemptId,
        );
        expect(replay.providerOutcomeKind).toBe(
          scenario === "summary_unknown" ? "outcome_unknown" : "summary",
        );
      }
      expect(fixture.fetch).toHaveBeenCalledTimes(fetchCallsBeforeReplay);
      expect(conversationRequestBodies).toHaveLength(1);
      expect(summaryRequestBodies).toHaveLength(
        scenario === "withdraw_before_summary_b1" ? 0 : 1,
      );
      expect(await readMultiPassCheckpoint(fixture)).toBeNull();
      const nativeAfterReplay = await fixture.nativeRows(
        trigger.admission.operationId,
      );
      expect(nativeAfterReplay).toEqual(nativeBeforeReplay);
      const evidenceAfterReplay = await readPrivateRuntimeRecoveryEvidence(
        fixture,
        trigger.admission.operationId,
      );
      expect(evidenceAfterReplay.operation).toEqual(
        evidenceBeforeReplay.operation,
      );
      expect(evidenceAfterReplay.head).toEqual(evidenceBeforeReplay.head);
      expect(evidenceAfterReplay.run).toEqual(evidenceBeforeReplay.run);
      expect(evidenceAfterReplay.reservation).toEqual(
        evidenceBeforeReplay.reservation,
      );
      expect(evidenceAfterReplay.attempt).toEqual(evidenceBeforeReplay.attempt);
      expect(evidenceAfterReplay.native).toEqual(evidenceBeforeReplay.native);
    },
  );

  it.each([
    { scenario: "current", withdrawBeforeContinuation: false },
    { scenario: "withdrawn", withdrawBeforeContinuation: true },
  ])(
    "keeps the captured v3 Memory across a real scoped tool continuation ($scenario)",
    async ({ withdrawBeforeContinuation }) => {
      const fixture = await createTurnHostFixture(
        privateRuntimeMemoryFeatureRevision,
      );
      const profile = await configureTypedPersonalProfile(fixture);
      const memory = await createActive107MemoryFixture(
        connection,
        connection,
        fixture.fixtureNamespace,
      );
      expect(memory.harness.maya.id).toBe(fixture.principalId);
      const syntheticCount = createSyntheticSdkCountInput([
        profile.profile.modelProfile.requestedModel,
      ]);
      const { countMeasurements, continuationPlanner } =
        configureTwoAttemptToolHost(fixture, syntheticCount.countInput);
      const query = `memory-tool-source-${randomUUID().replaceAll("-", "")}`;
      const sourceText = `Earlier project decision ${query}: this exact source remains searchable.`;
      const source = await fixture.appendIntent(sourceText);
      const trigger = await fixture.appendIntent(
        "Search the earlier project decision and report its exact marker.",
      );
      const callId = `call_v3_memory_tool_${randomUUID()}`;
      let withdrawalStatus: string | null = null;
      fixture.setFetchResponder(async ({ body, callIndex }) => {
        const requestModel = (JSON.parse(body) as { model?: unknown }).model;
        if (requestModel !== profile.profile.modelProfile.requestedModel) {
          throw new Error("Unexpected model in the v3 Memory tool consumer.");
        }
        if (callIndex === 1) {
          const responseId = `resp_v3_memory_tool_${randomUUID()}`;
          if (withdrawBeforeContinuation) {
            const withdrawal = await memory.learning.withdraw(
              fixture.principalId,
              memory.harness.caseId,
              memory.memory.id,
              {
                expectedMemoryVersion: memory.memory.version,
                idempotencyKey: `v3_memory_tool_withdraw_${randomUUID().replaceAll("-", "")}`,
              },
            );
            withdrawalStatus = withdrawal.learning.memory?.status ?? null;
          }
          const response = searchHistoryToolResponse(
            profile.profile.modelProfile.requestedModel,
            responseId,
            callId,
            query,
          );
          return jsonResponse({
            ...response,
            output: [
              {
                id: `message_${responseId}`,
                type: "message",
                role: "assistant",
                status: "completed",
                content: [
                  {
                    type: "output_text",
                    text: "I will search the private history for that marker.",
                    annotations: [],
                  },
                ],
              },
              ...response.output,
            ],
          });
        }
        if (callIndex === 2 && !withdrawBeforeContinuation) {
          const toolOutput = firstToolOutput(body);
          const firstItem = toolOutput.result.items[0];
          expect(firstItem).toMatchObject({
            ref: { sourceId: source.human.messageId },
            text: expect.stringContaining(query),
          });
          return jsonResponse(
            successfulResponse(
              profile.profile.modelProfile.requestedModel,
              JSON.stringify({
                userVisibleText: `Found the source: ${toolOutput.text}`,
                safetyCheckRequested: false,
              }),
              `resp_v3_memory_tool_reply_${randomUUID()}`,
            ),
          );
        }
        throw new Error("Unexpected continuation Provider dispatch.");
      });

      const result = await fixture.createHost().run({
        admission: trigger.admission,
        workerId: `v3_memory_tool_worker_${randomUUID()}`,
        safetyIdentifier: `v3_memory_tool_safety_${randomUUID()}`,
      });
      expect(fixture.fetch).toHaveBeenCalledTimes(
        withdrawBeforeContinuation ? 1 : 2,
      );
      expect(syntheticCount.calls).toHaveLength(
        withdrawBeforeContinuation ? 1 : 2,
      );
      expect(countMeasurements).toHaveLength(
        withdrawBeforeContinuation ? 1 : 2,
      );
      expect(continuationPlanner).toHaveBeenCalledTimes(
        withdrawBeforeContinuation ? 0 : 1,
      );
      if (withdrawBeforeContinuation) {
        expect(withdrawalStatus).toBe("withdrawn");
      }

      const expectCapturedMemory = (body: string) => {
        const context = serializedMessages(body).find(
          ({ content }) => content.kind === "runtime_context",
        );
        expect(context?.content).toMatchObject({
          blocks: {
            memories: [
              expect.objectContaining({
                id: memory.memory.id,
                version: memory.memory.version,
                ownerId: fixture.principalId,
                exactText: memory.memory.exactText,
                status: "owner_approved",
              }),
            ],
          },
        });
      };
      const firstRequest = fixture.requests[0];
      const firstCount = syntheticCount.calls[0];
      if (!firstRequest || !firstCount) {
        throw new Error("Expected the first v3 tool request and count.");
      }
      expectCapturedMemory(firstRequest.body);
      expectCapturedMemory(firstCount.body);

      const registration = await fixture.operationService.read({
        operationId: trigger.admission.operationId,
      });
      expect(registration.status).toBe("found");
      if (registration.status !== "found") {
        throw new Error("Expected the v3 native tool registration.");
      }
      const firstAttempt = await fixture.attemptService.read({
        operationId: trigger.admission.operationId,
        nodeId: registration.receipt.firstNode.nodeId,
      });
      expect(firstAttempt).toMatchObject({
        status: "found",
        receipt: {
          nativeState: {
            providerOutcome: "runtime_known",
            validationOutcome: "validated",
            publicationOutcome: "withheld",
          },
          firstTerminal: {
            sequence: 1,
            kind: "result",
            payload: {
              source: "provider",
              outcomeKind: "tool_continuation",
            },
          },
        },
      });
      if (firstAttempt.status !== "found") {
        throw new Error("Expected the durable v3 tool first terminal.");
      }
      const dependencies = await connection.database
        .select()
        .from(privateModelMemoryDependencies)
        .where(
          eq(
            privateModelMemoryDependencies.runId,
            trigger.admission.operationId,
          ),
        );
      expect(dependencies).toEqual([
        {
          runId: trigger.admission.operationId,
          itemId: memory.memory.id,
          itemVersion: memory.memory.version,
          fixtureNamespace: fixture.fixtureNamespace,
        },
      ]);

      const native = await fixture.nativeRows(trigger.admission.operationId);
      if (withdrawBeforeContinuation) {
        expect(result).toMatchObject({
          status: "not_completed",
          operationId: trigger.admission.operationId,
          stage: "context",
          reason: "count_unavailable",
          providerOutcomeKind: "tool_continuation",
          attemptId: firstAttempt.receipt.attemptId,
        });
        expect(native.attempts).toHaveLength(1);
        expect(native.publications).toEqual([]);
        return;
      }

      expect(result).toMatchObject({
        status: "published",
        operationId: trigger.admission.operationId,
      });
      const secondRequest = fixture.requests[1];
      const secondCount = syntheticCount.calls[1];
      if (!secondRequest || !secondCount) {
        throw new Error("Expected the v3 continuation request and count.");
      }
      expectCapturedMemory(secondRequest.body);
      expectCapturedMemory(secondCount.body);
      expect(firstToolOutput(secondRequest.body).result.status).toBe("ok");
      expect(firstToolOutput(secondRequest.body).text).toContain(query);
      expect(firstToolOutput(secondRequest.body).text).toContain(sourceText);
      expect(native.attempts).toHaveLength(2);
      expect(native.publications).toHaveLength(1);
    },
  );

  it.each([
    { scenario: "missing cap", sourceCount: 0 },
    { scenario: "over cap", sourceCount: 2 },
  ])(
    "stops a v3 Memory run before Provider when source capacity is $scenario",
    async ({ scenario, sourceCount }) => {
      const fixture = await createTurnHostFixture(
        privateRuntimeMemoryFeatureRevision,
      );
      await configureTypedPersonalProfile(fixture);
      const syntheticCount = createSyntheticSdkCountInput([
        fixture.providerProfile.profile.modelProfile.requestedModel,
      ]);
      fixture.hostOptions.countInput = syntheticCount.countInput;

      if (scenario === "missing cap") {
        delete fixture.hostOptions.maxMemorySourceRows;
      } else {
        fixture.hostOptions.maxMemorySourceRows = 1;
        const firstMemory = await createActive107MemoryFixture(
          connection,
          connection,
          fixture.fixtureNamespace,
        );
        expect(firstMemory.harness.maya.id).toBe(fixture.principalId);
        await createActive107MemoryFixture(
          connection,
          connection,
          fixture.fixtureNamespace,
          {
            keyPrefix: `host_capacity_memory_${randomUUID().replaceAll("-", "")}`,
            principals: [firstMemory.harness.maya, firstMemory.harness.daniel],
          },
        );
      }

      const intent = await fixture.appendIntent(
        `v3 Memory capacity ${scenario} ${randomUUID()}`,
      );
      const result = await fixture.createHost().run({
        admission: intent.admission,
        workerId: `v3_memory_capacity_${randomUUID()}`,
        safetyIdentifier: `v3_memory_capacity_safety_${randomUUID()}`,
      });
      expect(result).toMatchObject(
        scenario === "missing cap"
          ? {
              status: "not_completed",
              stage: "input",
              reason: "invalid_input",
            }
          : {
              status: "not_completed",
              stage: "context",
              reason: "memory_capacity_exceeded",
            },
      );
      expect(syntheticCount.fetch).not.toHaveBeenCalled();
      expect(fixture.fetch).not.toHaveBeenCalled();
      if (sourceCount === 2) {
        const native = await fixture.nativeRows(intent.admission.operationId);
        expect(native.attempts).toEqual([]);
        expect(native.publications).toEqual([]);
        const memoryDependencies = await connection.database
          .select()
          .from(privateModelMemoryDependencies)
          .where(
            eq(
              privateModelMemoryDependencies.runId,
              intent.admission.operationId,
            ),
          );
        expect(memoryDependencies).toEqual([]);
      }
    },
  );

  it("stops fixed Memory token pressure before summary when no conversation prefix is compressible", async () => {
    const fixture = await createTurnHostFixture(
      privateRuntimeMemoryFeatureRevision,
    );
    await configureTypedPersonalProfile(fixture);
    const initialMemory = await createActive107MemoryFixture(
      connection,
      connection,
      fixture.fixtureNamespace,
    );
    expect(initialMemory.harness.maya.id).toBe(fixture.principalId);

    const priorOutcome = await initialMemory.outcomes.getOutcome(
      fixture.principalId,
      initialMemory.harness.caseId,
    );
    if (
      priorOutcome.status !== "submitted" ||
      priorOutcome.outcomeId === null ||
      priorOutcome.answers === null
    ) {
      throw new Error("Expected the original submitted Memory source.");
    }
    const suffix = randomUUID().replaceAll("-", "");
    const longMemoryText = (
      `fixed-memory-pressure-${suffix} ` +
      "This approved Memory is fixed source context and cannot be summarized away. ".repeat(
        24,
      )
    ).slice(0, 1_500);
    expect(longMemoryText).toHaveLength(1_500);

    const revisedOutcome = await initialMemory.outcomes.write(
      fixture.principalId,
      initialMemory.harness.caseId,
      {
        action: "submit",
        expectedOutcomeVersion: priorOutcome.version,
        expectedPromptSchemaVersion: priorOutcome.promptSchemaVersion,
        answers: {
          ...priorOutcome.answers,
          privateReflection: `Fictional pressure fixture ${suffix}.`,
        },
        idempotencyKey: `pressure_outcome_${suffix}`,
      },
    );
    expect(revisedOutcome.outcome.status).toBe("submitted");
    const revisedOutcomeId = revisedOutcome.outcome.outcomeId;
    if (revisedOutcomeId === null) {
      throw new Error("Expected the revised submitted Outcome identity.");
    }

    const longMemoryLearning = createPrivateLearningService({
      database: connection.database,
      fixtureNamespace: fixture.fixtureNamespace,
      modelAdapterFactory: (modelFixture) => {
        const adapter = createFakeModelAdapter({ fixture: modelFixture });
        return {
          invoke: async (request, abortSignal) => {
            const result = await adapter.invoke(request, abortSignal);
            if (
              result.kind !== "completed" ||
              request.taskId !== "AI-PRI-LEARNING-001"
            ) {
              return result;
            }
            const output = result.output as Record<string, unknown>;
            const proposal = output.proposal as Record<string, unknown>;
            return {
              ...result,
              output: {
                ...output,
                proposal: { ...proposal, exactText: longMemoryText },
              },
            };
          },
        };
      },
    });
    const generatedMemory = await longMemoryLearning.generate(
      fixture.principalId,
      initialMemory.harness.caseId,
      {
        expectedOutcomeId: revisedOutcomeId,
        expectedOutcomeVersion: revisedOutcome.outcome.version,
        idempotencyKey: `pressure_learning_${suffix}`,
      },
    );
    const proposal = generatedMemory.learning.proposal;
    if (!proposal)
      throw new Error("Expected the generated long Memory proposal.");
    expect(proposal.exactText).toBe(longMemoryText);
    const approvedMemory = await longMemoryLearning.decide(
      fixture.principalId,
      initialMemory.harness.caseId,
      proposal.id,
      {
        expectedProposalVersion: proposal.version,
        decision: "approve",
        idempotencyKey: `pressure_approve_${suffix}`,
      },
    );
    const memory = approvedMemory.learning.memory;
    if (!memory) throw new Error("Expected the approved long Memory.");
    expect(memory.exactText).toBe(longMemoryText);

    fixture.hostOptions.maxMemorySourceRows = 10;
    const compactionTriggerTokens = 4_000;
    fixture.hostOptions.budgetProfile = {
      ...fixture.hostOptions.budgetProfile,
      window: 8_192,
      maxInputTokens: 7_000,
      compactionTriggerTokens,
    };
    const measurements: Array<
      Readonly<{
        inputTokens: number;
        withoutMemoryTextTokens: number;
        containsCompleteMemory: boolean;
      }>
    > = [];
    fixture.hostOptions.countInput = async (projection) => {
      // Synthetic UTF-8 byte estimate for this capacity boundary only; it is not
      // evidence about live model tokens or cost.
      const serialized = JSON.stringify(projection.request);
      const requestBytes = Buffer.byteLength(serialized, "utf8");
      const withoutMemoryText = serialized.replace(longMemoryText, "");
      const inputTokens = requestBytes + 512;
      measurements.push({
        inputTokens,
        withoutMemoryTextTokens:
          Buffer.byteLength(withoutMemoryText, "utf8") + 512,
        containsCompleteMemory: serialized.includes(longMemoryText),
      });
      return {
        status: "counted" as const,
        requestDigest: projection.requestDigest,
        projectionDigest: projection.projectionDigest,
        inputTokens,
        method: "conservative_estimate" as const,
      };
    };

    const intent = await fixture.appendIntent(
      `Answer using the approved fixed Memory ${suffix}.`,
    );
    const result = await fixture.createHost().run({
      admission: intent.admission,
      workerId: `fixed_memory_pressure_${suffix}`,
      safetyIdentifier: `fixed_memory_pressure_safety_${suffix}`,
    });
    expect(result).toMatchObject({
      status: "not_completed",
      stage: "context",
      reason: "no_new_prefix",
    });
    expect(measurements).toHaveLength(1);
    const measurement = measurements[0];
    if (!measurement) throw new Error("Expected the initial Memory count.");
    expect(measurement.containsCompleteMemory).toBe(true);
    expect(measurement.withoutMemoryTextTokens).toBeLessThan(
      compactionTriggerTokens,
    );
    expect(measurement.inputTokens).toBeGreaterThan(compactionTriggerTokens);
    expect(measurement.inputTokens).toBeLessThan(7_000);
    expect(fixture.requests).toEqual([]);
    const native = await fixture.nativeRows(intent.admission.operationId);
    expect(native.attempts).toEqual([]);
    expect(native.publications).toEqual([]);
    const dependencies = await connection.database
      .select()
      .from(privateModelMemoryDependencies)
      .where(
        eq(privateModelMemoryDependencies.runId, intent.admission.operationId),
      );
    expect(dependencies).toEqual([]);
  });

  it("rebuilds a generated checkpoint after a Memory-backed assistant is withdrawn", async () => {
    const fixture = await createTurnHostFixture(
      privateRuntimeMemoryFeatureRevision,
    );
    const profile = await configureTypedPersonalProfile(fixture);
    const memory = await createActive107MemoryFixture(
      connection,
      connection,
      fixture.fixtureNamespace,
    );
    expect(memory.harness.maya.id).toBe(fixture.principalId);
    const initialCount = createSyntheticSdkCountInput([
      profile.profile.modelProfile.requestedModel,
    ]);
    fixture.hostOptions.countInput = initialCount.countInput;
    const memoryBackedReply = `Memory-backed assistant ${randomUUID()}`;
    const firstTurn = await fixture.appendIntent(
      `Use the approved private Memory in this first reply ${randomUUID()}.`,
    );
    fixture.setFetchResponder(({ callIndex }) => {
      if (callIndex !== 1)
        throw new Error("Unexpected first-turn Provider call.");
      return jsonResponse(
        successfulResponse(
          profile.profile.modelProfile.requestedModel,
          JSON.stringify({
            userVisibleText: memoryBackedReply,
            safetyCheckRequested: false,
          }),
          `resp_memory_checkpoint_first_${randomUUID()}`,
        ),
      );
    });
    const firstResult = await fixture.createHost().run({
      admission: firstTurn.admission,
      workerId: `memory_checkpoint_first_${randomUUID()}`,
      safetyIdentifier: `memory_checkpoint_first_safety_${randomUUID()}`,
    });
    expect(firstResult).toMatchObject({
      status: "published",
      operationId: firstTurn.admission.operationId,
    });
    expect(initialCount.fetch).toHaveBeenCalledTimes(1);
    const firstRequest = fixture.requests[0];
    if (!firstRequest) throw new Error("Expected the Memory-backed request.");
    const firstContext = serializedMessages(firstRequest.body).find(
      ({ content }) => content.kind === "runtime_context",
    );
    expect(firstContext?.content).toMatchObject({
      blocks: {
        memories: [
          expect.objectContaining({
            id: memory.memory.id,
            version: memory.memory.version,
            exactText: memory.memory.exactText,
          }),
        ],
      },
    });
    const firstCanonical = await fixture
      .getConversationReader()
      .getThreadPage(fixture.principalId, fixture.thread.id);
    const memoryBackedAssistant = firstCanonical.messages.find(
      ({ authorType, content }) =>
        authorType === "private_ai" && content === memoryBackedReply,
    );
    if (!memoryBackedAssistant) {
      throw new Error("Expected the canonical Memory-backed assistant row.");
    }
    const firstDependencies = await connection.database
      .select()
      .from(privateModelMemoryDependencies)
      .where(
        eq(
          privateModelMemoryDependencies.runId,
          firstTurn.admission.operationId,
        ),
      );
    expect(firstDependencies).toEqual([
      {
        runId: firstTurn.admission.operationId,
        itemId: memory.memory.id,
        itemVersion: memory.memory.version,
        fixtureNamespace: fixture.fixtureNamespace,
      },
    ]);

    const suffix = randomUUID().replaceAll("-", "");
    const firstHistoryText =
      `memory-checkpoint-history-one-${suffix} ` +
      "Approved project context remains useful. ".repeat(64).trimEnd();
    const secondHistoryText =
      `memory-checkpoint-history-two-${suffix} ` +
      "The earlier decision applies to future work. ".repeat(64).trimEnd();
    const tailText = `memory-checkpoint-tail-${suffix} Keep this recent note.`;
    const triggerText = `memory-checkpoint-trigger-${suffix} Use the old decision and recent note.`;
    await fixture.appendIntent(firstHistoryText);
    await fixture.appendIntent(secondHistoryText);
    await fixture.appendIntent(tailText);
    const compactionTrigger = await fixture.appendIntent(triggerText);
    const oldSummaryMarker = `OLD-GENERATED-CHECKPOINT-${suffix}`;
    const freshSummaryMarker = `FRESH-REBUILT-CHECKPOINT-${suffix}`;
    const compaction = await configureCompactionHostForCurrentRun(fixture, {
      summaryTexts: Array.from(
        { length: 8 },
        (_, index) => `${oldSummaryMarker} summary phase ${index + 1}`,
      ),
      replyTexts: [
        JSON.stringify({
          userVisibleText: `Compaction reply ${suffix}`,
          safetyCheckRequested: false,
        }),
        JSON.stringify({
          userVisibleText: `Reply after checkpoint rebuild ${suffix}`,
          safetyCheckRequested: false,
        }),
      ],
      maxProviderAttempts: 3,
      maxPasses: 1,
    });
    const compactionCountBodies: string[] = [];
    const originalCompactionCount = fixture.hostOptions.countInput;
    fixture.hostOptions.countInput = async (input) => {
      compactionCountBodies.push(JSON.stringify(input.request));
      return originalCompactionCount(input);
    };
    let summaryResponseOrdinal = 0;
    let memoryWithdrawn = false;
    fixture.setFetchResponder(({ body, callIndex }) => {
      const model = (JSON.parse(body) as { model?: unknown }).model;
      if (model === compaction.summaryModelName) {
        summaryResponseOrdinal += 1;
        return jsonResponse(
          successfulResponse(
            compaction.summaryModelName,
            `${memoryWithdrawn ? freshSummaryMarker : oldSummaryMarker} summary phase ${summaryResponseOrdinal}`,
            `resp_memory_checkpoint_summary_${callIndex}_${suffix}`,
          ),
        );
      }
      if (model === profile.profile.modelProfile.requestedModel) {
        const visibleText = `Memory checkpoint turn reply ${callIndex} ${suffix}`;
        return jsonResponse(
          successfulResponse(
            profile.profile.modelProfile.requestedModel,
            JSON.stringify({
              userVisibleText: visibleText,
              safetyCheckRequested: false,
            }),
            `resp_memory_checkpoint_reply_${callIndex}_${suffix}`,
          ),
        );
      }
      throw new Error("Unexpected model in the Memory checkpoint consumer.");
    });
    const compactionResult = await fixture.createHost().run({
      admission: compactionTrigger.admission,
      workerId: `memory_checkpoint_compaction_${suffix}`,
      safetyIdentifier: `memory_checkpoint_compaction_safety_${suffix}`,
    });
    const compactionDescription =
      compactionResult.status === "not_completed"
        ? `${compactionResult.stage}/${compactionResult.reason} outcome=${compactionResult.providerOutcomeKind}`
        : compactionResult.status;
    expect(
      compactionResult,
      `Expected generated Memory checkpoint publication; result=${compactionDescription}; counts=${compactionCountBodies.length}; Provider calls=${fixture.fetch.mock.calls.length}.`,
    ).toMatchObject({
      status: "published",
      operationId: compactionTrigger.admission.operationId,
    });
    const checkpoint = await readMultiPassCheckpoint(fixture);
    expect(checkpoint).toMatchObject({
      generationProof: expect.any(Object),
    });
    expect(checkpoint?.summary).toContain(oldSummaryMarker);
    expect(checkpoint?.sourceRefs).toContainEqual(
      expect.objectContaining({ sourceId: memoryBackedAssistant.id }),
    );
    expect(compactionCountBodies.length).toBeGreaterThan(0);
    const compactionRequestCount = fixture.requests.length;
    const compactionCountCount = compactionCountBodies.length;

    const withdrawal = await memory.learning.withdraw(
      fixture.principalId,
      memory.harness.caseId,
      memory.memory.id,
      {
        expectedMemoryVersion: memory.memory.version,
        idempotencyKey: `memory_checkpoint_withdraw_${randomUUID().replaceAll("-", "")}`,
      },
    );
    expect(withdrawal.learning.memory?.status).toBe("withdrawn");
    memoryWithdrawn = true;
    const nextTurn = await fixture.appendIntent(
      `Rebuild after the Memory-backed source was withdrawn ${randomUUID()}`,
    );
    const rebuiltResult = await fixture.createHost().run({
      admission: nextTurn.admission,
      workerId: `memory_checkpoint_rebuild_${randomUUID()}`,
      safetyIdentifier: `memory_checkpoint_rebuild_safety_${randomUUID()}`,
    });
    const rebuiltDescription =
      rebuiltResult.status === "not_completed"
        ? `${rebuiltResult.stage}/${rebuiltResult.reason} outcome=${rebuiltResult.providerOutcomeKind}`
        : rebuiltResult.status;
    expect(
      rebuiltResult,
      `Expected reply after checkpoint rebuild; result=${rebuiltDescription}; count calls=${compactionCountBodies.length}; Provider calls=${fixture.fetch.mock.calls.length}.`,
    ).toMatchObject({
      status: "published",
      operationId: nextTurn.admission.operationId,
    });
    const rebuiltRequests = fixture.requests.slice(compactionRequestCount);
    expect(rebuiltRequests.length).toBeGreaterThan(0);
    for (const request of rebuiltRequests) {
      expect(request.body).not.toContain(memoryBackedReply);
      expect(request.body).not.toContain(oldSummaryMarker);
      expect(request.body).not.toContain(memory.memory.id);
      expect(request.body).not.toContain(memory.memory.exactText);
    }
    const rebuiltCountBodies =
      compactionCountBodies.slice(compactionCountCount);
    expect(rebuiltCountBodies.length).toBeGreaterThan(0);
    for (const body of rebuiltCountBodies) {
      expect(body).not.toContain(memoryBackedReply);
      expect(body).not.toContain(oldSummaryMarker);
      expect(body).not.toContain(memory.memory.id);
      expect(body).not.toContain(memory.memory.exactText);
    }
    const currentCanonical = await fixture
      .getConversationReader()
      .getThreadPage(fixture.principalId, fixture.thread.id);
    expect(currentCanonical.messages).toContainEqual(
      expect.objectContaining({
        id: memoryBackedAssistant.id,
        authorType: "private_ai",
        content: memoryBackedReply,
      }),
    );
  });

  it("returns a recoverable C4 query error to the model before its final reply", async () => {
    const fixture = await createTurnHostFixture();
    const intent = await fixture.appendIntent(
      `Recoverable query ${randomUUID()}`,
    );
    const { continuationPlanner } = configureTwoAttemptToolHost(fixture);
    const callId = `call_private_runtime_${randomUUID()}`;
    fixture.setFetchResponder(({ callIndex }) => {
      if (callIndex === 1) {
        return jsonResponse(
          searchHistoryToolResponse(
            fixture.wire.profile.requestedModel,
            `resp_private_runtime_invalid_query_${callIndex}`,
            callId,
            "   ",
          ),
        );
      }
      return jsonResponse(
        successfulResponse(
          fixture.wire.profile.requestedModel,
          "I could not search because the query was blank.",
          `resp_private_runtime_invalid_query_${callIndex}`,
        ),
      );
    });

    const result = await fixture.createHost().run({
      admission: intent.admission,
      workerId: `private-host-worker-${randomUUID()}`,
      safetyIdentifier: `private-host-safety-${randomUUID()}`,
    });
    expect(result).toMatchObject({ status: "published" });
    expect(fixture.fetch).toHaveBeenCalledTimes(2);
    expect(continuationPlanner).toHaveBeenCalledTimes(1);
    const secondRequest = fixture.requests[1];
    if (!secondRequest) throw new Error("Expected the continuation request.");
    expect(firstToolResult(secondRequest.body).result).toMatchObject({
      status: "error",
      reason: "invalid_query",
      items: [],
    });
  });

  it("stops after a real source withdrawal invalidates the tool view", async () => {
    const fixture = await createTurnHostFixture();
    fixture.hostOptions.leaseDurationMs = 60_000;
    const withdrawnCanary = `WITHDRAWN_TOOL_SOURCE_${randomUUID()}`;
    const source = await fixture.appendIntent(
      `Withdrawn before tool read ${withdrawnCanary}`,
    );
    const trigger = await fixture.appendIntent(
      `Search after source withdrawal ${randomUUID()}`,
    );
    const { continuationPlanner } = configureTwoAttemptToolHost(fixture);
    const callId = `call_private_runtime_${randomUUID()}`;
    fixture.setFetchResponder(async ({ callIndex }) => {
      if (callIndex === 1) {
        const model = await readPrivateContextAuthorityUsing(
          connection.database,
          {
            fixtureNamespace: fixture.fixtureNamespace,
            ownerUserId: fixture.principalId,
            threadId: fixture.thread.id,
          },
        );
        const message = model.messages.find(
          ({ id }) => id === source.human.messageId,
        );
        if (!message) throw new Error("Expected the source row to withdraw.");
        await fixture.getConversationReader().withdrawMessageFutureUse(
          fixture.principalId,
          message.id,
          {
            effectPreviewVersion:
              privateFutureUseWithdrawalEffectPreviewVersion,
            expectedThreadId: fixture.thread.id,
            expectedMessageVersion: message.version,
            expectedFutureModelUseState: "eligible",
            expectedFutureModelUseVersion: message.futureModelUseVersion,
            expectedEligibilityEpoch: model.authority.eligibilityEpoch,
          },
          `private_host_withdraw_${randomUUID()}`,
        );
        return jsonResponse(
          searchHistoryToolResponse(
            fixture.wire.profile.requestedModel,
            `resp_private_runtime_withdraw_${callIndex}`,
            callId,
            "withdrawn before tool read",
          ),
        );
      }
      return jsonResponse(
        successfulResponse(
          fixture.wire.profile.requestedModel,
          "The fresh human turn uses only the current authorized context.",
          `resp_private_runtime_withdraw_${callIndex}`,
        ),
      );
    });

    const result = await fixture.createHost().run({
      admission: trigger.admission,
      workerId: `private-host-worker-${randomUUID()}`,
      safetyIdentifier: `private-host-safety-${randomUUID()}`,
    });
    expect(result).toMatchObject({
      status: "not_completed",
      operationId: trigger.admission.operationId,
      stage: "loop",
      providerOutcomeKind: "tool_continuation",
    });
    if (result.status !== "not_completed") {
      throw new Error("Expected the stale tool frame to stop.");
    }
    expect(["source_stale", "scope_not_available"]).toContain(result.reason);
    expect(fixture.fetch).toHaveBeenCalledTimes(1);
    expect(continuationPlanner).not.toHaveBeenCalled();
    const rows = await fixture.nativeRows(trigger.admission.operationId);
    expect(rows.attempts).toHaveLength(1);
    expect(rows.publications).toHaveLength(0);
    const oldEvidenceBeforeNextHuman = await readPrivateRuntimeRecoveryEvidence(
      fixture,
      trigger.admission.operationId,
    );
    expect(oldEvidenceBeforeNextHuman.attempt).toMatchObject({
      status: "found",
      receipt: {
        firstTerminal: {
          sequence: 1,
          kind: "result",
          payload: { source: "provider", outcomeKind: "tool_continuation" },
        },
        nativeState: {
          providerOutcome: "runtime_known",
          validationOutcome: "validated",
          publicationOutcome: "withheld",
        },
        publicationBinding: null,
      },
    });
    const [liveLease] = await connection.database
      .select({
        active: sql<boolean>`${privateRuntimeOperations.leaseExpiresAt} > clock_timestamp()`,
      })
      .from(privateRuntimeOperations)
      .where(
        and(
          eq(
            privateRuntimeOperations.fixtureNamespace,
            fixture.fixtureNamespace,
          ),
          eq(
            privateRuntimeOperations.operationId,
            trigger.admission.operationId,
          ),
        ),
      );
    expect(liveLease?.active).toBe(true);

    const newHumanText = `Fresh human after source withdrawal ${randomUUID()}`;
    const newIntent = await fixture.appendIntent(newHumanText);
    const newResult = await fixture.createHost().run({
      admission: newIntent.admission,
      workerId: `private-host-withdraw-tool-next-${randomUUID()}`,
      safetyIdentifier: `private-host-withdraw-tool-next-safety-${randomUUID()}`,
    });
    expect(newResult).toMatchObject({
      status: "published",
      operationId: newIntent.admission.operationId,
    });
    expect(fixture.fetch).toHaveBeenCalledTimes(2);
    const freshRequest = fixture.requests[1];
    if (!freshRequest) throw new Error("Expected the fresh human request.");
    expect(freshRequest.body).toContain(newHumanText);
    expect(freshRequest.body).not.toContain(withdrawnCanary);

    const oldEvidenceAfterNextHuman = await readPrivateRuntimeRecoveryEvidence(
      fixture,
      trigger.admission.operationId,
    );
    expect(oldEvidenceAfterNextHuman.operation).toMatchObject({
      state: "cancelled",
      fence: oldEvidenceBeforeNextHuman.operation?.fence,
      workerId: oldEvidenceBeforeNextHuman.operation?.workerId,
      leaseExpiresAt: oldEvidenceBeforeNextHuman.operation?.leaseExpiresAt,
    });
    expect(oldEvidenceAfterNextHuman.run).toMatchObject({
      status: "withheld",
      failureKind: "context_revoked",
    });
    expect(oldEvidenceAfterNextHuman.attempt).toEqual(
      oldEvidenceBeforeNextHuman.attempt,
    );
    expect(oldEvidenceAfterNextHuman.native).toEqual(
      oldEvidenceBeforeNextHuman.native,
    );
    expect(oldEvidenceAfterNextHuman.reservation).toEqual(
      oldEvidenceBeforeNextHuman.reservation,
    );
    expect(oldEvidenceAfterNextHuman.native.publications).toEqual([]);

    const canonicalReplies = await connection.database
      .select({
        modelRunId: privateMessages.modelRunId,
        content: privateMessages.content,
      })
      .from(privateMessages)
      .where(
        and(
          eq(privateMessages.fixtureNamespace, fixture.fixtureNamespace),
          eq(privateMessages.ownerUserId, fixture.principalId),
          eq(privateMessages.threadId, fixture.thread.id),
          eq(privateMessages.authorType, "private_ai"),
        ),
      );
    expect(canonicalReplies).toEqual([
      {
        modelRunId: newIntent.admission.operationId,
        content: expect.not.stringContaining(withdrawnCanary),
      },
    ]);
  });

  it("rechecks the live lease at continuation B1 after the tool result", async () => {
    const fixture = await createTurnHostFixture();
    const intent = await fixture.appendIntent(`Lease stop ${randomUUID()}`);
    const { continuationPlanner } = configureTwoAttemptToolHost(fixture);
    continuationPlanner.mockImplementation(async ({ turn }) => {
      await connection.database
        .update(privateRuntimeOperations)
        .set({ leaseExpiresAt: new Date("2000-01-01T00:00:00.000Z") })
        .where(
          and(
            eq(
              privateRuntimeOperations.fixtureNamespace,
              fixture.fixtureNamespace,
            ),
            eq(privateRuntimeOperations.operationId, turn.operationId),
          ),
        );
      return {
        status: "ready",
        worstCase: {
          inputTokens: 7_000,
          outputTokens: fixture.wire.profile.maxOutputTokens,
          nanoUsd: 50_000,
        },
        availability: {
          gateId: fixture.availability.gateId,
          revision: fixture.availability.revision,
        },
        semantic: {
          breakerId: fixture.semantic.breakerId,
          revision: fixture.semantic.revision,
        },
      };
    });
    fixture.setFetchResponder(({ callIndex }) =>
      jsonResponse(
        callIndex === 1
          ? searchHistoryToolResponse(
              fixture.wire.profile.requestedModel,
              `resp_private_runtime_lease_${callIndex}`,
              `call_private_runtime_${randomUUID()}`,
              "lease stop",
            )
          : successfulResponse(
              fixture.wire.profile.requestedModel,
              "This response must not be requested.",
              `resp_private_runtime_lease_${callIndex}`,
            ),
      ),
    );

    const result = await fixture.createHost().run({
      admission: intent.admission,
      workerId: `private-host-worker-${randomUUID()}`,
      safetyIdentifier: `private-host-safety-${randomUUID()}`,
    });
    expect(result).toMatchObject({
      status: "not_completed",
      stage: "dispatch",
      reason: "denied",
      attemptId: expect.any(String),
      providerOutcomeKind: "tool_continuation",
    });
    expect(fixture.fetch).toHaveBeenCalledTimes(1);
    expect(continuationPlanner).toHaveBeenCalledTimes(1);
    const latest = await fixture.attemptService.readLatest({
      operationId: intent.admission.operationId,
    });
    expect(latest).toMatchObject({
      status: "found",
      receipt: {
        firstTerminal: {
          payload: { outcomeKind: "tool_continuation" },
        },
      },
    });
    expect(
      (await fixture.nativeRows(intent.admission.operationId)).attempts,
    ).toHaveLength(1);
  });

  it("recovers an expired budget-denied tool continuation before the next human turn", async () => {
    const fixture = await createTurnHostFixture();
    fixture.hostOptions.leaseDurationMs = 1_000;
    const intent = await fixture.appendIntent(
      `Reservation stop ${randomUUID()}`,
    );
    const { continuationPlanner } = configureReservationDeniedToolHost(
      fixture,
      "reservation stop",
    );
    const runInput = {
      admission: intent.admission,
      workerId: `private-host-worker-${randomUUID()}`,
      safetyIdentifier: `private-host-safety-${randomUUID()}`,
    };
    const ownedStopPause = createPrivateRuntimeExecutionReconcilePause(
      intent.admission.operationId,
    );
    let result: PrivateRuntimeTurnHostResult | null = null;
    let hostFailure: unknown;
    let beforeRecovery: Awaited<
      ReturnType<typeof readPrivateRuntimeRecoveryEvidence>
    > | null = null;
    const hostRun = fixture
      .createHost()
      .run(runInput)
      .then(
        (hostResult) => {
          result = hostResult;
        },
        (error: unknown) => {
          hostFailure = error;
        },
      );
    try {
      await ownedStopPause.waitUntilEntered();
      await waitForPrivateRuntimeLeaseExpiry(
        fixture,
        intent.admission.operationId,
      );
      beforeRecovery = await readPrivateRuntimeRecoveryEvidence(
        fixture,
        intent.admission.operationId,
      );
      if (
        !beforeRecovery.operation ||
        !beforeRecovery.head ||
        !beforeRecovery.run ||
        !beforeRecovery.reservation
      ) {
        throw new Error("Expected the pending expired tool-tail state.");
      }
      expect(beforeRecovery.operation.state).toBe("effect_pending");
      expect(beforeRecovery.run).toMatchObject({
        status: "withheld",
        failureKind: "pending_execution",
        completedAt: null,
      });
    } finally {
      ownedStopPause.release();
      ownedStopPause.restore();
      await hostRun;
    }
    if (hostFailure !== undefined) throw hostFailure;
    if (result === null || beforeRecovery === null) {
      throw new Error("Expected the expired tool continuation result.");
    }
    expect(result).toMatchObject({
      status: "not_completed",
      stage: "dispatch",
      reason: "denied",
      providerOutcomeKind: "tool_continuation",
    });
    expect(fixture.fetch).toHaveBeenCalledTimes(1);
    const registration = await fixture.operationService.read({
      operationId: intent.admission.operationId,
    });
    expect(registration.status).toBe("found");
    if (registration.status !== "found") {
      throw new Error("Expected the original reservation registration.");
    }
    const [reservation] = await connection.database
      .select()
      .from(providerBudgetReservations)
      .where(
        and(
          eq(
            providerBudgetReservations.fixtureNamespace,
            fixture.fixtureNamespace,
          ),
          eq(providerBudgetReservations.graphId, registration.receipt.graphId),
        ),
      )
      .limit(1);
    expect(reservation).toMatchObject({
      revision: 2,
      committedInputTokens: 7_000,
      committedOutputTokens: fixture.wire.profile.maxOutputTokens,
      committedNanoUsd: 50_000,
      reservedInputTokens: 14_000,
    });
    expect(
      (await fixture.nativeRows(intent.admission.operationId)).attempts,
    ).toHaveLength(1);

    const nodeBindings = await connection.database
      .select({
        nodeId: providerRuntimeNodeBindings.nodeId,
        ordinal: providerRuntimeNodeBindings.ordinal,
      })
      .from(providerRuntimeNodeBindings)
      .where(
        and(
          eq(
            providerRuntimeNodeBindings.fixtureNamespace,
            fixture.fixtureNamespace,
          ),
          eq(providerRuntimeNodeBindings.graphId, registration.receipt.graphId),
        ),
      )
      .orderBy(asc(providerRuntimeNodeBindings.ordinal));
    expect(nodeBindings.map(({ ordinal }) => ordinal)).toEqual([1, 2]);
    const tailNode = nodeBindings[1];
    if (!tailNode) {
      throw new Error("Expected the unattempted continuation node.");
    }
    const [tailExposureBeforeRecovery] = await connection.database
      .select({ attemptId: providerExposureAttempts.attemptId })
      .from(providerExposureAttempts)
      .where(
        and(
          eq(providerExposureAttempts.graphId, registration.receipt.graphId),
          eq(providerExposureAttempts.nodeId, tailNode.nodeId),
        ),
      )
      .limit(1);
    expect(tailExposureBeforeRecovery).toBeUndefined();

    const newHumanText = `Human after expired tool stop ${randomUUID()}`;
    const newIntent = await fixture.appendIntent(newHumanText);
    const newResult = await fixture.createHost().run({
      admission: newIntent.admission,
      workerId: `private-host-after-expired-tool-stop-${randomUUID()}`,
      safetyIdentifier: `private-host-after-expired-tool-stop-safety-${randomUUID()}`,
    });
    expect(newResult).toMatchObject({
      status: "published",
      operationId: newIntent.admission.operationId,
    });
    expect(continuationPlanner).toHaveBeenCalledTimes(1);
    expect(fixture.fetch).toHaveBeenCalledTimes(2);
    const newRequest = fixture.requests[1];
    if (!newRequest) throw new Error("Expected the next human request.");
    expect(newRequest.body).toContain(newHumanText);

    const afterRecovery = await readPrivateRuntimeRecoveryEvidence(
      fixture,
      intent.admission.operationId,
    );
    expect(afterRecovery.operation).toMatchObject({
      state: "failed",
      fence: beforeRecovery.operation.fence,
      workerId: beforeRecovery.operation.workerId,
      leaseExpiresAt: beforeRecovery.operation.leaseExpiresAt,
    });
    expect(afterRecovery.head?.fence).toBeGreaterThan(
      beforeRecovery.head.fence,
    );
    expect(afterRecovery.run).toMatchObject({
      status: "withheld",
      failureKind: "runtime_interrupted",
      inputManifestHash: beforeRecovery.run.inputManifestHash,
    });
    expect(afterRecovery.reservation).toEqual(beforeRecovery.reservation);
    expect(afterRecovery.attempt).toEqual(beforeRecovery.attempt);
    expect(afterRecovery.native).toEqual(beforeRecovery.native);
    expect(afterRecovery.native.publications).toEqual([]);
    const rowsAfterRecovery = await fixture.nativeRows(
      intent.admission.operationId,
    );
    expect(rowsAfterRecovery.attempts).toHaveLength(1);

    const oldReplay = await fixture.createHost().run({
      admission: intent.admission,
      workerId: `private-host-old-tool-replay-${randomUUID()}`,
      safetyIdentifier: `private-host-old-tool-replay-safety-${randomUUID()}`,
    });
    expect(oldReplay).toMatchObject({
      status: "not_completed",
      operationId: intent.admission.operationId,
      stage: "recovery",
      reason: "runtime_interrupted",
      providerOutcomeKind: "tool_continuation",
    });
    expect(fixture.fetch).toHaveBeenCalledTimes(2);
    const afterOldReplay = await readPrivateRuntimeRecoveryEvidence(
      fixture,
      intent.admission.operationId,
    );
    expect(afterOldReplay).toEqual(afterRecovery);
  });

  it("cancels a live budget-denied tool successor after source withdrawal", async () => {
    const fixture = await createTurnHostFixture();
    fixture.hostOptions.leaseDurationMs = 60_000;
    const withdrawnCanary = `WITHDRAWN_BUDGET_TOOL_${randomUUID()}`;
    const oldIntent = await fixture.appendIntent(
      `Budget-denied tool intent ${withdrawnCanary}`,
    );
    const { continuationPlanner } = configureReservationDeniedToolHost(
      fixture,
      withdrawnCanary,
    );
    const oldRunInput = {
      admission: oldIntent.admission,
      workerId: `private-host-budget-tool-withdraw-${randomUUID()}`,
      safetyIdentifier: `private-host-budget-tool-withdraw-safety-${randomUUID()}`,
    };
    const ownerStopPause = createPrivateRuntimeExecutionReconcilePause(
      oldIntent.admission.operationId,
    );
    let oldResult: PrivateRuntimeTurnHostResult | null = null;
    let oldHostFailure: unknown;
    const oldHostRun = fixture
      .createHost()
      .run(oldRunInput)
      .then(
        (result) => {
          oldResult = result;
        },
        (error: unknown) => {
          oldHostFailure = error;
        },
      );
    let beforeWithdrawal: Awaited<
      ReturnType<typeof readPrivateRuntimeRecoveryEvidence>
    > | null = null;
    try {
      await ownerStopPause.waitUntilEntered();
      beforeWithdrawal = await readPrivateRuntimeRecoveryEvidence(
        fixture,
        oldIntent.admission.operationId,
      );
      expect(beforeWithdrawal.operation).toMatchObject({
        state: "effect_pending",
      });
      expect(beforeWithdrawal.attempt).toMatchObject({
        status: "found",
        receipt: {
          firstTerminal: {
            sequence: 1,
            kind: "result",
            payload: {
              source: "provider",
              outcomeKind: "tool_continuation",
            },
          },
          nativeState: {
            providerOutcome: "runtime_known",
            validationOutcome: "validated",
            publicationOutcome: "withheld",
          },
          publicationBinding: null,
        },
      });
      expect(beforeWithdrawal.reservation).toBeDefined();

      const model = await readPrivateContextAuthorityUsing(
        connection.database,
        {
          fixtureNamespace: fixture.fixtureNamespace,
          ownerUserId: fixture.principalId,
          threadId: fixture.thread.id,
        },
      );
      const source = model.messages.find(
        ({ id }) => id === oldIntent.human.messageId,
      );
      if (!source) throw new Error("Expected the old tool-trigger source.");
      const withdrawal = await fixture
        .getConversationReader()
        .withdrawMessageFutureUse(
          fixture.principalId,
          source.id,
          {
            effectPreviewVersion:
              privateFutureUseWithdrawalEffectPreviewVersion,
            expectedThreadId: fixture.thread.id,
            expectedMessageVersion: source.version,
            expectedFutureModelUseState: "eligible",
            expectedFutureModelUseVersion: source.futureModelUseVersion,
            expectedEligibilityEpoch: model.authority.eligibilityEpoch,
          },
          `private_host_withdraw_budget_tool_${randomUUID()}`,
        );
      expect(withdrawal).toMatchObject({
        receipt: { commandType: "private_message.withdraw_future_use" },
      });
    } finally {
      ownerStopPause.release();
      ownerStopPause.restore();
      await oldHostRun;
    }
    if (oldHostFailure !== undefined) throw oldHostFailure;
    if (oldResult === null || beforeWithdrawal === null) {
      throw new Error("Expected the paid tool stop and source withdrawal.");
    }
    expect(oldResult).toMatchObject({
      status: "not_completed",
      operationId: oldIntent.admission.operationId,
      stage: "dispatch",
      reason: "denied",
      providerOutcomeKind: "tool_continuation",
    });
    expect(fixture.fetch).toHaveBeenCalledTimes(1);
    expect(continuationPlanner).toHaveBeenCalledTimes(1);

    const registration = await fixture.operationService.read({
      operationId: oldIntent.admission.operationId,
    });
    expect(registration.status).toBe("found");
    if (registration.status !== "found") {
      throw new Error("Expected the blocked tool operation registration.");
    }
    const nodeBindings = await connection.database
      .select({
        nodeId: providerRuntimeNodeBindings.nodeId,
        ordinal: providerRuntimeNodeBindings.ordinal,
      })
      .from(providerRuntimeNodeBindings)
      .where(
        and(
          eq(
            providerRuntimeNodeBindings.fixtureNamespace,
            fixture.fixtureNamespace,
          ),
          eq(providerRuntimeNodeBindings.graphId, registration.receipt.graphId),
        ),
      )
      .orderBy(asc(providerRuntimeNodeBindings.ordinal));
    expect(nodeBindings.map(({ ordinal }) => ordinal)).toEqual([1, 2]);
    const tailNode = nodeBindings[1];
    if (!tailNode) throw new Error("Expected the unattempted tool successor.");
    const [tailExposure] = await connection.database
      .select({ attemptId: providerExposureAttempts.attemptId })
      .from(providerExposureAttempts)
      .where(
        and(
          eq(providerExposureAttempts.graphId, registration.receipt.graphId),
          eq(providerExposureAttempts.nodeId, tailNode.nodeId),
        ),
      )
      .limit(1);
    expect(tailExposure).toBeUndefined();

    const newHumanText = `Fresh human after tool-source withdrawal ${randomUUID()}`;
    const newIntent = await fixture.appendIntent(newHumanText);
    const [liveLease] = await connection.database
      .select({
        active: sql<boolean>`${privateRuntimeOperations.leaseExpiresAt} > clock_timestamp()`,
      })
      .from(privateRuntimeOperations)
      .where(
        and(
          eq(
            privateRuntimeOperations.fixtureNamespace,
            fixture.fixtureNamespace,
          ),
          eq(
            privateRuntimeOperations.operationId,
            oldIntent.admission.operationId,
          ),
        ),
      );
    expect(liveLease?.active).toBe(true);

    const newResult = await fixture.createHost().run({
      admission: newIntent.admission,
      workerId: `private-host-after-budget-tool-withdraw-${randomUUID()}`,
      safetyIdentifier: `private-host-after-budget-tool-withdraw-safety-${randomUUID()}`,
    });
    expect(newResult).toMatchObject({
      status: "published",
      operationId: newIntent.admission.operationId,
    });
    expect(fixture.fetch).toHaveBeenCalledTimes(2);
    const newRequest = fixture.requests[1];
    if (!newRequest) throw new Error("Expected the fresh human request.");
    expect(newRequest.body).toContain(newHumanText);
    expect(newRequest.body).not.toContain(withdrawnCanary);

    const afterNewHuman = await readPrivateRuntimeRecoveryEvidence(
      fixture,
      oldIntent.admission.operationId,
    );
    expect(afterNewHuman.operation).toMatchObject({
      state: "cancelled",
      fence: beforeWithdrawal.operation?.fence,
      workerId: beforeWithdrawal.operation?.workerId,
      leaseExpiresAt: beforeWithdrawal.operation?.leaseExpiresAt,
    });
    expect(afterNewHuman.run).toMatchObject({
      status: "withheld",
      failureKind: "context_revoked",
      inputManifestHash: beforeWithdrawal.run?.inputManifestHash,
    });
    expect(afterNewHuman.attempt).toEqual(beforeWithdrawal.attempt);
    expect(afterNewHuman.native).toEqual(beforeWithdrawal.native);
    expect(afterNewHuman.native.publications).toEqual([]);
    expect(afterNewHuman.reservation).toEqual(beforeWithdrawal.reservation);
    expect(
      (await fixture.nativeRows(oldIntent.admission.operationId)).attempts,
    ).toHaveLength(1);
    const [tailExposureAfter] = await connection.database
      .select({ attemptId: providerExposureAttempts.attemptId })
      .from(providerExposureAttempts)
      .where(
        and(
          eq(providerExposureAttempts.graphId, registration.receipt.graphId),
          eq(providerExposureAttempts.nodeId, tailNode.nodeId),
        ),
      )
      .limit(1);
    expect(tailExposureAfter).toBeUndefined();

    const oldReplay = await createPrivateRuntimeExecutionStore({
      database: connection.database,
      fixtureNamespace: fixture.fixtureNamespace,
      leaseDurationMs: 60_000,
    }).reconcileOperation({
      principalId: fixture.principalId,
      threadId: fixture.thread.id,
      operationId: oldIntent.admission.operationId,
    });
    expect(oldReplay).toEqual({
      status: "replayed",
      operationId: oldIntent.admission.operationId,
      failureKind: "context_revoked",
    });
    expect(
      await readPrivateRuntimeRecoveryEvidence(
        fixture,
        oldIntent.admission.operationId,
      ),
    ).toEqual(afterNewHuman);
    expect(fixture.fetch).toHaveBeenCalledTimes(2);
  });

  it("finalizes an unknown second dispatch from the actual tail without resending", async () => {
    const fixture = await createTurnHostFixture();
    fixture.hostOptions.leaseDurationMs = 1_000;
    const intent = await fixture.appendIntent(`Unknown tail ${randomUUID()}`);
    configureTwoAttemptToolHost(fixture);
    fixture.setFetchResponder(({ callIndex }) => {
      if (callIndex === 1) {
        return jsonResponse(
          searchHistoryToolResponse(
            fixture.wire.profile.requestedModel,
            `resp_private_runtime_unknown_${callIndex}`,
            `call_private_runtime_${randomUUID()}`,
            "unknown tail",
          ),
        );
      }
      throw new TypeError("Synthetic connection loss after request dispatch.");
    });
    const runInput = {
      admission: intent.admission,
      workerId: `private-host-worker-${randomUUID()}`,
      safetyIdentifier: `private-host-safety-${randomUUID()}`,
    };
    const ownerProofCapture = createPrivateRuntimeExecutionReconcilePause(
      intent.admission.operationId,
      false,
    );
    let result: PrivateRuntimeTurnHostResult;
    try {
      result = await fixture.createHost().run(runInput);
    } finally {
      ownerProofCapture.restore();
    }
    expect(result).toMatchObject({
      status: "not_completed",
      operationId: intent.admission.operationId,
      stage: "loop",
      providerOutcomeKind: "outcome_unknown",
    });
    if (result.status !== "not_completed") {
      throw new Error("Expected the second attempt to remain unknown.");
    }
    const ownerProofInput = ownerProofCapture.input();
    if (!ownerProofInput?.ownedContinuationStop) {
      throw new Error("Expected the host to relinquish its live owner claim.");
    }
    expect(ownerProofInput.ownedContinuationStop).toMatchObject({
      workerId: runInput.workerId,
      turn: { operationId: intent.admission.operationId },
    });
    expect(ownerProofCapture.result()).toEqual({ status: "not_ready" });
    expect(fixture.fetch).toHaveBeenCalledTimes(2);
    const latest = await fixture.attemptService.readLatest({
      operationId: intent.admission.operationId,
    });
    expect(latest.status).toBe("found");
    if (latest.status !== "found") {
      throw new Error("Expected native recovery to read the graph tail.");
    }
    const secondRequest = fixture.requests[1];
    if (!secondRequest) throw new Error("Expected the second SDK request.");
    expect(secondRequest.clientRequestId).toBe(
      latest.receipt.admission.clientRequestId,
    );
    expect(result.attemptId).toBe(latest.receipt.admission.attemptId);
    expect(latest.receipt.admission.ordinal).toBe(2);
    expect(latest.receipt.firstTerminal?.payload).toMatchObject({
      outcomeKind: "outcome_unknown",
    });
    expect(
      (await fixture.nativeRows(intent.admission.operationId)).publications,
    ).toHaveLength(0);

    const replay = await fixture.createHost().run(runInput);
    expect(replay).toMatchObject({
      status: "not_completed",
      stage: "recovery",
      reason: "existing_registration",
      attemptId: latest.receipt.admission.attemptId,
      providerOutcomeKind: "outcome_unknown",
    });
    expect(fixture.fetch).toHaveBeenCalledTimes(2);

    const graph = (await fixture.nativeRows(intent.admission.operationId))
      .graphs[0];
    if (!graph) throw new Error("Expected the unknown tail graph.");
    const nodeBindings = await connection.database
      .select({
        nodeId: providerRuntimeNodeBindings.nodeId,
        ordinal: providerRuntimeNodeBindings.ordinal,
      })
      .from(providerRuntimeNodeBindings)
      .where(
        and(
          eq(
            providerRuntimeNodeBindings.fixtureNamespace,
            fixture.fixtureNamespace,
          ),
          eq(providerRuntimeNodeBindings.graphId, graph.graphId),
        ),
      )
      .orderBy(asc(providerRuntimeNodeBindings.ordinal));
    expect(nodeBindings.map(({ ordinal }) => ordinal)).toEqual([1, 2]);
    const tailNode = nodeBindings[1];
    if (!tailNode) throw new Error("Expected the second registered node.");
    const [tailExposure] = await connection.database
      .select({ attemptId: providerExposureAttempts.attemptId })
      .from(providerExposureAttempts)
      .where(
        and(
          eq(providerExposureAttempts.graphId, graph.graphId),
          eq(providerExposureAttempts.nodeId, tailNode.nodeId),
        ),
      )
      .limit(1);
    expect(tailExposure?.attemptId).toBe(latest.receipt.admission.attemptId);

    await waitForPrivateRuntimeLeaseExpiry(
      fixture,
      intent.admission.operationId,
    );
    const beforeRecovery = await readPrivateRuntimeRecoveryEvidence(
      fixture,
      intent.admission.operationId,
    );
    if (
      !beforeRecovery.operation ||
      !beforeRecovery.head ||
      !beforeRecovery.run ||
      !beforeRecovery.reservation
    ) {
      throw new Error("Expected the pending unknown-tail state.");
    }
    const recovery = await createPrivateRuntimeExecutionStore({
      database: connection.database,
      fixtureNamespace: fixture.fixtureNamespace,
      leaseDurationMs: 60_000,
    }).reconcileOperation({
      principalId: fixture.principalId,
      threadId: fixture.thread.id,
      operationId: intent.admission.operationId,
    });
    expect(recovery).toEqual({
      status: "finalized",
      operationId: intent.admission.operationId,
      failureKind: "delivery_unknown",
    });
    const afterRecovery = await readPrivateRuntimeRecoveryEvidence(
      fixture,
      intent.admission.operationId,
    );
    expect(afterRecovery.operation).toMatchObject({
      state: "failed",
      workerId: beforeRecovery.operation.workerId,
      fence: beforeRecovery.operation.fence,
    });
    expect(afterRecovery.head?.fence).toBe(beforeRecovery.head.fence + 1n);
    expect(afterRecovery.run).toMatchObject({
      status: "withheld",
      failureKind: "delivery_unknown",
      inputManifestHash: beforeRecovery.run.inputManifestHash,
      startedAt: beforeRecovery.run.startedAt,
    });
    expect(afterRecovery.run?.completedAt).toEqual(
      afterRecovery.operation?.updatedAt,
    );
    expect(afterRecovery.reservation).toEqual(beforeRecovery.reservation);
    expect(afterRecovery.attempt).toEqual(beforeRecovery.attempt);
    expect(afterRecovery.native.attempts).toEqual(
      beforeRecovery.native.attempts,
    );
    expect(afterRecovery.native.publications).toEqual([]);
    const finalizedReplay = await createPrivateRuntimeExecutionStore({
      database: connection.database,
      fixtureNamespace: fixture.fixtureNamespace,
      leaseDurationMs: 60_000,
    }).reconcileOperation({
      principalId: fixture.principalId,
      threadId: fixture.thread.id,
      operationId: intent.admission.operationId,
    });
    expect(finalizedReplay).toEqual({
      status: "replayed",
      operationId: intent.admission.operationId,
      failureKind: "delivery_unknown",
    });
    const afterReplay = await readPrivateRuntimeRecoveryEvidence(
      fixture,
      intent.admission.operationId,
    );
    expect(afterReplay.operation).toEqual(afterRecovery.operation);
    expect(afterReplay.head).toEqual(afterRecovery.head);
    expect(afterReplay.run).toEqual(afterRecovery.run);
    expect(afterReplay.reservation).toEqual(afterRecovery.reservation);
    expect(afterReplay.attempt).toEqual(afterRecovery.attempt);
    expect(afterReplay.native).toEqual(afterRecovery.native);
    expect(fixture.fetch).toHaveBeenCalledTimes(2);
  });

  it("stops revision mismatches before admission and unavailable plans before Provider registration", async () => {
    const fixture = await createTurnHostFixture();
    const intent = await fixture.appendIntent(`Policy stop ${randomUUID()}`);
    const host = fixture.createHost();
    const runInput = {
      admission: intent.admission,
      workerId: `private-host-worker-${randomUUID()}`,
      safetyIdentifier: `private-host-safety-${randomUUID()}`,
    };

    const runtimeMismatch = await host.run({
      ...runInput,
      admission: { ...intent.admission, runtimeRevision: "runtime-mismatch" },
    });
    const policyMismatch = await host.run({
      ...runInput,
      admission: { ...intent.admission, policyRevision: "policy-mismatch" },
    });
    expect(runtimeMismatch).toMatchObject({
      status: "not_completed",
      operationId: intent.admission.operationId,
      stage: "input",
      reason: "invalid_input",
    });
    expect(policyMismatch).toMatchObject({
      status: "not_completed",
      operationId: intent.admission.operationId,
      stage: "input",
      reason: "invalid_input",
    });
    expect(await fixture.nativeRows(intent.admission.operationId)).toEqual({
      operations: [],
      graphs: [],
      attempts: [],
      publications: [],
    });
    expect(fixture.countInput).not.toHaveBeenCalled();
    expect(fixture.prepareProviderPlan).not.toHaveBeenCalled();
    expect(fixture.fetch).not.toHaveBeenCalled();

    fixture.setPlanResponder(() => ({ status: "unavailable" }));
    const unavailablePlan = await host.run(runInput);
    expect(unavailablePlan).toMatchObject({
      status: "not_completed",
      operationId: intent.admission.operationId,
      stage: "policy",
      reason: "unavailable",
    });
    const afterUnavailablePlan = await fixture.nativeRows(
      intent.admission.operationId,
    );
    expect(afterUnavailablePlan.operations).toHaveLength(1);
    expect(afterUnavailablePlan.graphs).toHaveLength(0);
    expect(afterUnavailablePlan.attempts).toHaveLength(0);
    expect(afterUnavailablePlan.publications).toHaveLength(0);
    expect(fixture.countInput).toHaveBeenCalledTimes(1);
    expect(fixture.prepareProviderPlan).toHaveBeenCalledTimes(1);
    expect(fixture.fetch).not.toHaveBeenCalled();
  });

  it("persists an SDK refusal as the first terminal result and replays without resending", async () => {
    const fixture = await createTurnHostFixture();
    fixture.hostOptions.leaseDurationMs = 60_000;
    const intent = await fixture.appendIntent(`Refusal intent ${randomUUID()}`);
    fixture.setFetchResponder(({ callIndex }) => {
      if (callIndex === 1) {
        return jsonResponse(
          refusalResponse(
            fixture.wire.profile.requestedModel,
            `resp_private_runtime_refusal_${callIndex}`,
          ),
        );
      }
      return jsonResponse(
        successfulResponse(
          fixture.wire.profile.requestedModel,
          "A fresh human turn succeeds after the known refusal.",
          `resp_private_runtime_refusal_${callIndex}`,
        ),
      );
    });

    const result = await fixture.createHost().run({
      admission: intent.admission,
      workerId: `private-host-worker-${randomUUID()}`,
      safetyIdentifier: `private-host-safety-${randomUUID()}`,
    });
    expect(result).toMatchObject({
      status: "not_completed",
      operationId: intent.admission.operationId,
      stage: "loop",
      reason: "provider_refusal",
      providerOutcomeKind: "failed_known",
    });
    if (result.status !== "not_completed") {
      throw new Error("Expected the SDK refusal to remain not completed.");
    }
    expect(result.attemptId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(fixture.fetch).toHaveBeenCalledTimes(1);

    const registration = await fixture.operationService.read({
      operationId: intent.admission.operationId,
    });
    expect(registration.status).toBe("found");
    if (registration.status !== "found") {
      throw new Error("Expected the native operation registration.");
    }
    const attempt = await fixture.attemptService.read({
      operationId: intent.admission.operationId,
      nodeId: registration.receipt.firstNode.nodeId,
    });
    expect(attempt).toMatchObject({
      status: "found",
      receipt: {
        attemptId: result.attemptId,
        nativeState: {
          providerOutcome: "runtime_known",
          validationOutcome: "rejected",
          publicationOutcome: "withheld",
        },
        firstTerminal: {
          sequence: 1,
          kind: "result",
          payload: {
            source: "provider",
            outcomeKind: "failed_known",
            reason: "provider_refusal",
          },
        },
      },
    });
    const refusalReadback = await fixture
      .getConversationReader()
      .getThreadPage(fixture.principalId, fixture.thread.id);
    expect(
      refusalReadback.messages.filter(
        ({ authorType }) => authorType === "private_ai",
      ),
    ).toHaveLength(0);

    const [liveLease] = await connection.database
      .select({
        active: sql<boolean>`${privateRuntimeOperations.leaseExpiresAt} > clock_timestamp()`,
      })
      .from(privateRuntimeOperations)
      .where(
        and(
          eq(
            privateRuntimeOperations.fixtureNamespace,
            fixture.fixtureNamespace,
          ),
          eq(
            privateRuntimeOperations.operationId,
            intent.admission.operationId,
          ),
        ),
      );
    expect(liveLease?.active).toBe(true);
    const refusalEvidence = await readPrivateRuntimeRecoveryEvidence(
      fixture,
      intent.admission.operationId,
    );

    const newHumanText = `Human after refusal ${randomUUID()}`;
    const newIntent = await fixture.appendIntent(newHumanText);
    const newResult = await fixture.createHost().run({
      admission: newIntent.admission,
      workerId: `private-host-after-refusal-${randomUUID()}`,
      safetyIdentifier: `private-host-after-refusal-safety-${randomUUID()}`,
    });
    expect(newResult).toMatchObject({
      status: "published",
      operationId: newIntent.admission.operationId,
    });
    expect(fixture.fetch).toHaveBeenCalledTimes(2);
    const newRequest = fixture.requests[1];
    if (!newRequest) throw new Error("Expected the fresh human request.");
    expect(newRequest.body).toContain(newHumanText);
    const refusalEvidenceAfterNextTurn =
      await readPrivateRuntimeRecoveryEvidence(
        fixture,
        intent.admission.operationId,
      );
    expect(refusalEvidenceAfterNextTurn.operation).toMatchObject({
      state: "failed",
    });
    expect(refusalEvidenceAfterNextTurn.run).toMatchObject({
      status: "withheld",
      failureKind: "provider_attempt_terminal",
    });
    expect(refusalEvidenceAfterNextTurn.attempt).toEqual(
      refusalEvidence.attempt,
    );
    expect(refusalEvidenceAfterNextTurn.native).toEqual(refusalEvidence.native);
    expect(refusalEvidenceAfterNextTurn.reservation).toEqual(
      refusalEvidence.reservation,
    );

    const replay = await fixture.createHost().run({
      admission: intent.admission,
      workerId: `private-host-replay-worker-${randomUUID()}`,
      safetyIdentifier: `private-host-safety-${randomUUID()}`,
    });
    expect(replay).toMatchObject({
      status: "not_completed",
      operationId: intent.admission.operationId,
      stage: "recovery",
      reason: "provider_attempt_terminal",
      attemptId: result.attemptId,
      providerOutcomeKind: "failed_known",
    });
    expect(fixture.prepareProviderPlan).toHaveBeenCalledTimes(2);
    expect(fixture.fetch).toHaveBeenCalledTimes(2);
  });

  it("returns the existing in-flight registration while the original Provider fetch is paused", async () => {
    const fixture = await createTurnHostFixture();
    const intent = await fixture.appendIntent(
      `In-flight intent ${randomUUID()}`,
    );
    let markFetchStarted: () => void = () => undefined;
    let releaseFetch: () => void = () => undefined;
    const fetchStarted = new Promise<void>((resolve) => {
      markFetchStarted = resolve;
    });
    const fetchRelease = new Promise<void>((resolve) => {
      releaseFetch = resolve;
    });
    fixture.setFetchResponder(async ({ callIndex }) => {
      markFetchStarted();
      await fetchRelease;
      return jsonResponse(
        successfulResponse(
          fixture.wire.profile.requestedModel,
          "The original in-flight reply is published once.",
          `resp_private_runtime_in_flight_${callIndex}`,
        ),
      );
    });

    const originalRun = fixture.createHost().run({
      admission: intent.admission,
      workerId: `private-host-worker-${randomUUID()}`,
      safetyIdentifier: `private-host-safety-${randomUUID()}`,
    });
    let barrierTimeout: ReturnType<typeof setTimeout> | undefined;
    let duplicate: unknown;
    let duplicateAttemptId: string | null = null;
    let issuedAttemptId: string | null = null;
    let barrierError: unknown;
    try {
      await Promise.race([
        fetchStarted,
        new Promise<never>((_, reject) => {
          barrierTimeout = setTimeout(
            () => reject(new Error("Provider fetch barrier was not reached.")),
            10_000,
          );
        }),
      ]);
      if (barrierTimeout) clearTimeout(barrierTimeout);

      const registration = await fixture.operationService.read({
        operationId: intent.admission.operationId,
      });
      expect(registration.status).toBe("found");
      if (registration.status !== "found") {
        throw new Error("Expected the in-flight native registration.");
      }
      const issued = await fixture.attemptService.read({
        operationId: intent.admission.operationId,
        nodeId: registration.receipt.firstNode.nodeId,
      });
      expect(issued.status).toBe("found");
      if (issued.status !== "found") {
        throw new Error("Expected the issued native attempt.");
      }
      expect(issued.receipt.firstTerminal).toBeNull();
      issuedAttemptId = issued.receipt.attemptId;

      const duplicateRun = fixture.createHost().run({
        admission: intent.admission,
        workerId: `private-host-duplicate-worker-${randomUUID()}`,
        safetyIdentifier: `private-host-safety-${randomUUID()}`,
      });
      let duplicateTimeout: ReturnType<typeof setTimeout> | undefined;
      let duplicateResult: Awaited<typeof duplicateRun>;
      try {
        duplicateResult = await Promise.race([
          duplicateRun,
          new Promise<never>((_, reject) => {
            duplicateTimeout = setTimeout(
              () =>
                reject(new Error("Duplicate host recovery did not finish.")),
              10_000,
            );
          }),
        ]);
      } finally {
        if (duplicateTimeout) clearTimeout(duplicateTimeout);
      }
      duplicate = duplicateResult;
      if (duplicateResult.status === "not_completed") {
        duplicateAttemptId = duplicateResult.attemptId;
      }
    } catch (error) {
      barrierError = error;
    } finally {
      if (barrierTimeout) clearTimeout(barrierTimeout);
      releaseFetch();
    }

    const original = await originalRun;
    if (barrierError !== undefined) throw barrierError;
    expect(duplicate).toMatchObject({
      status: "not_completed",
      operationId: intent.admission.operationId,
      stage: "recovery",
      reason: "existing_registration",
      attemptId: expect.any(String),
      providerOutcomeKind: null,
    });
    expect(duplicateAttemptId).toBe(issuedAttemptId);
    expect(original).toMatchObject({
      status: "published",
      operationId: intent.admission.operationId,
    });
    if (original.status !== "published") {
      throw new Error("Expected the original in-flight turn to publish.");
    }
    if (!duplicateAttemptId) {
      throw new Error("Expected the duplicate to report the issued attempt.");
    }
    const finalRegistration = await fixture.operationService.read({
      operationId: intent.admission.operationId,
    });
    expect(finalRegistration.status).toBe("found");
    if (finalRegistration.status !== "found") {
      throw new Error("Expected the final native operation registration.");
    }
    const finalAttempt = await fixture.attemptService.read({
      operationId: intent.admission.operationId,
      nodeId: finalRegistration.receipt.firstNode.nodeId,
    });
    expect(finalAttempt).toMatchObject({
      status: "found",
      receipt: {
        attemptId: duplicateAttemptId,
        firstTerminal: {
          sequence: 1,
          kind: "result",
          payload: { source: "provider", outcomeKind: "reply" },
        },
      },
    });
    expect(fixture.fetch).toHaveBeenCalledTimes(1);
    const nativeRows = await fixture.nativeRows(intent.admission.operationId);
    expect(nativeRows.publications).toHaveLength(1);
    const readback = await fixture
      .getConversationReader()
      .getThreadPage(fixture.principalId, fixture.thread.id);
    expect(
      readback.messages.filter(({ authorType }) => authorType === "private_ai"),
    ).toHaveLength(1);
  });

  it("recovers an expired blocking operation before publishing the queued human turn", async () => {
    const fixture = await createTurnHostFixture();
    fixture.hostOptions.leaseDurationMs = 1_000;
    const oldIntent = await fixture.appendIntent(
      `Old held turn ${randomUUID()}`,
    );
    const oldRunInput = {
      admission: oldIntent.admission,
      workerId: `private-host-old-held-${randomUUID()}`,
      safetyIdentifier: `private-host-old-held-safety-${randomUUID()}`,
    };
    let markFetchStarted: () => void = () => undefined;
    let releaseFetch: () => void = () => undefined;
    const fetchStarted = new Promise<void>((resolve) => {
      markFetchStarted = resolve;
    });
    const fetchRelease = new Promise<void>((resolve) => {
      releaseFetch = resolve;
    });
    fixture.setFetchResponder(async ({ callIndex }) => {
      if (callIndex === 1) {
        markFetchStarted();
        await fetchRelease;
        return jsonResponse(
          successfulResponse(
            fixture.wire.profile.requestedModel,
            "The expired old turn receives a late reply.",
            `resp_private_runtime_old_held_${callIndex}`,
          ),
        );
      }
      if (callIndex === 2) {
        return jsonResponse(
          successfulResponse(
            fixture.wire.profile.requestedModel,
            "The queued new human turn publishes normally.",
            `resp_private_runtime_new_queued_${callIndex}`,
          ),
        );
      }
      throw new Error("Recovery must not resend the old Provider request.");
    });

    let oldRun: Promise<PrivateRuntimeTurnHostResult> | null = null;
    let oldRunResult: PrivateRuntimeTurnHostResult | null = null;
    let failure: unknown;
    let beforeNewIntentRecovery: Awaited<
      ReturnType<typeof readPrivateRuntimeRecoveryEvidence>
    > | null = null;
    try {
      oldRun = fixture.createHost().run(oldRunInput);
      let fetchTimeout: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          fetchStarted,
          new Promise<never>((_, reject) => {
            fetchTimeout = setTimeout(
              () => reject(new Error("Old host did not enter Provider fetch.")),
              10_000,
            );
          }),
        ]);
      } finally {
        if (fetchTimeout) clearTimeout(fetchTimeout);
      }

      const oldAttempt = await fixture.attemptService.readLatest({
        operationId: oldIntent.admission.operationId,
      });
      expect(oldAttempt.status).toBe("found");
      if (oldAttempt.status !== "found") {
        throw new Error("Expected the old B1 native attempt.");
      }
      expect(oldAttempt.receipt.firstTerminal).toBeNull();
      const liveLeaseRows = await connection.database
        .select({
          active: sql<boolean>`${privateRuntimeOperations.leaseExpiresAt} > clock_timestamp()`,
        })
        .from(privateRuntimeOperations)
        .where(
          and(
            eq(
              privateRuntimeOperations.fixtureNamespace,
              fixture.fixtureNamespace,
            ),
            eq(
              privateRuntimeOperations.operationId,
              oldIntent.admission.operationId,
            ),
          ),
        )
        .limit(1);
      expect(liveLeaseRows[0]?.active).toBe(true);

      const newIntentText = `New queued human turn ${randomUUID()}`;
      const newIntent = await fixture.appendIntent(newIntentText);
      expect(newIntent.admission.operationId).not.toBe(
        oldIntent.admission.operationId,
      );
      const newRunInput = {
        admission: newIntent.admission,
        workerId: `private-host-new-queued-${randomUUID()}`,
        safetyIdentifier: `private-host-new-queued-safety-${randomUUID()}`,
      };
      const fetchesBeforeNewRun = fixture.fetch.mock.calls.length;
      const queuedWhileLeaseLive = await fixture.createHost().run(newRunInput);
      expect(queuedWhileLeaseLive).toMatchObject({
        status: "not_completed",
        operationId: newIntent.admission.operationId,
        stage: "claim",
        reason: "queued",
      });
      expect(fixture.fetch.mock.calls.length).toBe(fetchesBeforeNewRun);

      await waitForPrivateRuntimeLeaseExpiry(
        fixture,
        oldIntent.admission.operationId,
      );
      const newResult = await fixture.createHost().run(newRunInput);
      expect(newResult).toMatchObject({
        status: "published",
        operationId: newIntent.admission.operationId,
      });
      if (newResult.status !== "published") {
        throw new Error("Expected the queued new human turn to publish.");
      }
      expect(fixture.fetch.mock.calls.length).toBe(fetchesBeforeNewRun + 1);
      expect(fixture.requests).toHaveLength(fetchesBeforeNewRun + 1);
      expect(fixture.requests.at(-1)?.body).toContain(newIntentText);

      beforeNewIntentRecovery = await readPrivateRuntimeRecoveryEvidence(
        fixture,
        oldIntent.admission.operationId,
      );
      expect(beforeNewIntentRecovery.operation).toMatchObject({
        state: "failed",
      });
      expect(beforeNewIntentRecovery.run).toMatchObject({
        status: "withheld",
        failureKind: "delivery_unknown",
      });
      expect(beforeNewIntentRecovery.attempt).toMatchObject({
        status: "found",
        receipt: {
          firstTerminal: {
            sequence: 1,
            payload: {
              source: "recovery",
              reason: "recovery_without_result",
            },
          },
          nativeState: {
            providerOutcome: "delivery_unknown",
            validationOutcome: "rejected",
            publicationOutcome: "withheld",
          },
        },
      });
      expect(beforeNewIntentRecovery.native.publications).toEqual([]);

      const readback = await fixture
        .getConversationReader()
        .getThreadPage(fixture.principalId, fixture.thread.id);
      const publishedAssistantTexts = readback.messages
        .filter(({ authorType }) => authorType === "private_ai")
        .map(({ content }) => content);
      expect(publishedAssistantTexts).toEqual([
        "The queued new human turn publishes normally.",
      ]);
    } catch (error) {
      failure = error;
    } finally {
      releaseFetch();
      if (oldRun !== null) {
        try {
          oldRunResult = await oldRun;
        } catch (error) {
          if (failure === undefined) failure = error;
        }
      }
    }
    if (failure !== undefined) throw failure;

    expect(oldRunResult).toMatchObject({
      status: "not_completed",
      operationId: oldIntent.admission.operationId,
    });
    expect(fixture.fetch).toHaveBeenCalledTimes(2);
    const oldTailAfterLateReply = await fixture.attemptService.readLatest({
      operationId: oldIntent.admission.operationId,
    });
    expect(oldTailAfterLateReply).toMatchObject({
      status: "found",
      receipt: {
        firstTerminal: {
          sequence: 1,
          payload: {
            source: "recovery",
            reason: "recovery_without_result",
          },
        },
        nativeState: {
          providerOutcome: "delivery_unknown",
          validationOutcome: "rejected",
          publicationOutcome: "withheld",
        },
        publicationBinding: null,
      },
    });
    if (
      beforeNewIntentRecovery === null ||
      oldTailAfterLateReply.status !== "found"
    ) {
      throw new Error("Expected finalized old-operation evidence.");
    }
    const afterLateReply = await readPrivateRuntimeRecoveryEvidence(
      fixture,
      oldIntent.admission.operationId,
    );
    expect(afterLateReply.operation).toEqual(beforeNewIntentRecovery.operation);
    expect(afterLateReply.run).toEqual(beforeNewIntentRecovery.run);
    expect(afterLateReply.head).toEqual(beforeNewIntentRecovery.head);
    expect(afterLateReply.attempt).toEqual(oldTailAfterLateReply);
    expect(afterLateReply.reservation).toEqual(
      beforeNewIntentRecovery.reservation,
    );
    expect(afterLateReply.native.publications).toEqual([]);

    const oldReplayFetchCount = fixture.fetch.mock.calls.length;
    const oldReplay = await fixture.createHost().run(oldRunInput);
    expect(oldReplay).toMatchObject({
      status: "not_completed",
      operationId: oldIntent.admission.operationId,
    });
    expect(fixture.fetch.mock.calls.length).toBe(oldReplayFetchCount);
    const afterOldReplay = await readPrivateRuntimeRecoveryEvidence(
      fixture,
      oldIntent.admission.operationId,
    );
    expect(afterOldReplay.operation).toEqual(afterLateReply.operation);
    expect(afterOldReplay.run).toEqual(afterLateReply.run);
    expect(afterOldReplay.head).toEqual(afterLateReply.head);
    expect(afterOldReplay.attempt).toEqual(afterLateReply.attempt);
    expect(afterOldReplay.native).toEqual(afterLateReply.native);
    expect(afterOldReplay.reservation).toEqual(afterLateReply.reservation);
  });

  it("keeps a known Provider first terminal when the old SDK reply wins the recovery race", async () => {
    const fixture = await createTurnHostFixture();
    fixture.hostOptions.leaseDurationMs = 1_000;
    const oldIntent = await fixture.appendIntent(
      `Known late B2 ${randomUUID()}`,
    );
    const oldRunInput = {
      admission: oldIntent.admission,
      workerId: `private-host-known-old-${randomUUID()}`,
      safetyIdentifier: `private-host-known-old-safety-${randomUUID()}`,
    };
    let markFetchStarted: () => void = () => undefined;
    let releaseFetch: () => void = () => undefined;
    const fetchStarted = new Promise<void>((resolve) => {
      markFetchStarted = resolve;
    });
    const fetchRelease = new Promise<void>((resolve) => {
      releaseFetch = resolve;
    });
    fixture.setFetchResponder(async ({ callIndex }) => {
      if (callIndex === 1) {
        markFetchStarted();
        await fetchRelease;
        return jsonResponse(
          successfulResponse(
            fixture.wire.profile.requestedModel,
            "The old Provider reply arrives before native recovery.",
            `resp_private_runtime_known_old_${callIndex}`,
          ),
        );
      }
      if (callIndex === 2) {
        return jsonResponse(
          successfulResponse(
            fixture.wire.profile.requestedModel,
            "The queued new turn publishes after known recovery.",
            `resp_private_runtime_known_new_${callIndex}`,
          ),
        );
      }
      throw new Error("Recovery must not resend the old Provider request.");
    });
    const recoveryPause = createPrivateRuntimeAttemptRecoveryPause();

    let oldRun: Promise<PrivateRuntimeTurnHostResult> | null = null;
    let newRun: Promise<PrivateRuntimeTurnHostResult> | null = null;
    let oldRunResult: PrivateRuntimeTurnHostResult | null = null;
    let newRunResult: PrivateRuntimeTurnHostResult | null = null;
    let evidenceBeforeFinalization: Awaited<
      ReturnType<typeof readPrivateRuntimeRecoveryEvidence>
    > | null = null;
    let failure: unknown;
    try {
      oldRun = fixture.createHost().run(oldRunInput);
      let fetchTimeout: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          fetchStarted,
          new Promise<never>((_, reject) => {
            fetchTimeout = setTimeout(
              () => reject(new Error("Old host did not enter Provider fetch.")),
              10_000,
            );
          }),
        ]);
      } finally {
        if (fetchTimeout) clearTimeout(fetchTimeout);
      }

      const beforeRecovery = await readPrivateRuntimeRecoveryEvidence(
        fixture,
        oldIntent.admission.operationId,
      );
      if (
        !beforeRecovery.operation ||
        !beforeRecovery.head ||
        !beforeRecovery.run ||
        !beforeRecovery.reservation ||
        beforeRecovery.attempt.status !== "found"
      ) {
        throw new Error("Expected the old dispatched Provider attempt.");
      }
      expect(beforeRecovery.attempt.receipt.firstTerminal).toBeNull();
      expect(beforeRecovery.native.publications).toEqual([]);

      const newIntentText = `New turn after known B2 ${randomUUID()}`;
      const newIntent = await fixture.appendIntent(newIntentText);
      expect(newIntent.admission.operationId).not.toBe(
        oldIntent.admission.operationId,
      );
      const newRunInput = {
        admission: newIntent.admission,
        workerId: `private-host-known-new-${randomUUID()}`,
        safetyIdentifier: `private-host-known-new-safety-${randomUUID()}`,
      };
      const fetchesBeforeNewRun = fixture.fetch.mock.calls.length;
      const queuedWhileLive = await fixture.createHost().run(newRunInput);
      expect(queuedWhileLive).toMatchObject({
        status: "not_completed",
        operationId: newIntent.admission.operationId,
        stage: "claim",
        reason: "queued",
      });
      expect(fixture.fetch.mock.calls.length).toBe(fetchesBeforeNewRun);

      await waitForPrivateRuntimeLeaseExpiry(
        fixture,
        oldIntent.admission.operationId,
      );
      newRun = fixture.createHost().run(newRunInput);
      await recoveryPause.waitUntilEntered();
      expect(recoveryPause.recoverCalls()).toBe(1);

      releaseFetch();
      oldRunResult = await oldRun;
      expect(oldRunResult).toMatchObject({
        status: "not_completed",
        operationId: oldIntent.admission.operationId,
      });
      const afterProviderB2 = await readPrivateRuntimeRecoveryEvidence(
        fixture,
        oldIntent.admission.operationId,
      );
      expect(afterProviderB2.attempt).toMatchObject({
        status: "found",
        receipt: {
          firstTerminal: {
            sequence: 1,
            kind: "result",
            payload: {
              source: "provider",
              outcomeKind: "reply",
            },
          },
          nativeState: {
            providerOutcome: "runtime_known",
            validationOutcome: "validated",
            publicationOutcome: "withheld",
          },
          publicationBinding: null,
        },
      });
      expect(afterProviderB2.operation).toMatchObject({
        state: "failed",
        workerId: beforeRecovery.operation.workerId,
        fence: beforeRecovery.operation.fence,
      });
      expect(afterProviderB2.head?.fence).toBe(beforeRecovery.head.fence + 1n);
      expect(afterProviderB2.run).toMatchObject({
        status: "withheld",
        failureKind: "runtime_candidate_unavailable",
        inputManifestHash: beforeRecovery.run.inputManifestHash,
        startedAt: beforeRecovery.run.startedAt,
      });
      expect(afterProviderB2.run?.completedAt).toEqual(
        afterProviderB2.operation?.updatedAt,
      );
      expect(afterProviderB2.reservation).toEqual(beforeRecovery.reservation);
      expect(afterProviderB2.native.publications).toEqual([]);

      recoveryPause.release();
      newRunResult = await newRun;
      expect(newRunResult).toMatchObject({
        status: "published",
        operationId: newIntent.admission.operationId,
      });
      if (newRunResult.status !== "published") {
        throw new Error("Expected the new human turn to publish.");
      }
      expect(fixture.fetch).toHaveBeenCalledTimes(fetchesBeforeNewRun + 1);
      expect(fixture.requests.at(-1)?.body).toContain(newIntentText);

      evidenceBeforeFinalization = await readPrivateRuntimeRecoveryEvidence(
        fixture,
        oldIntent.admission.operationId,
      );
      expect(evidenceBeforeFinalization.operation).toMatchObject({
        state: "failed",
      });
      expect(evidenceBeforeFinalization.run).toMatchObject({
        status: "withheld",
        failureKind: "runtime_candidate_unavailable",
      });
      expect(evidenceBeforeFinalization.attempt).toEqual(
        afterProviderB2.attempt,
      );
      expect(evidenceBeforeFinalization.native.publications).toEqual([]);

      const readback = await fixture
        .getConversationReader()
        .getThreadPage(fixture.principalId, fixture.thread.id);
      expect(
        readback.messages
          .filter(({ authorType }) => authorType === "private_ai")
          .map(({ content }) => content),
      ).toEqual(["The queued new turn publishes after known recovery."]);
    } catch (error) {
      failure = error;
    } finally {
      releaseFetch();
      recoveryPause.release();
      if (oldRun !== null) {
        try {
          oldRunResult = await oldRun;
        } catch (error) {
          if (failure === undefined) failure = error;
        }
      }
      if (newRun !== null) {
        try {
          newRunResult = await newRun;
        } catch (error) {
          if (failure === undefined) failure = error;
        }
      }
      recoveryPause.restore();
    }
    if (failure !== undefined) throw failure;

    expect(oldRunResult).toMatchObject({
      status: "not_completed",
      operationId: oldIntent.admission.operationId,
    });
    if (evidenceBeforeFinalization === null) {
      throw new Error("Expected final known-reply recovery evidence.");
    }
    const oldReplayFetchCount = fixture.fetch.mock.calls.length;
    const oldReplay = await fixture.createHost().run(oldRunInput);
    expect(oldReplay).toMatchObject({
      status: "not_completed",
      operationId: oldIntent.admission.operationId,
    });
    expect(fixture.fetch.mock.calls.length).toBe(oldReplayFetchCount);
    const afterOldReplay = await readPrivateRuntimeRecoveryEvidence(
      fixture,
      oldIntent.admission.operationId,
    );
    expect(afterOldReplay.operation).toEqual(
      evidenceBeforeFinalization.operation,
    );
    expect(afterOldReplay.run).toEqual(evidenceBeforeFinalization.run);
    expect(afterOldReplay.head).toEqual(evidenceBeforeFinalization.head);
    expect(afterOldReplay.attempt).toEqual(evidenceBeforeFinalization.attempt);
    expect(afterOldReplay.native).toEqual(evidenceBeforeFinalization.native);
    expect(afterOldReplay.reservation).toEqual(
      evidenceBeforeFinalization.reservation,
    );
  });

  it("captures factory dependencies and isolates planner mutation from wire and B2 identity", async () => {
    const fixture = await createTurnHostFixture();
    const humanText = `Captured factory intent ${randomUUID()}`;
    const intent = await fixture.appendIntent(humanText);
    let plannerOperationId: string | null = null;
    let plannerCountEvidence: unknown;
    fixture.setPlanResponder(({ turn, countEvidence }) => {
      plannerOperationId = turn.operationId;
      plannerCountEvidence = structuredClone(countEvidence);
      Object.assign(turn, { operationId: randomUUID() });
      Object.assign(countEvidence, {
        requestDigest: digest("planner-mutated-request"),
        projectionDigest: digest("planner-mutated-projection"),
      });
      return {
        status: "ready",
        authorization: {
          state: "authorized",
          revision: 1,
          decisionDigest: digest(`synthetic-authorization:${turn.operationId}`),
        },
        runPolicy: {
          schemaVersion: "ecr_runtime_run_policy/1",
          revision: "synthetic-host-run-policy-v1",
          maxProviderAttempts: 1,
          deadlineAt: new Date(Date.now() + 5 * 60_000).toISOString(),
          approvedProfileDigests: [fixture.providerProfile.digest],
        },
        reservation: {
          inputTokens: 5_000,
          outputTokens: 1_000,
          nanoUsd: 100_000,
        },
        worstCase: { inputTokens: 500, outputTokens: 32, nanoUsd: 50_000 },
        availability: {
          gateId: fixture.availability.gateId,
          revision: fixture.availability.revision,
        },
        semantic: {
          breakerId: fixture.semantic.breakerId,
          revision: fixture.semantic.revision,
        },
      };
    });

    const host = fixture.createHost();
    const replacementFetch = vi.fn<typeof globalThis.fetch>(async () => {
      throw new Error("Replacement boundary must not be used.");
    });
    const replacementBoundary = createHardenedOpenAIResponsesRawBoundary({
      environment: {},
      profile: {
        credentialProfileKey: "openai_primary_v1",
        apiKey: syntheticApiKey,
        organization: null,
        project: null,
        timeoutMs: 5_000,
      },
      fetch: replacementFetch,
    });
    const replacementCountInput = vi.fn<
      CreatePrivateRuntimeTurnHostOptions["countInput"]
    >(async () => {
      throw new Error("Replacement count callback must not be used.");
    });
    const replacementPlanner = vi.fn<
      CreatePrivateRuntimeTurnHostOptions["prepareProviderPlan"]
    >(() => {
      throw new Error("Replacement planner must not be used.");
    });
    fixture.hostOptions.boundary = replacementBoundary;
    fixture.hostOptions.countInput = replacementCountInput;
    fixture.hostOptions.prepareProviderPlan = replacementPlanner;

    const result = await host.run({
      admission: intent.admission,
      workerId: `private-host-worker-${randomUUID()}`,
      safetyIdentifier: `private-host-safety-${randomUUID()}`,
    });
    expect(result).toMatchObject({
      status: "published",
      operationId: intent.admission.operationId,
    });
    expect(fixture.fetch).toHaveBeenCalledTimes(1);
    expect(replacementFetch).not.toHaveBeenCalled();
    expect(fixture.countInput).toHaveBeenCalledTimes(1);
    expect(replacementCountInput).not.toHaveBeenCalled();
    expect(fixture.prepareProviderPlan).toHaveBeenCalledTimes(1);
    expect(replacementPlanner).not.toHaveBeenCalled();
    expect(plannerOperationId).toBe(intent.admission.operationId);
    expect(plannerCountEvidence).toEqual(
      expect.objectContaining({
        requestDigest: expect.any(String),
        projectionDigest: expect.any(String),
      }),
    );

    const request = fixture.requests[0];
    if (!request) throw new Error("Expected the captured SDK request.");
    expect(serializedMessages(request.body)).toContainEqual(
      expect.objectContaining({
        role: "user",
        content: expect.objectContaining({
          kind: "human_message",
          sourceId: intent.human.messageId,
          text: humanText,
        }),
      }),
    );
    const registration = await fixture.operationService.read({
      operationId: intent.admission.operationId,
    });
    expect(registration.status).toBe("found");
    if (registration.status !== "found") {
      throw new Error("Expected the captured native registration.");
    }
    const attempt = await fixture.attemptService.read({
      operationId: intent.admission.operationId,
      nodeId: registration.receipt.firstNode.nodeId,
    });
    expect(attempt.status).toBe("found");
    if (attempt.status !== "found") {
      throw new Error("Expected the captured native B2 attempt.");
    }
    expect(registration.receipt).toMatchObject({
      operationId: intent.admission.operationId,
      runtimeRevision: "runtime-v1",
      firstNode: {
        logicalNodeKey: "first-conversation-response",
        purpose: "reply",
        binding: {
          requestDigest: attempt.receipt.admission.authorityProof.requestDigest,
        },
      },
    });
    expect(attempt.receipt.operationId).toBe(intent.admission.operationId);
    expect(attempt.receipt.admission.operationId).toBe(
      intent.admission.operationId,
    );
    expect(attempt.receipt.admission.countEvidence).toEqual(
      plannerCountEvidence,
    );
    expect(attempt.receipt.admission.authorityProof.requestDigest).toBe(
      registration.receipt.firstNode.binding.requestDigest,
    );
  });

  it("leaves a live B2 reply for the publisher and treats publication as terminal", async () => {
    const fixture = await createTurnHostFixture();
    fixture.hostOptions.leaseDurationMs = 60_000;
    const trigger = await fixture.appendIntent(
      `Live reply recovery ${randomUUID()}`,
    );
    const originalExecutionStoreFactory =
      privateRuntimeExecutionStoreModule.createPrivateRuntimeExecutionStore;
    const ownerProofCapture = createPrivateRuntimeExecutionReconcilePause(
      trigger.admission.operationId,
      false,
    );
    const heldPublisher = holdPrivateRuntimePublisher();
    const runInput = {
      admission: trigger.admission,
      workerId: `private-host-live-reply-${randomUUID()}`,
      safetyIdentifier: `private-host-live-reply-safety-${randomUUID()}`,
    };
    let hostRun: Promise<PrivateRuntimeTurnHostResult> | null = null;
    let hostResult: PrivateRuntimeTurnHostResult | null = null;
    try {
      hostRun = fixture.createHost().run(runInput);
      await waitForPrivateRuntimePublisher(heldPublisher.publisherEntered);
      const before = await readPrivateRuntimeRecoveryEvidence(
        fixture,
        trigger.admission.operationId,
      );
      expect(before.operation).toMatchObject({
        state: "effect_pending",
        workerId: runInput.workerId,
      });
      expect(before.attempt.status).toBe("found");
      if (before.attempt.status !== "found") {
        throw new Error("Expected the live B2 Provider result.");
      }
      expect(before.attempt.receipt.firstTerminal?.payload).toMatchObject({
        source: "provider",
        outcomeKind: "reply",
      });
      expect(before.native.publications).toEqual([]);

      const executionStore = createPrivateRuntimeExecutionStore({
        database: connection.database,
        fixtureNamespace: fixture.fixtureNamespace,
        leaseDurationMs: 60_000,
      });
      const liveLease = await executionStore.reconcileOperation({
        principalId: fixture.principalId,
        threadId: fixture.thread.id,
        operationId: trigger.admission.operationId,
      });
      expect(liveLease).toEqual({ status: "not_ready" });
      const acquiredTurn = ownerProofCapture.turn();
      if (acquiredTurn === null) {
        throw new Error("Expected the live host's acquired turn identity.");
      }
      const ownedLiveLease = await originalExecutionStoreFactory({
        database: connection.database,
        fixtureNamespace: fixture.fixtureNamespace,
        leaseDurationMs: fixture.hostOptions.leaseDurationMs,
      }).reconcileOperation({
        principalId: fixture.principalId,
        threadId: fixture.thread.id,
        operationId: trigger.admission.operationId,
        ownedContinuationStop: {
          workerId: runInput.workerId,
          turn: acquiredTurn,
        },
      });
      expect(ownedLiveLease).toEqual({ status: "not_ready" });
      const wrongOwner = await executionStore.reconcileOperation({
        principalId: randomUUID(),
        threadId: fixture.thread.id,
        operationId: trigger.admission.operationId,
      });
      expect(wrongOwner).toEqual({ status: "denied" });

      const [, callerOwner] = await seedFictionalPrincipals(
        connection.database,
        fixture.fixtureNamespace,
      );
      if (!callerOwner) {
        throw new Error("Expected a second fictional principal.");
      }
      const callerConversation = createPrivateConversationService({
        database: connection.database,
        fixtureNamespace: fixture.fixtureNamespace,
        privateLifecycleEnabled: true,
        cursorSecret: "synthetic-private-runtime-cursor-secret-v1",
      });
      const callerThread = await callerConversation.getOrCreateDailyThread(
        callerOwner.id,
      );
      const callerStateBefore = {
        page: await callerConversation.getThreadPage(
          callerOwner.id,
          callerThread.id,
        ),
        history: await callerConversation.getRunHistoryPage(
          callerOwner.id,
          callerThread.id,
        ),
      };
      const foreignOperation = await executionStore.reconcileOperation({
        principalId: callerOwner.id,
        threadId: callerThread.id,
        operationId: trigger.admission.operationId,
      });
      expect(foreignOperation).toEqual({ status: "not_found" });
      const absentOperation = await executionStore.reconcileOperation({
        principalId: callerOwner.id,
        threadId: callerThread.id,
        operationId: randomUUID(),
      });
      expect(absentOperation).toEqual({ status: "not_found" });
      const callerStateAfter = {
        page: await callerConversation.getThreadPage(
          callerOwner.id,
          callerThread.id,
        ),
        history: await callerConversation.getRunHistoryPage(
          callerOwner.id,
          callerThread.id,
        ),
      };
      expect(callerStateAfter).toEqual(callerStateBefore);
      expect(fixture.fetch).toHaveBeenCalledTimes(1);

      const afterDenials = await readPrivateRuntimeRecoveryEvidence(
        fixture,
        trigger.admission.operationId,
      );
      expect(afterDenials.operation).toEqual(before.operation);
      expect(afterDenials.head).toEqual(before.head);
      expect(afterDenials.run).toEqual(before.run);
      expect(afterDenials.reservation).toEqual(before.reservation);
      expect(afterDenials.attempt).toEqual(before.attempt);
      expect(afterDenials.native).toEqual(before.native);
    } finally {
      heldPublisher.releasePublisher();
      try {
        if (hostRun !== null) hostResult = await hostRun;
      } finally {
        heldPublisher.restore();
        ownerProofCapture.restore();
      }
    }

    expect(hostResult?.status).toBe("published");
    const afterPublication = await readPrivateRuntimeRecoveryEvidence(
      fixture,
      trigger.admission.operationId,
    );
    expect(afterPublication.operation?.state).toBe("completed");
    expect(afterPublication.run).toMatchObject({
      status: "validated",
      failureKind: null,
    });
    expect(afterPublication.native.publications).toHaveLength(1);
    expect(afterPublication.attempt).toEqual(
      expect.objectContaining({ status: "found" }),
    );

    const terminal = await createPrivateRuntimeExecutionStore({
      database: connection.database,
      fixtureNamespace: fixture.fixtureNamespace,
      leaseDurationMs: 60_000,
    }).reconcileOperation({
      principalId: fixture.principalId,
      threadId: fixture.thread.id,
      operationId: trigger.admission.operationId,
    });
    expect(terminal).toEqual({ status: "terminal", state: "completed" });
    const afterTerminalRead = await readPrivateRuntimeRecoveryEvidence(
      fixture,
      trigger.admission.operationId,
    );
    expect(afterTerminalRead.operation).toEqual(afterPublication.operation);
    expect(afterTerminalRead.head).toEqual(afterPublication.head);
    expect(afterTerminalRead.run).toEqual(afterPublication.run);
    expect(afterTerminalRead.reservation).toEqual(afterPublication.reservation);
    expect(afterTerminalRead.attempt).toEqual(afterPublication.attempt);
    expect(afterTerminalRead.native).toEqual(afterPublication.native);
  });

  it("cancels a withdrawn B2 operation and publishes the next human while its lease is live", async () => {
    const fixture = await createTurnHostFixture();
    fixture.hostOptions.leaseDurationMs = 60_000;
    const withdrawnCanary = `WITHDRAWN_REPLY_CANARY_${randomUUID()}`;
    const trigger = await fixture.appendIntent(
      `Withdrawn reply recovery ${withdrawnCanary}`,
    );
    const heldPublisher = holdPrivateRuntimePublisher();
    let hostRun: Promise<PrivateRuntimeTurnHostResult> | null = null;
    let oldHostResult: PrivateRuntimeTurnHostResult | null = null;
    let beforeWithdrawal: Awaited<
      ReturnType<typeof readPrivateRuntimeRecoveryEvidence>
    > | null = null;
    let afterNewPublication: Awaited<
      ReturnType<typeof readPrivateRuntimeRecoveryEvidence>
    > | null = null;
    let newIntent: Awaited<ReturnType<typeof fixture.appendIntent>> | null =
      null;
    let newHumanText: string | null = null;
    let fetchesAfterNewHost = 0;
    try {
      hostRun = fixture.createHost().run({
        admission: trigger.admission,
        workerId: `private-host-withdraw-recovery-${randomUUID()}`,
        safetyIdentifier: `private-host-withdraw-recovery-safety-${randomUUID()}`,
      });
      await waitForPrivateRuntimePublisher(heldPublisher.publisherEntered);
      const initialEvidence = await readPrivateRuntimeRecoveryEvidence(
        fixture,
        trigger.admission.operationId,
      );
      beforeWithdrawal = initialEvidence;
      expect(initialEvidence.attempt.status).toBe("found");
      if (initialEvidence.attempt.status !== "found") {
        throw new Error("Expected the known B2 reply before withdrawal.");
      }
      expect(
        initialEvidence.attempt.receipt.firstTerminal?.payload,
      ).toMatchObject({
        source: "provider",
        outcomeKind: "reply",
      });
      expect(initialEvidence.native.publications).toEqual([]);

      const model = await readPrivateContextAuthorityUsing(
        connection.database,
        {
          fixtureNamespace: fixture.fixtureNamespace,
          ownerUserId: fixture.principalId,
          threadId: fixture.thread.id,
        },
      );
      const source = model.messages.find(
        ({ id }) => id === trigger.human.messageId,
      );
      if (!source) throw new Error("Expected the human trigger source.");
      const withdrawal = await fixture
        .getConversationReader()
        .withdrawMessageFutureUse(
          fixture.principalId,
          source.id,
          {
            effectPreviewVersion:
              privateFutureUseWithdrawalEffectPreviewVersion,
            expectedThreadId: fixture.thread.id,
            expectedMessageVersion: source.version,
            expectedFutureModelUseState: "eligible",
            expectedFutureModelUseVersion: source.futureModelUseVersion,
            expectedEligibilityEpoch: model.authority.eligibilityEpoch,
          },
          `private_host_withdraw_recovery_${randomUUID()}`,
        );
      expect(withdrawal).toMatchObject({
        receipt: { commandType: "private_message.withdraw_future_use" },
      });
      newHumanText = `Human after withdrawn reply ${randomUUID()}`;
      const appendedIntent = await fixture.appendIntent(newHumanText);
      newIntent = appendedIntent;
      const [liveLease] = await connection.database
        .select({
          active: sql<boolean>`${privateRuntimeOperations.leaseExpiresAt} > clock_timestamp()`,
        })
        .from(privateRuntimeOperations)
        .where(
          and(
            eq(
              privateRuntimeOperations.fixtureNamespace,
              fixture.fixtureNamespace,
            ),
            eq(
              privateRuntimeOperations.operationId,
              trigger.admission.operationId,
            ),
          ),
        );
      expect(liveLease?.active).toBe(true);

      heldPublisher.restore();
      const newHostResult = await fixture.createHost().run({
        admission: appendedIntent.admission,
        workerId: `private-host-after-withdrawal-${randomUUID()}`,
        safetyIdentifier: `private-host-after-withdrawal-safety-${randomUUID()}`,
      });
      expect(newHostResult).toMatchObject({
        status: "published",
        operationId: appendedIntent.admission.operationId,
      });
      expect(fixture.fetch).toHaveBeenCalledTimes(2);
      fetchesAfterNewHost = fixture.fetch.mock.calls.length;
      afterNewPublication = await readPrivateRuntimeRecoveryEvidence(
        fixture,
        appendedIntent.admission.operationId,
      );
    } finally {
      heldPublisher.releasePublisher();
      try {
        if (hostRun !== null) oldHostResult = await hostRun;
      } finally {
        heldPublisher.restore();
      }
    }

    if (
      beforeWithdrawal === null ||
      afterNewPublication === null ||
      newIntent === null ||
      newHumanText === null
    ) {
      throw new Error("Expected the withdrawal and new-publication evidence.");
    }
    if (
      beforeWithdrawal.operation === undefined ||
      beforeWithdrawal.head === undefined ||
      beforeWithdrawal.run === undefined
    ) {
      throw new Error("Expected complete pre-withdrawal execution evidence.");
    }
    expect(oldHostResult?.status).not.toBe("published");
    expect(beforeWithdrawal.operation).toMatchObject({
      state: "effect_pending",
      workerId: expect.any(String),
    });
    expect(afterNewPublication.operation).toMatchObject({
      state: "completed",
      operationId: newIntent.admission.operationId,
    });
    expect(afterNewPublication.run).toMatchObject({
      status: "validated",
      failureKind: null,
    });
    expect(afterNewPublication.native.publications).toHaveLength(1);

    const afterNewOperation = await readPrivateRuntimeRecoveryEvidence(
      fixture,
      trigger.admission.operationId,
    );
    expect(afterNewOperation.operation).toMatchObject({
      state: "cancelled",
      fence: beforeWithdrawal.operation.fence,
      workerId: beforeWithdrawal.operation.workerId,
      leaseExpiresAt: beforeWithdrawal.operation.leaseExpiresAt,
      claimedRunStartedAt: beforeWithdrawal.operation.claimedRunStartedAt,
    });
    expect(afterNewOperation.head?.fence).toBeGreaterThan(
      beforeWithdrawal.head.fence,
    );
    expect(afterNewOperation.run).toMatchObject({
      status: "withheld",
      failureKind: "context_revoked",
      inputManifestHash: beforeWithdrawal.run.inputManifestHash,
      startedAt: beforeWithdrawal.run.startedAt,
    });
    expect(afterNewOperation.run?.completedAt).toEqual(
      afterNewOperation.operation?.updatedAt,
    );
    expect(afterNewOperation.attempt).toEqual(beforeWithdrawal.attempt);
    expect(afterNewOperation.native).toEqual(beforeWithdrawal.native);
    expect(afterNewOperation.native.publications).toEqual([]);
    expect(afterNewOperation.reservation).toEqual(beforeWithdrawal.reservation);

    const newRequest = fixture.requests[1];
    if (!newRequest) throw new Error("Expected the new human SDK request.");
    expect(newRequest.body).toContain(newHumanText);
    expect(newRequest.body).not.toContain(withdrawnCanary);
    expect(serializedMessages(newRequest.body)).toContainEqual(
      expect.objectContaining({
        role: "user",
        content: expect.objectContaining({
          kind: "human_message",
          sourceId: newIntent.human.messageId,
          text: newHumanText,
        }),
      }),
    );

    const canonicalReplies = await connection.database
      .select({
        modelRunId: privateMessages.modelRunId,
        replyToTriggerOrdinal: privateMessages.replyToTriggerOrdinal,
        content: privateMessages.content,
      })
      .from(privateMessages)
      .where(
        and(
          eq(privateMessages.fixtureNamespace, fixture.fixtureNamespace),
          eq(privateMessages.ownerUserId, fixture.principalId),
          eq(privateMessages.threadId, fixture.thread.id),
          eq(privateMessages.authorType, "private_ai"),
        ),
      );
    const [newHumanRow] = await connection.database
      .select({ triggerOrdinal: privateMessages.triggerOrdinal })
      .from(privateMessages)
      .where(
        and(
          eq(privateMessages.fixtureNamespace, fixture.fixtureNamespace),
          eq(privateMessages.ownerUserId, fixture.principalId),
          eq(privateMessages.threadId, fixture.thread.id),
          eq(privateMessages.id, newIntent.human.messageId),
          eq(privateMessages.authorType, "human"),
        ),
      );
    expect(canonicalReplies).toEqual([
      {
        modelRunId: newIntent.admission.operationId,
        replyToTriggerOrdinal: newHumanRow?.triggerOrdinal,
        content: expect.not.stringContaining(withdrawnCanary),
      },
    ]);

    const afterOldPublisherRelease = await readPrivateRuntimeRecoveryEvidence(
      fixture,
      trigger.admission.operationId,
    );
    expect(afterOldPublisherRelease.operation).toEqual(
      afterNewOperation.operation,
    );
    expect(afterOldPublisherRelease.head).toEqual(afterNewOperation.head);
    expect(afterOldPublisherRelease.run).toEqual(afterNewOperation.run);
    expect(afterOldPublisherRelease.attempt).toEqual(afterNewOperation.attempt);
    expect(afterOldPublisherRelease.native).toEqual(afterNewOperation.native);
    expect(afterOldPublisherRelease.reservation).toEqual(
      afterNewOperation.reservation,
    );

    const oldReplay = await createPrivateRuntimeExecutionStore({
      database: connection.database,
      fixtureNamespace: fixture.fixtureNamespace,
      leaseDurationMs: 60_000,
    }).reconcileOperation({
      principalId: fixture.principalId,
      threadId: fixture.thread.id,
      operationId: trigger.admission.operationId,
    });
    expect(oldReplay).toEqual({
      status: "replayed",
      operationId: trigger.admission.operationId,
      failureKind: "context_revoked",
    });
    const afterOldReplay = await readPrivateRuntimeRecoveryEvidence(
      fixture,
      trigger.admission.operationId,
    );
    expect(afterOldReplay).toEqual(afterOldPublisherRelease);
    expect(fixture.fetch.mock.calls.length).toBe(fetchesAfterNewHost);
  });

  it("cancels a withdrawn live B1 operation and keeps a late SDK result unpublished", async () => {
    const fixture = await createTurnHostFixture();
    fixture.hostOptions.leaseDurationMs = 60_000;
    const withdrawnCanary = `WITHDRAWN_PENDING_CANARY_${randomUUID()}`;
    const oldIntent = await fixture.appendIntent(
      `Old pending SDK turn ${withdrawnCanary}`,
    );
    let signalFetchStarted!: () => void;
    const fetchStarted = new Promise<void>((resolve) => {
      signalFetchStarted = resolve;
    });
    let releaseFetch!: () => void;
    const fetchGate = new Promise<void>((resolve) => {
      releaseFetch = resolve;
    });
    fixture.setFetchResponder(async ({ callIndex }) => {
      if (callIndex === 1) {
        signalFetchStarted();
        await fetchGate;
        return jsonResponse(
          successfulResponse(
            fixture.wire.profile.requestedModel,
            `Late SDK content for ${withdrawnCanary}`,
            `resp_private_runtime_withdraw_pending_${callIndex}`,
          ),
        );
      }
      if (callIndex === 2) {
        return jsonResponse(
          successfulResponse(
            fixture.wire.profile.requestedModel,
            "Fresh human response after the source was withdrawn.",
            `resp_private_runtime_withdraw_pending_${callIndex}`,
          ),
        );
      }
      throw new Error("The withdrawn old operation must never be resent.");
    });

    let oldHostRun: Promise<PrivateRuntimeTurnHostResult> | null = null;
    let oldHostResult: PrivateRuntimeTurnHostResult | null = null;
    let failure: unknown;
    let beforeWithdrawal: Awaited<
      ReturnType<typeof readPrivateRuntimeRecoveryEvidence>
    > | null = null;
    let afterNewPublication: Awaited<
      ReturnType<typeof readPrivateRuntimeRecoveryEvidence>
    > | null = null;
    let newIntent: Awaited<ReturnType<typeof fixture.appendIntent>> | null =
      null;
    let newHumanText: string | null = null;
    try {
      oldHostRun = fixture.createHost().run({
        admission: oldIntent.admission,
        workerId: `private-host-withdraw-pending-${randomUUID()}`,
        safetyIdentifier: `private-host-withdraw-pending-safety-${randomUUID()}`,
      });
      let fetchTimeout: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          fetchStarted,
          new Promise<never>((_, reject) => {
            fetchTimeout = setTimeout(
              () => reject(new Error("Old host did not enter SDK fetch.")),
              10_000,
            );
          }),
        ]);
      } finally {
        if (fetchTimeout) clearTimeout(fetchTimeout);
      }

      beforeWithdrawal = await readPrivateRuntimeRecoveryEvidence(
        fixture,
        oldIntent.admission.operationId,
      );
      expect(beforeWithdrawal.operation).toMatchObject({
        state: "effect_pending",
        workerId: expect.any(String),
      });
      expect(beforeWithdrawal.run?.inputManifestHash).toMatch(/^[a-f0-9]{64}$/);
      expect(beforeWithdrawal.attempt).toMatchObject({
        status: "found",
        receipt: {
          firstTerminal: null,
          nativeState: {
            providerOutcome: "dispatched",
            validationOutcome: "pending",
            publicationOutcome: "withheld",
          },
          publicationBinding: null,
        },
      });
      expect(fixture.fetch).toHaveBeenCalledTimes(1);

      const model = await readPrivateContextAuthorityUsing(
        connection.database,
        {
          fixtureNamespace: fixture.fixtureNamespace,
          ownerUserId: fixture.principalId,
          threadId: fixture.thread.id,
        },
      );
      const source = model.messages.find(
        ({ id }) => id === oldIntent.human.messageId,
      );
      if (!source) throw new Error("Expected the pending human trigger.");
      const withdrawal = await fixture
        .getConversationReader()
        .withdrawMessageFutureUse(
          fixture.principalId,
          source.id,
          {
            effectPreviewVersion:
              privateFutureUseWithdrawalEffectPreviewVersion,
            expectedThreadId: fixture.thread.id,
            expectedMessageVersion: source.version,
            expectedFutureModelUseState: "eligible",
            expectedFutureModelUseVersion: source.futureModelUseVersion,
            expectedEligibilityEpoch: model.authority.eligibilityEpoch,
          },
          `private_host_withdraw_pending_${randomUUID()}`,
        );
      expect(withdrawal).toMatchObject({
        receipt: { commandType: "private_message.withdraw_future_use" },
      });
      newHumanText = `Fresh human after pending withdrawal ${randomUUID()}`;
      newIntent = await fixture.appendIntent(newHumanText);
      const [liveLease] = await connection.database
        .select({
          active: sql<boolean>`${privateRuntimeOperations.leaseExpiresAt} > clock_timestamp()`,
        })
        .from(privateRuntimeOperations)
        .where(
          and(
            eq(
              privateRuntimeOperations.fixtureNamespace,
              fixture.fixtureNamespace,
            ),
            eq(
              privateRuntimeOperations.operationId,
              oldIntent.admission.operationId,
            ),
          ),
        );
      expect(liveLease?.active).toBe(true);

      const newResult = await fixture.createHost().run({
        admission: newIntent.admission,
        workerId: `private-host-after-pending-withdrawal-${randomUUID()}`,
        safetyIdentifier: `private-host-after-pending-withdrawal-safety-${randomUUID()}`,
      });
      expect(newResult).toMatchObject({
        status: "published",
        operationId: newIntent.admission.operationId,
      });
      expect(fixture.fetch).toHaveBeenCalledTimes(2);
      const newRequest = fixture.requests[1];
      if (!newRequest) throw new Error("Expected the new human SDK request.");
      expect(newRequest.body).toContain(newHumanText);
      expect(newRequest.body).not.toContain(withdrawnCanary);
      afterNewPublication = await readPrivateRuntimeRecoveryEvidence(
        fixture,
        oldIntent.admission.operationId,
      );
      expect(afterNewPublication.operation).toMatchObject({
        state: "cancelled",
      });
      expect(afterNewPublication.run).toMatchObject({
        status: "withheld",
        failureKind: "context_revoked",
        inputManifestHash: beforeWithdrawal.run?.inputManifestHash,
      });
      expect(afterNewPublication.attempt).toEqual(beforeWithdrawal.attempt);
      expect(afterNewPublication.native).toEqual(beforeWithdrawal.native);
      expect(afterNewPublication.reservation).toEqual(
        beforeWithdrawal.reservation,
      );
      expect(afterNewPublication.native.publications).toEqual([]);
    } catch (error) {
      failure = error;
    } finally {
      releaseFetch();
      if (oldHostRun !== null) {
        try {
          oldHostResult = await oldHostRun;
        } catch (error) {
          failure ??= error;
        }
      }
    }

    if (failure !== undefined) throw failure;
    if (
      beforeWithdrawal === null ||
      afterNewPublication === null ||
      newIntent === null ||
      newHumanText === null
    ) {
      throw new Error(
        "Expected withdrawal, publication, and late-SDK evidence.",
      );
    }
    expect(oldHostResult?.status).not.toBe("published");
    const afterLateSdk = await readPrivateRuntimeRecoveryEvidence(
      fixture,
      oldIntent.admission.operationId,
    );
    expect(afterLateSdk.operation).toEqual(afterNewPublication.operation);
    expect(afterLateSdk.head).toEqual(afterNewPublication.head);
    expect(afterLateSdk.run).toEqual(afterNewPublication.run);
    expect(afterLateSdk.attempt).toMatchObject({
      status: "found",
      receipt: {
        firstTerminal: {
          sequence: 1,
          kind: "result",
          payload: { source: "provider", outcomeKind: "reply" },
        },
        nativeState: {
          providerOutcome: "runtime_known",
          validationOutcome: "validated",
          publicationOutcome: "withheld",
        },
        publicationBinding: null,
      },
    });
    expect(afterLateSdk.native.publications).toEqual([]);
    expect(afterLateSdk.reservation).toEqual(afterNewPublication.reservation);
    expect(fixture.fetch).toHaveBeenCalledTimes(2);

    const canonicalReplies = await connection.database
      .select({ modelRunId: privateMessages.modelRunId })
      .from(privateMessages)
      .where(
        and(
          eq(privateMessages.fixtureNamespace, fixture.fixtureNamespace),
          eq(privateMessages.ownerUserId, fixture.principalId),
          eq(privateMessages.threadId, fixture.thread.id),
          eq(privateMessages.authorType, "private_ai"),
        ),
      );
    expect(canonicalReplies).toEqual([
      { modelRunId: newIntent.admission.operationId },
    ]);
  });

  it("finalizes a known B2 reply after the worker lease expires before publication", async () => {
    const fixture = await createTurnHostFixture();
    fixture.hostOptions.leaseDurationMs = 1_000;
    const trigger = await fixture.appendIntent(
      `Known reply recovery ${randomUUID()}`,
    );
    let signalPublisherEntered!: () => void;
    const publisherEntered = new Promise<void>((resolve) => {
      signalPublisherEntered = resolve;
    });
    let releasePublisher!: () => void;
    const publisherGate = new Promise<void>((resolve) => {
      releasePublisher = resolve;
    });
    let publisherSnapshotManifestDigest: string | null = null;
    const originalPublicationStoreFactory =
      privateRuntimePublicationStoreModule.createPrivateRuntimePublicationStore;
    const publicationFactorySpy = vi
      .spyOn(
        privateRuntimePublicationStoreModule,
        "createPrivateRuntimePublicationStore",
      )
      .mockImplementation((options) => {
        const store = originalPublicationStoreFactory(options);
        return {
          ...store,
          async publish(input) {
            if (
              typeof input === "object" &&
              input !== null &&
              "snapshot" in input
            ) {
              const snapshot = input.snapshot;
              if (
                typeof snapshot === "object" &&
                snapshot !== null &&
                "manifestDigest" in snapshot &&
                typeof snapshot.manifestDigest === "string"
              ) {
                publisherSnapshotManifestDigest = snapshot.manifestDigest;
              }
            }
            signalPublisherEntered();
            await publisherGate;
            return store.publish(input);
          },
        };
      });

    const runInput = {
      admission: trigger.admission,
      workerId: `private-host-expired-reply-${randomUUID()}`,
      safetyIdentifier: `private-host-expired-reply-safety-${randomUUID()}`,
    };
    let hostRun: Promise<PrivateRuntimeTurnHostResult> | null = null;
    let hostResult: PrivateRuntimeTurnHostResult | null = null;
    let recoveryResult: unknown;
    let originalGraphId: string | null = null;
    let originalReservationSnapshot:
      typeof providerBudgetReservations.$inferSelect | null = null;
    let publisherEntryTimer: ReturnType<typeof setTimeout> | null = null;
    try {
      hostRun = fixture.createHost().run(runInput);
      await Promise.race([
        publisherEntered,
        new Promise<never>((_, reject) => {
          publisherEntryTimer = setTimeout(
            () => reject(new Error("Host did not reach the real publisher.")),
            10_000,
          );
        }),
      ]);

      const latestAttempt = await fixture.attemptService.readLatest({
        operationId: trigger.admission.operationId,
      });
      expect(latestAttempt.status).toBe("found");
      if (latestAttempt.status !== "found") {
        throw new Error("Expected the native B2 reply attempt.");
      }
      expect(latestAttempt.receipt).toMatchObject({
        admission: {
          operationId: trigger.admission.operationId,
          ordinal: 1,
          purpose: "reply",
        },
        firstTerminal: {
          sequence: 1,
          kind: "result",
          payload: {
            source: "provider",
            outcomeKind: "reply",
            observation: {
              attemptId: latestAttempt.receipt.admission.attemptId,
            },
          },
        },
        nativeState: {
          providerOutcome: "runtime_known",
          validationOutcome: "validated",
          publicationOutcome: "withheld",
        },
      });
      const beforeRecovery = await fixture.nativeRows(
        trigger.admission.operationId,
      );
      expect(beforeRecovery.graphs).toHaveLength(1);
      expect(beforeRecovery.attempts).toHaveLength(1);
      expect(beforeRecovery.publications).toEqual([]);
      const beforeRecoveryHistory = await fixture
        .getConversationReader()
        .getThreadPage(fixture.principalId, fixture.thread.id);
      expect(
        beforeRecoveryHistory.messages.filter(
          ({ authorType }) => authorType === "private_ai",
        ),
      ).toEqual([]);

      const readLeaseState = async () => {
        const [operation] = await connection.database
          .select({
            state: privateRuntimeOperations.state,
            workerId: privateRuntimeOperations.workerId,
            fence: privateRuntimeOperations.fence,
            expired: sql<boolean>`${privateRuntimeOperations.leaseExpiresAt} <= clock_timestamp()`,
          })
          .from(privateRuntimeOperations)
          .where(
            and(
              eq(
                privateRuntimeOperations.fixtureNamespace,
                fixture.fixtureNamespace,
              ),
              eq(privateRuntimeOperations.ownerUserId, fixture.principalId),
              eq(privateRuntimeOperations.threadId, fixture.thread.id),
              eq(
                privateRuntimeOperations.operationId,
                trigger.admission.operationId,
              ),
            ),
          )
          .limit(1);
        return operation;
      };
      let leaseState = await readLeaseState();
      const expiryDeadline = Date.now() + 5_000;
      while (leaseState?.expired !== true && Date.now() < expiryDeadline) {
        await new Promise((resolve) => setTimeout(resolve, 25));
        leaseState = await readLeaseState();
      }
      expect(leaseState).toMatchObject({
        state: "effect_pending",
        workerId: runInput.workerId,
        expired: true,
      });

      const executionStore = createPrivateRuntimeExecutionStore({
        database: connection.database,
        fixtureNamespace: fixture.fixtureNamespace,
        leaseDurationMs: 1_000,
      });
      const [operationBefore] = await connection.database
        .select({
          state: privateRuntimeOperations.state,
          workerId: privateRuntimeOperations.workerId,
          fence: privateRuntimeOperations.fence,
          updatedAt: privateRuntimeOperations.updatedAt,
          claimedRunStartedAt: privateRuntimeOperations.claimedRunStartedAt,
        })
        .from(privateRuntimeOperations)
        .where(
          and(
            eq(
              privateRuntimeOperations.fixtureNamespace,
              fixture.fixtureNamespace,
            ),
            eq(
              privateRuntimeOperations.operationId,
              trigger.admission.operationId,
            ),
          ),
        )
        .limit(1);
      const [headBefore] = await connection.database
        .select({ fence: privateRuntimeThreadHeads.fence })
        .from(privateRuntimeThreadHeads)
        .where(
          and(
            eq(
              privateRuntimeThreadHeads.fixtureNamespace,
              fixture.fixtureNamespace,
            ),
            eq(privateRuntimeThreadHeads.ownerUserId, fixture.principalId),
            eq(privateRuntimeThreadHeads.threadId, fixture.thread.id),
          ),
        )
        .limit(1);
      const [runBefore] = await connection.database
        .select({
          status: privateModelRuns.status,
          failureKind: privateModelRuns.failureKind,
          inputManifestHash: privateModelRuns.inputManifestHash,
          startedAt: privateModelRuns.startedAt,
          completedAt: privateModelRuns.completedAt,
        })
        .from(privateModelRuns)
        .where(
          and(
            eq(privateModelRuns.fixtureNamespace, fixture.fixtureNamespace),
            eq(privateModelRuns.id, trigger.admission.operationId),
          ),
        )
        .limit(1);
      const graph = beforeRecovery.graphs[0];
      if (!operationBefore || !headBefore || !runBefore || !graph) {
        throw new Error("Expected the complete pre-recovery native state.");
      }
      originalGraphId = graph.graphId;
      const [reservationBefore] = await connection.database
        .select()
        .from(providerBudgetReservations)
        .where(
          and(
            eq(
              providerBudgetReservations.fixtureNamespace,
              fixture.fixtureNamespace,
            ),
            eq(providerBudgetReservations.graphId, graph.graphId),
          ),
        )
        .limit(1);
      if (!reservationBefore) {
        throw new Error("Expected the original native Provider reservation.");
      }
      originalReservationSnapshot = reservationBefore;
      expect(operationBefore).toMatchObject({
        state: "effect_pending",
        workerId: runInput.workerId,
      });
      expect(runBefore).toMatchObject({
        status: "withheld",
        failureKind: "pending_execution",
        completedAt: null,
        inputManifestHash: expect.stringMatching(/^[a-f0-9]{64}$/),
      });
      expect(publisherSnapshotManifestDigest).toMatch(/^[a-f0-9]{64}$/);
      expect(runBefore.inputManifestHash).toBe(publisherSnapshotManifestDigest);
      expect(runBefore.inputManifestHash).not.toBe(
        latestAttempt.receipt.admission.authorityProof.requestDigest,
      );

      const concurrentRecoveryResults = await Promise.all([
        executionStore.reconcileOperation({
          principalId: fixture.principalId,
          threadId: fixture.thread.id,
          operationId: trigger.admission.operationId,
        }),
        executionStore.reconcileOperation({
          principalId: fixture.principalId,
          threadId: fixture.thread.id,
          operationId: trigger.admission.operationId,
        }),
      ]);
      expect(
        concurrentRecoveryResults.map(({ status }) => status).sort(),
      ).toEqual(["finalized", "replayed"]);
      recoveryResult = concurrentRecoveryResults.find(
        ({ status }) => status === "finalized",
      );
      expect(recoveryResult).toEqual({
        status: "finalized",
        operationId: trigger.admission.operationId,
        failureKind: "runtime_candidate_unavailable",
      });

      const [operationAfter] = await connection.database
        .select()
        .from(privateRuntimeOperations)
        .where(
          and(
            eq(
              privateRuntimeOperations.fixtureNamespace,
              fixture.fixtureNamespace,
            ),
            eq(
              privateRuntimeOperations.operationId,
              trigger.admission.operationId,
            ),
          ),
        )
        .limit(1);
      const [headAfter] = await connection.database
        .select()
        .from(privateRuntimeThreadHeads)
        .where(
          and(
            eq(
              privateRuntimeThreadHeads.fixtureNamespace,
              fixture.fixtureNamespace,
            ),
            eq(privateRuntimeThreadHeads.ownerUserId, fixture.principalId),
            eq(privateRuntimeThreadHeads.threadId, fixture.thread.id),
          ),
        )
        .limit(1);
      const [runAfter] = await connection.database
        .select()
        .from(privateModelRuns)
        .where(
          and(
            eq(privateModelRuns.fixtureNamespace, fixture.fixtureNamespace),
            eq(privateModelRuns.id, trigger.admission.operationId),
          ),
        )
        .limit(1);
      const afterRecoveryRows = await fixture.nativeRows(
        trigger.admission.operationId,
      );
      const [reservationAfter] = await connection.database
        .select()
        .from(providerBudgetReservations)
        .where(
          and(
            eq(
              providerBudgetReservations.fixtureNamespace,
              fixture.fixtureNamespace,
            ),
            eq(providerBudgetReservations.graphId, graph.graphId),
          ),
        )
        .limit(1);
      const attemptAfterRecovery = await fixture.attemptService.readLatest({
        operationId: trigger.admission.operationId,
      });
      expect(operationAfter).toMatchObject({
        state: "failed",
        workerId: operationBefore.workerId,
        fence: operationBefore.fence,
      });
      expect(headAfter?.fence).toBe(headBefore.fence + 1n);
      expect(runAfter).toMatchObject({
        status: "withheld",
        failureKind: "runtime_candidate_unavailable",
        inputManifestHash: runBefore.inputManifestHash,
        startedAt: runBefore.startedAt,
      });
      expect(runAfter?.completedAt).toEqual(operationAfter?.updatedAt);
      expect(operationAfter?.claimedRunStartedAt).toEqual(runAfter?.startedAt);
      expect(afterRecoveryRows.publications).toEqual([]);
      expect(reservationAfter).toEqual(reservationBefore);
      expect(attemptAfterRecovery).toEqual(latestAttempt);
      expect(
        beforeRecoveryHistory.messages.filter(
          ({ authorType }) => authorType === "private_ai",
        ),
      ).toEqual([]);

      const immediateReplay = await executionStore.reconcileOperation({
        principalId: fixture.principalId,
        threadId: fixture.thread.id,
        operationId: trigger.admission.operationId,
      });
      expect(immediateReplay).toEqual({
        status: "replayed",
        operationId: trigger.admission.operationId,
        failureKind: "runtime_candidate_unavailable",
      });
      const [headAfterReplay] = await connection.database
        .select()
        .from(privateRuntimeThreadHeads)
        .where(
          and(
            eq(
              privateRuntimeThreadHeads.fixtureNamespace,
              fixture.fixtureNamespace,
            ),
            eq(privateRuntimeThreadHeads.ownerUserId, fixture.principalId),
            eq(privateRuntimeThreadHeads.threadId, fixture.thread.id),
          ),
        )
        .limit(1);
      expect(headAfterReplay).toEqual(headAfter);
      const [reservationAfterReplay] = await connection.database
        .select()
        .from(providerBudgetReservations)
        .where(
          and(
            eq(
              providerBudgetReservations.fixtureNamespace,
              fixture.fixtureNamespace,
            ),
            eq(providerBudgetReservations.graphId, graph.graphId),
          ),
        )
        .limit(1);
      expect(reservationAfterReplay).toEqual(reservationBefore);
    } finally {
      if (publisherEntryTimer !== null) clearTimeout(publisherEntryTimer);
      releasePublisher();
      try {
        if (hostRun !== null) hostResult = await hostRun;
      } finally {
        publicationFactorySpy.mockRestore();
      }
    }

    expect(hostResult).not.toBeNull();
    expect(hostResult?.status).not.toBe("published");
    const afterRelease = await fixture.nativeRows(
      trigger.admission.operationId,
    );
    expect(afterRelease.publications).toEqual([]);
    const afterReleaseHistory = await fixture
      .getConversationReader()
      .getThreadPage(fixture.principalId, fixture.thread.id);
    expect(
      afterReleaseHistory.messages.filter(
        ({ authorType }) => authorType === "private_ai",
      ),
    ).toEqual([]);
    expect(recoveryResult).toMatchObject({
      status: "finalized",
      operationId: trigger.admission.operationId,
      failureKind: "runtime_candidate_unavailable",
    });

    const nextIntent = await fixture.appendIntent(
      `New human after known reply recovery ${randomUUID()}`,
    );
    const nextResult = await fixture.createHost().run({
      admission: nextIntent.admission,
      workerId: `private-host-after-recovery-${randomUUID()}`,
      safetyIdentifier: `private-host-after-recovery-safety-${randomUUID()}`,
    });
    expect(nextResult.status).toBe("published");
    expect(fixture.fetch).toHaveBeenCalledTimes(2);
    const canonicalReplies = await connection.database
      .select({ modelRunId: privateMessages.modelRunId })
      .from(privateMessages)
      .where(
        and(
          eq(privateMessages.fixtureNamespace, fixture.fixtureNamespace),
          eq(privateMessages.ownerUserId, fixture.principalId),
          eq(privateMessages.threadId, fixture.thread.id),
          eq(privateMessages.authorType, "private_ai"),
        ),
      );
    expect(canonicalReplies).toEqual([
      { modelRunId: nextIntent.admission.operationId },
    ]);

    const [headBeforeOldReplay] = await connection.database
      .select()
      .from(privateRuntimeThreadHeads)
      .where(
        and(
          eq(
            privateRuntimeThreadHeads.fixtureNamespace,
            fixture.fixtureNamespace,
          ),
          eq(privateRuntimeThreadHeads.ownerUserId, fixture.principalId),
          eq(privateRuntimeThreadHeads.threadId, fixture.thread.id),
        ),
      )
      .limit(1);
    const oldOperationReplay = await createPrivateRuntimeExecutionStore({
      database: connection.database,
      fixtureNamespace: fixture.fixtureNamespace,
      leaseDurationMs: 1_000,
    }).reconcileOperation({
      principalId: fixture.principalId,
      threadId: fixture.thread.id,
      operationId: trigger.admission.operationId,
    });
    expect(oldOperationReplay).toEqual({
      status: "replayed",
      operationId: trigger.admission.operationId,
      failureKind: "runtime_candidate_unavailable",
    });
    const [headAfterOldReplay] = await connection.database
      .select()
      .from(privateRuntimeThreadHeads)
      .where(
        and(
          eq(
            privateRuntimeThreadHeads.fixtureNamespace,
            fixture.fixtureNamespace,
          ),
          eq(privateRuntimeThreadHeads.ownerUserId, fixture.principalId),
          eq(privateRuntimeThreadHeads.threadId, fixture.thread.id),
        ),
      )
      .limit(1);
    expect(headAfterOldReplay).toEqual(headBeforeOldReplay);
    if (originalGraphId === null || originalReservationSnapshot === null) {
      throw new Error("Expected the original reservation identity.");
    }
    const [reservationAfterNewTurnReplay] = await connection.database
      .select()
      .from(providerBudgetReservations)
      .where(
        and(
          eq(
            providerBudgetReservations.fixtureNamespace,
            fixture.fixtureNamespace,
          ),
          eq(providerBudgetReservations.graphId, originalGraphId),
        ),
      )
      .limit(1);
    expect(reservationAfterNewTurnReplay).toEqual(originalReservationSnapshot);
  });

  it("fresh-counts two canonical Personal turns with the synthetic SDK counter", async () => {
    const fixture = await createTurnHostFixture();
    const count = createSyntheticSdkCountInput(
      [fixture.wire.profile.requestedModel],
      {
        onCount: (_call, countNumber) => {
          expect(fixture.fetch).toHaveBeenCalledTimes(countNumber - 1);
        },
      },
    );
    fixture.hostOptions.countInput = count.countInput;

    const firstHumanText = `Counted first human ${randomUUID()}`;
    const first = await fixture.appendIntent(firstHumanText);
    const firstResult = await fixture.createHost().run({
      admission: first.admission,
      workerId: `counted-first-worker-${randomUUID()}`,
      safetyIdentifier: `counted-first-safety-${randomUUID()}`,
    });
    expect(firstResult.status).toBe("published");

    const secondHumanText = `Counted second human ${randomUUID()}`;
    const second = await fixture.appendIntent(secondHumanText);
    const secondResult = await fixture.createHost().run({
      admission: second.admission,
      workerId: `counted-second-worker-${randomUUID()}`,
      safetyIdentifier: `counted-second-safety-${randomUUID()}`,
    });
    expect(secondResult.status).toBe("published");

    expect(count.fetch).toHaveBeenCalledTimes(2);
    expect(count.calls.map(({ url }) => url)).toEqual([
      "https://api.openai.com/v1/responses/input_tokens",
      "https://api.openai.com/v1/responses/input_tokens",
    ]);
    expect(fixture.fetch).toHaveBeenCalledTimes(2);
    const secondCountRequest = JSON.parse(count.calls[1]!.body) as {
      model?: unknown;
      input?: unknown;
    };
    expect(secondCountRequest.model).toBe(fixture.wire.profile.requestedModel);
    expect(secondCountRequest.input).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "message",
          role: "assistant",
          content: expect.stringContaining(
            "The first synthetic reply is visible to the next turn.",
          ),
        }),
      ]),
    );
    const secondGenerationRequest = fixture.requests[1];
    if (!secondGenerationRequest) {
      throw new Error("Expected the second normal Provider request.");
    }
    expect(
      serializedMessages(secondGenerationRequest.body).some(
        ({ role, content }) =>
          role === "assistant" &&
          content.kind === "assistant_message" &&
          content.text ===
            "The first synthetic reply is visible to the next turn.",
      ),
    ).toBe(true);
    expect(
      serializedMessages(secondGenerationRequest.body).some(
        ({ role, content }) =>
          role === "user" &&
          content.kind === "human_message" &&
          content.text === secondHumanText,
      ),
    ).toBe(true);

    const canonical = await fixture
      .getConversationReader()
      .getThreadPage(fixture.principalId, fixture.thread.id);
    const canonicalReplies = canonical.messages.filter(
      ({ authorType }) => authorType === "private_ai",
    );
    expect(canonicalReplies.map(({ content }) => content)).toEqual([
      "The first synthetic reply is visible to the next turn.",
      "The second synthetic reply is persisted once.",
    ]);
    const runHistory = await fixture
      .getConversationReader()
      .getRunHistoryPage(fixture.principalId, fixture.thread.id);
    expect(runHistory.runs).toContainEqual(
      expect.objectContaining({
        id: first.admission.operationId,
        sourceMessageId: first.human.messageId,
        taskId: "AI-PRI-CONVERSE-001",
        status: "validated",
        failureKind: null,
      }),
    );
    expect(runHistory.runs).toContainEqual(
      expect.objectContaining({
        id: second.admission.operationId,
        sourceMessageId: second.human.messageId,
        taskId: "AI-PRI-CONVERSE-001",
        status: "validated",
        failureKind: null,
      }),
    );
  });

  it.each([
    { runtime: "v1 source", runtimeRevision: "runtime-v1", hasMemory: false },
    {
      runtime: "v3 Memory",
      runtimeRevision: privateRuntimeMemoryFeatureRevision,
      hasMemory: true,
    },
  ])(
    "refuses count after withdrawal between completed source load and fresh inspect ($runtime)",
    async ({ runtimeRevision, hasMemory }) => {
      const fixture = await createTurnHostFixture(runtimeRevision);
      const typedProfile = hasMemory
        ? await configureTypedPersonalProfile(fixture)
        : null;
      const memoryFixture = hasMemory
        ? await createActive107MemoryFixture(
            connection,
            connection,
            fixture.fixtureNamespace,
          )
        : null;
      if (memoryFixture) {
        expect(memoryFixture.harness.maya.id).toBe(fixture.principalId);
      }
      const count = createSyntheticSdkCountInput([
        typedProfile?.profile.modelProfile.requestedModel ??
          fixture.wire.profile.requestedModel,
      ]);
      fixture.hostOptions.countInput = count.countInput;
      const trigger = await fixture.appendIntent(
        `Count freshness withdrawal ${randomUUID()}`,
      );

      const originalFactory =
        privateRuntimeContextSourceLoaderModule.createPrivateRuntimeContextSourceLoader;
      let releaseLoad!: () => void;
      const loadReleased = new Promise<void>((resolve) => {
        releaseLoad = resolve;
      });
      let signalLoadReturned!: () => void;
      const loadReturned = new Promise<void>((resolve) => {
        signalLoadReturned = resolve;
      });
      let pauseFirstLoad = true;
      let heldLoadResult: unknown;
      const loaderFactorySpy = vi
        .spyOn(
          privateRuntimeContextSourceLoaderModule,
          "createPrivateRuntimeContextSourceLoader",
        )
        .mockImplementation((options) => {
          const loader = originalFactory(options);
          return {
            load: async (untrustedInput) => {
              const loaded = await loader.load(untrustedInput);
              if (pauseFirstLoad) {
                pauseFirstLoad = false;
                heldLoadResult = loaded;
                signalLoadReturned();
                await loadReleased;
              }
              return loaded;
            },
          };
        });

      let hostRun: Promise<PrivateRuntimeTurnHostResult> | null = null;
      let result: PrivateRuntimeTurnHostResult | null = null;
      let loadTimer: ReturnType<typeof setTimeout> | null = null;
      try {
        hostRun = fixture.createHost().run({
          admission: trigger.admission,
          workerId: `count-withdraw-worker-${randomUUID()}`,
          safetyIdentifier: `count-withdraw-safety-${randomUUID()}`,
        });
        await Promise.race([
          loadReturned,
          new Promise<never>((_, reject) => {
            loadTimer = setTimeout(
              () =>
                reject(
                  new Error("Host did not finish its initial source load."),
                ),
              10_000,
            );
          }),
        ]);
        expect(heldLoadResult).toMatchObject({ status: "allowed" });
        if (memoryFixture) {
          expect(heldLoadResult).toMatchObject({
            scope: {
              memoryProjections: [
                expect.objectContaining({
                  id: memoryFixture.memory.id,
                  version: memoryFixture.memory.version,
                }),
              ],
            },
          });
        }

        if (memoryFixture) {
          const withdrawal = await memoryFixture.learning.withdraw(
            fixture.principalId,
            memoryFixture.harness.caseId,
            memoryFixture.memory.id,
            {
              expectedMemoryVersion: memoryFixture.memory.version,
              idempotencyKey: `host_memory_withdraw_before_count_${randomUUID().replaceAll("-", "")}`,
            },
          );
          expect(withdrawal.learning.memory?.status).toBe("withdrawn");
        } else {
          const authority = await readPrivateContextAuthorityUsing(
            connection.database,
            {
              fixtureNamespace: fixture.fixtureNamespace,
              ownerUserId: fixture.principalId,
              threadId: fixture.thread.id,
            },
          );
          const source = authority.messages.find(
            ({ id }) => id === trigger.human.messageId,
          );
          if (!source)
            throw new Error("Expected the loaded human trigger row.");
          const withdrawal = await fixture
            .getConversationReader()
            .withdrawMessageFutureUse(
              fixture.principalId,
              source.id,
              {
                effectPreviewVersion:
                  privateFutureUseWithdrawalEffectPreviewVersion,
                expectedThreadId: fixture.thread.id,
                expectedMessageVersion: source.version,
                expectedFutureModelUseState: "eligible",
                expectedFutureModelUseVersion: source.futureModelUseVersion,
                expectedEligibilityEpoch: authority.authority.eligibilityEpoch,
              },
              `private_host_withdraw_before_count_${randomUUID()}`,
            );
          expect(withdrawal).toMatchObject({
            receipt: { commandType: "private_message.withdraw_future_use" },
          });
        }
        releaseLoad();
        result = await hostRun;
      } finally {
        if (loadTimer !== null) clearTimeout(loadTimer);
        releaseLoad();
        try {
          if (hostRun !== null) result = await hostRun;
        } finally {
          loaderFactorySpy.mockRestore();
        }
      }

      expect(result).toMatchObject({
        status: "not_completed",
        operationId: trigger.admission.operationId,
        stage: "context",
        reason: "count_unavailable",
      });
      expect(count.fetch).not.toHaveBeenCalled();
      expect(fixture.fetch).not.toHaveBeenCalled();
      const stoppedWithdrawal = await readPrivateRuntimeRecoveryEvidence(
        fixture,
        trigger.admission.operationId,
      );
      expect(stoppedWithdrawal.operation).toMatchObject({ state: "failed" });
      expect(stoppedWithdrawal.run).toMatchObject({
        status: "withheld",
        failureKind: "runtime_not_dispatched",
        inputManifestHash: null,
        completedAt: expect.any(Date),
      });
      expect(stoppedWithdrawal.attempt.status).toBe("not_found");
      expect(stoppedWithdrawal.native.attempts).toEqual([]);
      expect(stoppedWithdrawal.native.publications).toEqual([]);
      const memoryDependencies = await connection.database
        .select()
        .from(privateModelMemoryDependencies)
        .where(
          eq(
            privateModelMemoryDependencies.runId,
            trigger.admission.operationId,
          ),
        );
      expect(memoryDependencies).toEqual([]);
    },
  );

  it("stops a failed synthetic count before dispatch and permits the next human turn", async () => {
    const fixture = await createTurnHostFixture();
    const unavailableCount = createSyntheticSdkCountInput(
      [fixture.wire.profile.requestedModel],
      {
        respond: () =>
          new Response(
            JSON.stringify({
              error: { message: "synthetic count unavailable" },
            }),
            {
              status: 429,
              headers: { "content-type": "application/json" },
            },
          ),
      },
    );
    fixture.hostOptions.countInput = unavailableCount.countInput;
    const first = await fixture.appendIntent(
      `Count failure before dispatch ${randomUUID()}`,
    );
    const firstRunInput = {
      admission: first.admission,
      workerId: `count-failure-worker-${randomUUID()}`,
      safetyIdentifier: `count-failure-safety-${randomUUID()}`,
    };
    const firstResult = await fixture.createHost().run(firstRunInput);
    expect(firstResult).toMatchObject({
      status: "not_completed",
      operationId: first.admission.operationId,
      stage: "context",
      reason: "count_unavailable",
    });

    const stopped = await readPrivateRuntimeRecoveryEvidence(
      fixture,
      first.admission.operationId,
    );
    expect(stopped.run).toMatchObject({
      status: "withheld",
      failureKind: "runtime_not_dispatched",
      inputManifestHash: null,
      startedAt: expect.any(Date),
      completedAt: expect.any(Date),
      returnedModel: null,
      latencyMs: null,
    });
    expect(stopped.operation).toMatchObject({ state: "failed" });
    expect(stopped.attempt.status).toBe("not_found");
    expect(stopped.native.attempts).toEqual([]);
    expect(stopped.native.publications).toEqual([]);
    expect(unavailableCount.fetch).toHaveBeenCalledTimes(1);
    expect(unavailableCount.calls[0]?.url).toBe(
      "https://api.openai.com/v1/responses/input_tokens",
    );
    expect(fixture.fetch).not.toHaveBeenCalled();

    const countCallsBeforeReplay = unavailableCount.fetch.mock.calls.length;
    const generationCallsBeforeReplay = fixture.fetch.mock.calls.length;
    const firstReplay = await fixture.createHost().run(firstRunInput);
    expect(firstReplay).toMatchObject({
      status: "not_completed",
      operationId: first.admission.operationId,
      stage: "claim",
      reason: "terminal",
    });
    expect(unavailableCount.fetch).toHaveBeenCalledTimes(
      countCallsBeforeReplay,
    );
    expect(fixture.fetch).toHaveBeenCalledTimes(generationCallsBeforeReplay);
    const stoppedAfterReplay = await readPrivateRuntimeRecoveryEvidence(
      fixture,
      first.admission.operationId,
    );
    expect(stoppedAfterReplay.operation).toEqual(stopped.operation);
    expect(stoppedAfterReplay.head).toEqual(stopped.head);
    expect(stoppedAfterReplay.run).toEqual(stopped.run);
    expect(stoppedAfterReplay.native).toEqual(stopped.native);

    const nextCount = createSyntheticSdkCountInput([
      fixture.wire.profile.requestedModel,
    ]);
    fixture.hostOptions.countInput = nextCount.countInput;
    const next = await fixture.appendIntent(
      `Human after count failure ${randomUUID()}`,
    );
    const nextResult = await fixture.createHost().run({
      admission: next.admission,
      workerId: `count-recovery-next-worker-${randomUUID()}`,
      safetyIdentifier: `count-recovery-next-safety-${randomUUID()}`,
    });
    expect(nextResult).toMatchObject({
      status: "published",
      operationId: next.admission.operationId,
    });
    expect(nextCount.fetch).toHaveBeenCalledTimes(1);
    expect(fixture.fetch).toHaveBeenCalledTimes(1);
  });

  it("stops a registered preparation when the real availability gate denies first B1", async () => {
    const fixture = await createTurnHostFixture();
    const operationalBudget = createSyntheticOperationalBudgetEnvironment();
    fixture.hostOptions.operationalBudget = operationalBudget;
    const first = await fixture.appendIntent(
      `Blocked first dispatch gate ${randomUUID()}`,
    );
    const firstRunInput = {
      admission: first.admission,
      workerId: `blocked-first-dispatch-worker-${randomUUID()}`,
      safetyIdentifier: `blocked-first-dispatch-safety-${randomUUID()}`,
    };

    const originalFactory =
      conversationRuntimeAttemptServiceModule.createConversationRuntimeAttemptService;
    let transitioned = false;
    let reservationBeforeB1:
      typeof providerBudgetReservations.$inferSelect | null = null;
    const transitionSpy = vi
      .spyOn(
        conversationRuntimeAttemptServiceModule,
        "createConversationRuntimeAttemptService",
      )
      .mockImplementation((options) => {
        const service = originalFactory(options);
        const beginDispatch = service.beginDispatch;
        return {
          ...service,
          async beginDispatch(input: Parameters<typeof beginDispatch>[0]) {
            if (!transitioned) {
              const native = await fixture.nativeRows(
                first.admission.operationId,
              );
              const graph = native.graphs[0];
              if (!graph) {
                throw new Error("Expected registration before first B1.");
              }
              const [reservation] = await connection.database
                .select()
                .from(providerBudgetReservations)
                .where(
                  and(
                    eq(
                      providerBudgetReservations.fixtureNamespace,
                      fixture.fixtureNamespace,
                    ),
                    eq(providerBudgetReservations.graphId, graph.graphId),
                  ),
                )
                .limit(1);
              if (!reservation) {
                throw new Error("Expected the registered reservation.");
              }
              reservationBeforeB1 = reservation;
              transitioned = true;
              await fixture.providerOperationService.transitionAvailabilityGate(
                {
                  gateId: fixture.availability.gateId,
                  expectedRevision: fixture.availability.revision,
                  nextState: "blocked",
                  notBefore: null,
                  reasonCode: "synthetic_host_pre_b1_gate_block",
                  decisionDigest: digest(
                    `synthetic-pre-b1-block:${fixture.fixtureNamespace}`,
                  ),
                },
              );
            }
            return beginDispatch(input);
          },
        };
      });

    let result: PrivateRuntimeTurnHostResult | null = null;
    try {
      result = await fixture.createHost().run(firstRunInput);
    } finally {
      transitionSpy.mockRestore();
    }

    expect(transitioned).toBe(true);
    if (result === null) {
      throw new Error("Expected the host result after the gated dispatch.");
    }
    expect(result).toMatchObject({
      status: "not_completed",
      operationId: first.admission.operationId,
    });
    const stopped = await readPrivateRuntimeRecoveryEvidence(
      fixture,
      first.admission.operationId,
    );
    expect(stopped.operation).toMatchObject({ state: "failed" });
    expect(stopped.run).toMatchObject({
      status: "withheld",
      failureKind: "runtime_not_dispatched",
      inputManifestHash: null,
      startedAt: expect.any(Date),
      completedAt: expect.any(Date),
    });
    if (!stopped.head || !stopped.operation) {
      throw new Error("Expected stopped operation and head rows.");
    }
    if (stopped.operation.fence === null) {
      throw new Error("Expected a fenced operation after owned stop.");
    }
    expect(stopped.head.fence).toBe(stopped.operation.fence + 1n);
    expect(stopped.native.graphs).toHaveLength(1);
    expect(stopped.native.attempts).toEqual([]);
    expect(stopped.native.publications).toEqual([]);
    expect(reservationBeforeB1).not.toBeNull();
    expect(stopped.reservation).toEqual(reservationBeforeB1);
    expect(fixture.countInput).toHaveBeenCalledTimes(1);
    expect(fixture.fetch).not.toHaveBeenCalled();

    const countCallsBeforeReplay = fixture.countInput.mock.calls.length;
    const generationCallsBeforeReplay = fixture.fetch.mock.calls.length;
    const replay = await fixture.createHost().run(firstRunInput);
    expect(replay).toMatchObject({
      status: "not_completed",
      operationId: first.admission.operationId,
      stage: "recovery",
      reason: "runtime_not_dispatched",
    });
    expect(fixture.countInput).toHaveBeenCalledTimes(countCallsBeforeReplay);
    expect(fixture.fetch).toHaveBeenCalledTimes(generationCallsBeforeReplay);
    const afterReplay = await readPrivateRuntimeRecoveryEvidence(
      fixture,
      first.admission.operationId,
    );
    expect(afterReplay.operation).toEqual(stopped.operation);
    expect(afterReplay.head).toEqual(stopped.head);
    expect(afterReplay.run).toEqual(stopped.run);
    expect(afterReplay.native).toEqual(stopped.native);
    expect(afterReplay.reservation).toEqual(stopped.reservation);
    const quotaDecisions = await connection.database
      .select()
      .from(runtimeModelBudgetDecisions)
      .where(
        eq(
          runtimeModelBudgetDecisions.environmentName,
          operationalBudget.environmentName,
        ),
      );
    const quotaCounters = await connection.database
      .select()
      .from(runtimeModelBudgetCounters)
      .where(
        eq(
          runtimeModelBudgetCounters.environmentName,
          operationalBudget.environmentName,
        ),
      );
    expect(quotaDecisions).toEqual([]);
    expect(quotaCounters).toEqual([]);
  });

  it("refuses to stop a real effect-pending Provider attempt", async () => {
    const fixture = await createTurnHostFixture();
    const intent = await fixture.appendIntent(
      `Owned stop after real B1 ${randomUUID()}`,
    );
    const runInput = {
      admission: intent.admission,
      workerId: `owned-stop-after-b1-worker-${randomUUID()}`,
      safetyIdentifier: `owned-stop-after-b1-safety-${randomUUID()}`,
    };
    const heldPublisher = holdPrivateRuntimePublisher();
    const originalFactory =
      privateRuntimeExecutionStoreModule.createPrivateRuntimeExecutionStore;
    let acquiredTurn: unknown = null;
    const executionStoreSpy = vi
      .spyOn(
        privateRuntimeExecutionStoreModule,
        "createPrivateRuntimeExecutionStore",
      )
      .mockImplementation((options) => {
        const store = originalFactory(options);
        const acquire = store.acquire;
        return {
          ...store,
          async acquire(input: Parameters<typeof acquire>[0]) {
            const result = await acquire(input);
            if (result.status === "acquired") acquiredTurn = result.turn;
            return result;
          },
        };
      });

    let hostRun: Promise<PrivateRuntimeTurnHostResult> | null = null;
    let result: PrivateRuntimeTurnHostResult | null = null;
    try {
      hostRun = fixture.createHost().run(runInput);
      await waitForPrivateRuntimePublisher(heldPublisher.publisherEntered);
      if (acquiredTurn === null) {
        throw new Error("Expected the host to acquire its original turn.");
      }
      const before = await readPrivateRuntimeRecoveryEvidence(
        fixture,
        intent.admission.operationId,
      );
      expect(before.operation).toMatchObject({ state: "effect_pending" });
      expect(before.run).toMatchObject({
        status: "withheld",
        failureKind: "pending_execution",
        inputManifestHash: expect.stringMatching(/^[a-f0-9]{64}$/),
        completedAt: null,
      });
      expect(before.attempt).toMatchObject({
        status: "found",
        receipt: {
          firstTerminal: {
            sequence: 1,
            kind: "result",
            payload: { source: "provider", outcomeKind: "reply" },
          },
          nativeState: {
            providerOutcome: "runtime_known",
            validationOutcome: "validated",
            publicationOutcome: "withheld",
          },
        },
      });
      const stop = await originalFactory({
        database: connection.database,
        fixtureNamespace: fixture.fixtureNamespace,
        leaseDurationMs: fixture.hostOptions.leaseDurationMs,
      }).stopOwnedPreparation({
        principalId: fixture.principalId,
        turn: acquiredTurn,
        workerId: runInput.workerId,
      });
      expect(stop).toEqual({ status: "not_ready" });
      const after = await readPrivateRuntimeRecoveryEvidence(
        fixture,
        intent.admission.operationId,
      );
      expect(after.operation).toEqual(before.operation);
      expect(after.head).toEqual(before.head);
      expect(after.run).toEqual(before.run);
      expect(after.attempt).toEqual(before.attempt);
      expect(after.reservation).toEqual(before.reservation);
      expect(after.native).toEqual(before.native);
    } finally {
      heldPublisher.releasePublisher();
      executionStoreSpy.mockRestore();
      try {
        if (hostRun !== null) result = await hostRun;
      } finally {
        heldPublisher.restore();
      }
    }
    expect(result).toMatchObject({
      status: "published",
      operationId: intent.admission.operationId,
    });
    expect(fixture.fetch).toHaveBeenCalledTimes(1);
  });

  it("denies a summary continuation B1 without an adopted checkpoint while its claim is live", async () => {
    const fixture = await createTurnHostFixture();
    const profile = await configureTypedPersonalProfile(fixture);
    const operationalBudget = createSyntheticOperationalBudgetEnvironment();
    fixture.hostOptions.operationalBudget = operationalBudget;

    const suffix = randomUUID().replaceAll("-", "");
    const query = `direct-adoption-${suffix}`;
    const summaryText = `A real known summary for ${suffix}.`;
    const sourceText = (
      `Authorized historical source ${query}. ` +
      "The retained project record contains verified details. ".repeat(48)
    ).trim();
    const source = await fixture.appendIntent(sourceText);
    const trigger = await fixture.appendIntent(
      "Search the earlier authorized record and return its marker.",
    );
    const compaction = await configureCompactionHostForCurrentRun(fixture, {
      summaryTexts: [summaryText],
      replyTexts: [
        JSON.stringify({
          userVisibleText: `The authorized record is ${query}.`,
          safetyCheckRequested: false,
        }),
      ],
      maxProviderAttempts: 3,
      maxPasses: 1,
    });
    fixture.hostOptions.compaction = {
      ...fixture.hostOptions.compaction,
      retention: {
        ...fixture.hostOptions.compaction.retention,
        revision: `${fixture.hostOptions.compaction.retention.revision}/direct-adoption-v1`,
        keepRecentTokens: 0,
      },
    };
    fixture.hostOptions.tools = {
      ...fixture.hostOptions.tools,
      maxToolCalls: 1,
    };

    const callId = `call_direct_adoption_${suffix}`;
    const responseId = `resp_direct_adoption_${suffix}`;
    let conversationResponses = 0;
    fixture.setFetchResponder(({ body }) => {
      const request = JSON.parse(body) as { model?: unknown };
      if (request.model === compaction.summaryModelName) {
        return jsonResponse(
          successfulResponse(
            compaction.summaryModelName,
            summaryText,
            `resp_direct_adoption_summary_${suffix}`,
          ),
        );
      }
      if (request.model !== profile.profile.modelProfile.requestedModel) {
        throw new Error("Unexpected model in the direct-adoption consumer.");
      }
      conversationResponses += 1;
      if (conversationResponses !== 1) {
        throw new Error(
          "The direct-adoption probe must not fetch a third request.",
        );
      }
      const response = searchHistoryToolResponse(
        profile.profile.modelProfile.requestedModel,
        responseId,
        callId,
        query,
      );
      return jsonResponse({
        ...response,
        output: [
          {
            id: `message_${responseId}`,
            type: "message",
            role: "assistant",
            status: "completed",
            content: [
              {
                type: "output_text",
                text: "I will search the authorized historical record.",
                annotations: [],
              },
            ],
          },
          ...response.output,
        ],
      });
    });

    type ContinuationPlanInput = Parameters<
      CreatePrivateRuntimeTurnHostOptions["prepareContinuationPlan"]
    >[0];
    const originalPrepareContinuationPlan =
      fixture.hostOptions.prepareContinuationPlan;
    const summaryPlanCapture: { current: ContinuationPlanInput | null } = {
      current: null,
    };
    fixture.hostOptions.prepareContinuationPlan = (input) => {
      if (
        input.purpose === "compaction" &&
        input.requestKind === "summary" &&
        input.nextOrdinal === 2
      ) {
        summaryPlanCapture.current = structuredClone(input);
      }
      return originalPrepareContinuationPlan(input);
    };

    const originalCheckpointStoreFactory =
      privateRuntimeCheckpointStoreModule.createPrivateRuntimeCheckpointStore;
    let generatedCommitCallCount = 0;
    let capturedGeneratedCommitInput: unknown = null;
    let signalSummaryCommitEntered!: () => void;
    const summaryCommitEntered = new Promise<void>((resolve) => {
      signalSummaryCommitEntered = resolve;
    });
    let releaseSummaryCommit!: () => void;
    const summaryCommitGate = new Promise<void>((resolve) => {
      releaseSummaryCommit = resolve;
    });
    const checkpointStoreFactorySpy = vi
      .spyOn(
        privateRuntimeCheckpointStoreModule,
        "createPrivateRuntimeCheckpointStore",
      )
      .mockImplementation((options) => {
        const store = originalCheckpointStoreFactory(options);
        return {
          ...store,
          async commitGenerated(
            input: Parameters<typeof store.commitGenerated>[0],
          ) {
            generatedCommitCallCount += 1;
            capturedGeneratedCommitInput = structuredClone(input);
            signalSummaryCommitEntered();
            await summaryCommitGate;
            return { status: "unavailable" };
          },
        };
      });

    const runInput: PrivateRuntimeTurnHostRunInput = {
      admission: trigger.admission,
      workerId: `private-host-direct-adoption-${suffix}`,
      safetyIdentifier: `private-host-direct-adoption-safety-${suffix}`,
    };
    let hostError: unknown = null;
    let hostResult: PrivateRuntimeTurnHostResult | null = null;
    let hostRun: Promise<PrivateRuntimeTurnHostResult | null> | null = null;
    let pauseReleased = false;
    const releasePause = () => {
      if (pauseReleased) return;
      pauseReleased = true;
      releaseSummaryCommit();
    };
    const waitForSummaryCommit = async () => {
      let timer: ReturnType<typeof setTimeout> | null = null;
      try {
        await Promise.race([
          summaryCommitEntered,
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new Error("Host did not reach summary commit.")),
              10_000,
            );
          }),
        ]);
      } finally {
        if (timer !== null) clearTimeout(timer);
      }
    };

    try {
      hostRun = fixture
        .createHost()
        .run(runInput)
        .then(
          (result) => {
            hostResult = result;
            return result;
          },
          (error: unknown) => {
            hostError = error;
            return null;
          },
        );
      await waitForSummaryCommit();

      expect(generatedCommitCallCount).toBe(1);
      expect(capturedGeneratedCommitInput).not.toBeNull();
      const capturedSummaryPlanInput = summaryPlanCapture.current;
      if (capturedSummaryPlanInput === null) {
        throw new Error("Expected the real summary continuation plan input.");
      }
      const summaryPlanInput = capturedSummaryPlanInput;
      const operationId = trigger.admission.operationId;
      const registration = await fixture.operationService.read({
        operationId,
      });
      expect(registration.status).toBe("found");
      if (registration.status !== "found") {
        throw new Error("Expected the real native operation registration.");
      }
      const summaryAttempt = await fixture.attemptService.readLatest({
        operationId,
      });
      expect(summaryAttempt.status).toBe("found");
      if (summaryAttempt.status !== "found") {
        throw new Error("Expected the durable summary attempt.");
      }
      expect(summaryAttempt.receipt.admission).toMatchObject({
        ordinal: 2,
        purpose: "compaction",
      });
      expect(summaryAttempt.receipt.firstTerminal).toMatchObject({
        sequence: 1,
        kind: "result",
        payload: { source: "provider", outcomeKind: "summary" },
      });
      expect(summaryAttempt.receipt.nativeState).toEqual({
        providerOutcome: "runtime_known",
        validationOutcome: "validated",
        publicationOutcome: "withheld",
      });
      const summaryTerminal = summaryAttempt.receipt.firstTerminal;
      if (summaryTerminal === null) {
        throw new Error("Expected the summary first-terminal event.");
      }
      const summaryNodeLookup = await connection.database.transaction(
        (transaction) =>
          loadConversationRuntimeNodeUsing(
            transaction,
            fixture.fixtureNamespace,
            registration.receipt,
            summaryAttempt.receipt.admission.nodeId,
          ),
      );
      expect(summaryNodeLookup.status).toBe("found");
      if (summaryNodeLookup.status !== "found") {
        throw new Error("Expected the committed summary node.");
      }
      const summaryNode = summaryNodeLookup.node;
      expect(summaryNode).toMatchObject({
        ordinal: 2,
        purpose: "compaction",
        binding: { requestKind: "summary" },
        allowedPredecessorOutcome: "ecr_tool_continuation",
      });
      if (summaryNode.predecessorNodeId === null) {
        throw new Error("Expected the real tool predecessor node.");
      }
      const toolAttempt = await fixture.attemptService.read({
        operationId,
        nodeId: summaryNode.predecessorNodeId,
      });
      expect(toolAttempt.status).toBe("found");
      if (toolAttempt.status !== "found") {
        throw new Error("Expected the real scoped tool attempt.");
      }
      expect(toolAttempt.receipt.admission).toMatchObject({
        ordinal: 1,
        purpose: "reply",
      });
      expect(toolAttempt.receipt.firstTerminal).toMatchObject({
        sequence: 1,
        kind: "result",
        payload: { source: "provider", outcomeKind: "tool_continuation" },
      });
      expect(toolAttempt.receipt.nativeState).toEqual({
        providerOutcome: "runtime_known",
        validationOutcome: "validated",
        publicationOutcome: "withheld",
      });

      const executionStore = createPrivateRuntimeExecutionStore({
        database: connection.database,
        fixtureNamespace: fixture.fixtureNamespace,
        leaseDurationMs: fixture.hostOptions.leaseDurationMs,
      });
      const claimBefore = await executionStore.readClaim({
        principalId: fixture.principalId,
        turn: summaryPlanInput.turn,
      });
      expect(claimBefore.status).toBe("observed");
      if (claimBefore.status !== "observed" || claimBefore.claim === null) {
        throw new Error("Expected the live host execution claim.");
      }
      expect(claimBefore.claim).toMatchObject({
        operationId,
        threadId: trigger.admission.threadId,
        state: "active",
        fence: summaryPlanInput.turn.authority.fence,
      });

      const sourceLoader =
        privateRuntimeContextSourceLoaderModule.createPrivateRuntimeContextSourceLoader(
          {
            database: connection.database,
            fixtureNamespace: fixture.fixtureNamespace,
            sourceContentReadBatchSize:
              fixture.hostOptions.sourceContentReadBatchSize,
            ...(fixture.hostOptions.maxMemorySourceRows === undefined
              ? {}
              : {
                  maxMemorySourceRows: fixture.hostOptions.maxMemorySourceRows,
                }),
            supportedPublicationRuntimeRevisions:
              fixture.hostOptions.supportedPublicationRuntimeRevisions,
            checkpointMode: "generated",
          },
        );
      const loaded = await sourceLoader.load({
        principalId: fixture.principalId,
        turn: summaryPlanInput.turn,
        scopeId: randomUUID(),
      });
      expect(loaded.status).toBe("allowed");
      if (loaded.status !== "allowed") {
        throw new Error("Expected a fresh complete source view.");
      }
      expect(loaded.checkpoint).toBeNull();
      expect(loaded.checkpointGeneration).toBeNull();
      expect(loaded.scope.result).toBe("allowed");
      expect(loaded.messages.map(({ id }) => id)).toEqual([
        source.human.messageId,
        trigger.human.messageId,
      ]);
      const candidate = await assembleConversationContext(
        {
          turn: summaryPlanInput.turn,
          scope: loaded.scope,
          checkpoint: loaded.checkpoint,
          messages: loaded.messages,
          readStamp: loaded.readStamp,
          policy: fixture.hostOptions.policy,
          profile: profile.profile.modelProfile,
          safetyIdentifier: runInput.safetyIdentifier,
          snapshotId: randomUUID(),
          assembledAt: new Date().toISOString(),
          budgetProfile: fixture.hostOptions.budgetProfile,
        },
        { countInput: fixture.hostOptions.countInput },
      );
      expect(
        candidate.status,
        JSON.stringify({
          reason: candidate.status === "blocked" ? candidate.reason : null,
          measurements: compaction.countMeasurements.map(
            ({ requestBytes, inputTokens }) => ({
              requestBytes,
              inputTokens,
            }),
          ),
        }),
      ).toBe("ready");
      if (candidate.status !== "ready") {
        throw new Error("Expected the complete canonical source to fit.");
      }
      const candidateCountEvidenceMethod = candidate.countEvidence.method;
      if (candidateCountEvidenceMethod === "test_fixture") {
        throw new Error("Expected a count method accepted by native dispatch.");
      }
      const candidateCountEvidence: ContinuationPlanInput["countEvidence"] = {
        ...candidate.countEvidence,
        method: candidateCountEvidenceMethod,
      };
      expect(candidate.snapshot).toMatchObject({
        operationId,
        threadId: trigger.admission.threadId,
        checkpoint: null,
        availability: "complete",
        gaps: [],
        currentTriggerId: trigger.human.messageId,
        messages: loaded.messages,
        dependencies: loaded.scope.dependencyRefs,
      });

      const continuationPlan =
        await fixture.hostOptions.prepareContinuationPlan(
          structuredClone({
            turn: summaryPlanInput.turn,
            runPolicy: summaryPlanInput.runPolicy,
            reservation: summaryPlanInput.reservation,
            nextOrdinal: 3,
            purpose: "tool_continuation" as const,
            requestKind: "conversation" as const,
            profile,
            maxOutputTokens: profile.profile.modelProfile.maxOutputTokens,
            countEvidence: candidateCountEvidence,
          }),
        );
      expect(continuationPlan.status).toBe("ready");
      if (continuationPlan.status !== "ready") {
        throw new Error("Expected the original continuation plan to be ready.");
      }
      const nodeService = createConversationRuntimeNodeService({
        database: connection.database,
        fixtureNamespace: fixture.fixtureNamespace,
      });
      const appended = await nodeService.append({
        operationId,
        predecessor: {
          nodeId: summaryNode.nodeId,
          attemptId: summaryAttempt.receipt.admission.attemptId,
          resultEventDigest: summaryTerminal.eventDigest,
        },
        node: {
          logicalNodeKey: `direct-adoption-tool-continuation-${suffix}`,
          snapshotId: candidate.snapshot.snapshotId,
          purpose: "tool_continuation",
          profile,
          requestKind: "conversation",
          preview: candidate.actualPreview,
          boundary: fixture.boundary,
          worstCase: continuationPlan.worstCase,
        },
      });
      expect(appended.status).toBe("appended");
      if (appended.status !== "appended") {
        throw new Error("Expected a genuine summary continuation node.");
      }
      expect(appended.node).toMatchObject({
        ordinal: 3,
        purpose: "tool_continuation",
        binding: { requestKind: "conversation" },
        snapshotId: candidate.snapshot.snapshotId,
        predecessorNodeId: summaryNode.nodeId,
        allowedPredecessorOutcome: "ecr_summary",
      });

      const authorizeInput = {
        fixtureNamespace: fixture.fixtureNamespace,
        principalId: fixture.principalId,
        workerId: runInput.workerId,
        turn: summaryPlanInput.turn,
        scope: loaded.scope,
        snapshot: candidate.snapshot,
        readStamp: loaded.readStamp,
        supportedPublicationRuntimeRevisions:
          fixture.hostOptions.supportedPublicationRuntimeRevisions,
      };
      const before = await readPrivateRuntimeRecoveryEvidence(
        fixture,
        operationId,
      );
      if (
        !before.operation ||
        !before.head ||
        !before.run ||
        !before.reservation
      ) {
        throw new Error(
          "Expected the live operation and original reservation.",
        );
      }
      expect(before.operation.state).toBe("effect_pending");
      expect(before.native.attempts).toHaveLength(2);
      expect(before.native.publications).toHaveLength(0);
      expect(await readMultiPassCheckpoint(fixture)).toBeNull();

      const readAttemptEvents = async (attemptIds: readonly string[]) =>
        connection.database
          .select()
          .from(providerRuntimeAttemptEvents)
          .where(
            and(
              eq(
                providerRuntimeAttemptEvents.fixtureNamespace,
                fixture.fixtureNamespace,
              ),
              inArray(providerRuntimeAttemptEvents.attemptId, [...attemptIds]),
            ),
          )
          .orderBy(
            asc(providerRuntimeAttemptEvents.attemptId),
            asc(providerRuntimeAttemptEvents.sequence),
          );
      const eventRowsBefore = await readAttemptEvents(
        before.native.attempts.map(({ attemptId }) => attemptId),
      );
      const budgetDecisionsBefore = await connection.database
        .select()
        .from(runtimeModelBudgetDecisions)
        .where(
          and(
            eq(
              runtimeModelBudgetDecisions.environmentName,
              operationalBudget.environmentName,
            ),
            eq(runtimeModelBudgetDecisions.operationId, operationId),
          ),
        )
        .orderBy(asc(runtimeModelBudgetDecisions.attemptNumber));
      const budgetCountersBefore = await connection.database
        .select()
        .from(runtimeModelBudgetCounters)
        .where(
          eq(
            runtimeModelBudgetCounters.environmentName,
            operationalBudget.environmentName,
          ),
        )
        .orderBy(
          asc(runtimeModelBudgetCounters.boundary),
          asc(runtimeModelBudgetCounters.scopeHash),
          asc(runtimeModelBudgetCounters.windowStart),
        );

      let authorizeCallCount = 0;
      let captureSucceeded = false;
      let delegatedAuthorizationStatus: string | null = null;
      const authorizeWithin: ConversationRuntimeBeginDispatchInput["authorizeWithin"] =
        async (transaction, identity) => {
          authorizeCallCount += 1;
          captureSucceeded =
            privateRuntimeDispatchAuthorityModule.capturePrivateRuntimeDispatchInput(
              authorizeInput,
              identity,
            ) !== null;
          const authorized =
            await privateRuntimeDispatchAuthorityModule.authorizePrivateRuntimeDispatchUsing(
              transaction,
              authorizeInput,
              identity,
            );
          delegatedAuthorizationStatus = authorized.status;
          return authorized;
        };
      const dispatch = await fixture.attemptService.beginDispatch({
        operationId,
        nodeId: appended.node.nodeId,
        snapshotId: candidate.snapshot.snapshotId,
        profile,
        requestKind: "conversation",
        preview: candidate.actualPreview,
        expectedAuthorizationRevision:
          registration.receipt.authorization.revision,
        expectedBudgetRevision:
          summaryAttempt.receipt.admission.budgetRevisionAfter,
        availability: continuationPlan.availability,
        semantic: continuationPlan.semantic,
        costEvidence: {
          countEvidence: candidateCountEvidence,
          costPolicyRef: profile.profile.costPolicyRef,
          worstCase: continuationPlan.worstCase,
        },
        boundary: fixture.boundary,
        authorizeWithin,
      });
      expect(authorizeCallCount).toBe(1);
      expect(captureSucceeded).toBe(true);
      expect(delegatedAuthorizationStatus).toBe("denied");
      expect(dispatch).toEqual({ status: "denied" });

      const after = await readPrivateRuntimeRecoveryEvidence(
        fixture,
        operationId,
      );
      expect(after.operation).toEqual(before.operation);
      expect(after.head).toEqual(before.head);
      expect(after.run).toEqual(before.run);
      expect(after.reservation).toEqual(before.reservation);
      expect(after.native).toEqual(before.native);
      expect(await readMultiPassCheckpoint(fixture)).toBeNull();
      expect(
        await readAttemptEvents(
          after.native.attempts.map(({ attemptId }) => attemptId),
        ),
      ).toEqual(eventRowsBefore);
      expect(
        await connection.database
          .select()
          .from(runtimeModelBudgetDecisions)
          .where(
            and(
              eq(
                runtimeModelBudgetDecisions.environmentName,
                operationalBudget.environmentName,
              ),
              eq(runtimeModelBudgetDecisions.operationId, operationId),
            ),
          )
          .orderBy(asc(runtimeModelBudgetDecisions.attemptNumber)),
      ).toEqual(budgetDecisionsBefore);
      expect(
        await connection.database
          .select()
          .from(runtimeModelBudgetCounters)
          .where(
            eq(
              runtimeModelBudgetCounters.environmentName,
              operationalBudget.environmentName,
            ),
          )
          .orderBy(
            asc(runtimeModelBudgetCounters.boundary),
            asc(runtimeModelBudgetCounters.scopeHash),
            asc(runtimeModelBudgetCounters.windowStart),
          ),
      ).toEqual(budgetCountersBefore);
      const claimAfter = await executionStore.readClaim({
        principalId: fixture.principalId,
        turn: summaryPlanInput.turn,
      });
      expect(claimAfter.status).toBe("observed");
      if (claimAfter.status !== "observed" || claimAfter.claim === null) {
        throw new Error("Expected the original host claim to remain active.");
      }
      expect(claimAfter.claim).toEqual(claimBefore.claim);
      expect(fixture.fetch).toHaveBeenCalledTimes(2);
    } finally {
      releasePause();
      if (hostRun !== null) await hostRun;
      checkpointStoreFactorySpy.mockRestore();
      fixture.hostOptions.prepareContinuationPlan =
        originalPrepareContinuationPlan;
    }

    expect(hostError).toBeNull();
    expect(hostResult).toMatchObject({
      status: "not_completed",
      operationId: trigger.admission.operationId,
    });
    expect(generatedCommitCallCount).toBe(1);
    expect(fixture.fetch).toHaveBeenCalledTimes(2);
    expect(await readMultiPassCheckpoint(fixture)).toBeNull();
  });

  it.each([
    {
      scenario: "initial_pressure",
      historyRepeats: [40, 40],
      toolPressure: false,
    },
    {
      scenario: "tool_pressure",
      historyRepeats: [48],
      toolPressure: true,
    },
  ] as const)(
    "publishes by lowering initial retention without a checkpoint ($scenario)",
    async ({ scenario, historyRepeats, toolPressure }) => {
      const fixture = await createTurnHostFixture();
      const profile = await configureTypedPersonalProfile(fixture);
      fixture.hostOptions.operationalBudget =
        createSyntheticOperationalBudgetEnvironment();

      const suffix = randomUUID().replaceAll("-", "");
      const query = `initial-retention-${suffix}`;
      const historyTexts = historyRepeats.map((repeat, index) =>
        (
          `Authorized historical segment ${index + 1} ${suffix} ${query}. ` +
          "The retained project record contains verified details. ".repeat(
            repeat,
          )
        ).trim(),
      );
      for (const historyText of historyTexts) {
        expect(historyText.length).toBeLessThan(4_000);
      }
      const history: Array<Awaited<ReturnType<typeof fixture.appendIntent>>> =
        [];
      for (const historyText of historyTexts) {
        history.push(await fixture.appendIntent(historyText));
      }
      const triggerText = toolPressure
        ? "Search the earlier authorized record and return its marker."
        : `Use the two earlier verified segments to answer ${suffix}.`;
      const trigger = await fixture.appendIntent(triggerText);
      const summaryText = `A bounded historical summary for ${suffix}.`;
      const finalReplyText = toolPressure
        ? `The authorized record is ${query}.`
        : `The earlier verified history is summarized for ${suffix}.`;
      const compaction = await configureCompactionHostForCurrentRun(fixture, {
        summaryTexts: [summaryText],
        replyTexts: [
          JSON.stringify({
            userVisibleText: finalReplyText,
            safetyCheckRequested: false,
          }),
        ],
        maxProviderAttempts: 3,
        maxPasses: 1,
      });
      fixture.hostOptions.compaction = {
        ...fixture.hostOptions.compaction,
        retention: {
          ...fixture.hostOptions.compaction.retention,
          revision: `${fixture.hostOptions.compaction.retention.revision}/s55a-${scenario}`,
          keepRecentTokens: 6_000,
        },
      };
      fixture.hostOptions.tools = {
        ...fixture.hostOptions.tools,
        maxToolCalls: 1,
      };

      const conversationBudget = fixture.hostOptions.budgetProfile;
      const effectiveInputCapacity = Math.min(
        conversationBudget.maxInputTokens,
        conversationBudget.window -
          conversationBudget.outputReserve -
          conversationBudget.safetyMargin,
        conversationBudget.compactionTriggerTokens,
      );
      const countRequestBodies: string[] = [];
      const actualByteCounter = fixture.hostOptions.countInput;
      fixture.hostOptions.countInput = vi.fn(async (projection) => {
        countRequestBodies.push(JSON.stringify(projection.request));
        return actualByteCounter(projection);
      });

      const callId = `call_initial_retention_${suffix}`;
      const responseId = `resp_initial_retention_${suffix}`;
      const summaryRequestBodies: string[] = [];
      const conversationRequestBodies: string[] = [];
      const firstSummaryRequestCountPosition: { value: number | null } = {
        value: null,
      };
      let conversationRequestCount = 0;
      fixture.setFetchResponder(({ body }) => {
        const request = JSON.parse(body) as { model?: unknown };
        if (request.model === compaction.summaryModelName) {
          if (firstSummaryRequestCountPosition.value === null) {
            firstSummaryRequestCountPosition.value =
              compaction.countMeasurements.length;
          }
          summaryRequestBodies.push(body);
          return jsonResponse(
            successfulResponse(
              compaction.summaryModelName,
              summaryText,
              `resp_initial_retention_summary_${suffix}`,
            ),
          );
        }
        if (request.model !== profile.profile.modelProfile.requestedModel) {
          throw new Error("Unexpected model in the initial-retention case.");
        }
        conversationRequestBodies.push(body);
        conversationRequestCount += 1;
        if (toolPressure && conversationRequestCount === 1) {
          const response = searchHistoryToolResponse(
            profile.profile.modelProfile.requestedModel,
            responseId,
            callId,
            query,
          );
          return jsonResponse({
            ...response,
            output: [
              {
                id: `message_${responseId}`,
                type: "message",
                role: "assistant",
                status: "completed",
                content: [
                  {
                    type: "output_text",
                    text: "I will search the authorized historical record.",
                    annotations: [],
                  },
                ],
              },
              ...response.output,
            ],
          });
        }
        return jsonResponse(
          successfulResponse(
            profile.profile.modelProfile.requestedModel,
            JSON.stringify({
              userVisibleText: finalReplyText,
              safetyCheckRequested: false,
            }),
            `resp_initial_retention_reply_${suffix}_${conversationRequestCount}`,
          ),
        );
      });

      const canonicalMessagesBefore = await connection.database
        .select({ id: privateMessages.id, content: privateMessages.content })
        .from(privateMessages)
        .where(
          and(
            eq(privateMessages.fixtureNamespace, fixture.fixtureNamespace),
            eq(privateMessages.threadId, fixture.thread.id),
          ),
        )
        .orderBy(asc(privateMessages.threadSequence));
      expect(canonicalMessagesBefore.map(({ id }) => id)).toEqual([
        ...history.map(({ human }) => human.messageId),
        trigger.human.messageId,
      ]);
      expect(await readMultiPassCheckpoint(fixture)).toBeNull();

      const runInput = {
        admission: trigger.admission,
        workerId: `private-host-initial-retention-${scenario}-${suffix}`,
        safetyIdentifier: `private-host-initial-retention-safety-${suffix}`,
      };
      const result = await fixture.createHost().run(runInput);
      const native = await fixture.nativeRows(trigger.admission.operationId);
      const checkpoint = await readMultiPassCheckpoint(fixture);
      const canonicalMessagesAfter = await connection.database
        .select({
          id: privateMessages.id,
          authorType: privateMessages.authorType,
          content: privateMessages.content,
          sequence: privateMessages.threadSequence,
        })
        .from(privateMessages)
        .where(
          and(
            eq(privateMessages.fixtureNamespace, fixture.fixtureNamespace),
            eq(privateMessages.threadId, fixture.thread.id),
          ),
        )
        .orderBy(asc(privateMessages.threadSequence));
      const toolOutputCountIndex = countRequestBodies.findIndex((body) =>
        body.includes("function_call_output"),
      );
      const toolOutputCountIndexes = countRequestBodies
        .map((body, index) =>
          body.includes("function_call_output") ? index : -1,
        )
        .filter((index) => index >= 0);
      const summaryRequestCountPosition =
        firstSummaryRequestCountPosition.value;
      const preSummaryToolOutputCountIndexes =
        summaryRequestCountPosition === null
          ? []
          : toolOutputCountIndexes.filter(
              (index) => index < summaryRequestCountPosition,
            );
      const postSummaryToolOutputCountIndexes =
        summaryRequestCountPosition === null
          ? []
          : toolOutputCountIndexes.filter(
              (index) => index >= summaryRequestCountPosition,
            );
      const diagnostic = JSON.stringify({
        scenario,
        result:
          result.status === "not_completed"
            ? {
                status: result.status,
                stage: result.stage,
                reason: result.reason,
                providerOutcomeKind: result.providerOutcomeKind,
                attemptId: result.attemptId,
              }
            : { status: result.status },
        effectiveInputCapacity,
        countMeasurements: compaction.countMeasurements.map(
          ({ requestBytes, inputTokens }) => ({ requestBytes, inputTokens }),
        ),
        toolOutputCountIndex,
        toolOutputInputTokensByProjection: toolOutputCountIndexes.map(
          (index) => compaction.countMeasurements[index]?.inputTokens ?? null,
        ),
        summaryRequestCountPosition,
        preSummaryToolOutputInputTokens: preSummaryToolOutputCountIndexes.map(
          (index) => compaction.countMeasurements[index]?.inputTokens ?? null,
        ),
        postSummaryToolOutputInputTokens: postSummaryToolOutputCountIndexes.map(
          (index) => compaction.countMeasurements[index]?.inputTokens ?? null,
        ),
        toolOutputInputTokens:
          toolOutputCountIndex < 0
            ? null
            : compaction.countMeasurements[toolOutputCountIndex]?.inputTokens,
        sdkRequests: fixture.requests.length,
        native: {
          operations: native.operations.length,
          graphs: native.graphs.length,
          attempts: native.attempts.length,
          publications: native.publications.length,
        },
        checkpoint:
          checkpoint === null
            ? null
            : {
                revision: checkpoint.revision.toString(),
                throughSeq: String(checkpoint.throughSeq),
              },
      });

      expect(result, diagnostic).toMatchObject({
        status: "published",
        operationId: trigger.admission.operationId,
      });
      expect(result.status, diagnostic).toBe("published");
      if (result.status !== "published") {
        throw new Error("Expected the real host to publish after compaction.");
      }
      expect(fixture.hostOptions.compaction.retention.keepRecentTokens).toBe(
        6_000,
      );
      const initialInputTokens = compaction.countMeasurements[0]?.inputTokens;
      expect(initialInputTokens).toBeDefined();
      if (initialInputTokens === undefined) {
        throw new Error("Expected a real initial SDK request count.");
      }
      if (toolPressure) {
        expect(initialInputTokens).toBeLessThanOrEqual(effectiveInputCapacity);
        expect(summaryRequestCountPosition).not.toBeNull();
        if (summaryRequestCountPosition === null) {
          throw new Error(
            "Expected the actual first summary request count boundary.",
          );
        }
        expect(preSummaryToolOutputCountIndexes).toHaveLength(2);
        for (const index of preSummaryToolOutputCountIndexes) {
          const measuredToolInputTokens =
            compaction.countMeasurements[index]?.inputTokens;
          expect(measuredToolInputTokens).toBeDefined();
          if (measuredToolInputTokens === undefined) {
            throw new Error(
              "Expected a measured completed tool-frame request.",
            );
          }
          expect(measuredToolInputTokens).toBeGreaterThan(7_000);
        }
        const finalToolFrameCountIndex =
          postSummaryToolOutputCountIndexes.at(-1);
        expect(finalToolFrameCountIndex).toBeDefined();
        if (finalToolFrameCountIndex === undefined) {
          throw new Error("Expected the post-summary full tool-frame count.");
        }
        const finalToolFrameInputTokens =
          compaction.countMeasurements[finalToolFrameCountIndex]?.inputTokens;
        expect(finalToolFrameInputTokens).toBeDefined();
        if (finalToolFrameInputTokens === undefined) {
          throw new Error("Expected the final full tool-frame measurement.");
        }
        expect(finalToolFrameInputTokens).toBeLessThanOrEqual(
          effectiveInputCapacity,
        );
        const toolOutputInputTokens =
          compaction.countMeasurements[toolOutputCountIndex]?.inputTokens;
        expect(toolOutputInputTokens).toBeDefined();
        if (toolOutputInputTokens === undefined) {
          throw new Error("Expected the replayed tool-frame count.");
        }
        expect(toolOutputInputTokens).toBeGreaterThan(7_000);
      } else {
        expect(initialInputTokens).toBeGreaterThan(7_000);
      }
      const finalRequestInputTokens =
        compaction.countMeasurements.at(-1)?.inputTokens;
      expect(finalRequestInputTokens).toBeDefined();
      if (finalRequestInputTokens === undefined) {
        throw new Error("Expected the final complete request measurement.");
      }
      expect(finalRequestInputTokens).toBeLessThanOrEqual(
        effectiveInputCapacity,
      );
      expect(summaryRequestBodies).toHaveLength(1);
      expect(fixture.requests).toHaveLength(toolPressure ? 3 : 2);
      expect(native.attempts).toHaveLength(toolPressure ? 3 : 2);
      expect(native.publications).toHaveLength(1);
      expect(checkpoint).not.toBeNull();
      if (checkpoint === null) {
        throw new Error("Expected a newly generated checkpoint.");
      }
      const generationProof =
        privateRuntimeCheckpointGenerationProofSchema.safeParse(
          checkpoint.generationProof,
        );
      expect(generationProof.success).toBe(true);
      expect(
        canonicalMessagesAfter.slice(0, canonicalMessagesBefore.length),
      ).toMatchObject(canonicalMessagesBefore);
      expect(canonicalMessagesAfter).toContainEqual(
        expect.objectContaining({
          authorType: "private_ai",
          content: finalReplyText,
        }),
      );
      expect(result.outputMessageId).toBeDefined();

      const summaryBody = summaryRequestBodies[0];
      if (!summaryBody) {
        throw new Error("Expected the actual summary request body.");
      }
      expect(historyTexts.some((text) => summaryBody.includes(text))).toBe(
        true,
      );
      expect(summaryBody).not.toContain(triggerText);
      const finalConversationBody = conversationRequestBodies.at(-1);
      if (!finalConversationBody) {
        throw new Error("Expected the final conversation request body.");
      }
      expect(finalConversationBody).toContain(summaryText);
      expect(finalConversationBody).toContain(triggerText);

      const historyAndTriggerSequences = canonicalMessagesAfter.filter(
        ({ id }) =>
          history.some(({ human }) => human.messageId === id) ||
          id === trigger.human.messageId,
      );
      const triggerSequence = historyAndTriggerSequences.find(
        ({ id }) => id === trigger.human.messageId,
      )?.sequence;
      expect(triggerSequence).toBeDefined();
      if (triggerSequence === undefined) {
        throw new Error("Expected the current trigger sequence.");
      }
      expect(checkpoint.throughSeq).toBeLessThan(BigInt(triggerSequence));
      const checkpointSourceRefs = sourceRefSchema
        .array()
        .parse(checkpoint.sourceRefs);
      expect(checkpointSourceRefs.length).toBeGreaterThan(0);
      expect(
        checkpointSourceRefs.every((ref) =>
          history.some(({ human }) => human.messageId === ref.sourceId),
        ),
      ).toBe(true);

      if (toolPressure) {
        if (toolOutputCountIndex < 0) {
          throw new Error(
            "Expected the real completed tool output to be counted.",
          );
        }
        const toolOutput = firstToolOutput(
          countRequestBodies[toolOutputCountIndex] ?? "",
        );
        expect(toolOutput.callId).toBe(callId);
        expect(toolOutput.result.status).toBe("ok");
        expect(toolOutput.result.items).toContainEqual(
          expect.objectContaining({
            ref: expect.objectContaining({
              sourceId: history[0]?.human.messageId,
            }),
            text: Array.from(historyTexts[0] ?? "")
              .slice(0, 500)
              .join(""),
            isExcerpt: true,
          }),
        );
        expect(firstToolOutput(finalConversationBody)).toEqual(toolOutput);
        expect(serializedInputItems(finalConversationBody)).toContainEqual(
          expect.objectContaining({
            type: "message",
            role: "assistant",
            content: expect.arrayContaining([
              expect.objectContaining({
                type: "output_text",
                text: "I will search the authorized historical record.",
              }),
            ]),
          }),
        );
      } else {
        const retainedHistory = canonicalMessagesAfter.filter(
          ({ id, sequence }) =>
            history.some(({ human }) => human.messageId === id) &&
            BigInt(sequence) > checkpoint.throughSeq,
        );
        for (const retained of retainedHistory) {
          const text =
            historyTexts[
              history.findIndex(({ human }) => human.messageId === retained.id)
            ];
          expect(text).toBeDefined();
          if (text === undefined) {
            throw new Error("Expected the retained canonical history text.");
          }
          expect(finalConversationBody).toContain(text);
        }
      }
    },
  );

  it("extends a previous-turn checkpoint under first tool pressure without resetting pass allowance", async () => {
    const fixture = await createTurnHostFixture();
    const profile = await configureTypedPersonalProfile(fixture);
    fixture.hostOptions.operationalBudget =
      createSyntheticOperationalBudgetEnvironment();

    const suffix = randomUUID().replaceAll("-", "");
    const firstHistoryTexts = [
      (
        `S55C first history ${suffix}. ` +
        "The first verified project decision remains relevant. ".repeat(40)
      ).trim(),
      (
        `S55C second history ${suffix}. ` +
        "The second verified project detail remains relevant. ".repeat(40)
      ).trim(),
    ] as const;
    const previousTurnQuery = `s55c-prior-turn-long-trigger-${suffix}`;
    const previousTurnLongTriggerText =
      `${previousTurnQuery}: ` +
      "The retained project record contains verified details. "
        .repeat(48)
        .trimEnd();
    const nextTurnTriggerText = `Search the prior turn for ${previousTurnQuery} and return its marker.`;
    expect(firstHistoryTexts.every((text) => text.length < 4_000)).toBe(true);
    expect(previousTurnLongTriggerText.length).toBeLessThan(4_000);
    expect(nextTurnTriggerText.length).toBeLessThan(200);

    const firstHistory = await fixture.appendIntent(firstHistoryTexts[0]);
    const secondHistory = await fixture.appendIntent(firstHistoryTexts[1]);
    const previousTurnTrigger = await fixture.appendIntent(
      previousTurnLongTriggerText,
    );
    const firstReplyText = `First published answer ${suffix}.`;
    const secondReplyText = `The prior turn source ${previousTurnQuery} was found and summarized.`;
    const firstSummaryText = `First checkpoint summary ${suffix}: the earlier project history is verified.`;
    const firstSecondPhaseSummaryText = `First checkpoint continuation ${suffix}: preserve the prior-turn context.`;
    const secondSummaryText = `Second checkpoint summary ${suffix}: the prior-turn lookup source was verified.`;
    const compaction = await configureCompactionHostForCurrentRun(fixture, {
      summaryTexts: [
        firstSummaryText,
        firstSecondPhaseSummaryText,
        secondSummaryText,
      ],
      replyTexts: [
        JSON.stringify({
          userVisibleText: firstReplyText,
          safetyCheckRequested: false,
        }),
        JSON.stringify({
          userVisibleText: secondReplyText,
          safetyCheckRequested: false,
        }),
      ],
      maxProviderAttempts: 3,
      maxPasses: 1,
    });
    const configuredCompaction = fixture.hostOptions.compaction;
    if (configuredCompaction === undefined) {
      throw new Error("Expected the configured synthetic compaction policy.");
    }
    const firstRetentionRevision = `${configuredCompaction.retention.revision}/s55c-first-turn`;
    fixture.hostOptions.compaction = {
      ...configuredCompaction,
      retention: {
        ...configuredCompaction.retention,
        revision: firstRetentionRevision,
        keepRecentTokens: 0,
      },
      maxPasses: 1,
    };
    fixture.hostOptions.tools = {
      ...fixture.hostOptions.tools,
      maxToolCalls: 1,
    };

    const countRequestBodies: string[] = [];
    const actualByteCounter = fixture.hostOptions.countInput;
    fixture.hostOptions.countInput = vi.fn(async (projection) => {
      countRequestBodies.push(JSON.stringify(projection.request));
      return await actualByteCounter(projection);
    });

    const callId = `call_s55c_prior_turn_${suffix}`;
    const responseId = `resp_s55c_prior_turn_${suffix}`;
    const toolAssistantText =
      "I will search the previous turn's authorized source now.";
    const firstTurnSummaryBodies: string[] = [];
    const secondTurnSummaryBodies: string[] = [];
    const firstTurnConversationBodies: string[] = [];
    const secondTurnConversationBodies: string[] = [];
    const firstSummaryCountPosition: { value: number | null } = {
      value: null,
    };
    const secondSummaryCountPosition: { value: number | null } = {
      value: null,
    };
    let activeTurn: "previous_turn" | "next_turn" = "previous_turn";
    let firstTurnSummaryRequestCount = 0;
    let secondTurnSummaryRequestCount = 0;
    fixture.setFetchResponder(({ body }) => {
      const request = JSON.parse(body) as { model?: unknown };
      if (request.model === compaction.summaryModelName) {
        if (activeTurn === "previous_turn") {
          firstTurnSummaryBodies.push(body);
          firstTurnSummaryRequestCount += 1;
          if (firstSummaryCountPosition.value === null) {
            firstSummaryCountPosition.value =
              compaction.countMeasurements.length;
          }
          const text =
            firstTurnSummaryRequestCount === 1
              ? firstSummaryText
              : firstSecondPhaseSummaryText;
          return jsonResponse(
            successfulResponse(
              compaction.summaryModelName,
              text,
              `resp_s55c_first_summary_${suffix}_${firstTurnSummaryRequestCount}`,
            ),
          );
        }
        secondTurnSummaryBodies.push(body);
        secondTurnSummaryRequestCount += 1;
        if (secondSummaryCountPosition.value === null) {
          secondSummaryCountPosition.value =
            compaction.countMeasurements.length;
        }
        if (secondTurnSummaryRequestCount !== 1) {
          throw new Error("Unexpected extra second-turn summary request.");
        }
        return jsonResponse(
          successfulResponse(
            compaction.summaryModelName,
            secondSummaryText,
            `resp_s55c_second_summary_${suffix}`,
          ),
        );
      }
      if (request.model !== profile.profile.modelProfile.requestedModel) {
        throw new Error("Unexpected model in the S5.5c consumer.");
      }

      if (activeTurn === "previous_turn") {
        firstTurnConversationBodies.push(body);
        if (firstTurnConversationBodies.length !== 1) {
          throw new Error("Unexpected additional previous-turn reply request.");
        }
        return jsonResponse(
          successfulResponse(
            profile.profile.modelProfile.requestedModel,
            JSON.stringify({
              userVisibleText: firstReplyText,
              safetyCheckRequested: false,
            }),
            `resp_s55c_first_reply_${suffix}`,
          ),
        );
      }

      secondTurnConversationBodies.push(body);
      if (secondTurnConversationBodies.length === 1) {
        const response = searchHistoryToolResponse(
          profile.profile.modelProfile.requestedModel,
          responseId,
          callId,
          previousTurnQuery,
        );
        return jsonResponse({
          ...response,
          output: [
            {
              id: `message_${responseId}`,
              type: "message",
              role: "assistant",
              status: "completed",
              content: [
                {
                  type: "output_text",
                  text: toolAssistantText,
                  annotations: [],
                },
              ],
            },
            ...response.output,
          ],
        });
      }
      if (secondTurnConversationBodies.length === 2) {
        return jsonResponse(
          successfulResponse(
            profile.profile.modelProfile.requestedModel,
            JSON.stringify({
              userVisibleText: secondReplyText,
              safetyCheckRequested: false,
            }),
            `resp_s55c_second_reply_${suffix}`,
          ),
        );
      }
      throw new Error("Unexpected additional next-turn conversation request.");
    });

    const readCanonicalMessages = async () =>
      await connection.database
        .select({
          id: privateMessages.id,
          authorType: privateMessages.authorType,
          content: privateMessages.content,
          sequence: privateMessages.threadSequence,
        })
        .from(privateMessages)
        .where(
          and(
            eq(privateMessages.fixtureNamespace, fixture.fixtureNamespace),
            eq(privateMessages.threadId, fixture.thread.id),
          ),
        )
        .orderBy(asc(privateMessages.threadSequence));
    const sequenceFor = (
      messages: Awaited<ReturnType<typeof readCanonicalMessages>>,
      messageId: string,
    ) => {
      const message = messages.find(({ id }) => id === messageId);
      if (!message) throw new Error("Expected the canonical source message.");
      return BigInt(String(message.sequence));
    };

    const canonicalBeforeFirstTurn = await readCanonicalMessages();
    expect(canonicalBeforeFirstTurn.map(({ id }) => id)).toEqual([
      firstHistory.human.messageId,
      secondHistory.human.messageId,
      previousTurnTrigger.human.messageId,
    ]);
    expect(await readMultiPassCheckpoint(fixture)).toBeNull();

    const firstRunCountStart = compaction.countMeasurements.length;
    const firstRunRequestStart = fixture.requests.length;
    const firstRunInput = {
      admission: previousTurnTrigger.admission,
      workerId: `private-host-s55c-first-${suffix}`,
      safetyIdentifier: `private-host-s55c-first-safety-${suffix}`,
    };
    const firstResult = await fixture.createHost().run(firstRunInput);
    const firstRunCountEnd = compaction.countMeasurements.length;
    const firstRunRequests = fixture.requests.slice(firstRunRequestStart);
    const firstTurnNative = await fixture.nativeRows(
      previousTurnTrigger.admission.operationId,
    );
    const checkpointAfterFirstTurn = await readMultiPassCheckpoint(fixture);
    const canonicalAfterFirstTurn = await readCanonicalMessages();
    const firstInitialInputTokens =
      compaction.countMeasurements[firstRunCountStart]?.inputTokens ?? null;
    const firstTurnDiagnostic = JSON.stringify({
      result:
        firstResult.status === "not_completed"
          ? {
              status: firstResult.status,
              stage: firstResult.stage,
              reason: firstResult.reason,
              operationId: firstResult.operationId,
            }
          : {
              status: firstResult.status,
              operationId: firstResult.operationId,
            },
      countMeasurements: compaction.countMeasurements
        .slice(firstRunCountStart, firstRunCountEnd)
        .map(({ inputTokens, requestBytes }) => ({
          inputTokens,
          requestBytes,
        })),
      sdkRequests: firstRunRequests.length,
      native: {
        attempts: firstTurnNative.attempts.length,
        graphs: firstTurnNative.graphs.length,
        publications: firstTurnNative.publications.length,
      },
      checkpoint:
        checkpointAfterFirstTurn === null
          ? null
          : {
              id: checkpointAfterFirstTurn.id,
              revision: checkpointAfterFirstTurn.revision.toString(),
              throughSeq: checkpointAfterFirstTurn.throughSeq.toString(),
            },
    });
    expect(firstResult.status, firstTurnDiagnostic).toBe("published");
    if (firstResult.status !== "published") {
      throw new Error("Expected the first turn to publish its reply.");
    }
    expect(firstInitialInputTokens, firstTurnDiagnostic).toBeGreaterThan(7_000);
    expect(firstTurnSummaryBodies.length, firstTurnDiagnostic).toBeGreaterThan(
      0,
    );
    expect(firstTurnConversationBodies).toHaveLength(1);
    expect(firstTurnNative.publications).toHaveLength(1);
    expect(firstTurnNative.attempts).toHaveLength(firstRunRequests.length);
    expect(
      firstRunRequests.filter(
        ({ body }) =>
          (JSON.parse(body) as { model?: unknown }).model ===
          compaction.summaryModelName,
      ),
    ).toHaveLength(firstTurnSummaryBodies.length);
    expect(
      firstTurnSummaryBodies.some((body) =>
        firstHistoryTexts.some((text) => body.includes(text)),
      ),
    ).toBe(true);
    expect(
      firstTurnSummaryBodies.every(
        (body) => !body.includes(previousTurnLongTriggerText),
      ),
    ).toBe(true);
    expect(
      canonicalAfterFirstTurn.slice(0, canonicalBeforeFirstTurn.length),
    ).toEqual(canonicalBeforeFirstTurn);
    expect(canonicalAfterFirstTurn).toHaveLength(
      canonicalBeforeFirstTurn.length + 1,
    );
    expect(canonicalAfterFirstTurn.at(-1)).toMatchObject({
      id: firstResult.outputMessageId,
      authorType: "private_ai",
      content: firstReplyText,
    });
    expect(checkpointAfterFirstTurn).not.toBeNull();
    if (checkpointAfterFirstTurn === null) {
      throw new Error("Expected the first turn's generated checkpoint.");
    }
    const firstGenerationProof =
      privateRuntimeCheckpointGenerationProofSchema.parse(
        checkpointAfterFirstTurn.generationProof,
      );
    expect(firstGenerationProof.operationId).toBe(
      previousTurnTrigger.admission.operationId,
    );
    expect(firstGenerationProof.previousCheckpoint).toBeNull();
    const firstCheckpointSourceRefs = sourceRefSchema
      .array()
      .parse(checkpointAfterFirstTurn.sourceRefs);
    const firstHistoryIds = new Set([
      firstHistory.human.messageId,
      secondHistory.human.messageId,
    ]);
    expect(firstCheckpointSourceRefs.length).toBeGreaterThan(0);
    expect(
      firstCheckpointSourceRefs.every((ref) =>
        firstHistoryIds.has(ref.sourceId),
      ),
    ).toBe(true);
    expect(
      firstCheckpointSourceRefs.map(({ sourceId }) => sourceId),
    ).not.toContain(previousTurnTrigger.human.messageId);
    const previousTurnTriggerSequence = sequenceFor(
      canonicalAfterFirstTurn,
      previousTurnTrigger.human.messageId,
    );
    expect(checkpointAfterFirstTurn.throughSeq).toBeLessThan(
      previousTurnTriggerSequence,
    );

    const nextTurnCompaction = fixture.hostOptions.compaction;
    if (nextTurnCompaction === undefined) {
      throw new Error("Expected the configured next-turn compaction policy.");
    }
    fixture.hostOptions.compaction = {
      ...nextTurnCompaction,
      retention: {
        ...nextTurnCompaction.retention,
        revision: `${firstRetentionRevision}/s55c-next-turn`,
        keepRecentTokens: 6_000,
      },
      maxPasses: 1,
    };
    activeTurn = "next_turn";
    const nextTurnTrigger = await fixture.appendIntent(nextTurnTriggerText);
    const canonicalBeforeNextTurn = await readCanonicalMessages();
    expect(canonicalBeforeNextTurn.at(-1)).toMatchObject({
      id: nextTurnTrigger.human.messageId,
      authorType: "human",
      content: nextTurnTriggerText,
    });

    const secondRunCountStart = compaction.countMeasurements.length;
    const secondRunRequestStart = fixture.requests.length;
    const secondRunInput = {
      admission: nextTurnTrigger.admission,
      workerId: `private-host-s55c-next-${suffix}`,
      safetyIdentifier: `private-host-s55c-next-safety-${suffix}`,
    };
    const secondResult = await fixture.createHost().run(secondRunInput);
    const secondRunCountEnd = compaction.countMeasurements.length;
    const secondRunRequests = fixture.requests.slice(secondRunRequestStart);
    const secondTurnNative = await fixture.nativeRows(
      nextTurnTrigger.admission.operationId,
    );
    const checkpointAfterNextTurn = await readMultiPassCheckpoint(fixture);
    const canonicalAfterNextTurn = await readCanonicalMessages();
    const secondInitialInputTokens =
      compaction.countMeasurements[secondRunCountStart]?.inputTokens ?? null;
    const summaryPosition = secondSummaryCountPosition.value;
    const secondToolOutputCountIndexes = countRequestBodies
      .map((body, index) =>
        index >= secondRunCountStart &&
        index < secondRunCountEnd &&
        body.includes("function_call_output")
          ? index
          : -1,
      )
      .filter((index) => index >= 0);
    const preSummaryToolOutputCountIndexes =
      summaryPosition === null
        ? []
        : secondToolOutputCountIndexes.filter(
            (index) => index < summaryPosition,
          );
    const postSummaryToolOutputCountIndexes =
      summaryPosition === null
        ? []
        : secondToolOutputCountIndexes.filter(
            (index) => index >= summaryPosition,
          );
    const secondTurnDiagnostic = JSON.stringify({
      result:
        secondResult.status === "not_completed"
          ? {
              status: secondResult.status,
              stage: secondResult.stage,
              reason: secondResult.reason,
              providerOutcomeKind: secondResult.providerOutcomeKind,
              attemptId: secondResult.attemptId,
              operationId: secondResult.operationId,
            }
          : {
              status: secondResult.status,
              operationId: secondResult.operationId,
            },
      countMeasurements: compaction.countMeasurements
        .slice(secondRunCountStart, secondRunCountEnd)
        .map(({ inputTokens, requestBytes }) => ({
          inputTokens,
          requestBytes,
        })),
      secondInitialInputTokens,
      secondToolOutputInputTokens: secondToolOutputCountIndexes.map(
        (index) => compaction.countMeasurements[index]?.inputTokens ?? null,
      ),
      preSummaryToolOutputInputTokens: preSummaryToolOutputCountIndexes.map(
        (index) => compaction.countMeasurements[index]?.inputTokens ?? null,
      ),
      postSummaryToolOutputInputTokens: postSummaryToolOutputCountIndexes.map(
        (index) => compaction.countMeasurements[index]?.inputTokens ?? null,
      ),
      summaryPosition,
      sdkRequests: secondRunRequests.length,
      secondTurnSummaryRequests: secondTurnSummaryBodies.length,
      secondTurnConversationRequests: secondTurnConversationBodies.length,
      checkpointBeforeNextTurn: {
        id: checkpointAfterFirstTurn.id,
        revision: checkpointAfterFirstTurn.revision.toString(),
        summary: checkpointAfterFirstTurn.summary,
      },
      native: {
        attempts: secondTurnNative.attempts.length,
        graphs: secondTurnNative.graphs.length,
        publications: secondTurnNative.publications.length,
      },
      checkpoint:
        checkpointAfterNextTurn === null
          ? null
          : {
              id: checkpointAfterNextTurn.id,
              revision: checkpointAfterNextTurn.revision.toString(),
              throughSeq: checkpointAfterNextTurn.throughSeq.toString(),
              summary: checkpointAfterNextTurn.summary,
            },
      secondSummaryPhase: secondTurnSummaryBodies[0]?.includes(
        "Preserve the current turn prefix and its intent accurately.",
      )
        ? "turn_prefix"
        : secondTurnSummaryBodies[0]?.includes(
              "Summarize the complete earlier history without inventing facts.",
            )
          ? "history"
          : "unrecognized",
    });
    expect(secondResult.status, secondTurnDiagnostic).toBe("published");
    if (secondResult.status !== "published") {
      throw new Error("Expected the next turn to publish after one summary.");
    }
    expect(secondInitialInputTokens, secondTurnDiagnostic).toBeLessThanOrEqual(
      7_000,
    );
    expect(summaryPosition, secondTurnDiagnostic).not.toBeNull();
    if (summaryPosition === null) {
      throw new Error("Expected the actual next-turn summary boundary.");
    }
    expect(preSummaryToolOutputCountIndexes, secondTurnDiagnostic).toHaveLength(
      2,
    );
    for (const index of preSummaryToolOutputCountIndexes) {
      const inputTokens = compaction.countMeasurements[index]?.inputTokens;
      expect(inputTokens, secondTurnDiagnostic).toBeDefined();
      if (inputTokens === undefined) {
        throw new Error("Expected a measured pre-summary tool frame.");
      }
      expect(inputTokens, secondTurnDiagnostic).toBeGreaterThan(7_000);
    }
    const finalToolOutputCountIndex = postSummaryToolOutputCountIndexes.at(-1);
    expect(finalToolOutputCountIndex, secondTurnDiagnostic).toBeDefined();
    if (finalToolOutputCountIndex === undefined) {
      throw new Error("Expected the final measured completed tool frame.");
    }
    const finalToolOutputInputTokens =
      compaction.countMeasurements[finalToolOutputCountIndex]?.inputTokens;
    expect(finalToolOutputInputTokens, secondTurnDiagnostic).toBeDefined();
    if (finalToolOutputInputTokens === undefined) {
      throw new Error("Expected the final tool-frame count.");
    }
    expect(
      finalToolOutputInputTokens,
      secondTurnDiagnostic,
    ).toBeLessThanOrEqual(7_000);
    expect(secondTurnSummaryRequestCount).toBe(1);
    expect(secondTurnSummaryBodies).toHaveLength(1);
    expect(secondTurnConversationBodies).toHaveLength(2);
    expect(secondRunRequests).toHaveLength(3);
    expect(secondTurnNative.graphs).toHaveLength(1);
    expect(secondTurnNative.attempts).toHaveLength(3);
    expect(secondTurnNative.publications).toHaveLength(1);
    expect(fixture.prepareProviderPlan).toHaveBeenCalledTimes(2);

    const secondSummaryBody = secondTurnSummaryBodies[0];
    if (!secondSummaryBody) {
      throw new Error("Expected the actual next-turn summary request.");
    }
    const secondSummaryRequestValue: unknown = JSON.parse(secondSummaryBody);
    const isRecord = (value: unknown): value is Record<string, unknown> =>
      typeof value === "object" && value !== null && !Array.isArray(value);
    if (
      !isRecord(secondSummaryRequestValue) ||
      !Array.isArray(secondSummaryRequestValue.input)
    ) {
      throw new Error(
        "Expected parsed input for the next-turn summary request.",
      );
    }
    const secondSummaryInputText = secondSummaryRequestValue.input
      .flatMap((message): string[] => {
        if (
          !isRecord(message) ||
          message.role !== "user" ||
          !Array.isArray(message.content)
        ) {
          return [];
        }
        return message.content.flatMap((part): string[] =>
          isRecord(part) &&
          part.type === "input_text" &&
          typeof part.text === "string"
            ? [part.text]
            : [],
        );
      })
      .join("\n");
    expect(secondSummaryBody).toContain(
      "Preserve the current turn prefix and its intent accurately.",
    );
    expect(secondSummaryBody).not.toContain(
      "Summarize the complete earlier history without inventing facts.",
    );
    expect(secondSummaryInputText).not.toContain(
      checkpointAfterFirstTurn.summary,
    );
    expect(secondSummaryInputText).toContain(previousTurnLongTriggerText);
    expect(secondSummaryInputText).not.toContain(nextTurnTriggerText);
    const finalConversationBody = secondTurnConversationBodies.at(-1);
    if (!finalConversationBody) {
      throw new Error("Expected the final next-turn conversation request.");
    }
    expect(finalConversationBody).toContain(nextTurnTriggerText);
    expect(finalConversationBody).not.toContain(previousTurnLongTriggerText);
    const toolOutput = firstToolOutput(finalConversationBody);
    expect(toolOutput.callId).toBe(callId);
    expect(toolOutput.result.status).toBe("ok");
    expect(toolOutput.result.items).toContainEqual(
      expect.objectContaining({
        ref: expect.objectContaining({
          sourceId: previousTurnTrigger.human.messageId,
        }),
        text: Array.from(previousTurnLongTriggerText).slice(0, 500).join(""),
        isExcerpt: true,
      }),
    );
    const firstPreSummaryToolOutputIndex = preSummaryToolOutputCountIndexes[0];
    expect(firstPreSummaryToolOutputIndex).toBeDefined();
    if (firstPreSummaryToolOutputIndex === undefined) {
      throw new Error("Expected a counted pre-summary tool output.");
    }
    const preSummaryToolOutput = firstToolOutput(
      countRequestBodies[firstPreSummaryToolOutputIndex] ?? "",
    );
    expect(preSummaryToolOutput).toEqual(toolOutput);
    expect(serializedInputItems(finalConversationBody)).toContainEqual(
      expect.objectContaining({
        type: "function_call",
        call_id: callId,
      }),
    );
    expect(serializedInputItems(finalConversationBody)).toContainEqual(
      expect.objectContaining({
        type: "message",
        role: "assistant",
        content: expect.arrayContaining([
          expect.objectContaining({
            type: "output_text",
            text: toolAssistantText,
          }),
        ]),
      }),
    );

    expect(checkpointAfterNextTurn).not.toBeNull();
    if (checkpointAfterNextTurn === null) {
      throw new Error("Expected the next-turn checkpoint revision.");
    }
    const expectedNextCheckpointSummary =
      `${checkpointAfterFirstTurn.summary}\n\n---\n\n**Turn Context (split turn):**\n\n` +
      secondSummaryText;
    expect(checkpointAfterNextTurn.summary).toBe(expectedNextCheckpointSummary);
    const finalRuntimeContext = serializedMessages(finalConversationBody).find(
      ({ content }) => content.kind === "runtime_context",
    );
    expect(finalRuntimeContext?.content).toMatchObject({
      checkpoint: {
        id: checkpointAfterNextTurn.id,
        revision: checkpointAfterNextTurn.revision.toString(),
        throughSeq: checkpointAfterNextTurn.throughSeq.toString(),
        summary: expectedNextCheckpointSummary,
      },
    });
    const previousPublishedAssistantSequence = sequenceFor(
      canonicalBeforeNextTurn,
      firstResult.outputMessageId,
    );
    if (
      checkpointAfterNextTurn.throughSeq < previousPublishedAssistantSequence
    ) {
      expect(finalConversationBody).toContain(firstReplyText);
    }
    const nextGenerationProof =
      privateRuntimeCheckpointGenerationProofSchema.parse(
        checkpointAfterNextTurn.generationProof,
      );
    expect(checkpointAfterNextTurn.id).toBe(checkpointAfterFirstTurn.id);
    expect(checkpointAfterNextTurn.revision).toBe(
      checkpointAfterFirstTurn.revision + 1n,
    );
    expect(checkpointAfterNextTurn.throughSeq).toBeGreaterThan(
      checkpointAfterFirstTurn.throughSeq,
    );
    const nextTurnTriggerSequence = sequenceFor(
      canonicalBeforeNextTurn,
      nextTurnTrigger.human.messageId,
    );
    expect(checkpointAfterNextTurn.throughSeq).toBeGreaterThanOrEqual(
      previousTurnTriggerSequence,
    );
    expect(checkpointAfterNextTurn.throughSeq).toBeLessThan(
      nextTurnTriggerSequence,
    );
    const nextCheckpointSourceRefs = sourceRefSchema
      .array()
      .parse(checkpointAfterNextTurn.sourceRefs);
    expect(nextCheckpointSourceRefs.map(({ sourceId }) => sourceId)).toContain(
      previousTurnTrigger.human.messageId,
    );
    expect(
      nextCheckpointSourceRefs.map(({ sourceId }) => sourceId),
    ).not.toContain(nextTurnTrigger.human.messageId);
    const previousGenerationProof =
      privateRuntimeCheckpointGenerationProofSchema.parse(
        checkpointAfterFirstTurn.generationProof,
      );
    expect(nextGenerationProof.operationId).toBe(
      nextTurnTrigger.admission.operationId,
    );
    expect(nextGenerationProof.previousCheckpoint).toEqual({
      id: checkpointAfterFirstTurn.id,
      revision: checkpointAfterFirstTurn.revision.toString(),
      summaryDigest: previousGenerationProof.summaryDigest,
    });

    expect(
      canonicalAfterNextTurn.slice(0, canonicalBeforeNextTurn.length),
    ).toEqual(canonicalBeforeNextTurn);
    expect(canonicalAfterNextTurn).toHaveLength(
      canonicalBeforeNextTurn.length + 1,
    );
    expect(canonicalAfterNextTurn.at(-1)).toMatchObject({
      id: secondResult.outputMessageId,
      authorType: "private_ai",
      content: secondReplyText,
    });

    const firstRunReservations = await connection.database
      .select({ graphId: providerBudgetReservations.graphId })
      .from(providerBudgetReservations)
      .where(
        and(
          eq(
            providerBudgetReservations.fixtureNamespace,
            fixture.fixtureNamespace,
          ),
          eq(
            providerBudgetReservations.graphId,
            firstTurnNative.graphs[0]?.graphId ?? "",
          ),
        ),
      );
    const secondRunReservations = await connection.database
      .select({ graphId: providerBudgetReservations.graphId })
      .from(providerBudgetReservations)
      .where(
        and(
          eq(
            providerBudgetReservations.fixtureNamespace,
            fixture.fixtureNamespace,
          ),
          eq(
            providerBudgetReservations.graphId,
            secondTurnNative.graphs[0]?.graphId ?? "",
          ),
        ),
      );
    expect(firstRunReservations).toHaveLength(1);
    expect(secondRunReservations).toHaveLength(1);
    expect(firstRunReservations[0]?.graphId).not.toBe(
      secondRunReservations[0]?.graphId,
    );
  });

  it("continues from a generated checkpoint beyond the legacy source cardinality cap", async () => {
    const fixture = await createTurnHostFixture();
    await configureTypedPersonalProfile(fixture);
    fixture.hostOptions.operationalBudget =
      createSyntheticOperationalBudgetEnvironment();

    const suffix = randomUUID().replaceAll("-", "");
    const historyTexts = [
      (
        `S56A earlier history one ${suffix}. ` +
        "The retained project record contains verified details. ".repeat(40)
      ).trim(),
      (
        `S56A earlier history two ${suffix}. ` +
        "The retained project record contains verified details. ".repeat(40)
      ).trim(),
    ] as const;
    const firstTriggerText = `Summarize the two verified records for ${suffix}.`;
    const firstReplyText = `The earlier records are ready for later turns (${suffix}).`;
    const secondReplyText = `I used the saved summary and all newer updates (${suffix}).`;
    const firstSummaryText = `S56A generated checkpoint summary ${suffix}.`;
    const firstTurnPrefixSummaryText = `S56A current turn context ${suffix}.`;
    const tailTexts = Array.from(
      { length: 8 },
      (_, index) => `S56A retained update ${index + 1} ${suffix}.`,
    );
    const nextTriggerText = `Continue from the saved summary and updates ${suffix}.`;

    expect(historyTexts.every((text) => text.length < 4_000)).toBe(true);
    expect(firstTriggerText.length).toBeLessThan(200);
    expect(tailTexts.every((text) => text.length < 200)).toBe(true);

    const firstHistory = await fixture.appendIntent(historyTexts[0]);
    const secondHistory = await fixture.appendIntent(historyTexts[1]);
    const firstTrigger = await fixture.appendIntent(firstTriggerText);
    const compaction = await configureCompactionHostForCurrentRun(fixture, {
      summaryTexts: [firstSummaryText, firstTurnPrefixSummaryText],
      replyTexts: [
        JSON.stringify({
          userVisibleText: firstReplyText,
          safetyCheckRequested: false,
        }),
        JSON.stringify({
          userVisibleText: secondReplyText,
          safetyCheckRequested: false,
        }),
      ],
      maxProviderAttempts: 3,
      maxPasses: 1,
    });
    const configuredCompaction = fixture.hostOptions.compaction;
    if (configuredCompaction === undefined) {
      throw new Error("Expected the source-cap compaction policy.");
    }
    fixture.hostOptions.compaction = {
      ...configuredCompaction,
      retention: {
        ...configuredCompaction.retention,
        revision: `${configuredCompaction.retention.revision}/s56a-first-turn`,
        keepRecentTokens: 0,
      },
      maxPasses: 1,
    };

    const readCanonicalMessages = async () =>
      await connection.database
        .select({
          id: privateMessages.id,
          authorType: privateMessages.authorType,
          content: privateMessages.content,
          sequence: privateMessages.threadSequence,
        })
        .from(privateMessages)
        .where(
          and(
            eq(privateMessages.fixtureNamespace, fixture.fixtureNamespace),
            eq(privateMessages.threadId, fixture.thread.id),
          ),
        )
        .orderBy(asc(privateMessages.threadSequence));
    const sequenceFor = (
      messages: Awaited<ReturnType<typeof readCanonicalMessages>>,
      messageId: string,
    ) => {
      const message = messages.find(({ id }) => id === messageId);
      if (!message) throw new Error("Expected the canonical source message.");
      return BigInt(String(message.sequence));
    };

    const canonicalBeforeFirstTurn = await readCanonicalMessages();
    const firstCountStart = compaction.countMeasurements.length;
    const firstRequestStart = fixture.requests.length;
    const firstResult = await fixture.createHost().run({
      admission: firstTrigger.admission,
      workerId: `private-host-s56a-first-${suffix}`,
      safetyIdentifier: `private-host-s56a-first-safety-${suffix}`,
    });
    const firstCountEnd = compaction.countMeasurements.length;
    const firstRequests = fixture.requests.slice(firstRequestStart);
    const firstNative = await fixture.nativeRows(
      firstTrigger.admission.operationId,
    );
    const checkpointAfterFirstTurn = await readMultiPassCheckpoint(fixture);
    const canonicalAfterFirstTurn = await readCanonicalMessages();
    const firstDiagnostic = JSON.stringify({
      result:
        firstResult.status === "not_completed"
          ? {
              status: firstResult.status,
              stage: firstResult.stage,
              reason: firstResult.reason,
              providerOutcomeKind: firstResult.providerOutcomeKind,
              operationId: firstResult.operationId,
            }
          : { status: firstResult.status },
      counts: compaction.countMeasurements
        .slice(firstCountStart, firstCountEnd)
        .map(({ requestBytes, inputTokens }) => ({
          requestBytes,
          inputTokens,
        })),
      sdkRequests: firstRequests.length,
      canonicalSourcesBefore: canonicalBeforeFirstTurn.length,
      canonicalSourcesAfter: canonicalAfterFirstTurn.length,
      native: {
        operations: firstNative.operations.length,
        graphs: firstNative.graphs.length,
        attempts: firstNative.attempts.length,
        publications: firstNative.publications.length,
      },
      checkpoint:
        checkpointAfterFirstTurn === null
          ? null
          : {
              id: checkpointAfterFirstTurn.id,
              revision: checkpointAfterFirstTurn.revision.toString(),
              throughSeq: checkpointAfterFirstTurn.throughSeq.toString(),
              sourceRefCount: Array.isArray(checkpointAfterFirstTurn.sourceRefs)
                ? checkpointAfterFirstTurn.sourceRefs.length
                : null,
            },
      sourceContentReadBatchSize:
        fixture.hostOptions.sourceContentReadBatchSize,
    });
    expect(firstResult.status, firstDiagnostic).toBe("published");
    if (firstResult.status !== "published") {
      throw new Error("Expected the first turn to publish its reply.");
    }
    expect(firstRequests.length).toBe(firstNative.attempts.length);
    expect(firstNative.publications).toHaveLength(1);
    expect(canonicalBeforeFirstTurn).toHaveLength(3);
    expect(canonicalAfterFirstTurn).toHaveLength(4);
    expect(canonicalAfterFirstTurn.slice(0, 3)).toEqual(
      canonicalBeforeFirstTurn,
    );
    expect(canonicalAfterFirstTurn.at(-1)).toMatchObject({
      id: firstResult.outputMessageId,
      authorType: "private_ai",
      content: firstReplyText,
    });
    expect(checkpointAfterFirstTurn).not.toBeNull();
    if (checkpointAfterFirstTurn === null) {
      throw new Error("Expected the first turn's generated checkpoint.");
    }
    const firstGenerationProof =
      privateRuntimeCheckpointGenerationProofSchema.parse(
        checkpointAfterFirstTurn.generationProof,
      );
    expect(firstGenerationProof.operationId).toBe(
      firstTrigger.admission.operationId,
    );
    expect(firstGenerationProof.previousCheckpoint).toBeNull();
    const firstCheckpointSourceRefs = sourceRefSchema
      .array()
      .parse(checkpointAfterFirstTurn.sourceRefs);
    expect(firstCheckpointSourceRefs.map(({ sourceId }) => sourceId)).toEqual(
      expect.arrayContaining([
        firstHistory.human.messageId,
        secondHistory.human.messageId,
      ]),
    );
    const firstHistoryTwoSequence = sequenceFor(
      canonicalAfterFirstTurn,
      secondHistory.human.messageId,
    );
    const firstTriggerSequence = sequenceFor(
      canonicalAfterFirstTurn,
      firstTrigger.human.messageId,
    );
    expect(checkpointAfterFirstTurn.throughSeq).toBeGreaterThanOrEqual(
      firstHistoryTwoSequence,
    );
    expect(checkpointAfterFirstTurn.throughSeq).toBeLessThan(
      firstTriggerSequence,
    );
    expect(
      firstCheckpointSourceRefs.map(({ sourceId }) => sourceId),
    ).not.toContain(firstTrigger.human.messageId);

    const appendedTail = [];
    for (const text of tailTexts) {
      appendedTail.push(await fixture.appendIntent(text));
    }
    const nextTrigger = await fixture.appendIntent(nextTriggerText);
    const canonicalBeforeSecondTurn = await readCanonicalMessages();
    const checkpointBeforeSecondTurn = await readMultiPassCheckpoint(fixture);
    const tailAfterCheckpoint = canonicalBeforeSecondTurn.filter(
      ({ sequence }) =>
        BigInt(String(sequence)) > checkpointAfterFirstTurn.throughSeq,
    );

    const secondCountStart = compaction.countMeasurements.length;
    const secondRequestStart = fixture.requests.length;
    const secondResult = await fixture.createHost().run({
      admission: nextTrigger.admission,
      workerId: `private-host-s56a-second-${suffix}`,
      safetyIdentifier: `private-host-s56a-second-safety-${suffix}`,
    });
    const secondCountEnd = compaction.countMeasurements.length;
    const secondRequests = fixture.requests.slice(secondRequestStart);
    const secondNative = await fixture.nativeRows(
      nextTrigger.admission.operationId,
    );
    const checkpointAfterSecondTurn = await readMultiPassCheckpoint(fixture);
    const canonicalAfterSecondTurn = await readCanonicalMessages();
    const secondDiagnostic = JSON.stringify({
      firstRun: {
        status: firstResult.status,
        sdkRequests: firstRequests.length,
        countMeasurements: compaction.countMeasurements
          .slice(firstCountStart, firstCountEnd)
          .map(({ requestBytes, inputTokens }) => ({
            requestBytes,
            inputTokens,
          })),
        native: {
          attempts: firstNative.attempts.length,
          publications: firstNative.publications.length,
        },
      },
      result:
        secondResult.status === "not_completed"
          ? {
              status: secondResult.status,
              stage: secondResult.stage,
              reason: secondResult.reason,
              providerOutcomeKind: secondResult.providerOutcomeKind,
              attemptId: secondResult.attemptId,
              operationId: secondResult.operationId,
            }
          : { status: secondResult.status },
      countMeasurements: compaction.countMeasurements
        .slice(secondCountStart, secondCountEnd)
        .map(({ requestBytes, inputTokens }) => ({
          requestBytes,
          inputTokens,
        })),
      sdkRequests: secondRequests.length,
      canonicalSourceCountBefore: canonicalBeforeSecondTurn.length,
      canonicalSourceCountAfter: canonicalAfterSecondTurn.length,
      tailSourceCountAfterCheckpoint: tailAfterCheckpoint.length,
      checkpointBeforeSecondTurn: {
        id: checkpointBeforeSecondTurn?.id ?? null,
        revision: checkpointBeforeSecondTurn?.revision.toString() ?? null,
        throughSeq: checkpointBeforeSecondTurn?.throughSeq.toString() ?? null,
        summary: checkpointBeforeSecondTurn?.summary ?? null,
      },
      checkpointAfterSecondTurn:
        checkpointAfterSecondTurn === null
          ? null
          : {
              id: checkpointAfterSecondTurn.id,
              revision: checkpointAfterSecondTurn.revision.toString(),
              throughSeq: checkpointAfterSecondTurn.throughSeq.toString(),
              summary: checkpointAfterSecondTurn.summary,
            },
      native: {
        operations: secondNative.operations.length,
        graphs: secondNative.graphs.length,
        attempts: secondNative.attempts.length,
        publications: secondNative.publications.length,
      },
      sourceContentReadBatchSize:
        fixture.hostOptions.sourceContentReadBatchSize,
    });
    expect(secondResult.status, secondDiagnostic).toBe("published");
    if (secondResult.status !== "published") {
      throw new Error("Expected the checkpoint-backed turn to publish.");
    }

    expect(canonicalBeforeSecondTurn).toHaveLength(13);
    expect(tailAfterCheckpoint).toHaveLength(11);
    expect(checkpointBeforeSecondTurn).toEqual(checkpointAfterFirstTurn);
    expect(checkpointAfterSecondTurn).toEqual(checkpointAfterFirstTurn);
    expect(secondRequests).toHaveLength(1);
    const secondRunMeasurements = compaction.countMeasurements.slice(
      secondCountStart,
      secondCountEnd,
    );
    expect(secondRunMeasurements.length).toBeGreaterThan(0);
    for (const measurement of secondRunMeasurements) {
      expect(measurement.inputTokens).toBeLessThanOrEqual(7_000);
    }
    const secondConversationRequest = secondRequests[0];
    if (!secondConversationRequest) {
      throw new Error("Expected the second-turn conversation request.");
    }
    expect(
      (JSON.parse(secondConversationRequest.body) as { model?: unknown }).model,
    ).toBe(fixture.providerProfile.profile.modelProfile.requestedModel);
    expect(secondNative.graphs).toHaveLength(1);
    expect(secondNative.attempts).toHaveLength(1);
    expect(secondNative.publications).toHaveLength(1);
    expect(canonicalAfterSecondTurn.slice(0, 13)).toEqual(
      canonicalBeforeSecondTurn,
    );
    expect(canonicalAfterSecondTurn).toHaveLength(14);
    expect(canonicalAfterSecondTurn.at(-1)).toMatchObject({
      id: secondResult.outputMessageId,
      authorType: "private_ai",
      content: secondReplyText,
    });

    const secondRequestMessages = serializedMessages(
      secondConversationRequest.body,
    );
    const secondRuntimeContext = secondRequestMessages.find(
      ({ content }) => content.kind === "runtime_context",
    );
    expect(secondRuntimeContext?.content).toMatchObject({
      checkpoint: {
        id: checkpointAfterFirstTurn.id,
        revision: checkpointAfterFirstTurn.revision.toString(),
        throughSeq: checkpointAfterFirstTurn.throughSeq.toString(),
        summary: checkpointAfterFirstTurn.summary,
      },
    });
    const secondTurnCanonicalMessages = secondRequestMessages
      .filter(
        ({ content }) =>
          content.kind === "human_message" ||
          content.kind === "assistant_message",
      )
      .map(({ role, content }) =>
        content.kind === "human_message"
          ? {
              role,
              kind: content.kind,
              sourceId: content.sourceId,
              text: content.text,
            }
          : { role, kind: content.kind, text: content.text },
      );
    expect(secondTurnCanonicalMessages).toEqual([
      {
        role: "user",
        kind: "human_message",
        sourceId: firstTrigger.human.messageId,
        text: firstTriggerText,
      },
      {
        role: "assistant",
        kind: "assistant_message",
        text: firstReplyText,
      },
      ...appendedTail.map(({ human }, index) => ({
        role: "user",
        kind: "human_message",
        sourceId: human.messageId,
        text: tailTexts[index],
      })),
      {
        role: "user",
        kind: "human_message",
        sourceId: nextTrigger.human.messageId,
        text: nextTriggerText,
      },
    ]);
  });
});
