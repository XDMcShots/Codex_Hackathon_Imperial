import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmdirSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { and, asc, eq, sql } from "drizzle-orm";
import { beforeAll, afterAll, describe, expect, it, vi } from "vitest";

import { parseDemoSessionEnvironment } from "@/server/config/demo-session-environment";
import { EnvironmentConfigurationError } from "@/server/config/environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { seedFictionalPrincipals } from "@/server/data/fixtures/fictional-principals";
import {
  privateMessages,
  privateModelRuns,
  privateThreadContextAuthorities,
} from "@/server/data/schema/private";
import { privateModelMemoryDependencies } from "@/server/data/schema";
import {
  runtimeModelBudgetAttemptBindings,
  runtimeModelBudgetCounters,
  runtimeModelBudgetDecisions,
} from "@/server/data/schema/runtime-budget";
import { personalContextModelDependencies } from "@/server/data/schema/personal-context";
import {
  privateRuntimeCheckpoints,
  privateRuntimeOperations,
} from "@/server/data/schema/private-runtime";
import { operationReceipts as stopReceipts } from "@/server/data/schema/relationship";
import {
  providerExposureAttempts,
  providerOperationGraphs,
  providerOperationNodes,
} from "@/server/data/schema/provider-operation";
import { providerRuntimeNodeBindings } from "@/server/data/schema/provider-runtime";
import { toolResultSchema } from "@/server/ai/conversation-runtime/contracts/read-tools";
import { privateProductOutputTextFormat } from "@/server/ai/conversation-runtime/private-product-output";
import { createPersonalContextService } from "@/server/domain/personal-context/personal-context-service";
import { privateCurrentSegmentOnlyEffectPreviewVersion } from "@/shared/contracts/private-conversation";
import { createPrivateConversationRuntime } from "@/server/domain/private/private-conversation-runtime";
import { createPrivateRuntimeExecutionStore } from "@/server/domain/private/private-runtime-execution-store";
import { privateConversationOperationAuthorityContract } from "@/server/ai/contracts/private-conversation-operation-authority";
import {
  conversationRuntimeInputProfileId,
  conversationRuntimeTaskId,
} from "@/server/ai/conversation-runtime/contracts/operation-registration";
import {
  createConversationRuntimeAttemptService,
  readConversationRuntimeAttemptUsing,
} from "@/server/runtime/conversation-runtime-attempt-service";
import { createConversationRuntimeOperationService } from "@/server/runtime/conversation-runtime-operation-service";
import { createProviderOperationService } from "@/server/runtime/provider-operation-service";
import { standaloneAlphaV1BudgetProfile } from "@/server/runtime-budget/budget-profiles";
import { runtimeBudgetScopeHash } from "@/server/runtime-budget/scope-hash";
import {
  projectEcr001Wp15GenerationRequest,
  type Ecr001Wp15WireProjection,
} from "../../scripts/evaluation/ecr001-wp15-wire";
import { createEcr001Wp15BudgetGate } from "../../scripts/evaluation/ecr001-wp15-budget";
import { openEcr001Wp15BatchReceipt } from "../../scripts/evaluation/ecr001-wp15-batch-receipt";
import {
  createEcr001Wp15NativeFetch,
  type Ecr001Wp15NativeFetch,
  type Ecr001Wp15NativeFetchRequest,
} from "../../scripts/evaluation/ecr001-wp15-native-fetch";
import { type Ecr001Wp15NativeAdmission } from "../../scripts/evaluation/ecr001-wp15-native-admission";
import {
  createEcr001Wp15HardenedLegacyCountBoundary,
  createEcr001Wp15LegacyFetch,
  type Ecr001Wp15LegacyCountRequest,
  type Ecr001Wp15LegacyFetch,
  type Ecr001Wp15LegacyFetchRequest,
} from "../../scripts/evaluation/ecr001-wp15-legacy-fetch";
import {
  createEcr001Wp15PersonalPair,
  createEcr001Wp15PersonalPairLaneFetch,
  createEcr001Wp15PersonalPairLane,
  createEcr001Wp15PersonalPairNativeFetch,
  ecr001Wp15PersonalPairPrompts,
  executeEcr001Wp15PersonalPairTurn,
  readEcr001Wp15PersonalPairPublication,
} from "../../scripts/evaluation/ecr001-wp15-personal-pair";
import { createActive107MemoryFixture } from "./support/active107-private-memory-fixture";

const syntheticApiKey = "synthetic-ecr-personal-factory-key";
const privateModel = "gpt-5.6-luna";

type EnvironmentSource = Readonly<Record<string, string | undefined>>;

let connection: DatabaseConnection;
let baseEnvironment: ReturnType<typeof parseDemoSessionEnvironment>;
const temporaryReceiptCleanups: Array<() => void> = [];

function digest(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

function jsonResponse(value: unknown) {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: {
      "content-type": "application/json",
      "x-request-id": "req_personal_factory_synthetic",
    },
  });
}

function deploymentPolicy() {
  return {
    schemaVersion: "ecr_personal_deployment/3" as const,
    revision: "synthetic-personal-factory-policy-v1",
    expectedPrivateModel: privateModel,
    allowedReturnedModels: [privateModel],
    reply: {
      maxOutputTokens: 128,
      capacity: {
        window: 4_096,
        maxInputTokens: 2_048,
        compactionTriggerTokens: 1_700,
        safetyMargin: 128,
      },
    },
    summary: {
      maxOutputTokens: 256,
      capacity: {
        window: 4_096,
        maxInputTokens: 2_048,
        compactionTriggerTokens: 1_700,
        safetyMargin: 128,
      },
    },
    retention: { reserveTokens: 128, keepRecentTokens: 64 },
    maxCompactionPasses: 1,
    maxProviderAttempts: 3,
    leaseDurationMs: 60_000,
    sourceContentReadBatchSize: 10,
    maxMemorySourceRows: 20,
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
    costExposure: {
      revision: "synthetic-personal-factory-cost-v1",
      inputNanoUsdCeilingPerToken: 1,
      outputNanoUsdCeilingPerToken: 2,
    },
  };
}

function environmentFor(
  fixtureNamespace: string,
  runtimeBudgetEnvironment: string,
  policy = deploymentPolicy(),
  lifecycleEnabled = false,
  runtimeMode: "legacy" | "ecr_v1" = "ecr_v1",
  reasoningEffort: "low" | "medium" | "high" = "low",
): EnvironmentSource {
  return {
    ...baseEnvironment,
    APP_ENV: "test",
    APP_BASE_URL: "http://localhost:3000",
    LOG_LEVEL: "error",
    DEMO_FIXTURE_NAMESPACE: fixtureNamespace,
    SESSION_SIGNING_SECRET:
      "synthetic-personal-factory-session-signing-secret-v1",
    PRIVATE_CONVERSATION_RUNTIME_MODE: runtimeMode,
    PRIVATE_CONVERSATION_RUNTIME_POLICY_JSON: JSON.stringify(policy),
    CTX_PRIVATE_LIFECYCLE_V1_ENABLED: lifecycleEnabled ? "true" : "false",
    MODEL_PROVIDER: "openai",
    OPENAI_API_KEY: syntheticApiKey,
    OPENAI_CREDENTIAL_PROFILE_KEY: "openai_primary_v1",
    OPENAI_ATTESTED_ORGANIZATION: "synthetic-org",
    OPENAI_ATTESTED_PROJECT: "synthetic-project",
    OPENAI_SAFETY_IDENTIFIER_SECRET:
      "synthetic-personal-factory-safety-identifier-secret-v1",
    OPENAI_MODEL_PRIVATE: privateModel,
    OPENAI_MODEL_SHARED: "gpt-5.6-sol",
    OPENAI_REASONING_EFFORT: reasoningEffort,
    OPENAI_STORE: "false",
    MODEL_TIMEOUT_MS: "5000",
    RUNTIME_BUDGET_PROFILE: "standalone_alpha_v1",
    RUNTIME_BUDGET_ENVIRONMENT: runtimeBudgetEnvironment,
    RUNTIME_BUDGET_HASH_SECRET:
      "synthetic-personal-factory-budget-hash-secret-v1",
  };
}

function generationResponse(
  index: number,
  output: readonly Record<string, unknown>[],
) {
  return {
    id: `resp_personal_factory_${index + 1}`,
    object: "response",
    status: "completed",
    model: privateModel,
    output,
    usage: {
      input_tokens: 64,
      input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 },
      output_tokens: 8,
      output_tokens_details: { reasoning_tokens: 0 },
      total_tokens: 72,
    },
  };
}

function typedReplyResponse(
  index: number,
  userVisibleText: string,
  safetyCheckRequested = false,
) {
  return generationResponse(index, [
    {
      id: `message_personal_factory_${index + 1}`,
      type: "message",
      role: "assistant",
      status: "completed",
      content: [
        {
          type: "output_text",
          text: JSON.stringify({
            userVisibleText,
            safetyCheckRequested,
            offerHumanSupport: false,
            todoAction: null,
          }),
          annotations: [],
        },
      ],
    },
  ]);
}

type ConstructorFetchRequest = Ecr001Wp15NativeFetchRequest &
  Readonly<{ abortSignal?: AbortSignal }>;

type ConstructorFixtureOptions = Readonly<{
  policy?: ReturnType<typeof deploymentPolicy>;
  environmentOverrides?: EnvironmentSource;
  semanticProfiles?: readonly ("reply" | "summary")[];
  lifecycleEnabled?: boolean;
  countTokensAt?: (index: number) => number;
  requestHandler?: (
    request: ConstructorFetchRequest,
    transport: () => Promise<Response>,
  ) => Promise<Response>;
  beforeCountResponse?: (
    body: Record<string, unknown>,
    index: number,
    request: ConstructorFetchRequest,
  ) => Promise<void>;
  beforeGenerationResponse?: (
    body: Record<string, unknown>,
    index: number,
    request: ConstructorFetchRequest,
  ) => Promise<void>;
  responseFor?: (
    request: Record<string, unknown>,
    index: number,
  ) => Record<string, unknown>;
}>;

function createConstructorFetch(options: ConstructorFixtureOptions) {
  const countBodies: Array<Record<string, unknown>> = [];
  const generationBodies: Array<Record<string, unknown>> = [];
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    const requestBody =
      typeof init?.body === "string"
        ? init.body
        : input instanceof Request
          ? await input.clone().text()
          : "";
    const headers = new Headers(
      init?.headers ?? (input instanceof Request ? input.headers : undefined),
    );
    const abortSignal =
      init?.signal ?? (input instanceof Request ? input.signal : undefined);
    const request: ConstructorFetchRequest = Object.freeze({
      url,
      method: (
        init?.method ?? (input instanceof Request ? input.method : "GET")
      ).toUpperCase(),
      serializedRequest: requestBody,
      clientRequestId: headers.get("x-client-request-id"),
      ...(abortSignal ? { abortSignal } : {}),
    });

    const transport = async () => {
      const body = JSON.parse(requestBody) as Record<string, unknown>;
      if (url.includes("/responses/input_tokens")) {
        countBodies.push(body);
        const index = countBodies.length - 1;
        await options.beforeCountResponse?.(body, index, request);
        const inputTokens = options.countTokensAt?.(index) ?? 64;
        return jsonResponse({
          object: "response.input_tokens",
          input_tokens: inputTokens,
        });
      }

      generationBodies.push(body);
      const index = generationBodies.length - 1;
      await options.beforeGenerationResponse?.(body, index, request);
      return jsonResponse(
        options.responseFor?.(body, index) ??
          typedReplyResponse(index, `synthetic factory response ${index + 1}`),
      );
    };

    return options.requestHandler
      ? options.requestHandler(request, transport)
      : transport();
  });

  return { fetch, countBodies, generationBodies };
}

async function createConstructorFixture(
  options: ConstructorFixtureOptions = {},
) {
  const fixtureNamespace = `${baseEnvironment.DEMO_FIXTURE_NAMESPACE}-factory-${randomUUID().replaceAll("-", "").slice(0, 8)}`;
  const [owner] = await seedFictionalPrincipals(
    connection.database,
    fixtureNamespace,
  );
  if (!owner) throw new Error("Expected a fictional Personal principal.");

  const { fetch, countBodies, generationBodies } =
    createConstructorFetch(options);

  const environment = {
    ...environmentFor(
      fixtureNamespace,
      `ecr-factory-${randomUUID().replaceAll("-", "")}`,
      options.policy,
      options.lifecycleEnabled,
    ),
    ...options.environmentOverrides,
  };
  const runtime = createPrivateConversationRuntime({
    environment,
    database: connection.database,
    fetch,
  });
  const descriptor = runtime.ecrDescriptor;
  if (!descriptor) throw new Error("Expected the ECR runtime descriptor.");

  const providerOperationService = createProviderOperationService({
    database: connection.database,
    fixtureNamespace,
  });
  const attemptService = createConversationRuntimeAttemptService({
    database: connection.database,
    fixtureNamespace,
  });
  const operationService = createConversationRuntimeOperationService({
    database: connection.database,
    fixtureNamespace,
  });
  const replyProfile = descriptor.providerProfiles.reply;
  const availability = await providerOperationService.registerAvailabilityGate({
    gateId: randomUUID(),
    credentialProfileKey: replyProfile.profile.credentialProfileKey,
    projectKeyDigest: replyProfile.profile.projectKeyDigest,
    endpointClass: "responses",
    state: "available",
    revision: 1,
    notBefore: null,
    reasonCode: "synthetic_factory_availability",
    decisionDigest: digest(`factory-availability:${fixtureNamespace}`),
  });
  if (!availability.gateId) {
    throw new Error("Expected a synthetic availability gate.");
  }

  const semanticProfiles = options.semanticProfiles ?? ["reply", "summary"];
  for (const role of semanticProfiles) {
    const semantic = await attemptService.registerProfileGate({
      profile: descriptor.providerProfiles[role],
      decision: {
        reasonCode: "synthetic_factory_profile_approval",
        decisionDigest: digest(
          `factory-profile:${fixtureNamespace}:${descriptor.providerProfiles[role].digest}`,
        ),
      },
    });
    if (semantic.status !== "registered") {
      throw new Error("Expected a synthetic semantic profile gate.");
    }
  }

  const service = runtime.service;
  const thread = await service.getOrCreateDailyThread(owner.id);
  return {
    fixtureNamespace,
    environment,
    owner,
    runtime,
    descriptor,
    service,
    thread,
    fetch,
    countBodies,
    generationBodies,
    attemptService,
    operationService,
  };
}

async function createLegacyConstructorFixture(
  options: ConstructorFixtureOptions = {},
) {
  const fixtureNamespace = `${baseEnvironment.DEMO_FIXTURE_NAMESPACE}-legacy-factory-${randomUUID().replaceAll("-", "").slice(0, 8)}`;
  const [owner] = await seedFictionalPrincipals(
    connection.database,
    fixtureNamespace,
  );
  if (!owner) throw new Error("Expected a fictional Personal principal.");

  const { fetch, countBodies, generationBodies } =
    createConstructorFetch(options);

  const runtime = createPrivateConversationRuntime({
    environment: environmentFor(
      fixtureNamespace,
      `ecr-legacy-factory-${randomUUID().replaceAll("-", "")}`,
      undefined,
      options.lifecycleEnabled,
      "legacy",
    ),
    database: connection.database,
    fetch,
  });
  const thread = await runtime.service.getOrCreateDailyThread(owner.id);
  return {
    fixtureNamespace,
    owner,
    runtime,
    service: runtime.service,
    thread,
    fetch,
    countBodies,
    generationBodies,
  };
}

type HumanAppendFixture = Pick<
  Awaited<ReturnType<typeof createConstructorFixture>>,
  "owner" | "thread" | "service"
>;

async function appendHuman(fixture: HumanAppendFixture, text: string) {
  const page = await fixture.service.getThreadPage(
    fixture.owner.id,
    fixture.thread.id,
  );
  return fixture.service.appendHumanMessage(
    fixture.owner.id,
    fixture.thread.id,
    {
      text,
      clientMessageId: `factory_${randomUUID()}`,
      expectedThreadVersion: page.version,
    },
  );
}

function runtimeContextFromGenerationBody(body: Record<string, unknown>) {
  if (!Array.isArray(body.input)) return undefined;
  for (const candidate of body.input) {
    if (
      typeof candidate !== "object" ||
      candidate === null ||
      !("type" in candidate) ||
      candidate.type !== "message" ||
      !("role" in candidate) ||
      candidate.role !== "user" ||
      !("content" in candidate) ||
      typeof candidate.content !== "string"
    ) {
      continue;
    }
    const content: unknown = JSON.parse(candidate.content);
    if (
      typeof content === "object" &&
      content !== null &&
      !Array.isArray(content) &&
      "kind" in content &&
      content.kind === "runtime_context"
    ) {
      return content as Record<string, unknown>;
    }
  }
  return undefined;
}

describe("Personal conversation runtime constructor", () => {
  beforeAll(() => {
    baseEnvironment = parseDemoSessionEnvironment(process.env);
    connection = createDatabaseConnection(baseEnvironment);
  });

  afterAll(async () => {
    for (const cleanup of temporaryReceiptCleanups.splice(0)) cleanup();
    await connection.close();
  });

  it("removes all four count ceilings only for opted-in Production Personal ECR while retaining spend and run safety", async () => {
    let providerQuota = false;
    let providerQuotaResponses = 0;
    const fixture = await createConstructorFixture({
      environmentOverrides: {
        APP_ENV: "production",
        AUTH_PROVIDER: "clerk",
        APP_BASE_URL: "https://feeling-good.example",
        NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_live_synthetic",
        CLERK_SECRET_KEY: "sk_live_synthetic",
        DATABASE_TARGET: "production",
        DATABASE_URL:
          "postgresql://emorapy_production_runtime:synthetic@production.railway.internal:5432/emorapy_production",
        DATABASE_CA_CERT:
          "-----BEGIN CERTIFICATE-----\nsynthetic\n-----END CERTIFICATE-----",
        FEELING_GOOD_PERSONAL_MODEL_REQUEST_COUNT_POLICY: "uncapped",
      },
      responseFor: (_request, index) =>
        typedReplyResponse(index, "A synthetic reply.", index === 2),
      async requestHandler({ url }, transport) {
        if (!providerQuota || !url.endsWith("/v1/responses"))
          return transport();
        providerQuotaResponses++;
        return Response.json(
          {
            error: {
              code: "insufficient_quota",
              type: "insufficient_quota",
            },
          },
          {
            status: 429,
            headers: { "x-request-id": "req_synthetic_quota" },
          },
        );
      },
    });

    const profile = standaloneAlphaV1BudgetProfile;
    const environmentName = fixture.environment.RUNTIME_BUDGET_ENVIRONMENT;
    const secret = fixture.environment.RUNTIME_BUDGET_HASH_SECRET;
    if (!environmentName || !secret)
      throw new Error("Expected fixture budget configuration.");
    const hashes = { secret, profileVersion: profile.id, environmentName };
    const ownerHash = runtimeBudgetScopeHash({
      ...hashes,
      scopeKind: "model",
      scopeValue: `owner:${fixture.owner.id}`,
    });
    const environmentHash = runtimeBudgetScopeHash({
      ...hashes,
      scopeKind: "environment",
      scopeValue: environmentName,
    });
    const [window] = (
      await connection.database.execute<{
        hour: string;
        day: string;
      }>(sql`
      select date_trunc('hour', clock_timestamp(), 'UTC')::text as hour,
             date_trunc('day', clock_timestamp(), 'UTC')::text as day
    `)
    ).rows;
    if (!window) throw new Error("Expected test database clock.");
    const hour = new Date(window.hour);
    const day = new Date(window.day);
    const countCounters = [
      {
        boundary: "scope_hour",
        scopeHash: ownerHash,
        windowStart: hour,
        usedUnits: profile.model.scope.perUtcHour,
      },
      {
        boundary: "scope_day",
        scopeHash: ownerHash,
        windowStart: day,
        usedUnits: profile.model.scope.perUtcDay,
      },
      {
        boundary: "environment_hour",
        scopeHash: environmentHash,
        windowStart: hour,
        usedUnits: profile.model.environment.perUtcHour,
      },
      {
        boundary: "environment_day",
        scopeHash: environmentHash,
        windowStart: day,
        usedUnits: profile.model.environment.perUtcDay,
      },
    ];
    await connection.database.insert(runtimeModelBudgetCounters).values(
      countCounters.map((counter) => ({
        ...counter,
        profileVersion: profile.id,
        environmentName,
      })),
    );

    const capped = createPrivateConversationRuntime({
      environment: {
        ...fixture.environment,
        FEELING_GOOD_PERSONAL_MODEL_REQUEST_COUNT_POLICY: undefined,
      },
      database: connection.database,
      fetch: fixture.fetch,
    });
    expect(capped.ecrDescriptor).toEqual(fixture.descriptor);
    async function saveAndRun(service = fixture.service) {
      const saved = await appendHuman(
        fixture,
        "Please help me choose a small next step.",
      );
      const key = `fg_policy_${randomUUID()}`;
      const result = await service.runPrivateConversation(
        fixture.owner.id,
        fixture.thread.id,
        saved.messageId,
        "success",
        key,
      );
      return { saved, key, result };
    }

    const defaultRun = await saveAndRun(capped.service);
    expect(defaultRun.result.latestRun).toMatchObject({
      status: "withheld",
      failureKind: "runtime_not_dispatched",
    });
    expect(fixture.generationBodies).toHaveLength(0);

    const first = await saveAndRun();
    const second = await saveAndRun();
    for (const { result } of [first, second]) {
      expect(result.latestRun).toMatchObject({
        status: "validated",
        failureKind: null,
      });
    }
    expect(fixture.generationBodies).toHaveLength(2);
    await expect(
      fixture.service.runPrivateConversation(
        randomUUID(),
        fixture.thread.id,
        first.saved.messageId,
        "success",
        first.key,
      ),
    ).rejects.toMatchObject({ code: "not_found" });
    await expect(
      fixture.service.runPrivateConversation(
        fixture.owner.id,
        fixture.thread.id,
        first.saved.messageId,
        "success",
        first.key,
      ),
    ).resolves.toMatchObject({
      runId: first.result.runId,
      idempotencyStatus: "replayed",
    });
    expect(fixture.generationBodies).toHaveLength(2);

    const safety = await saveAndRun();
    expect(safety.result.latestRun).toMatchObject({
      status: "withheld",
      failureKind: "safety_signal",
    });
    expect(fixture.generationBodies).toHaveLength(3);

    const counters = await connection.database
      .select()
      .from(runtimeModelBudgetCounters)
      .where(eq(runtimeModelBudgetCounters.environmentName, environmentName));
    expect(counters).toHaveLength(countCounters.length + 1);
    expect(
      counters.filter(({ boundary }) => boundary !== "environment_spend_day"),
    ).toEqual(
      expect.arrayContaining(
        countCounters.map((counter) => expect.objectContaining(counter)),
      ),
    );
    expect(
      counters.find(({ boundary }) => boundary === "environment_spend_day")
        ?.usedUnits,
    ).toBeGreaterThan(0);
    const reservations = await connection.database
      .select({ operationId: runtimeModelBudgetDecisions.operationId })
      .from(runtimeModelBudgetDecisions)
      .innerJoin(
        runtimeModelBudgetAttemptBindings,
        eq(
          runtimeModelBudgetDecisions.decisionId,
          runtimeModelBudgetAttemptBindings.decisionId,
        ),
      )
      .where(eq(runtimeModelBudgetDecisions.environmentName, environmentName));
    expect(reservations.map(({ operationId }) => operationId).sort()).toEqual(
      [first.result.runId, second.result.runId, safety.result.runId].sort(),
    );

    const reserveReplyUsageWithin = vi.fn(async () => ({
      status: "denied" as const,
    }));
    const metered = createPrivateConversationRuntime({
      environment: fixture.environment,
      database: connection.database,
      fetch: fixture.fetch,
      reserveReplyUsageWithin,
    });
    const entitlement = await saveAndRun(metered.service);
    expect(reserveReplyUsageWithin).toHaveBeenCalledOnce();
    expect(entitlement.result.latestRun).toMatchObject({
      status: "withheld",
      failureKind: "runtime_not_dispatched",
    });
    expect(fixture.generationBodies).toHaveLength(3);

    const spendScope = and(
      eq(runtimeModelBudgetCounters.environmentName, environmentName),
      eq(runtimeModelBudgetCounters.boundary, "environment_spend_day"),
    );
    await connection.database
      .update(runtimeModelBudgetCounters)
      .set({ usedUnits: profile.model.environment.nanoUsdPerUtcDay })
      .where(spendScope);
    const spending = await saveAndRun();
    expect(spending.result.latestRun).toMatchObject({
      status: "withheld",
      failureKind: "runtime_not_dispatched",
    });
    expect(fixture.generationBodies).toHaveLength(3);

    await connection.database
      .update(runtimeModelBudgetCounters)
      .set({ usedUnits: 0 })
      .where(spendScope);
    providerQuota = true;
    const upstream = await saveAndRun();
    expect(upstream.result.latestRun).toMatchObject({
      status: "withheld",
      failureKind: "provider_attempt_terminal",
    });
    expect(providerQuotaResponses).toBe(1);
  });

  it("includes only the current owner's Personal preference in constructor context", async () => {
    const fixture = await createConstructorFixture({
      responseFor: (_request, index) =>
        typedReplyResponse(index, `synthetic preference reply ${index + 1}`),
    });
    const principals = await seedFictionalPrincipals(
      connection.database,
      fixture.fixtureNamespace,
    );
    const otherPrincipal = principals.find(({ id }) => id !== fixture.owner.id);
    if (!otherPrincipal) {
      throw new Error("Expected a second fictional principal.");
    }
    const personalContext = createPersonalContextService({
      database: connection.database,
      fixtureNamespace: fixture.fixtureNamespace,
    });
    const concise = await personalContext.create(fixture.owner.id, {
      kind: "response_length",
      value: "concise",
      idempotencyKey: `preference_concise_${randomUUID().replaceAll("-", "")}`,
    });
    const otherDetailed = await personalContext.create(otherPrincipal.id, {
      kind: "response_length",
      value: "detailed",
      idempotencyKey: `preference_other_${randomUUID().replaceAll("-", "")}`,
    });

    const firstHuman = await appendHuman(
      fixture,
      `Use my saved response preference ${randomUUID()}.`,
    );
    const firstReplyText = `synthetic preference reply 1`;
    const firstResult = await fixture.service.runPrivateConversation(
      fixture.owner.id,
      fixture.thread.id,
      firstHuman.messageId,
      "success",
      `preference_first_${randomUUID().replaceAll("-", "")}`,
    );
    expect(firstResult.latestRun).toMatchObject({
      status: "validated",
      failureKind: null,
    });
    const firstDependencies = await connection.database
      .select()
      .from(personalContextModelDependencies)
      .where(eq(personalContextModelDependencies.runId, firstResult.runId))
      .orderBy(asc(personalContextModelDependencies.ordinal));
    expect(firstDependencies).toHaveLength(1);
    expect(firstDependencies[0]).toMatchObject({
      fixtureNamespace: fixture.fixtureNamespace,
      ownerUserId: fixture.owner.id,
      itemId: concise.item.id,
      itemVersion: concise.item.version,
      purpose: "private_companion_response_presentation",
      policyVersion: "personal_context_delivery_v1",
      ordinal: 0,
    });
    expect(firstDependencies[0]?.contentHash).toMatch(/^[a-f0-9]{64}$/);
    expect(fixture.generationBodies).toHaveLength(1);
    expect(fixture.fetch).toHaveBeenCalledTimes(2);
    const firstTranscript = await fixture.service.getThreadPage(
      fixture.owner.id,
      fixture.thread.id,
    );
    expect(firstTranscript.messages).toContainEqual(
      expect.objectContaining({
        authorType: "private_ai",
        content: firstReplyText,
      }),
    );

    const firstContext = runtimeContextFromGenerationBody(
      fixture.generationBodies[0] ?? {},
    );
    expect(firstContext).toMatchObject({
      kind: "runtime_context",
      schemaVersion: "runtime_context/2",
    });
    const blocks = firstContext?.blocks;
    const profiles =
      typeof blocks === "object" &&
      blocks !== null &&
      "profiles" in blocks &&
      Array.isArray(blocks.profiles)
        ? blocks.profiles
        : [];
    const ownerProfile = profiles.find(
      (profile) =>
        typeof profile === "object" &&
        profile !== null &&
        "ownerId" in profile &&
        profile.ownerId === fixture.owner.id,
    );
    const ownerEntries =
      typeof ownerProfile === "object" &&
      ownerProfile !== null &&
      "entries" in ownerProfile &&
      Array.isArray(ownerProfile.entries)
        ? ownerProfile.entries
        : [];
    expect(ownerEntries).toContainEqual(
      expect.objectContaining({
        entryId: concise.item.id,
        revision: String(concise.item.version),
        kind: "preference",
        value: concise.item.effect,
      }),
    );
    expect(JSON.stringify(firstContext)).not.toContain(otherPrincipal.id);
    expect(JSON.stringify(firstContext)).not.toContain(otherDetailed.item.id);
    expect(JSON.stringify(firstContext)).not.toContain(
      otherDetailed.item.effect,
    );

    const changed = await personalContext.change(
      fixture.owner.id,
      concise.item.id,
      {
        action: "correct",
        expectedVersion: concise.item.version,
        value: "detailed",
        idempotencyKey: `preference_change_${randomUUID().replaceAll("-", "")}`,
      },
    );
    const secondHuman = await appendHuman(
      fixture,
      `Continue with the updated preference ${randomUUID()}.`,
    );
    const secondResult = await fixture.service.runPrivateConversation(
      fixture.owner.id,
      fixture.thread.id,
      secondHuman.messageId,
      "success",
      `preference_second_${randomUUID().replaceAll("-", "")}`,
    );
    expect(secondResult.latestRun).toMatchObject({
      status: "validated",
      failureKind: null,
    });
    const secondDependencies = await connection.database
      .select()
      .from(personalContextModelDependencies)
      .where(eq(personalContextModelDependencies.runId, secondResult.runId))
      .orderBy(asc(personalContextModelDependencies.ordinal));
    expect(secondDependencies).toHaveLength(1);
    expect(secondDependencies[0]).toMatchObject({
      fixtureNamespace: fixture.fixtureNamespace,
      ownerUserId: fixture.owner.id,
      itemId: concise.item.id,
      itemVersion: changed.item.version,
      purpose: "private_companion_response_presentation",
      policyVersion: "personal_context_delivery_v1",
      ordinal: 0,
    });
    expect(secondDependencies[0]?.contentHash).toMatch(/^[a-f0-9]{64}$/);
    expect(fixture.generationBodies).toHaveLength(2);
    expect(JSON.stringify(fixture.generationBodies[1])).toContain(
      firstReplyText,
    );
    const secondContext = runtimeContextFromGenerationBody(
      fixture.generationBodies[1] ?? {},
    );
    const secondBlocks = secondContext?.blocks;
    const secondProfiles =
      typeof secondBlocks === "object" &&
      secondBlocks !== null &&
      "profiles" in secondBlocks &&
      Array.isArray(secondBlocks.profiles)
        ? secondBlocks.profiles
        : [];
    const secondOwnerProfile = secondProfiles.find(
      (profile) =>
        typeof profile === "object" &&
        profile !== null &&
        "ownerId" in profile &&
        profile.ownerId === fixture.owner.id,
    );
    const secondOwnerEntries =
      typeof secondOwnerProfile === "object" &&
      secondOwnerProfile !== null &&
      "entries" in secondOwnerProfile &&
      Array.isArray(secondOwnerProfile.entries)
        ? secondOwnerProfile.entries
        : [];
    expect(secondOwnerEntries).toContainEqual(
      expect.objectContaining({
        entryId: concise.item.id,
        revision: String(changed.item.version),
        kind: "preference",
        value: changed.item.effect,
      }),
    );
    expect(JSON.stringify(secondContext)).not.toContain(concise.item.effect);
    const secondTranscript = await fixture.service.getThreadPage(
      fixture.owner.id,
      fixture.thread.id,
    );
    expect(secondTranscript.messages).toContainEqual(
      expect.objectContaining({
        authorType: "private_ai",
        content: `synthetic preference reply 2`,
      }),
    );
  });

  it("includes an approved owner-private Memory in constructor context", async () => {
    const fixture = await createConstructorFixture({
      responseFor: (_request, index) =>
        typedReplyResponse(index, "synthetic approved Memory reply"),
    });
    const approvedMemoryFixture = await createActive107MemoryFixture(
      connection,
      connection,
      fixture.fixtureNamespace,
    );
    expect(approvedMemoryFixture.harness.maya.id).toBe(fixture.owner.id);
    expect(approvedMemoryFixture.memory.status).toBe("active");

    const human = await appendHuman(
      fixture,
      `Use the approved private memory ${randomUUID()}.`,
    );
    const result = await fixture.service.runPrivateConversation(
      fixture.owner.id,
      fixture.thread.id,
      human.messageId,
      "success",
      `approved_memory_${randomUUID().replaceAll("-", "")}`,
    );
    expect(result.latestRun).toMatchObject({
      status: "validated",
      failureKind: null,
    });
    expect(fixture.countBodies).toHaveLength(1);
    expect(fixture.generationBodies).toHaveLength(1);
    expect(fixture.runtime.ecrDescriptor?.runtimeRevision).toBe(
      "ecr_personal_runtime_v3",
    );
    expect(fixture.runtime.ecrDescriptor?.policyRevision).toMatch(
      /^ecr_personal_policy_v9_/,
    );
    const instructions = fixture.generationBodies[0]?.instructions;
    expect(instructions).toContain(
      "Approved private Memory is source-backed support background that may be outdated",
    );
    expect(instructions).toContain("not a factual verdict");

    const context = runtimeContextFromGenerationBody(
      fixture.generationBodies[0] ?? {},
    );
    expect(context).toMatchObject({
      kind: "runtime_context",
      schemaVersion: "runtime_context/2",
    });
    const blocks = context?.blocks;
    const memories =
      typeof blocks === "object" &&
      blocks !== null &&
      "memories" in blocks &&
      Array.isArray(blocks.memories)
        ? blocks.memories
        : [];
    expect(memories).toContainEqual(
      expect.objectContaining({
        id: approvedMemoryFixture.memory.id,
        version: approvedMemoryFixture.memory.version,
        exactText: approvedMemoryFixture.memory.exactText,
        purpose: approvedMemoryFixture.memory.effect.purpose,
      }),
    );
  });

  it("[ECR-001 F30 replay] commits one stop for concurrent same-key calls and preserves its receipt after a later turn", async () => {
    const fixture = await createConstructorFixture({
      responseFor: (_request, index) =>
        typedReplyResponse(
          index,
          "Fictional follow-up reply after the stopped request.",
        ),
    });
    const createStore = () =>
      createPrivateRuntimeExecutionStore({
        database: connection.database,
        fixtureNamespace: fixture.fixtureNamespace,
        leaseDurationMs: 60_000,
      });
    const { owner, thread, service, fixtureNamespace } = fixture;
    const source = await appendHuman(
      fixture,
      "Fictional original message whose response is stopped.",
    );
    const pending = source.thread.conversationStatusRun;
    if (!pending) throw new Error("Expected the append-created AI intent.");
    expect(pending.sourceMessageId).toBe(source.messageId);

    const input = {
      principalId: owner.id,
      threadId: thread.id,
      operationId: pending.id,
      sourceMessageId: source.messageId,
      idempotencyKey: `f30-concurrent-stop-${randomUUID().replaceAll("-", "")}`,
    };
    const results = await Promise.all([
      createStore().stopPendingUserTurn(input),
      createStore().stopPendingUserTurn(input),
    ]);
    const created = results.find((result) => result.status === "stopped");
    const duplicate = results.find((result) => result.status === "replayed");
    if (
      !created ||
      created.status !== "stopped" ||
      !duplicate ||
      duplicate.status !== "replayed"
    ) {
      throw new Error(
        `Expected one stop and one replay: ${JSON.stringify(results)}`,
      );
    }
    expect(created.receipt).toMatchObject({
      commandType: "private_conversation.stop",
      targetId: thread.id,
      resultingVersion: source.thread.version + 1,
    });
    expect(duplicate.receipt).toEqual({
      ...created.receipt,
      idempotencyStatus: "replayed",
    });
    expect(duplicate.stoppedRun).toEqual(created.stoppedRun);
    expect(fixture.generationBodies).toHaveLength(0);

    const afterStop = await service.getThreadPage(owner.id, thread.id);
    expect(afterStop.version).toBe(source.thread.version + 1);
    expect(afterStop.conversationStatusRun).toMatchObject({
      id: pending.id,
      failureKind: "user_stopped",
      retryable: false,
    });

    const following = await appendHuman(
      fixture,
      "Fictional next request after stopping the first response.",
    );
    const nextResult = await service.runPrivateConversation(
      owner.id,
      thread.id,
      following.messageId,
      "success",
      `f30-later-${randomUUID().replaceAll("-", "")}`,
    );
    expect(nextResult.runId).not.toBe(pending.id);
    const beforeReplay = await service.getThreadPage(owner.id, thread.id);
    expect(beforeReplay.conversationStatusRun?.id).toBe(nextResult.runId);
    expect(beforeReplay.version).toBeGreaterThan(
      created.receipt.resultingVersion,
    );

    const after = await createStore().stopPendingUserTurn(input);
    expect(after).toMatchObject({
      status: "replayed",
      stoppedRun: created.stoppedRun,
      receipt: { ...created.receipt, idempotencyStatus: "replayed" },
    });
    expect(
      await createStore().stopPendingUserTurn({
        ...input,
        operationId: nextResult.runId,
        sourceMessageId: following.messageId,
      }),
    ).toMatchObject({ status: "conflict" });
    expect(await service.getThreadPage(owner.id, thread.id)).toEqual(
      beforeReplay,
    );
    expect((await service.getRunHistoryPage(owner.id, thread.id)).runs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: pending.id,
          sourceMessageId: source.messageId,
          status: "withheld",
          failureKind: "user_stopped",
          retryable: false,
        }),
      ]),
    );
    const receipts = await connection.database
      .select()
      .from(stopReceipts)
      .where(
        and(
          eq(stopReceipts.fixtureNamespace, fixtureNamespace),
          eq(stopReceipts.actorUserId, owner.id),
          eq(stopReceipts.commandType, "private_conversation.stop"),
          eq(stopReceipts.idempotencyKey, input.idempotencyKey),
        ),
      );
    expect(receipts.map((receipt) => receipt.id)).toEqual([
      created.receipt.operationId,
    ]);
    expect(fixture.generationBodies).toHaveLength(1);
  }, 60_000);

  it("[ECR-001 F30 replay] resolves a lost commit acknowledgment through the original product scope", async () => {
    const fixture = await createConstructorFixture();
    const { owner, thread, service, fixtureNamespace } = fixture;
    const source = await appendHuman(
      fixture,
      "Fictional request whose stop acknowledgment is lost.",
    );
    const pending = source.thread.conversationStatusRun;
    if (!pending) throw new Error("Expected original pending run.");

    let transactionAttempts = 0;
    const baseDatabase = connection.database;
    const database = new Proxy(baseDatabase, {
      get(target, property, receiver) {
        if (property === "transaction") {
          return async (
            ...args: Parameters<typeof baseDatabase.transaction>
          ) => {
            transactionAttempts += 1;
            const result = await baseDatabase.transaction(...args);
            if (transactionAttempts === 1) {
              throw new Error(
                "Synthetic lost transaction commit acknowledgment.",
              );
            }
            return result;
          };
        }
        return Reflect.get(target, property, receiver);
      },
    });
    const input = {
      principalId: owner.id,
      threadId: thread.id,
      operationId: pending.id,
      sourceMessageId: source.messageId,
      idempotencyKey: `f30-ack-stop-${randomUUID().replaceAll("-", "")}`,
    };
    const result = await createPrivateRuntimeExecutionStore({
      database,
      fixtureNamespace,
      leaseDurationMs: 60_000,
    }).stopPendingUserTurn(input);

    expect(result).toMatchObject({
      status: "replayed",
      stoppedRun: { runId: pending.id, sourceMessageId: source.messageId },
      receipt: {
        resultingVersion: source.thread.version + 1,
        idempotencyStatus: "replayed",
      },
    });
    expect(transactionAttempts).toBe(2);
    const page = await service.getThreadPage(owner.id, thread.id);
    expect(page.version).toBe(source.thread.version + 1);
    expect(page.conversationStatusRun).toMatchObject({
      id: pending.id,
      failureKind: "user_stopped",
      retryable: false,
    });
    const receipts = await connection.database
      .select()
      .from(stopReceipts)
      .where(
        and(
          eq(stopReceipts.fixtureNamespace, fixtureNamespace),
          eq(stopReceipts.actorUserId, owner.id),
          eq(stopReceipts.commandType, "private_conversation.stop"),
          eq(stopReceipts.idempotencyKey, input.idempotencyKey),
        ),
      );
    expect(receipts).toHaveLength(1);
    if (result.status !== "replayed") {
      throw new Error("Expected lost acknowledgment to resolve by replay.");
    }
    expect(result.receipt.operationId).toBe(receipts[0]?.id);
    expect(fixture.generationBodies).toHaveLength(0);
  }, 60_000);

  it("[ECR-001 F30 registered race] leaves no partial stop while the preparing operation row is locked", async () => {
    let countReached!: () => void;
    let releaseCount!: () => void;
    let lockReached!: () => void;
    let unlock!: () => void;
    const countStarted = new Promise<void>((resolve) => {
      countReached = resolve;
    });
    const countRelease = new Promise<void>((resolve) => {
      releaseCount = resolve;
    });
    const lockStarted = new Promise<void>((resolve) => {
      lockReached = resolve;
    });
    const lockRelease = new Promise<void>((resolve) => {
      unlock = resolve;
    });
    const fixture = await createConstructorFixture({
      beforeCountResponse: async (_body, index) => {
        if (index === 0) {
          countReached();
          await countRelease;
        }
      },
    });
    const { service, owner, thread, fixtureNamespace } = fixture;
    const source = await appendHuman(
      fixture,
      "Fictional source with a pending token count.",
    );
    const run = source.thread.conversationStatusRun;
    if (!run) throw new Error("Expected the original intent.");
    const originalKey = `f30-registered-run-${randomUUID().replaceAll("-", "")}`;
    const running = service
      .runPrivateConversation(
        owner.id,
        thread.id,
        source.messageId,
        "success",
        originalKey,
      )
      .then(
        (value) => ({ kind: "returned" as const, value }),
        () => ({ kind: "declined" as const }),
      );
    const scope = and(
      eq(privateRuntimeOperations.fixtureNamespace, fixtureNamespace),
      eq(privateRuntimeOperations.ownerUserId, owner.id),
      eq(privateRuntimeOperations.threadId, thread.id),
      eq(privateRuntimeOperations.operationId, run.id),
      eq(privateRuntimeOperations.sourceMessageId, source.messageId),
    );
    let blocker: Promise<void> | undefined;
    let pendingCommand: Promise<unknown> | undefined;
    const stopKey = `f30-registered-stop-${randomUUID().replaceAll("-", "")}`;
    const stop = () =>
      createPrivateRuntimeExecutionStore({
        database: connection.database,
        fixtureNamespace,
        leaseDurationMs: 60_000,
      }).stopPendingUserTurn({
        principalId: owner.id,
        threadId: thread.id,
        operationId: run.id,
        sourceMessageId: source.messageId,
        idempotencyKey: stopKey,
      });

    try {
      await Promise.race([
        countStarted,
        running.then(() => {
          throw new Error("Expected a preparing live source count.");
        }),
      ]);
      const [pending] = await connection.database
        .select()
        .from(privateRuntimeOperations)
        .where(scope);
      expect(pending?.state).toBe("preparing");
      expect(
        (await fixture.operationService.read({ operationId: run.id })).status,
      ).toBe("not_found");

      blocker = connection.database.transaction(async (transaction) => {
        const [locked] = await transaction
          .select({ id: privateRuntimeOperations.operationId })
          .from(privateRuntimeOperations)
          .where(scope)
          .for("update");
        expect(locked?.id).toBe(run.id);
        lockReached();
        await lockRelease;
      });
      await Promise.race([
        lockStarted,
        blocker.then(() => {
          throw new Error("Expected the operation row lock to remain held.");
        }),
      ]);

      const deadline = Symbol("stop deadline");
      const command = stop();
      pendingCommand = command;
      let timeout: ReturnType<typeof setTimeout> | undefined;
      const limited = new Promise<typeof deadline>((resolve) => {
        timeout = setTimeout(() => resolve(deadline), 2_500);
      });
      const result = await Promise.race([command, limited]);
      if (timeout) clearTimeout(timeout);
      if (result === deadline) {
        throw new Error(
          "Stop waited while the original operation row was held.",
        );
      }
      expect(result.status).toBe("unavailable");
      const unchanged = await service.getThreadPage(owner.id, thread.id);
      expect(unchanged.version).toBe(source.thread.version);
      expect(unchanged.conversationStatusRun).toMatchObject({
        id: run.id,
        failureKind: "pending_execution",
      });
      const earlyReceipts = await connection.database
        .select({ id: stopReceipts.id })
        .from(stopReceipts)
        .where(
          and(
            eq(stopReceipts.fixtureNamespace, fixtureNamespace),
            eq(stopReceipts.actorUserId, owner.id),
            eq(stopReceipts.idempotencyKey, stopKey),
          ),
        );
      expect(earlyReceipts).toHaveLength(0);

      unlock();
      await blocker;
      const stopped = await stop();
      expect(stopped).toMatchObject({
        status: "stopped",
        stoppedRun: { runId: run.id, sourceMessageId: source.messageId },
      });
      const [closed] = await connection.database
        .select()
        .from(privateRuntimeOperations)
        .where(scope);
      expect(closed?.state).toBe("cancelled");

      releaseCount();
      await running;
      expect(fixture.generationBodies).toHaveLength(0);
      expect(fixture.countBodies).toHaveLength(1);
      expect(
        (await fixture.attemptService.readLatest({ operationId: run.id }))
          .status,
      ).toBe("not_found");
      expect(await stop()).toMatchObject({
        status: "replayed",
        stoppedRun: { runId: run.id },
      });
      expect((await service.getThreadPage(owner.id, thread.id)).version).toBe(
        source.thread.version + 1,
      );

      const next = await appendHuman(
        fixture,
        "Fictional follow-up after the original response was stopped.",
      );
      await service.runPrivateConversation(
        owner.id,
        thread.id,
        next.messageId,
        "success",
        `f30-registered-next-${randomUUID().replaceAll("-", "")}`,
      );
      expect(fixture.generationBodies).toHaveLength(1);
    } finally {
      unlock();
      releaseCount();
      await blocker;
      await pendingCommand;
      await running;
    }
  }, 60_000);

  it("rechecks ordinary Personal preferences after count and denies a stale paid dispatch", async () => {
    const changePreference: { current?: () => Promise<void> } = {};
    const fixture = await createConstructorFixture({
      beforeCountResponse: async () => {
        await changePreference.current?.();
      },
    });
    const personalContext = createPersonalContextService({
      database: connection.database,
      fixtureNamespace: fixture.fixtureNamespace,
    });
    const concise = await personalContext.create(fixture.owner.id, {
      kind: "response_length",
      value: "concise",
      idempotencyKey: `preference_count_guard_${randomUUID().replaceAll("-", "")}`,
    });
    let changedVersion: number | null = null;
    changePreference.current = async () => {
      if (changedVersion !== null) return;
      const changed = await personalContext.change(
        fixture.owner.id,
        concise.item.id,
        {
          action: "correct",
          expectedVersion: concise.item.version,
          value: "detailed",
          idempotencyKey: `preference_count_change_${randomUUID().replaceAll("-", "")}`,
        },
      );
      changedVersion = changed.item.version;
    };

    const human = await appendHuman(
      fixture,
      `Check preferences after the real count ${randomUUID()}.`,
    );
    const result = await fixture.service.runPrivateConversation(
      fixture.owner.id,
      fixture.thread.id,
      human.messageId,
      "success",
      `preference_count_guard_run_${randomUUID().replaceAll("-", "")}`,
    );

    expect(changedVersion).toBe(concise.item.version + 1);
    expect(result.latestRun).toMatchObject({
      status: "withheld",
      failureKind: "runtime_not_dispatched",
      completedAt: expect.any(String),
    });
    expect(fixture.countBodies).toHaveLength(1);
    expect(fixture.generationBodies).toHaveLength(0);
    expect(
      await connection.database
        .select()
        .from(personalContextModelDependencies)
        .where(eq(personalContextModelDependencies.runId, result.runId)),
    ).toEqual([]);
  });

  it.each(["existing_preference", "captured_empty_set"] as const)(
    "reconciles a Personal preference mutation during generation (%s)",
    async (scenario) => {
      let mutatePreference: (() => Promise<void>) | undefined;
      let preferenceId: string | null = null;
      let capturedVersion: number | null = null;
      let currentVersion: number | null = null;
      let currentEffect: string | null = null;
      const fixture = await createConstructorFixture({
        beforeGenerationResponse: async () => {
          await mutatePreference?.();
        },
        responseFor: (_request, index) =>
          typedReplyResponse(
            index,
            `synthetic generation mutation ${index + 1}`,
          ),
      });
      const personalContext = createPersonalContextService({
        database: connection.database,
        fixtureNamespace: fixture.fixtureNamespace,
      });

      if (scenario === "existing_preference") {
        const created = await personalContext.create(fixture.owner.id, {
          kind: "response_length",
          value: "concise",
          idempotencyKey: `preference_generation_existing_${randomUUID().replaceAll("-", "")}`,
        });
        preferenceId = created.item.id;
        capturedVersion = created.item.version;
      }

      mutatePreference = async () => {
        mutatePreference = undefined;
        if (scenario === "existing_preference") {
          if (preferenceId === null || capturedVersion === null) {
            throw new Error("Expected the captured Personal preference.");
          }
          const changed = await personalContext.change(
            fixture.owner.id,
            preferenceId,
            {
              action: "correct",
              expectedVersion: capturedVersion,
              value: "detailed",
              idempotencyKey: `preference_generation_change_${randomUUID().replaceAll("-", "")}`,
            },
          );
          currentVersion = changed.item.version;
          currentEffect = changed.item.effect;
        } else {
          const created = await personalContext.create(fixture.owner.id, {
            kind: "response_length",
            value: "detailed",
            idempotencyKey: `preference_generation_create_${randomUUID().replaceAll("-", "")}`,
          });
          preferenceId = created.item.id;
          currentVersion = created.item.version;
          currentEffect = created.item.effect;
        }
      };

      const firstHuman = await appendHuman(
        fixture,
        `Check saved presentation preferences during generation ${randomUUID()}.`,
      );
      const firstResult = await fixture.service.runPrivateConversation(
        fixture.owner.id,
        fixture.thread.id,
        firstHuman.messageId,
        "success",
        `preference_generation_first_${randomUUID().replaceAll("-", "")}`,
      );

      expect(preferenceId).not.toBeNull();
      expect(currentVersion).not.toBeNull();
      expect(currentEffect).not.toBeNull();
      expect(firstResult.latestRun).toMatchObject({
        status: "withheld",
        failureKind: "context_revoked",
        completedAt: expect.any(String),
      });
      expect(fixture.countBodies).toHaveLength(1);
      expect(fixture.generationBodies).toHaveLength(1);

      const [firstRun] = await connection.database
        .select({ inputManifestHash: privateModelRuns.inputManifestHash })
        .from(privateModelRuns)
        .where(
          and(
            eq(privateModelRuns.fixtureNamespace, fixture.fixtureNamespace),
            eq(privateModelRuns.id, firstResult.runId),
          ),
        )
        .limit(1);
      expect(firstRun?.inputManifestHash).toMatch(/^[a-f0-9]{64}$/);

      const firstRunDependencies = await connection.database
        .select()
        .from(personalContextModelDependencies)
        .where(eq(personalContextModelDependencies.runId, firstResult.runId))
        .orderBy(asc(personalContextModelDependencies.ordinal));
      if (scenario === "existing_preference") {
        expect(firstRunDependencies).toHaveLength(1);
        expect(firstRunDependencies[0]).toMatchObject({
          itemId: preferenceId,
          itemVersion: capturedVersion,
          ordinal: 0,
        });
      } else {
        expect(firstRunDependencies).toEqual([]);
      }

      const [operation] = await connection.database
        .select({ state: privateRuntimeOperations.state })
        .from(privateRuntimeOperations)
        .where(
          and(
            eq(
              privateRuntimeOperations.fixtureNamespace,
              fixture.fixtureNamespace,
            ),
            eq(privateRuntimeOperations.operationId, firstResult.runId),
          ),
        )
        .limit(1);
      expect(operation?.state).toBe("cancelled");

      const registration = await fixture.operationService.read({
        operationId: firstResult.runId,
      });
      expect(registration.status).toBe("found");
      if (registration.status !== "found") {
        throw new Error("Expected the first native reply registration.");
      }
      const attempt = await fixture.attemptService.read({
        operationId: firstResult.runId,
        nodeId: registration.receipt.firstNode.nodeId,
      });
      expect(attempt.status).toBe("found");
      if (attempt.status !== "found") {
        throw new Error("Expected the first native reply attempt.");
      }
      expect(attempt.receipt).toMatchObject({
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
      });
      const staleReplies = await connection.database
        .select({ id: privateMessages.id })
        .from(privateMessages)
        .where(
          and(
            eq(privateMessages.fixtureNamespace, fixture.fixtureNamespace),
            eq(privateMessages.modelRunId, firstResult.runId),
            eq(privateMessages.authorType, "private_ai"),
          ),
        );
      expect(staleReplies).toEqual([]);

      if (
        preferenceId === null ||
        currentVersion === null ||
        currentEffect === null
      ) {
        throw new Error("Expected the updated Personal preference identity.");
      }
      const nextHuman = await appendHuman(
        fixture,
        `Continue after the preference changed ${randomUUID()}.`,
      );
      const nextResult = await fixture.service.runPrivateConversation(
        fixture.owner.id,
        fixture.thread.id,
        nextHuman.messageId,
        "success",
        `preference_generation_next_${randomUUID().replaceAll("-", "")}`,
      );
      expect(nextResult.latestRun).toMatchObject({
        status: "validated",
        failureKind: null,
      });
      expect(fixture.countBodies).toHaveLength(2);
      expect(fixture.generationBodies).toHaveLength(2);
      expect(JSON.stringify(fixture.generationBodies[1])).toContain(
        preferenceId,
      );
      expect(JSON.stringify(fixture.generationBodies[1])).toContain(
        currentEffect,
      );
      const nextRunDependencies = await connection.database
        .select()
        .from(personalContextModelDependencies)
        .where(eq(personalContextModelDependencies.runId, nextResult.runId))
        .orderBy(asc(personalContextModelDependencies.ordinal));
      expect(nextRunDependencies).toHaveLength(1);
      expect(nextRunDependencies[0]).toMatchObject({
        itemId: preferenceId,
        itemVersion: currentVersion,
        ordinal: 0,
      });
      const transcript = await fixture.service.getThreadPage(
        fixture.owner.id,
        fixture.thread.id,
      );
      expect(transcript.messages).not.toContainEqual(
        expect.objectContaining({
          authorType: "private_ai",
          modelRunId: firstResult.runId,
        }),
      );
      expect(transcript.messages).toContainEqual(
        expect.objectContaining({
          authorType: "private_ai",
          content: "synthetic generation mutation 2",
        }),
      );
    },
  );

  it("keeps Current Conversation Only neutral when owner preferences change during generation", async () => {
    let changePreference: (() => Promise<void>) | undefined;
    const fixture = await createConstructorFixture({
      lifecycleEnabled: true,
      beforeGenerationResponse: async () => {
        await changePreference?.();
      },
      responseFor: (_request, index) =>
        typedReplyResponse(index, "synthetic current-segment-only reply"),
    });
    const personalContext = createPersonalContextService({
      database: connection.database,
      fixtureNamespace: fixture.fixtureNamespace,
    });
    const approvedMemoryFixture = await createActive107MemoryFixture(
      connection,
      connection,
      fixture.fixtureNamespace,
    );
    expect(approvedMemoryFixture.harness.maya.id).toBe(fixture.owner.id);
    const concise = await personalContext.create(fixture.owner.id, {
      kind: "response_length",
      value: "concise",
      idempotencyKey: `preference_current_segment_${randomUUID().replaceAll("-", "")}`,
    });
    const threadPage = await fixture.service.getThreadPage(
      fixture.owner.id,
      fixture.thread.id,
    );
    const [authority] = await connection.database
      .select()
      .from(privateThreadContextAuthorities)
      .where(
        and(
          eq(
            privateThreadContextAuthorities.fixtureNamespace,
            fixture.fixtureNamespace,
          ),
          eq(privateThreadContextAuthorities.ownerUserId, fixture.owner.id),
          eq(privateThreadContextAuthorities.threadId, fixture.thread.id),
        ),
      )
      .limit(1);
    if (!authority) throw new Error("Expected native thread authority.");
    const transition = await fixture.service.enterCurrentSegmentOnly(
      fixture.owner.id,
      fixture.thread.id,
      {
        effectPreviewVersion: privateCurrentSegmentOnlyEffectPreviewVersion,
        expectedThreadVersion: threadPage.version,
        expectedContextSegmentId: authority.currentContextSegmentId,
        expectedContinuityEpoch: authority.continuityEpoch,
        expectedEligibilityEpoch: authority.eligibilityEpoch,
        expectedModeVersion: authority.contextModeVersion,
      },
      `preference_current_segment_mode_${randomUUID().replaceAll("-", "")}`,
    );
    changePreference = async () => {
      changePreference = undefined;
      await personalContext.change(fixture.owner.id, concise.item.id, {
        action: "correct",
        expectedVersion: concise.item.version,
        value: "detailed",
        idempotencyKey: `preference_current_segment_change_${randomUUID().replaceAll("-", "")}`,
      });
    };
    const human = await appendHuman(
      fixture,
      `Use only this current segment ${randomUUID()}.`,
    );

    expect(transition.thread.contextMode).toBe("current_segment_only");
    const result = await fixture.service.runPrivateConversation(
      fixture.owner.id,
      fixture.thread.id,
      human.messageId,
      "success",
      `preference_current_segment_run_${randomUUID().replaceAll("-", "")}`,
    );

    expect(result.latestRun).toMatchObject({
      status: "validated",
      failureKind: null,
    });
    expect(
      await connection.database
        .select()
        .from(personalContextModelDependencies)
        .where(eq(personalContextModelDependencies.runId, result.runId)),
    ).toEqual([]);
    expect(
      await connection.database
        .select()
        .from(privateModelMemoryDependencies)
        .where(eq(privateModelMemoryDependencies.runId, result.runId)),
    ).toEqual([]);
    expect(fixture.countBodies).toHaveLength(1);
    expect(fixture.generationBodies).toHaveLength(1);
    for (const requestBody of [
      ...fixture.countBodies,
      ...fixture.generationBodies,
    ]) {
      const serialized = JSON.stringify(requestBody);
      expect(serialized).not.toContain(approvedMemoryFixture.memory.id);
      expect(serialized).not.toContain(approvedMemoryFixture.memory.exactText);
    }
    expect(changePreference).toBeUndefined();
    const context = runtimeContextFromGenerationBody(
      fixture.generationBodies[0] ?? {},
    );
    const blocks = context?.blocks;
    const profiles =
      typeof blocks === "object" &&
      blocks !== null &&
      "profiles" in blocks &&
      Array.isArray(blocks.profiles)
        ? blocks.profiles
        : null;
    expect(profiles).toEqual([]);
    const memories =
      typeof blocks === "object" &&
      blocks !== null &&
      "memories" in blocks &&
      Array.isArray(blocks.memories)
        ? blocks.memories
        : null;
    expect(memories).toEqual([]);
    expect(fixture.runtime.ecrDescriptor?.runtimeRevision).toBe(
      "ecr_personal_runtime_v3",
    );
    expect(JSON.stringify(context)).not.toContain(concise.item.id);
    const transcript = await fixture.service.getThreadPage(
      fixture.owner.id,
      fixture.thread.id,
    );
    expect(transcript.messages).toContainEqual(
      expect.objectContaining({
        authorType: "private_ai",
        content: "synthetic current-segment-only reply",
      }),
    );
  });

  it("runs two typed ECR turns through one constructor and replays without I/O", async () => {
    const generationTexts = [
      `synthetic first response ${randomUUID()}`,
      `synthetic second response ${randomUUID()}`,
    ];
    const fixture = await createConstructorFixture({
      responseFor: (_request, index) => {
        const text = generationTexts[index];
        if (!text) {
          throw new Error(
            "Unexpected additional synthetic generation request.",
          );
        }
        return typedReplyResponse(index, text);
      },
    });
    const { owner, service, thread, fetch, countBodies, generationBodies } =
      fixture;
    const personalContext = createPersonalContextService({
      database: connection.database,
      fixtureNamespace: fixture.fixtureNamespace,
    });
    const concise = await personalContext.create(owner.id, {
      kind: "response_length",
      value: "concise",
      idempotencyKey: `preference_replay_${randomUUID().replaceAll("-", "")}`,
    });
    const humanMessageIds: string[] = [];
    const idempotencyKeys: string[] = [];
    const runIds: string[] = [];

    for (const [index, text] of [
      `synthetic first human ${randomUUID()}`,
      `synthetic second human ${randomUUID()}`,
    ].entries()) {
      const page = await service.getThreadPage(owner.id, thread.id);
      const human = await service.appendHumanMessage(owner.id, thread.id, {
        text,
        clientMessageId: `factory_${randomUUID()}`,
        expectedThreadVersion: page.version,
      });
      const idempotencyKey = `factory_run_${randomUUID().replaceAll("-", "")}`;
      humanMessageIds.push(human.messageId);
      idempotencyKeys.push(idempotencyKey);
      const result = await service.runPrivateConversation(
        owner.id,
        thread.id,
        human.messageId,
        "success",
        idempotencyKey,
      );
      expect(result).toMatchObject({ idempotencyStatus: "created" });
      expect(result.latestRun).toMatchObject({
        status: "validated",
        failureKind: null,
      });
      expect(result.runId).toBeTruthy();
      runIds.push(result.runId);
      expect(generationBodies).toHaveLength(index + 1);
      expect(countBodies).toHaveLength(index + 1);
      expect(JSON.stringify(generationBodies[index])).toContain(
        concise.item.id,
      );
    }

    const firstReply = generationTexts[0];
    const secondReply = generationTexts[1];
    if (!firstReply || !secondReply) {
      throw new Error("Expected both synthetic reply texts.");
    }
    expect(generationBodies[0]?.text).toMatchObject({
      format: expect.objectContaining({ type: "json_schema" }),
    });
    expect(JSON.stringify(generationBodies[1])).toContain(firstReply);

    const transcript = await service.getThreadPage(owner.id, thread.id);
    expect(transcript.messages).toContainEqual(
      expect.objectContaining({
        authorType: "private_ai",
        content: firstReply,
      }),
    );
    expect(transcript.messages).toContainEqual(
      expect.objectContaining({
        authorType: "private_ai",
        content: secondReply,
      }),
    );

    const secondHumanId = humanMessageIds[1];
    const secondKey = idempotencyKeys[1];
    const secondRunId = runIds[1];
    if (!secondHumanId || !secondKey || !secondRunId) {
      throw new Error("Expected the second canonical turn identity.");
    }
    const secondRun = await service.getRunHistoryPage(owner.id, thread.id);
    const canonicalSecondRun = secondRun.runs.find(
      (run) => run.sourceMessageId === secondHumanId,
    );
    expect(canonicalSecondRun).toMatchObject({
      id: secondRunId,
      status: "validated",
      failureKind: null,
    });
    if (!canonicalSecondRun)
      throw new Error("Expected the second canonical run.");

    const secondRunDependencies = await connection.database
      .select()
      .from(personalContextModelDependencies)
      .where(eq(personalContextModelDependencies.runId, secondRunId))
      .orderBy(asc(personalContextModelDependencies.ordinal));
    expect(secondRunDependencies).toHaveLength(1);
    expect(secondRunDependencies[0]).toMatchObject({
      ownerUserId: owner.id,
      itemId: concise.item.id,
      itemVersion: concise.item.version,
      ordinal: 0,
    });

    await personalContext.change(owner.id, concise.item.id, {
      action: "correct",
      expectedVersion: concise.item.version,
      value: "detailed",
      idempotencyKey: `preference_replay_change_${randomUUID().replaceAll("-", "")}`,
    });

    const replay = await service.runPrivateConversation(
      owner.id,
      thread.id,
      secondHumanId,
      "success",
      secondKey,
    );
    expect(replay).toMatchObject({
      runId: canonicalSecondRun.id,
      idempotencyStatus: "replayed",
    });
    expect(fetch).toHaveBeenCalledTimes(4);
    expect(countBodies).toHaveLength(2);
    expect(generationBodies).toHaveLength(2);
  });

  it("binds Personal generation bytes to the native count admission before reply", async () => {
    const replyText = "synthetic native receipt reply " + randomUUID();
    const expectedCountTokens = 73;
    const idempotencyKey = "native_receipt_" + randomUUID().replaceAll("-", "");
    const budget = createEcr001Wp15BudgetGate();
    const receiptDirectory = mkdtempSync(
      join(tmpdir(), "ecr001-wp15-native-fetch-"),
    );
    const receiptPath = join(receiptDirectory, "batch.jsonl");
    const batchId = "personal-fetch-" + randomUUID().replaceAll("-", "");
    const sourceDigest = digest("ecr-wp15-d4-native-fetch/1:personal");
    const batchReceipt = openEcr001Wp15BatchReceipt({
      path: receiptPath,
      batchId,
      sourceDigest,
    });
    temporaryReceiptCleanups.push(() => {
      batchReceipt.close();
      unlinkSync(receiptPath);
      rmdirSync(receiptDirectory);
    });

    let receivedCountTokens = 0;
    const nativeFetch: { current?: Ecr001Wp15NativeFetch } = {};
    const observedRequests: Ecr001Wp15NativeFetchRequest[] = [];
    let capturedGeneration:
      | Readonly<{
          url: string;
          method: string;
          serializedRequest: string;
          clientRequestId: string;
          countId: string;
          projection: Extract<
            Ecr001Wp15WireProjection,
            { status: "projected" }
          >;
          operationId: string;
          nodeId: string;
        }>
      | undefined;

    const fixture = await createConstructorFixture({
      countTokensAt: () => {
        receivedCountTokens = expectedCountTokens;
        return expectedCountTokens;
      },
      requestHandler: async (request, transport) => {
        observedRequests.push(request);
        if (!nativeFetch.current) {
          throw new Error("Expected the Personal native fetch adapter.");
        }
        return nativeFetch.current(request, transport);
      },
      beforeGenerationResponse: async (_body, index, request) => {
        if (index !== 0 || !request.clientRequestId) {
          throw new Error("Expected the first SDK generation request id.");
        }
        expect(request.method).toBe("POST");
        const projection = projectEcr001Wp15GenerationRequest({
          lane: "personal_ecr",
          serializedRequest: request.serializedRequest,
        });
        if (
          projection.status !== "projected" ||
          projection.kind !== "native_reply"
        ) {
          throw new Error("Expected a projected Personal native reply.");
        }
        expect(capturedGeneration).toMatchObject({
          url: request.url,
          method: request.method,
          serializedRequest: request.serializedRequest,
          clientRequestId: request.clientRequestId,
          projection,
        });

        const receiptRecords = readFileSync(receiptPath, "utf8")
          .trimEnd()
          .split("\n")
          .map((line) => JSON.parse(line) as Record<string, unknown>);
        expect(receiptRecords).toEqual([
          {
            schemaVersion: "ecr001_wp15_batch_receipt/1",
            event: "batch_opened",
            batchId,
            sourceDigest,
          },
          {
            schemaVersion: "ecr001_wp15_batch_receipt/1",
            event: "generation_reserved",
            sequence: 1,
            slotId: "personal_ecr_1",
            requestDigest: projection.requestDigest,
            reservedNanoUsd: budget.snapshot().reservedNanoUsd,
          },
        ]);
      },
      responseFor: (_request, index) => {
        if (index !== 0) {
          throw new Error("Unexpected additional Personal generation.");
        }
        return typedReplyResponse(index, replyText);
      },
    });

    const human = await appendHuman(
      fixture,
      "Please respond to this native receipt check " + randomUUID() + ".",
    );
    nativeFetch.current = createEcr001Wp15NativeFetch({
      slotId: "personal_ecr_1",
      scope: {
        fixtureNamespace: fixture.fixtureNamespace,
        ownerId: fixture.owner.id,
        threadId: fixture.thread.id,
        sourceMessageId: human.messageId,
        operationKey: idempotencyKey,
      },
      budget,
      receipt: batchReceipt,
      resolveCountOperation: async (scope) =>
        connection.database.transaction(
          async (transaction) => {
            const operations = await transaction
              .select({
                operationId: privateRuntimeOperations.operationId,
                runId: privateModelRuns.id,
                taskId: privateModelRuns.taskId,
              })
              .from(privateRuntimeOperations)
              .innerJoin(
                privateModelRuns,
                and(
                  eq(
                    privateModelRuns.fixtureNamespace,
                    privateRuntimeOperations.fixtureNamespace,
                  ),
                  eq(
                    privateModelRuns.ownerUserId,
                    privateRuntimeOperations.ownerUserId,
                  ),
                  eq(
                    privateModelRuns.threadId,
                    privateRuntimeOperations.threadId,
                  ),
                  eq(
                    privateModelRuns.sourceMessageId,
                    privateRuntimeOperations.sourceMessageId,
                  ),
                  eq(privateModelRuns.id, privateRuntimeOperations.operationId),
                ),
              )
              .where(
                and(
                  eq(
                    privateRuntimeOperations.fixtureNamespace,
                    scope.fixtureNamespace,
                  ),
                  eq(privateRuntimeOperations.ownerUserId, scope.ownerId),
                  eq(privateRuntimeOperations.threadId, scope.threadId),
                  eq(
                    privateRuntimeOperations.sourceMessageId,
                    scope.sourceMessageId,
                  ),
                  eq(privateRuntimeOperations.operationKey, scope.operationKey),
                  eq(
                    privateModelRuns.taskId,
                    privateConversationOperationAuthorityContract.taskId,
                  ),
                ),
              )
              .limit(2);
            expect(operations).toHaveLength(1);
            const operation = operations[0];
            if (!operation) return null;
            expect(operation.runId).toBe(operation.operationId);
            expect(operation.taskId).toBe(
              privateConversationOperationAuthorityContract.taskId,
            );
            return { operationId: operation.operationId };
          },
          { isolationLevel: "repeatable read" },
        ),
      readVerifiedGenerationAdmission: async (input) => {
        const clientRequestId = input.request.clientRequestId;
        if (!clientRequestId) return null;
        return connection.database.transaction(
          async (transaction) => {
            const attempts = await transaction
              .select({
                operationId: providerOperationGraphs.operationId,
                graphId: providerExposureAttempts.graphId,
                nodeId: providerExposureAttempts.nodeId,
                attemptId: providerExposureAttempts.attemptId,
                clientRequestId: providerExposureAttempts.clientRequestId,
                providerExecutionProfileDigest:
                  providerExposureAttempts.providerExecutionProfileDigest,
                providerOutcome: providerExposureAttempts.providerOutcome,
                taskId: providerOperationGraphs.taskId,
                inputProfileId: providerOperationGraphs.inputProfileId,
              })
              .from(providerExposureAttempts)
              .innerJoin(
                providerOperationGraphs,
                and(
                  eq(
                    providerOperationGraphs.fixtureNamespace,
                    providerExposureAttempts.fixtureNamespace,
                  ),
                  eq(
                    providerOperationGraphs.graphId,
                    providerExposureAttempts.graphId,
                  ),
                ),
              )
              .where(
                and(
                  eq(
                    providerExposureAttempts.fixtureNamespace,
                    input.scope.fixtureNamespace,
                  ),
                  eq(providerExposureAttempts.clientRequestId, clientRequestId),
                ),
              )
              .limit(2);
            expect(attempts).toHaveLength(1);
            const attempt = attempts[0];
            if (!attempt) {
              throw new Error("Expected the scoped native attempt row.");
            }
            expect(attempt.operationId).toBe(input.operationId);
            expect(attempt.clientRequestId).toBe(clientRequestId);
            expect(clientRequestId).not.toBe(attempt.attemptId);
            expect(input.countId).not.toBe(attempt.attemptId);
            expect(input.countId).not.toBe(clientRequestId);
            const wrongHeader =
              (clientRequestId.startsWith("0") ? "1" : "0") +
              clientRequestId.slice(1);
            const wrongHeaderAttempts = await transaction
              .select({ attemptId: providerExposureAttempts.attemptId })
              .from(providerExposureAttempts)
              .where(
                and(
                  eq(
                    providerExposureAttempts.fixtureNamespace,
                    input.scope.fixtureNamespace,
                  ),
                  eq(providerExposureAttempts.clientRequestId, wrongHeader),
                ),
              )
              .limit(1);
            expect(wrongHeaderAttempts).toEqual([]);

            const read = await readConversationRuntimeAttemptUsing(
              transaction,
              {
                fixtureNamespace: input.scope.fixtureNamespace,
                operationId: attempt.operationId,
                nodeId: attempt.nodeId,
              },
            );
            if (read.status !== "found") {
              throw new Error("Expected the verified native attempt receipt.");
            }
            const wrongNamespaceRead =
              await readConversationRuntimeAttemptUsing(transaction, {
                fixtureNamespace: input.scope.fixtureNamespace + "-wrong",
                operationId: attempt.operationId,
                nodeId: attempt.nodeId,
              });
            expect(wrongNamespaceRead).toMatchObject({ status: "not_found" });

            const alteredProjection = projectEcr001Wp15GenerationRequest({
              lane: "personal_ecr",
              serializedRequest: input.request.serializedRequest + " ",
            });
            if (alteredProjection.status !== "projected") {
              throw new Error("Expected altered JSON to remain projectable.");
            }
            expect(alteredProjection.requestDigest).not.toBe(
              read.receipt.admission.requestDigest,
            );
            expect(alteredProjection.projectionDigest).toBe(
              read.receipt.admission.projectionDigest,
            );
            expect(
              alteredProjection.requestDigest ===
                read.receipt.admission.requestDigest &&
                alteredProjection.projectionDigest ===
                  read.receipt.admission.projectionDigest,
            ).toBe(false);

            const [binding] = await transaction
              .select({
                ordinal: providerRuntimeNodeBindings.ordinal,
                purpose: providerRuntimeNodeBindings.purpose,
                profile: providerRuntimeNodeBindings.profile,
                requestBinding: providerRuntimeNodeBindings.requestBinding,
              })
              .from(providerRuntimeNodeBindings)
              .where(
                and(
                  eq(
                    providerRuntimeNodeBindings.fixtureNamespace,
                    input.scope.fixtureNamespace,
                  ),
                  eq(providerRuntimeNodeBindings.graphId, attempt.graphId),
                  eq(providerRuntimeNodeBindings.nodeId, attempt.nodeId),
                ),
              )
              .limit(1);
            if (!binding) {
              throw new Error("Expected the persisted provider binding.");
            }

            expect(attempt).toMatchObject({
              clientRequestId,
              providerExecutionProfileDigest:
                fixture.descriptor.providerProfiles.reply.digest,
              providerOutcome: "dispatched",
              taskId: conversationRuntimeTaskId,
              inputProfileId: conversationRuntimeInputProfileId,
            });
            expect(read.receipt).toMatchObject({
              operationId: attempt.operationId,
              graphId: attempt.graphId,
              nodeId: attempt.nodeId,
              attemptId: attempt.attemptId,
              clientRequestId,
              firstTerminal: null,
              admission: {
                operationId: attempt.operationId,
                graphId: attempt.graphId,
                nodeId: attempt.nodeId,
                attemptId: attempt.attemptId,
                clientRequestId,
                ordinal: 1,
                purpose: "reply",
                profileDigest: fixture.descriptor.providerProfiles.reply.digest,
                requestDigest: input.projection.requestDigest,
                projectionDigest: input.projection.projectionDigest,
                countEvidence: {
                  method: "provider_input_tokens",
                  inputTokens: expectedCountTokens,
                  requestDigest: input.projection.requestDigest,
                  projectionDigest: input.projection.projectionDigest,
                },
              },
            });
            expect(binding).toMatchObject({
              ordinal: 1,
              purpose: "reply",
              profile: fixture.descriptor.providerProfiles.reply,
              requestBinding: {
                profileDigest: fixture.descriptor.providerProfiles.reply.digest,
                requestKind: "conversation",
                requestDigest: input.projection.requestDigest,
                projectionDigest: input.projection.projectionDigest,
                maxOutputTokens: input.projection.outputTokenLimit,
              },
            });
            expect(input.projection.model).toBe(
              fixture.descriptor.providerProfiles.reply.profile.modelProfile
                .requestedModel,
            );
            expect(receivedCountTokens).toBe(expectedCountTokens);

            capturedGeneration = {
              url: input.request.url,
              method: input.request.method,
              serializedRequest: input.request.serializedRequest,
              clientRequestId,
              countId: input.countId,
              projection: input.projection,
              operationId: attempt.operationId,
              nodeId: attempt.nodeId,
            };

            const countEvidence = read.receipt.admission.countEvidence;
            if (!countEvidence) return null;
            return {
              operationId: attempt.operationId,
              evidence: {
                schemaVersion: "ecr001_wp15_native_admission_evidence/1",
                countId: input.countId,
                lane: "personal_ecr",
                slotId: "personal_ecr_1",
                model: input.projection.model,
                operationId: attempt.operationId,
                requestDigest: read.receipt.admission.requestDigest,
                projectionDigest: read.receipt.admission.projectionDigest,
                inputTokens: countEvidence.inputTokens,
                outputTokenLimit: input.projection.outputTokenLimit,
              },
            };
          },
          { isolationLevel: "repeatable read" },
        );
      },
    });

    const result = await fixture.service.runPrivateConversation(
      fixture.owner.id,
      fixture.thread.id,
      human.messageId,
      "success",
      idempotencyKey,
    );
    expect(result.latestRun).toMatchObject({
      status: "validated",
      failureKind: null,
    });
    expect(result.runId).toBe(capturedGeneration?.operationId);
    expect(fixture.countBodies).toHaveLength(1);
    expect(fixture.generationBodies).toHaveLength(1);
    expect(observedRequests).toHaveLength(2);

    if (!capturedGeneration) {
      throw new Error("Expected the generation receipt before reply fetch.");
    }
    expect(observedRequests[0]).toMatchObject({
      url: "https://api.openai.com/v1/responses/input_tokens",
      method: "POST",
      clientRequestId: capturedGeneration.countId,
    });
    expect(observedRequests[1]).toMatchObject({
      url: "https://api.openai.com/v1/responses",
      method: "POST",
      clientRequestId: capturedGeneration.clientRequestId,
    });
    expect(capturedGeneration.method).toBe("POST");
    expect(JSON.parse(capturedGeneration.serializedRequest) as unknown).toEqual(
      fixture.generationBodies[0],
    );
    expect(fixture.countBodies[0]).toEqual(
      capturedGeneration.projection.countRequest,
    );
    expect(capturedGeneration.projection.projectionDigest).toBe(
      digest(observedRequests[0]!.serializedRequest),
    );

    const terminal = await fixture.attemptService.read({
      operationId: capturedGeneration.operationId,
      nodeId: capturedGeneration.nodeId,
    });
    expect(terminal.status).toBe("found");
    if (terminal.status !== "found") {
      throw new Error("Expected the completed native attempt receipt.");
    }
    expect(terminal.receipt.firstTerminal).toMatchObject({
      sequence: 1,
      kind: "result",
      payload: {
        source: "provider",
        outcomeKind: "reply",
        operationId: capturedGeneration.operationId,
        nodeId: capturedGeneration.nodeId,
      },
    });
    expect(terminal.receipt.clientRequestId).toBe(
      capturedGeneration.clientRequestId,
    );
    const transcript = await fixture.service.getThreadPage(
      fixture.owner.id,
      fixture.thread.id,
    );
    expect(transcript.messages).toContainEqual(
      expect.objectContaining({
        authorType: "private_ai",
        content: replyText,
      }),
    );

    const budgetSnapshot = budget.snapshot();
    expect(budgetSnapshot).toMatchObject({
      status: "ready",
      countCallsStarted: 1,
      countedInputs: [
        {
          countId: capturedGeneration.countId,
          lane: "personal_ecr",
          slotId: "personal_ecr_1",
          model: "gpt-5.6-luna",
          requestDigest: null,
          projectionDigest: capturedGeneration.projection.projectionDigest,
          inputTokens: expectedCountTokens,
        },
      ],
      generatedSlots: ["personal_ecr_1"],
    });
    const callsBeforeReplay = fixture.fetch.mock.calls.length;
    const replay = await fixture.service.runPrivateConversation(
      fixture.owner.id,
      fixture.thread.id,
      human.messageId,
      "success",
      idempotencyKey,
    );
    expect(replay).toMatchObject({
      runId: result.runId,
      idempotencyStatus: "replayed",
    });
    expect(fixture.fetch).toHaveBeenCalledTimes(callsBeforeReplay);
    expect(fixture.countBodies).toHaveLength(1);
    expect(fixture.generationBodies).toHaveLength(1);
    expect(budget.snapshot()).toEqual(budgetSnapshot);

    batchReceipt.close();
    const receiptRecords = readFileSync(receiptPath, "utf8")
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(receiptRecords).toEqual([
      {
        schemaVersion: "ecr001_wp15_batch_receipt/1",
        event: "batch_opened",
        batchId,
        sourceDigest,
      },
      {
        schemaVersion: "ecr001_wp15_batch_receipt/1",
        event: "generation_reserved",
        sequence: 1,
        slotId: "personal_ecr_1",
        requestDigest: capturedGeneration.projection.requestDigest,
        reservedNanoUsd: budgetSnapshot.reservedNanoUsd,
      },
      {
        schemaVersion: "ecr001_wp15_batch_receipt/1",
        event: "generation_result",
        sequence: 1,
        slotId: "personal_ecr_1",
        requestDigest: capturedGeneration.projection.requestDigest,
        outcome: "completed",
      },
    ]);
  });

  it("counts a legacy Personal request before publishing its structured reply", async () => {
    const oversizedTokens = 12_001;
    const acceptedTokens = 73;
    const replyText = `Synthetic legacy Personal reply ${randomUUID()}`;
    const budget = createEcr001Wp15BudgetGate();
    const receiptDirectory = mkdtempSync(
      join(tmpdir(), "ecr001-wp15-legacy-fetch-"),
    );
    const receiptPath = join(receiptDirectory, "batch.jsonl");
    const batchId = `personal-legacy-${randomUUID().replaceAll("-", "")}`;
    const sourceDigest = digest("ecr-wp15-d4-legacy-fetch/1:personal");
    const batchReceipt = openEcr001Wp15BatchReceipt({
      path: receiptPath,
      batchId,
      sourceDigest,
    });
    temporaryReceiptCleanups.push(() => {
      batchReceipt.close();
      unlinkSync(receiptPath);
      rmdirSync(receiptDirectory);
    });

    const countRequests: Ecr001Wp15LegacyCountRequest[] = [];
    const countTokenResponses = [oversizedTokens, acceptedTokens];
    const hardenedCountFetch = vi.fn<typeof globalThis.fetch>(
      async (input, init) => {
        const request = new Request(input, init);
        const capturedRequest = Object.freeze({
          url: request.url,
          method: request.method.toUpperCase(),
          serializedRequest: await request.clone().text(),
          clientRequestId: request.headers.get("x-client-request-id"),
        });
        countRequests.push(capturedRequest);
        const inputTokens = countTokenResponses[countRequests.length - 1];
        if (inputTokens === undefined) {
          throw new Error("Unexpected additional synthetic count request.");
        }
        return jsonResponse({
          object: "response.input_tokens",
          input_tokens: inputTokens,
        });
      },
    );
    const countBoundary = createEcr001Wp15HardenedLegacyCountBoundary({
      environment: Object.freeze({}),
      profile: {
        credentialProfileKey: "ecr001_wp15_legacy_synthetic",
        apiKey: "synthetic-ecr001-wp15-legacy-count-key",
        organization: null,
        project: null,
        timeoutMs: 5_000,
      },
      fetch: hardenedCountFetch,
    });

    const observedGenerationRequests: Ecr001Wp15LegacyFetchRequest[] = [];
    const legacyFetch: { current?: Ecr001Wp15LegacyFetch } = {};
    const fixture = await createLegacyConstructorFixture({
      requestHandler: async (request, transport) => {
        observedGenerationRequests.push(request);
        if (!legacyFetch.current) {
          throw new Error("Expected the Personal legacy fetch boundary.");
        }
        return legacyFetch.current(request, transport);
      },
      beforeGenerationResponse: async (_body, index, request) => {
        if (index !== 0 || !request.clientRequestId) {
          throw new Error("Expected the first accepted legacy generation.");
        }
        const projection = projectEcr001Wp15GenerationRequest({
          lane: "personal_legacy",
          serializedRequest: request.serializedRequest,
        });
        if (
          projection.status !== "projected" ||
          projection.kind !== "legacy_personal_reply"
        ) {
          throw new Error("Expected the original structured Personal wire.");
        }
        const receiptRecords = readFileSync(receiptPath, "utf8")
          .trimEnd()
          .split("\n")
          .map((line) => JSON.parse(line) as Record<string, unknown>);
        expect(receiptRecords).toEqual([
          {
            schemaVersion: "ecr001_wp15_batch_receipt/1",
            event: "batch_opened",
            batchId,
            sourceDigest,
          },
          {
            schemaVersion: "ecr001_wp15_batch_receipt/1",
            event: "generation_reserved",
            sequence: 1,
            slotId: "personal_legacy_1",
            requestDigest: projection.requestDigest,
            reservedNanoUsd: budget.snapshot().reservedNanoUsd,
          },
        ]);
      },
      responseFor: (body, index) => {
        if (index !== 0 || typeof body.input !== "string") {
          throw new Error("Expected the accepted legacy generation body.");
        }
        const input = JSON.parse(body.input) as {
          privateTurnContext?: { currentSourceId?: unknown };
        };
        const currentSourceId = input.privateTurnContext?.currentSourceId;
        if (typeof currentSourceId !== "string") {
          throw new Error("Expected the current Personal source anchor.");
        }
        return generationResponse(index, [
          {
            id: `message_personal_factory_${index + 1}`,
            type: "message",
            role: "assistant",
            status: "completed",
            content: [
              {
                type: "output_text",
                text: JSON.stringify({
                  schemaVersion: "1",
                  outputType: "private_conversation",
                  userVisibleText: replyText,
                  responseKind: "draft",
                  sourceIds: [currentSourceId],
                  uncertainties: [],
                  proposedActions: null,
                  safetyCheckRequested: false,
                }),
                annotations: [],
              },
            ],
          },
        ]);
      },
    });
    legacyFetch.current = createEcr001Wp15LegacyFetch({
      slotId: "personal_legacy_1",
      budget,
      receipt: batchReceipt,
      countBoundary,
    });

    const oversizedHuman = await appendHuman(
      fixture,
      `This legacy count must stop before generation ${randomUUID()}.`,
    );
    const oversizedKey = `legacy_cap_${randomUUID().replaceAll("-", "")}`;
    const oversizedRun = await fixture.service.runPrivateConversation(
      fixture.owner.id,
      fixture.thread.id,
      oversizedHuman.messageId,
      "success",
      oversizedKey,
    );
    expect(oversizedRun.latestRun).toMatchObject({ status: "withheld" });
    expect(oversizedRun.latestRun?.failureKind).not.toBeNull();
    expect(observedGenerationRequests).toHaveLength(1);
    expect(countRequests).toHaveLength(1);
    expect(fixture.countBodies).toEqual([]);
    expect(fixture.generationBodies).toEqual([]);
    expect(JSON.parse(countRequests[0]!.serializedRequest)).toMatchObject({
      model: privateModel,
    });
    expect(
      readFileSync(receiptPath, "utf8")
        .trimEnd()
        .split("\n")
        .map((line) => JSON.parse(line) as Record<string, unknown>),
    ).toEqual([
      {
        schemaVersion: "ecr001_wp15_batch_receipt/1",
        event: "batch_opened",
        batchId,
        sourceDigest,
      },
    ]);

    const humanText = `Please draft a short reply to this legacy request ${randomUUID()}.`;
    const human = await appendHuman(fixture, humanText);
    const idempotencyKey = `legacy_reply_${randomUUID().replaceAll("-", "")}`;
    const result = await fixture.service.runPrivateConversation(
      fixture.owner.id,
      fixture.thread.id,
      human.messageId,
      "success",
      idempotencyKey,
    );
    expect(result.latestRun).toMatchObject({
      status: "validated",
      failureKind: null,
    });
    expect(fixture.generationBodies).toHaveLength(1);
    expect(fixture.fetch).toHaveBeenCalledTimes(2);
    expect(observedGenerationRequests).toHaveLength(2);
    expect(countRequests).toHaveLength(2);

    const projections = observedGenerationRequests.map((request) => {
      const projection = projectEcr001Wp15GenerationRequest({
        lane: "personal_legacy",
        serializedRequest: request.serializedRequest,
      });
      if (
        projection.status !== "projected" ||
        projection.kind !== "legacy_personal_reply"
      ) {
        throw new Error("Expected both original legacy Personal requests.");
      }
      return projection;
    });
    for (const [index, projection] of projections.entries()) {
      const countRequest = countRequests[index];
      const generationRequest = observedGenerationRequests[index];
      if (!countRequest || !generationRequest?.clientRequestId) {
        throw new Error("Expected exact legacy request evidence.");
      }
      expect(countRequest).toMatchObject({
        url: "https://api.openai.com/v1/responses/input_tokens",
        method: "POST",
        clientRequestId: `legacy_count_${digest(generationRequest.clientRequestId)}`,
      });
      expect(digest(countRequest.serializedRequest)).toBe(
        projection.projectionDigest,
      );
      expect(JSON.parse(countRequest.serializedRequest)).toEqual(
        projection.countRequest,
      );
    }

    const currentSourceIds: string[] = [];
    for (const request of observedGenerationRequests) {
      const parsed = JSON.parse(request.serializedRequest) as {
        model?: unknown;
        input?: unknown;
        text?: {
          format?: {
            schema?: { properties?: Record<string, unknown> };
          };
        };
      };
      if (typeof parsed.input !== "string") {
        throw new Error("Expected the original Personal string input.");
      }
      const input = JSON.parse(parsed.input) as {
        privateTurnContext?: { currentSourceId?: unknown };
      };
      const currentSourceId = input.privateTurnContext?.currentSourceId;
      if (typeof currentSourceId !== "string") {
        throw new Error("Expected the current Personal source in the wire.");
      }
      currentSourceIds.push(currentSourceId);
      expect(parsed.text?.format?.schema?.properties).toHaveProperty(
        "sourceIds",
      );
      expect(parsed.model).toBe(privateModel);
    }

    const sourceVersions = await connection.database
      .select({ id: privateMessages.id, version: privateMessages.version })
      .from(privateMessages)
      .where(
        and(
          eq(privateMessages.fixtureNamespace, fixture.fixtureNamespace),
          eq(privateMessages.ownerUserId, fixture.owner.id),
          eq(privateMessages.threadId, fixture.thread.id),
        ),
      );
    const versionByMessageId = new Map(
      sourceVersions.map((message) => [message.id, message.version]),
    );
    expect(currentSourceIds).toEqual([
      `private_message:${oversizedHuman.messageId}:v${versionByMessageId.get(oversizedHuman.messageId)}`,
      `private_message:${human.messageId}:v${versionByMessageId.get(human.messageId)}`,
    ]);

    const transcript = await fixture.service.getThreadPage(
      fixture.owner.id,
      fixture.thread.id,
    );
    expect(transcript.messages).toContainEqual(
      expect.objectContaining({
        authorType: "human",
        content: humanText,
      }),
    );
    expect(transcript.messages).toContainEqual(
      expect.objectContaining({ authorType: "private_ai", content: replyText }),
    );

    const snapshot = budget.snapshot();
    expect(snapshot).toMatchObject({
      status: "ready",
      countCallsStarted: 2,
      countedInputs: [
        {
          countId: countRequests[0]?.clientRequestId,
          lane: "personal_legacy",
          slotId: "personal_legacy_1",
          model: privateModel,
          requestDigest: projections[0]?.requestDigest,
          projectionDigest: projections[0]?.projectionDigest,
          inputTokens: oversizedTokens,
        },
        {
          countId: countRequests[1]?.clientRequestId,
          lane: "personal_legacy",
          slotId: "personal_legacy_1",
          model: privateModel,
          requestDigest: projections[1]?.requestDigest,
          projectionDigest: projections[1]?.projectionDigest,
          inputTokens: acceptedTokens,
        },
      ],
      generatedSlots: ["personal_legacy_1"],
    });

    const callsBeforeReplay = fixture.fetch.mock.calls.length;
    const countCallsBeforeReplay = hardenedCountFetch.mock.calls.length;
    const replay = await fixture.service.runPrivateConversation(
      fixture.owner.id,
      fixture.thread.id,
      human.messageId,
      "success",
      idempotencyKey,
    );
    expect(replay).toMatchObject({
      runId: result.runId,
      idempotencyStatus: "replayed",
    });
    expect(fixture.fetch).toHaveBeenCalledTimes(callsBeforeReplay);
    expect(hardenedCountFetch).toHaveBeenCalledTimes(countCallsBeforeReplay);
    expect(fixture.generationBodies).toHaveLength(1);

    batchReceipt.close();
    const receiptRecords = readFileSync(receiptPath, "utf8")
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(receiptRecords).toEqual([
      {
        schemaVersion: "ecr001_wp15_batch_receipt/1",
        event: "batch_opened",
        batchId,
        sourceDigest,
      },
      {
        schemaVersion: "ecr001_wp15_batch_receipt/1",
        event: "generation_reserved",
        sequence: 1,
        slotId: "personal_legacy_1",
        requestDigest: projections[1]!.requestDigest,
        reservedNanoUsd: snapshot.reservedNanoUsd,
      },
      {
        schemaVersion: "ecr001_wp15_batch_receipt/1",
        event: "generation_result",
        sequence: 1,
        slotId: "personal_legacy_1",
        requestDigest: projections[1]!.requestDigest,
        outcome: "completed",
      },
    ]);
  });

  it("compares two persisted Personal turns through legacy and ECR under one evaluation budget", async () => {
    const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
    const legacyNamespace = `${baseEnvironment.DEMO_FIXTURE_NAMESPACE}-wp15pair-${suffix}-legacy`;
    const ecrNamespace = `${baseEnvironment.DEMO_FIXTURE_NAMESPACE}-wp15pair-${suffix}-ecr`;
    const legacyReplyTexts = [
      `Synthetic legacy first reply ${suffix}: keep Wednesday and Saturday as separate options.`,
      `Synthetic legacy second reply ${suffix}: only Saturday changes to thirty minutes.`,
    ];
    const ecrReplyTexts = [
      `Synthetic ECR first reply ${suffix}: keep Wednesday and Saturday as separate options.`,
      `Synthetic ECR second reply ${suffix}: only Saturday changes to thirty minutes.`,
    ];
    const budget = createEcr001Wp15BudgetGate();
    const receiptDirectory = mkdtempSync(
      join(tmpdir(), "ecr001-wp15-personal-pair-"),
    );
    const receiptPath = join(receiptDirectory, "batch.jsonl");
    const batchId = `wp15-personal-pair-${suffix}`;
    const sourceDigest = digest("ecr-wp15-d4-personal-pair/1:two-turns");
    const receipt = openEcr001Wp15BatchReceipt({
      path: receiptPath,
      batchId,
      sourceDigest,
    });
    temporaryReceiptCleanups.push(() => {
      receipt.close();
      unlinkSync(receiptPath);
      rmdirSync(receiptDirectory);
    });

    let legacyGenerationOrdinal = 0;
    let nativeGenerationOrdinal = 0;
    const upstreamCountResponses = [73, 73, 73, 73];
    const upstreamTransport = createConstructorFetch({
      countTokensAt: (index) => {
        const inputTokens = upstreamCountResponses[index];
        if (inputTokens === undefined) {
          throw new Error("Unexpected additional Personal pair count.");
        }
        return inputTokens;
      },
      responseFor: (body, index) => {
        if (typeof body.input === "string") {
          const turnIndex = legacyGenerationOrdinal;
          const replyText = legacyReplyTexts[turnIndex];
          legacyGenerationOrdinal += 1;
          if (replyText === undefined) {
            throw new Error("Unexpected Personal legacy pair generation.");
          }
          const input = JSON.parse(body.input) as {
            privateTurnContext?: { currentSourceId?: unknown };
          };
          const currentSourceId = input.privateTurnContext?.currentSourceId;
          if (typeof currentSourceId !== "string") {
            throw new Error("Expected a Personal pair legacy source anchor.");
          }
          return generationResponse(index, [
            {
              id: `message_personal_pair_legacy_${turnIndex + 1}`,
              type: "message",
              role: "assistant",
              status: "completed",
              content: [
                {
                  type: "output_text",
                  text: JSON.stringify({
                    schemaVersion: "1",
                    outputType: "private_conversation",
                    userVisibleText: replyText,
                    responseKind: "draft",
                    sourceIds: [currentSourceId],
                    uncertainties: [],
                    proposedActions: null,
                    safetyCheckRequested: false,
                  }),
                  annotations: [],
                },
              ],
            },
          ]);
        }

        const turnIndex = nativeGenerationOrdinal;
        const replyText = ecrReplyTexts[turnIndex];
        nativeGenerationOrdinal += 1;
        if (replyText === undefined) {
          throw new Error("Unexpected Personal ECR pair generation.");
        }
        return typedReplyResponse(index, replyText);
      },
    });

    const legacyCountRequests: Ecr001Wp15LegacyCountRequest[] = [];
    const hardenedLegacyCountFetch = vi.fn<typeof globalThis.fetch>(
      async (input, init) => {
        const request = new Request(input, init);
        const outbound: Ecr001Wp15LegacyCountRequest = Object.freeze({
          url: request.url,
          method: request.method.toUpperCase(),
          serializedRequest: await request.clone().text(),
          clientRequestId: request.headers.get("x-client-request-id"),
        });
        legacyCountRequests.push(outbound);
        return upstreamTransport.fetch(request);
      },
    );
    const legacyCountBoundary = createEcr001Wp15HardenedLegacyCountBoundary({
      environment: Object.freeze({}),
      profile: {
        credentialProfileKey: "ecr001_wp15_pair_legacy_synthetic",
        apiKey: "synthetic-ecr001-wp15-pair-count-key",
        organization: null,
        project: null,
        timeoutMs: 5_000,
      },
      fetch: hardenedLegacyCountFetch,
    });

    const legacyAdapter: { current: Ecr001Wp15LegacyFetch | null } = {
      current: null,
    };
    const observedLegacyRequests: Ecr001Wp15LegacyFetchRequest[] = [];
    const legacyTransport = createEcr001Wp15PersonalPairLaneFetch({
      upstreamFetch: upstreamTransport.fetch,
      guard: async (request, transport) => {
        observedLegacyRequests.push(request);
        if (!legacyAdapter.current) {
          throw new Error("Expected the Personal legacy pair adapter.");
        }
        return legacyAdapter.current(request, transport);
      },
    });
    const nativeAdapter: { current: Ecr001Wp15NativeFetch | null } = {
      current: null,
    };
    const observedNativeRequests: Ecr001Wp15NativeFetchRequest[] = [];
    const nativeAdmissions: Ecr001Wp15NativeAdmission[] = [];
    const nativeTransport = createEcr001Wp15PersonalPairLaneFetch({
      upstreamFetch: upstreamTransport.fetch,
      guard: async (request, transport) => {
        observedNativeRequests.push(request);
        if (!nativeAdapter.current) {
          throw new Error("Expected the Personal ECR pair adapter.");
        }
        return nativeAdapter.current(request, transport);
      },
    });
    const legacyLane = await createEcr001Wp15PersonalPairLane({
      connection,
      environment: environmentFor(
        legacyNamespace,
        `wp15-pair-legacy-${suffix}`,
        undefined,
        false,
        "legacy",
        "high",
      ),
      fixtureNamespace: legacyNamespace,
      runtimeMode: "legacy",
      fetch: legacyTransport,
    });
    const defaultPolicy = deploymentPolicy();
    const personalPairPolicy = {
      ...defaultPolicy,
      reply: { ...defaultPolicy.reply, maxOutputTokens: 800 },
    };
    const nativeLane = await createEcr001Wp15PersonalPairLane({
      connection,
      environment: environmentFor(
        ecrNamespace,
        `wp15-pair-ecr-${suffix}`,
        personalPairPolicy,
        false,
        "ecr_v1",
        "high",
      ),
      fixtureNamespace: ecrNamespace,
      runtimeMode: "ecr_v1",
      fetch: nativeTransport,
    });
    const nativeDescriptor = nativeLane.descriptor;
    const nativeAttemptService = nativeLane.attemptService;
    if (!nativeDescriptor || !nativeAttemptService) {
      throw new Error("Expected the Personal ECR pair registration.");
    }

    const nativeFetchFor = (
      sourceMessageId: string,
      operationKey: string,
      slotId: "personal_ecr_1" | "personal_ecr_2",
    ) =>
      createEcr001Wp15PersonalPairNativeFetch({
        connection,
        fixtureNamespace: ecrNamespace,
        ownerId: nativeLane.owner.id,
        threadId: nativeLane.thread.id,
        sourceMessageId,
        operationKey,
        slotId,
        profile: nativeDescriptor.providerProfiles.reply,
        budget,
        receipt,
        onVerifiedAdmission: (nativeAdmission) => {
          expect(nativeAdmission.evidence.outputTokenLimit).toBe(800);
          expect(nativeAdmission.evidence.model).toBe(privateModel);
          nativeAdmissions.push(nativeAdmission);
        },
      });

    const pairRunner = createEcr001Wp15PersonalPair<unknown>({
      budget,
      receipt,
    });
    const pair = await pairRunner.run({
      legacy: async (input) => {
        if (
          input.slotId !== "personal_legacy_1" &&
          input.slotId !== "personal_legacy_2"
        ) {
          throw new Error("Unexpected legacy Personal pair slot.");
        }
        const turnIndex = input.turn - 1;
        const operationKey = `wp15-pair-legacy-${input.turn}-${suffix}`;
        legacyAdapter.current = createEcr001Wp15LegacyFetch({
          slotId: input.slotId,
          budget: input.budget,
          receipt: input.receipt,
          countBoundary: legacyCountBoundary,
        });
        return executeEcr001Wp15PersonalPairTurn<unknown>({
          ...input,
          service: legacyLane.service,
          ownerId: legacyLane.owner.id,
          threadId: legacyLane.thread.id,
          operationKey,
          providerCallCount: () => upstreamTransport.fetch.mock.calls.length,
          beforeRun: async () => undefined,
          readPublishedReply: async ({
            sourceMessageId,
            operationId,
            priorReplyText,
            text,
          }) => {
            const request = observedLegacyRequests[turnIndex];
            if (!request?.clientRequestId) {
              throw new Error("Expected the Personal pair legacy wire.");
            }
            const projection = projectEcr001Wp15GenerationRequest({
              lane: "personal_legacy",
              serializedRequest: request.serializedRequest,
            });
            if (
              projection.status !== "projected" ||
              projection.kind !== "legacy_personal_reply"
            ) {
              throw new Error("Expected the original structured legacy wire.");
            }
            expect(request.serializedRequest).toContain(text);
            const countRequest = legacyCountRequests[turnIndex];
            expect(countRequest).toMatchObject({
              url: "https://api.openai.com/v1/responses/input_tokens",
              method: "POST",
              clientRequestId: `legacy_count_${digest(request.clientRequestId)}`,
            });
            if (!countRequest) {
              throw new Error("Expected the raw Personal legacy count.");
            }
            expect(digest(countRequest.serializedRequest)).toBe(
              projection.projectionDigest,
            );
            expect(JSON.parse(countRequest.serializedRequest)).toEqual(
              projection.countRequest,
            );

            const [run] = await connection.database
              .select({
                id: privateModelRuns.id,
                sourceMessageId: privateModelRuns.sourceMessageId,
                status: privateModelRuns.status,
                failureKind: privateModelRuns.failureKind,
              })
              .from(privateModelRuns)
              .where(
                and(
                  eq(privateModelRuns.fixtureNamespace, legacyNamespace),
                  eq(privateModelRuns.ownerUserId, legacyLane.owner.id),
                  eq(privateModelRuns.threadId, legacyLane.thread.id),
                  eq(privateModelRuns.id, operationId),
                ),
              )
              .limit(1);
            expect(run).toMatchObject({
              id: operationId,
              sourceMessageId,
              status: "validated",
              failureKind: null,
            });
            const priorReplyObserved =
              priorReplyText === null
                ? null
                : request.serializedRequest.includes(priorReplyText);
            const readback = await readEcr001Wp15PersonalPairPublication({
              database: connection.database,
              service: legacyLane.service,
              fixtureNamespace: legacyNamespace,
              ownerId: legacyLane.owner.id,
              threadId: legacyLane.thread.id,
              sourceMessageId,
              sourceMessageText: text,
              operationId,
            });
            if (readback.status === "missing") {
              return {
                status: "missing",
                priorReplyObserved,
                observation: { lane: "legacy", readback },
              };
            }
            expect(readback.publication).toMatchObject({
              authorType: "private_ai",
              content: legacyReplyTexts[turnIndex],
            });
            expect(readback.humanMessage).toMatchObject({
              id: sourceMessageId,
              authorType: "human",
              content: text,
            });
            expect(readback.visiblePublication).toMatchObject({
              id: readback.publication.id,
              authorType: "private_ai",
              content: legacyReplyTexts[turnIndex],
            });
            return {
              status: "published",
              replyText: readback.replyText,
              priorReplyObserved,
              observation: {
                lane: "legacy",
                slotId: input.slotId,
                requestDigest: projection.requestDigest,
                projectionDigest: projection.projectionDigest,
                model: projection.model,
                outputTokenLimit: projection.outputTokenLimit,
                countId: countRequest.clientRequestId!,
                clientRequestId: request.clientRequestId,
                readback,
              },
            };
          },
        }).finally(() => {
          legacyAdapter.current = null;
        });
      },
      ecr: async (input) => {
        const expectedSlotId =
          input.turn === 1 ? "personal_ecr_1" : "personal_ecr_2";
        if (input.slotId !== expectedSlotId) {
          throw new Error("Unexpected native Personal pair slot.");
        }
        const turnIndex = input.turn - 1;
        const operationKey = `wp15-pair-ecr-${input.turn}-${suffix}`;
        return executeEcr001Wp15PersonalPairTurn<unknown>({
          ...input,
          service: nativeLane.service,
          ownerId: nativeLane.owner.id,
          threadId: nativeLane.thread.id,
          operationKey,
          providerCallCount: () => upstreamTransport.fetch.mock.calls.length,
          beforeRun: async (sourceMessageId) => {
            nativeAdapter.current = nativeFetchFor(
              sourceMessageId,
              operationKey,
              expectedSlotId,
            );
          },
          readPublishedReply: async ({
            sourceMessageId,
            operationId,
            priorReplyText,
            turn,
            text,
          }) => {
            const admission = nativeAdmissions.find(
              (candidate) => candidate.operationId === operationId,
            );
            const request = observedNativeRequests.find(
              (candidate) =>
                candidate.url === "https://api.openai.com/v1/responses" &&
                candidate.clientRequestId === admission?.clientRequestId,
            );
            if (!admission || !request) {
              throw new Error("Expected the Personal ECR wire and B1 proof.");
            }
            const projection = projectEcr001Wp15GenerationRequest({
              lane: "personal_ecr",
              serializedRequest: request.serializedRequest,
            });
            if (
              projection.status !== "projected" ||
              projection.kind !== "native_reply"
            ) {
              throw new Error("Expected the native Personal reply projection.");
            }
            expect(request.serializedRequest).toContain(text);
            if (priorReplyText === null) {
              expect(turn).toBe(1);
            } else {
              expect(request.serializedRequest).toContain(priorReplyText);
            }
            const countRequest = observedNativeRequests.find(
              (candidate) =>
                candidate.url ===
                  "https://api.openai.com/v1/responses/input_tokens" &&
                candidate.clientRequestId === admission.evidence.countId,
            );
            if (!countRequest) {
              throw new Error("Expected the native Personal count wire.");
            }
            expect(digest(countRequest.serializedRequest)).toBe(
              projection.projectionDigest,
            );
            expect(JSON.parse(countRequest.serializedRequest)).toEqual(
              projection.countRequest,
            );
            const terminal = await nativeAttemptService.read({
              operationId,
              nodeId: admission.nodeId,
            });
            expect(terminal.status).toBe("found");
            if (terminal.status !== "found") {
              throw new Error(
                "Expected the completed Personal native attempt.",
              );
            }
            expect(terminal.receipt.firstTerminal).toMatchObject({
              sequence: 1,
              kind: "result",
              payload: {
                source: "provider",
                outcomeKind: "reply",
                operationId,
                nodeId: admission.nodeId,
              },
            });
            const [operation] = await connection.database
              .select({
                operationId: privateRuntimeOperations.operationId,
                operationKey: privateRuntimeOperations.operationKey,
                sourceMessageId: privateRuntimeOperations.sourceMessageId,
              })
              .from(privateRuntimeOperations)
              .where(
                and(
                  eq(privateRuntimeOperations.fixtureNamespace, ecrNamespace),
                  eq(privateRuntimeOperations.operationId, operationId),
                  eq(privateRuntimeOperations.ownerUserId, nativeLane.owner.id),
                  eq(privateRuntimeOperations.threadId, nativeLane.thread.id),
                ),
              )
              .limit(1);
            expect(operation).toEqual({
              operationId,
              operationKey,
              sourceMessageId,
            });
            const [run] = await connection.database
              .select({
                id: privateModelRuns.id,
                sourceMessageId: privateModelRuns.sourceMessageId,
                status: privateModelRuns.status,
                failureKind: privateModelRuns.failureKind,
              })
              .from(privateModelRuns)
              .where(
                and(
                  eq(privateModelRuns.fixtureNamespace, ecrNamespace),
                  eq(privateModelRuns.ownerUserId, nativeLane.owner.id),
                  eq(privateModelRuns.threadId, nativeLane.thread.id),
                  eq(privateModelRuns.id, operationId),
                ),
              )
              .limit(1);
            expect(run).toMatchObject({
              id: operationId,
              sourceMessageId,
              status: "validated",
              failureKind: null,
            });
            const priorReplyObserved =
              priorReplyText === null
                ? null
                : request.serializedRequest.includes(priorReplyText);
            const readback = await readEcr001Wp15PersonalPairPublication({
              database: connection.database,
              service: nativeLane.service,
              fixtureNamespace: ecrNamespace,
              ownerId: nativeLane.owner.id,
              threadId: nativeLane.thread.id,
              sourceMessageId,
              sourceMessageText: text,
              operationId,
            });
            if (readback.status === "missing") {
              return {
                status: "missing",
                priorReplyObserved,
                observation: { lane: "ecr", readback },
              };
            }
            expect(readback.publication).toMatchObject({
              authorType: "private_ai",
              content: ecrReplyTexts[turnIndex],
            });
            expect(readback.humanMessage).toMatchObject({
              id: sourceMessageId,
              authorType: "human",
              content: text,
            });
            expect(readback.visiblePublication).toMatchObject({
              id: readback.publication.id,
              authorType: "private_ai",
              content: ecrReplyTexts[turnIndex],
            });
            return {
              status: "published",
              replyText: readback.replyText,
              priorReplyObserved,
              observation: {
                lane: "ecr",
                slotId: admission.evidence.slotId,
                requestDigest: projection.requestDigest,
                projectionDigest: projection.projectionDigest,
                model: projection.model,
                outputTokenLimit: projection.outputTokenLimit,
                countId: admission.evidence.countId,
                clientRequestId: request.clientRequestId!,
                nodeId: admission.nodeId,
                attemptId: admission.attemptId,
                readback,
              },
            };
          },
        }).finally(() => {
          nativeAdapter.current = null;
        });
      },
    });

    expect(legacyNamespace).not.toBe(ecrNamespace);
    expect(legacyLane.owner.id).not.toBe(nativeLane.owner.id);
    expect(legacyLane.thread.id).not.toBe(nativeLane.thread.id);
    const legacyFirst = pair.legacy.first;
    const legacySecond = pair.legacy.second;
    const ecrFirst = pair.ecr.first;
    const ecrSecond = pair.ecr.second;
    if (
      legacyFirst.status !== "published" ||
      legacySecond.status !== "published" ||
      ecrFirst.status !== "published" ||
      ecrSecond.status !== "published"
    ) {
      throw new Error("Expected both persisted Personal pair turns.");
    }
    const operationIds = [
      legacyFirst.operationId,
      legacySecond.operationId,
      ecrFirst.operationId,
      ecrSecond.operationId,
    ];
    const sourceIds = [
      legacyFirst.sourceMessageId,
      legacySecond.sourceMessageId,
      ecrFirst.sourceMessageId,
      ecrSecond.sourceMessageId,
    ];
    expect(new Set(operationIds).size).toBe(4);
    expect(new Set(sourceIds).size).toBe(4);
    expect(observedLegacyRequests).toHaveLength(2);
    expect(legacyCountRequests).toHaveLength(2);
    expect(hardenedLegacyCountFetch).toHaveBeenCalledTimes(2);
    const nativeGenerationRequests = observedNativeRequests.filter(
      (request) => request.url === "https://api.openai.com/v1/responses",
    );
    const nativeCountRequests = observedNativeRequests.filter(
      (request) =>
        request.url === "https://api.openai.com/v1/responses/input_tokens",
    );
    expect(nativeGenerationRequests).toHaveLength(2);
    expect(nativeCountRequests).toHaveLength(2);
    expect(upstreamTransport.countBodies).toHaveLength(4);
    expect(upstreamTransport.generationBodies).toHaveLength(4);
    expect(upstreamTransport.fetch).toHaveBeenCalledTimes(8);
    expect(nativeAdmissions).toHaveLength(2);
    expect(nativeAdmissions.map((admission) => admission.operationId)).toEqual([
      ecrFirst.operationId,
      ecrSecond.operationId,
    ]);

    const assertGenerationRequest = (
      lane: "personal_legacy" | "personal_ecr",
      request: Ecr001Wp15LegacyFetchRequest | Ecr001Wp15NativeFetchRequest,
      expectedText: string,
    ) => {
      expect(request.method).toBe("POST");
      expect(request.clientRequestId).toEqual(expect.any(String));
      expect(request.serializedRequest).toContain(expectedText);
      const projection = projectEcr001Wp15GenerationRequest({
        lane,
        serializedRequest: request.serializedRequest,
      });
      if (projection.status !== "projected") {
        throw new Error("Expected the original Personal generation wire.");
      }
      const body = JSON.parse(request.serializedRequest) as Record<
        string,
        unknown
      >;
      expect(body).toMatchObject({
        model: privateModel,
        max_output_tokens: 800,
        reasoning: { effort: "high" },
        store: false,
      });
      expect(body.service_tier ?? "default").toBe("default");
      expect(projection).toMatchObject({
        model: privateModel,
        outputTokenLimit: 800,
        serviceTier: "default",
      });
      return projection;
    };

    const legacyProjections = observedLegacyRequests.map((request, index) => {
      const expectedText =
        index === 0
          ? ecr001Wp15PersonalPairPrompts.first
          : ecr001Wp15PersonalPairPrompts.followup;
      return assertGenerationRequest("personal_legacy", request, expectedText);
    });
    const nativeProjections = nativeGenerationRequests.map((request, index) => {
      const expectedText =
        index === 0
          ? ecr001Wp15PersonalPairPrompts.first
          : ecr001Wp15PersonalPairPrompts.followup;
      return assertGenerationRequest("personal_ecr", request, expectedText);
    });
    expect(nativeGenerationRequests[1]?.serializedRequest).toContain(
      ecrFirst.replyText,
    );
    const legacyFirstReplyObserved = legacySecond.priorReplyObserved;
    expect(typeof legacyFirstReplyObserved).toBe("boolean");
    console.info(
      "[WP15 A2.2a] legacy second request included first published reply:",
      legacyFirstReplyObserved,
    );

    for (const [index, projection] of legacyProjections.entries()) {
      const request = observedLegacyRequests[index];
      const countRequest = legacyCountRequests[index];
      if (!request?.clientRequestId || !countRequest) {
        throw new Error("Expected Personal legacy request/count binding.");
      }
      expect(countRequest).toMatchObject({
        url: "https://api.openai.com/v1/responses/input_tokens",
        method: "POST",
        clientRequestId: `legacy_count_${digest(request.clientRequestId)}`,
      });
      expect(digest(countRequest.serializedRequest)).toBe(
        projection.projectionDigest,
      );
      expect(JSON.parse(countRequest.serializedRequest)).toEqual(
        projection.countRequest,
      );
    }
    for (const [index, projection] of nativeProjections.entries()) {
      const admission = nativeAdmissions[index];
      if (!admission) throw new Error("Expected native Personal B1 evidence.");
      const countRequest = nativeCountRequests.find(
        (request) => request.clientRequestId === admission.evidence.countId,
      );
      if (!countRequest) throw new Error("Expected the native raw count POST.");
      expect(digest(countRequest.serializedRequest)).toBe(
        projection.projectionDigest,
      );
      expect(JSON.parse(countRequest.serializedRequest)).toEqual(
        projection.countRequest,
      );
    }

    const budgetSnapshot = budget.snapshot();
    expect(budgetSnapshot).toMatchObject({
      status: "ready",
      countCallsStarted: 4,
      generatedSlots: [
        "personal_legacy_1",
        "personal_legacy_2",
        "personal_ecr_1",
        "personal_ecr_2",
      ],
    });
    expect(budgetSnapshot.countedInputs.map((record) => record.slotId)).toEqual(
      [
        "personal_legacy_1",
        "personal_legacy_2",
        "personal_ecr_1",
        "personal_ecr_2",
      ],
    );
    expect(
      budgetSnapshot.countedInputs.map((record) => record.inputTokens),
    ).toEqual([73, 73, 73, 73]);
    expect(budgetSnapshot.reservedNanoUsd).toBeLessThanOrEqual(
      budgetSnapshot.maxBudgetNanoUsd,
    );
    expect(budgetSnapshot.countedInputs[0]?.requestDigest).toBe(
      legacyProjections[0]?.requestDigest,
    );
    expect(budgetSnapshot.countedInputs[1]?.requestDigest).toBe(
      legacyProjections[1]?.requestDigest,
    );
    expect(budgetSnapshot.countedInputs[2]?.requestDigest).toBeNull();
    expect(budgetSnapshot.countedInputs[3]?.requestDigest).toBeNull();
    expect(budgetSnapshot.countedInputs[2]?.projectionDigest).toBe(
      nativeProjections[0]?.projectionDigest,
    );
    expect(budgetSnapshot.countedInputs[3]?.projectionDigest).toBe(
      nativeProjections[1]?.projectionDigest,
    );

    receipt.close();
    const receiptRecords = readFileSync(receiptPath, "utf8")
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(receiptRecords[0]).toEqual({
      schemaVersion: "ecr001_wp15_batch_receipt/1",
      event: "batch_opened",
      batchId,
      sourceDigest,
    });
    const generationRecords = receiptRecords.slice(1);
    expect(generationRecords).toHaveLength(8);
    expect(
      generationRecords
        .filter((record) => record.event === "generation_reserved")
        .map((record) => record.slotId),
    ).toEqual([
      "personal_legacy_1",
      "personal_legacy_2",
      "personal_ecr_1",
      "personal_ecr_2",
    ]);
    expect(
      generationRecords
        .filter((record) => record.event === "generation_result")
        .map((record) => [record.sequence, record.slotId, record.outcome]),
    ).toEqual([
      [1, "personal_legacy_1", "completed"],
      [2, "personal_legacy_2", "completed"],
      [3, "personal_ecr_1", "completed"],
      [4, "personal_ecr_2", "completed"],
    ]);
    expect(
      generationRecords
        .filter((record) => record.event === "generation_reserved")
        .reduce((total, record) => total + Number(record.reservedNanoUsd), 0),
    ).toBe(budgetSnapshot.reservedNanoUsd);
  });

  it("withholds before generation when the exact semantic profile gate is missing", async () => {
    const fixture = await createConstructorFixture({ semanticProfiles: [] });
    const humanText = "A bounded synthetic request.";
    const human = await appendHuman(fixture, humanText);
    const idempotencyKey = `factory_missing_gate_${randomUUID().replaceAll("-", "")}`;
    const result = await fixture.service.runPrivateConversation(
      fixture.owner.id,
      fixture.thread.id,
      human.messageId,
      "success",
      idempotencyKey,
    );

    expect(result.latestRun).toMatchObject({
      status: "withheld",
      failureKind: "runtime_not_dispatched",
      completedAt: expect.any(String),
    });
    expect(fixture.countBodies).toHaveLength(0);
    expect(fixture.generationBodies).toHaveLength(0);

    const replay = await fixture.service.runPrivateConversation(
      fixture.owner.id,
      fixture.thread.id,
      human.messageId,
      "success",
      idempotencyKey,
    );
    expect(replay).toMatchObject({
      runId: result.runId,
      idempotencyStatus: "replayed",
    });
    expect(fixture.countBodies).toHaveLength(0);
    expect(fixture.generationBodies).toHaveLength(0);

    const transcript = await fixture.service.getThreadPage(
      fixture.owner.id,
      fixture.thread.id,
    );
    expect(transcript.messages.map(({ id }) => id)).toEqual([human.messageId]);
    expect(transcript.messages[0]?.content).toBe(humanText);
  });

  it("fails explicit invalid ECR configuration without entering the legacy lane", () => {
    const fixtureNamespace = `${baseEnvironment.DEMO_FIXTURE_NAMESPACE}-invalid-config-${randomUUID().replaceAll("-", "").slice(0, 8)}`;
    const invalidPolicy = deploymentPolicy();
    invalidPolicy.retention.reserveTokens = 1;
    const fetch = vi.fn<typeof globalThis.fetch>();

    expect(() =>
      createPrivateConversationRuntime({
        environment: environmentFor(
          fixtureNamespace,
          `ecr-invalid-config-${randomUUID().replaceAll("-", "")}`,
          invalidPolicy,
        ),
        database: connection.database,
        fetch,
      }),
    ).toThrow(EnvironmentConfigurationError);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("stores a typed safety signal without publishing its user text", async () => {
    const signalCanary = `synthetic private safety text ${randomUUID()}`;
    const fixture = await createConstructorFixture({
      responseFor: (_request, index) =>
        typedReplyResponse(index, signalCanary, true),
    });
    const human = await appendHuman(
      fixture,
      "Please help me think this through.",
    );
    const idempotencyKey = `factory_safety_${randomUUID().replaceAll("-", "")}`;
    const result = await fixture.service.runPrivateConversation(
      fixture.owner.id,
      fixture.thread.id,
      human.messageId,
      "success",
      idempotencyKey,
    );

    expect(result.latestRun).toMatchObject({
      status: "withheld",
      failureKind: "safety_signal",
      completedAt: expect.any(String),
    });
    const transcript = await fixture.service.getThreadPage(
      fixture.owner.id,
      fixture.thread.id,
    );
    expect(transcript.messages).toHaveLength(1);
    expect(JSON.stringify(result)).not.toContain(signalCanary);
    expect(fixture.countBodies).toHaveLength(1);
    expect(fixture.generationBodies).toHaveLength(1);

    const replay = await fixture.service.runPrivateConversation(
      fixture.owner.id,
      fixture.thread.id,
      human.messageId,
      "success",
      idempotencyKey,
    );
    expect(replay).toMatchObject({
      runId: result.runId,
      idempotencyStatus: "replayed",
    });
    expect(fixture.countBodies).toHaveLength(1);
    expect(fixture.generationBodies).toHaveLength(1);
  });

  it("keeps Reflection on the existing model adapter and task schema", async () => {
    const reflectionText = `synthetic legacy reflection ${randomUUID()}`;
    let reflectionSourceId: string | null = null;
    const fixture = await createConstructorFixture({
      semanticProfiles: [],
      responseFor: (_request, index) => {
        if (!reflectionSourceId) {
          throw new Error("Expected the Reflection source before generation.");
        }
        const sourceId = `private_message:${reflectionSourceId}`;
        const output = {
          schemaVersion: "1",
          outputType: "private_reflection",
          userVisibleText: reflectionText,
          sourceIds: [sourceId],
          uncertainties: ["Intent remains unknown."],
          proposedActions: ["continue_without_ai"],
          safetyCheckRequested: false,
          distinctions: [
            {
              type: "observation",
              sourceId,
              text: "A difficult conversation occurred.",
              confidenceLabel: "direct",
            },
          ],
          questions: [],
        };
        return generationResponse(index, [
          {
            id: `message_legacy_reflection_${index + 1}`,
            type: "message",
            role: "assistant",
            status: "completed",
            content: [
              {
                type: "output_text",
                text: JSON.stringify(output),
                annotations: [],
              },
            ],
          },
        ]);
      },
    });
    const human = await appendHuman(
      fixture,
      "I felt unsure after a difficult conversation.",
    );
    reflectionSourceId = human.messageId;

    const result = await fixture.service.runPrivateReflection(
      fixture.owner.id,
      fixture.thread.id,
      human.messageId,
      "success",
      `factory_reflection_${randomUUID().replaceAll("-", "")}`,
    );

    expect(result.latestRun).toMatchObject({
      status: "validated",
      failureKind: null,
    });
    expect(result.operationOutcome).toMatchObject({
      taskId: "AI-PRI-REFLECT-001",
      status: "validated",
      failureKind: null,
    });
    expect(result.messages).toContainEqual(
      expect.objectContaining({
        authorType: "private_ai",
        content: reflectionText,
      }),
    );
    expect(fixture.countBodies).toHaveLength(0);
    expect(fixture.generationBodies).toHaveLength(1);
    expect(fixture.generationBodies[0]?.text).toMatchObject({
      format: { type: "json_schema", name: "ai_pri_reflect_001" },
    });
    expect(fixture.generationBodies[0]?.text).not.toMatchObject({
      format: { name: "emorapy_private_result_v3" },
    });
  });

  it("runs a real scoped tool continuation before a typed final reply", async () => {
    const earlierReply = `synthetic earlier answer ${randomUUID()}`;
    const finalReply = `synthetic tool-backed answer ${randomUUID()}`;
    const firstHumanText = `Earlier factory detail ${randomUUID()} should remain searchable.`;
    const fixture = await createConstructorFixture({
      responseFor: (_request, index) => {
        if (index === 0) return typedReplyResponse(index, earlierReply);
        if (index === 1) {
          return generationResponse(index, [
            {
              id: "message_factory_tool_prelude",
              type: "message",
              role: "assistant",
              status: "completed",
              content: [
                {
                  type: "output_text",
                  text: "I will check the earlier detail.",
                  annotations: [],
                },
              ],
            },
            {
              id: "fc_factory_tool_search",
              type: "function_call",
              call_id: "call_factory_tool_search",
              name: "search_history",
              arguments: JSON.stringify({
                query: "Earlier factory detail",
                cursor: null,
              }),
              status: "completed",
            },
          ]);
        }
        if (index === 2) return typedReplyResponse(index, finalReply);
        throw new Error("Unexpected synthetic generation request.");
      },
    });
    const personalContext = createPersonalContextService({
      database: connection.database,
      fixtureNamespace: fixture.fixtureNamespace,
    });
    const concise = await personalContext.create(fixture.owner.id, {
      kind: "response_length",
      value: "concise",
      idempotencyKey: `preference_tool_${randomUUID().replaceAll("-", "")}`,
    });
    const firstHuman = await appendHuman(fixture, firstHumanText);
    const firstResult = await fixture.service.runPrivateConversation(
      fixture.owner.id,
      fixture.thread.id,
      firstHuman.messageId,
      "success",
      `factory_tool_first_${randomUUID().replaceAll("-", "")}`,
    );
    expect(firstResult.latestRun).toMatchObject({
      status: "validated",
      failureKind: null,
    });
    expect(JSON.stringify(fixture.generationBodies[0])).toContain(
      concise.item.id,
    );

    const secondHuman = await appendHuman(
      fixture,
      "Can you find the earlier factory detail?",
    );
    const secondResult = await fixture.service.runPrivateConversation(
      fixture.owner.id,
      fixture.thread.id,
      secondHuman.messageId,
      "success",
      `factory_tool_second_${randomUUID().replaceAll("-", "")}`,
    );

    expect(secondResult.latestRun).toMatchObject({
      status: "validated",
      failureKind: null,
    });
    expect(JSON.stringify(fixture.generationBodies[1])).toContain(
      concise.item.id,
    );
    const toolRequest = fixture.generationBodies[1];
    expect(toolRequest?.tools).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "search_history" }),
      ]),
    );
    const continuationInput = fixture.generationBodies[2]?.input;
    expect(Array.isArray(continuationInput)).toBe(true);
    if (!Array.isArray(continuationInput)) {
      throw new Error(
        "Expected the tool output in the third Provider request.",
      );
    }
    const toolOutputItem = continuationInput.find(
      (item): item is Record<string, unknown> =>
        typeof item === "object" &&
        item !== null &&
        "type" in item &&
        item.type === "function_call_output",
    );
    expect(toolOutputItem).toMatchObject({
      type: "function_call_output",
      call_id: "call_factory_tool_search",
    });
    if (typeof toolOutputItem?.output !== "string") {
      throw new Error("Expected a serialized native search result.");
    }
    const parsedToolOutput = toolResultSchema.safeParse(
      JSON.parse(toolOutputItem.output),
    );
    expect(parsedToolOutput.success).toBe(true);
    if (!parsedToolOutput.success) {
      throw new Error("Expected a valid scoped search result.");
    }
    expect(parsedToolOutput.data).toMatchObject({
      callId: "call_factory_tool_search",
      status: "ok",
      reason: null,
    });
    expect(parsedToolOutput.data.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          ref: expect.objectContaining({ sourceId: firstHuman.messageId }),
          text: expect.stringContaining(firstHumanText),
        }),
      ]),
    );
    expect(JSON.stringify(fixture.generationBodies[2])).toContain(
      concise.item.id,
    );
    const toolRunDependencies = await connection.database
      .select()
      .from(personalContextModelDependencies)
      .where(eq(personalContextModelDependencies.runId, secondResult.runId))
      .orderBy(asc(personalContextModelDependencies.ordinal));
    expect(toolRunDependencies).toHaveLength(1);
    expect(toolRunDependencies[0]).toMatchObject({
      ownerUserId: fixture.owner.id,
      itemId: concise.item.id,
      itemVersion: concise.item.version,
      ordinal: 0,
    });
    const transcript = await fixture.service.getThreadPage(
      fixture.owner.id,
      fixture.thread.id,
    );
    expect(transcript.messages).toContainEqual(
      expect.objectContaining({
        authorType: "private_ai",
        content: earlierReply,
      }),
    );
    expect(transcript.messages).toContainEqual(
      expect.objectContaining({
        authorType: "private_ai",
        content: finalReply,
      }),
    );
    expect(JSON.stringify(transcript)).not.toContain(
      "I will check the earlier detail.",
    );
    expect(fixture.generationBodies).toHaveLength(3);
    expect(fixture.countBodies.length).toBeGreaterThanOrEqual(3);
  });

  it("uses the bridge's actual summary output cap below the profile ceiling", async () => {
    const firstReply = `synthetic first long-context reply ${randomUUID()}`;
    const summary = `synthetic continuity summary ${randomUUID()}`;
    const finalReply = `synthetic final after summary ${randomUUID()}`;
    const fixture = await createConstructorFixture({
      countTokensAt: (index) => (index === 1 ? 1_800 : 64),
      responseFor: (_request, index) => {
        if (index === 0) return typedReplyResponse(index, firstReply);
        if (index === 1) {
          return generationResponse(index, [
            {
              id: "message_factory_summary",
              type: "message",
              role: "assistant",
              status: "completed",
              content: [
                {
                  type: "output_text",
                  text: summary,
                  annotations: [],
                },
              ],
            },
          ]);
        }
        if (index === 2) return typedReplyResponse(index, finalReply);
        throw new Error("Unexpected synthetic generation request.");
      },
    });
    const personalContext = createPersonalContextService({
      database: connection.database,
      fixtureNamespace: fixture.fixtureNamespace,
    });
    const concise = await personalContext.create(fixture.owner.id, {
      kind: "response_length",
      value: "concise",
      idempotencyKey: `preference_summary_${randomUUID().replaceAll("-", "")}`,
    });
    const firstHuman = await appendHuman(
      fixture,
      `Earlier source detail ${"keep attribution and uncertainty. ".repeat(80)}`,
    );
    const firstResult = await fixture.service.runPrivateConversation(
      fixture.owner.id,
      fixture.thread.id,
      firstHuman.messageId,
      "success",
      `factory_summary_first_${randomUUID().replaceAll("-", "")}`,
    );
    expect(firstResult.latestRun).toMatchObject({
      status: "validated",
      failureKind: null,
    });

    const secondHuman = await appendHuman(
      fixture,
      `Continue this thread: ${"current request context. ".repeat(80)}`,
    );
    const secondResult = await fixture.service.runPrivateConversation(
      fixture.owner.id,
      fixture.thread.id,
      secondHuman.messageId,
      "success",
      `factory_summary_second_${randomUUID().replaceAll("-", "")}`,
    );

    expect(secondResult.latestRun).toMatchObject({
      status: "validated",
      failureKind: null,
    });
    expect(fixture.generationBodies).toHaveLength(3);
    expect(JSON.stringify(fixture.generationBodies[1])).not.toContain(
      concise.item.id,
    );
    expect(JSON.stringify(fixture.generationBodies[1])).not.toContain(
      concise.item.effect,
    );
    expect(JSON.stringify(fixture.generationBodies[2])).toContain(
      concise.item.id,
    );
    expect(fixture.generationBodies[1]).toMatchObject({
      max_output_tokens: 102,
    });
    expect(
      fixture.descriptor.providerProfiles.summary.profile.modelProfile
        .maxOutputTokens,
    ).toBe(256);
    expect(fixture.generationBodies[2]?.max_output_tokens).toBe(128);

    const registration = await fixture.operationService.read({
      operationId: secondResult.runId,
    });
    expect(registration.status).toBe("found");
    if (registration.status !== "found") {
      throw new Error("Expected the summary-backed native registration.");
    }
    expect(registration.receipt.firstNode).toMatchObject({
      purpose: "compaction",
      binding: { requestKind: "summary" },
      worstCase: { outputTokens: 102 },
    });
    const summaryAttempt = await fixture.attemptService.read({
      operationId: secondResult.runId,
      nodeId: registration.receipt.firstNode.nodeId,
    });
    expect(summaryAttempt).toMatchObject({
      status: "found",
      receipt: {
        admission: {
          purpose: "compaction",
          ordinal: 1,
          countEvidence: { method: "provider_input_tokens" },
        },
      },
    });
    if (summaryAttempt.status !== "found") {
      throw new Error("Expected the durable native summary attempt.");
    }
    const summaryRunDependencies = await connection.database
      .select()
      .from(personalContextModelDependencies)
      .where(eq(personalContextModelDependencies.runId, secondResult.runId))
      .orderBy(asc(personalContextModelDependencies.ordinal));
    expect(summaryRunDependencies).toHaveLength(1);
    expect(summaryRunDependencies[0]).toMatchObject({
      ownerUserId: fixture.owner.id,
      itemId: concise.item.id,
      itemVersion: concise.item.version,
      ordinal: 0,
    });
    expect(summaryAttempt.receipt.firstTerminal).not.toBeNull();
    expect(summaryAttempt.receipt.firstTerminal).toMatchObject({
      sequence: 1,
      kind: "result",
      payload: {
        schemaVersion: "ecr_runtime_result/1",
        source: "provider",
        operationId: secondResult.runId,
        graphId: registration.receipt.graphId,
        nodeId: registration.receipt.firstNode.nodeId,
        attemptId: summaryAttempt.receipt.admission.attemptId,
        admissionEventDigest: summaryAttempt.receipt.eventDigest,
        outcomeKind: "summary",
        observation: {
          schemaVersion: "attempt/2",
          operationId: summaryAttempt.receipt.admission.operationId,
          attemptId: summaryAttempt.receipt.admission.attemptId,
          purpose: "compaction",
          ordinal: 1,
          snapshotId: summaryAttempt.receipt.admission.snapshotId,
          sendState: "sent",
          outcome: "completed",
        },
      },
    });
    const [summaryNode] = await connection.database
      .select({
        purpose: providerRuntimeNodeBindings.purpose,
        requestBinding: providerRuntimeNodeBindings.requestBinding,
        worstCaseOutputTokens: providerOperationNodes.worstCaseOutputTokens,
      })
      .from(providerRuntimeNodeBindings)
      .innerJoin(
        providerOperationNodes,
        and(
          eq(
            providerOperationNodes.graphId,
            providerRuntimeNodeBindings.graphId,
          ),
          eq(providerOperationNodes.nodeId, providerRuntimeNodeBindings.nodeId),
        ),
      )
      .where(
        and(
          eq(
            providerRuntimeNodeBindings.fixtureNamespace,
            fixture.fixtureNamespace,
          ),
          eq(providerRuntimeNodeBindings.graphId, registration.receipt.graphId),
          eq(
            providerRuntimeNodeBindings.nodeId,
            registration.receipt.firstNode.nodeId,
          ),
        ),
      )
      .limit(1);
    expect(summaryNode).toMatchObject({
      purpose: "compaction",
      worstCaseOutputTokens: 102,
      requestBinding: {
        requestKind: "summary",
        maxOutputTokens: 102,
      },
    });
    const transcript = await fixture.service.getThreadPage(
      fixture.owner.id,
      fixture.thread.id,
    );
    expect(transcript.messages).toContainEqual(
      expect.objectContaining({
        authorType: "private_ai",
        content: firstReply,
      }),
    );
    expect(transcript.messages).toContainEqual(
      expect.objectContaining({
        authorType: "private_ai",
        content: finalReply,
      }),
    );
  });

  it("stops a second-round compaction when only the Personal reply profile is qualified", async () => {
    const firstReply = `synthetic reply with reply-only qualification ${randomUUID()}`;
    const fixture = await createConstructorFixture({
      semanticProfiles: ["reply"],
      countTokensAt: (index) => (index === 1 ? 1_800 : 64),
      responseFor: (_request, index) => typedReplyResponse(index, firstReply),
    });
    const firstHuman = await appendHuman(
      fixture,
      "A first short request that can be answered.",
    );
    const firstResult = await fixture.service.runPrivateConversation(
      fixture.owner.id,
      fixture.thread.id,
      firstHuman.messageId,
      "success",
      `reply_only_first_${randomUUID().replaceAll("-", "")}`,
    );
    expect(firstResult.latestRun).toMatchObject({
      status: "validated",
      failureKind: null,
    });

    const secondHuman = await appendHuman(
      fixture,
      `Continue with this long request: ${"preserve attribution and uncertainty. ".repeat(80)}`,
    );
    const secondResult = await fixture.service.runPrivateConversation(
      fixture.owner.id,
      fixture.thread.id,
      secondHuman.messageId,
      "success",
      `reply_only_second_${randomUUID().replaceAll("-", "")}`,
    );
    expect(secondResult.latestRun).toMatchObject({
      status: "withheld",
      failureKind: "runtime_not_dispatched",
      completedAt: expect.any(String),
    });

    expect(fixture.countBodies).toHaveLength(2);
    expect(
      fixture.countBodies.map(
        (body) => (body.text as { format?: unknown } | undefined)?.format,
      ),
    ).toEqual([
      privateProductOutputTextFormat(),
      privateProductOutputTextFormat(),
    ]);
    expect(fixture.generationBodies).toHaveLength(1);
    const checkpoints = await connection.database
      .select()
      .from(privateRuntimeCheckpoints)
      .where(
        and(
          eq(
            privateRuntimeCheckpoints.fixtureNamespace,
            fixture.fixtureNamespace,
          ),
          eq(privateRuntimeCheckpoints.ownerUserId, fixture.owner.id),
          eq(privateRuntimeCheckpoints.threadId, fixture.thread.id),
        ),
      );
    expect(checkpoints).toEqual([]);

    const transcript = await fixture.service.getThreadPage(
      fixture.owner.id,
      fixture.thread.id,
    );
    expect(transcript.messages).toContainEqual(
      expect.objectContaining({
        id: firstHuman.messageId,
        authorType: "human",
      }),
    );
    expect(transcript.messages).toContainEqual(
      expect.objectContaining({
        id: secondHuman.messageId,
        authorType: "human",
      }),
    );
    expect(transcript.messages).toContainEqual(
      expect.objectContaining({
        authorType: "private_ai",
        content: firstReply,
      }),
    );
  });
});
