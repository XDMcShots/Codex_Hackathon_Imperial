import { createHash, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";

import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { buildConversationResponseRequest } from "@/server/ai/conversation-runtime/openai-wire";
import {
  createInitialConversationRequestPreview,
  createOpenAIConversationReplay,
  type ProviderRequestPreview,
} from "@/server/ai/conversation-runtime/openai-conversation-replay";
import {
  buildConversationInputCountProjection,
  buildCaseBriefMaintenanceInputCountProjection,
  buildSummaryInputCountProjection,
} from "@/server/ai/conversation-runtime/conversation-request-preflight";
import { sharedCaseBriefMaintenanceResponseFormatName } from "@/server/ai/conversation-runtime/contracts/context";
import { createSharedCaseBriefMaintenanceProposal } from "@/server/ai/conversation-runtime/shared-case-brief-maintenance-proposal";
import { buildSharedCaseBriefMaintenanceResponseRequest } from "@/server/ai/conversation-runtime/shared-case-brief-maintenance-wire";
import {
  bindConversationRuntimeRequest,
  conversationRuntimeModelMappingDigest,
  freezeConversationRuntimeProviderProfile,
} from "@/server/ai/conversation-runtime/provider-request-binding";
import {
  executeOpenAIConversation,
  executeOpenAICaseBriefMaintenance,
  executeOpenAISummary,
} from "@/server/ai/conversation-runtime/openai-provider";
import { buildOpenAISummaryResponseRequest } from "@/server/ai/conversation-runtime/openai-summary-wire";
import type { ConversationRuntimeOperationRegistrationInput } from "@/server/ai/conversation-runtime/contracts/operation-registration";
import { parseDemoSessionEnvironment } from "@/server/config/demo-session-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import * as schema from "@/server/data/schema";
import {
  providerAvailabilityGates,
  providerBudgetReservations,
  providerExposureAttempts,
  providerOperationAuthorizationFences,
  providerOperationAvailabilityBindings,
  providerOperationSemanticBindings,
  providerSemanticBreakers,
} from "@/server/data/schema/provider-operation";
import { providerRuntimeAttemptEvents } from "@/server/data/schema/provider-runtime";
import {
  runtimeModelBudgetAttemptBindings,
  runtimeModelBudgetCounters,
  runtimeModelBudgetDecisions,
  runtimeModelBudgetSettlementCheckpoints,
} from "@/server/data/schema/runtime-budget";
import {
  createProviderOperationService,
  type ProviderOperationGraphRegistration,
} from "@/server/runtime/provider-operation-service";
import { createConversationRuntimeOperationService } from "@/server/runtime/conversation-runtime-operation-service";
import { createModelBudgetRepository } from "@/server/runtime-budget/model-budget-repository";
import {
  openModelBudgetSettlementCheckpointUsing,
  releaseModelBudgetSettlementCheckpointUsing,
  saveModelBudgetSettlementCheckpointUsing,
  type ModelBudgetSettlementCheckpointInput,
  type ModelBudgetSettlementCheckpointHandle,
} from "@/server/runtime-budget/model-budget-settlement-checkpoint";
import {
  createConversationRuntimeAttemptService,
  readConversationRuntimeAttemptWithEventsUsing,
  readConversationRuntimeAttemptWithEventsInSnapshotUsing,
} from "@/server/runtime/conversation-runtime-attempt-service";
import { settleConversationRuntimeModelBudgetAttempt } from "@/server/runtime/conversation-runtime-budget-settlement";
import {
  settleConversationRuntimeModelBudgetBatch,
  type ConversationRuntimeBudgetSettlementBatchCandidate,
} from "@/server/runtime/conversation-runtime-budget-settlement-batch";
import {
  mapConversationRuntimeUsage,
  normalizeConversationRuntimeObservedUsage,
  readConversationRuntimeUsageEvidence,
  selectConversationRuntimeUsageObservation,
} from "@/server/runtime/conversation-runtime-usage";
import {
  prepareConversationRuntimeOperationUsageObservationsUsing,
  readConversationRuntimeOperationUsageUsing,
} from "@/server/runtime/conversation-runtime-product-usage";
import {
  readConversationRuntimeReplyUsageSettlementReadinessForUpdateUsing,
  readConversationRuntimeReplyUsageSettlementReadinessUsing,
} from "@/server/runtime/conversation-runtime-usage-settlement-readiness";
import type { ConversationRuntimeUsageBinding } from "@/server/runtime/conversation-runtime-usage";
import {
  isConversationRuntimeProviderProfileReadyUsing,
  readConversationRuntimeProviderProfileQualificationUsing,
} from "@/server/runtime/conversation-runtime-product-provider-planner";
import { fraction } from "@/server/usage-metering/exact";
import type { RateCard } from "@/server/usage-metering/valuation";
import { conversationRuntimeAttemptResultEventSchema } from "@/server/ai/conversation-runtime/contracts/attempt-result";
import type {
  ConversationRuntimeAttemptFinishResult,
  ConversationRuntimeAttemptServiceResult,
  ConversationRuntimeAuthorizeIdentity,
} from "@/server/ai/conversation-runtime/contracts/attempt-admission";
import type {
  ConversationRuntimeBeginDispatchInput,
  ConversationRuntimeTransaction,
} from "@/server/runtime/conversation-runtime-authority-port";
import {
  createHardenedOpenAIResponsesRawBoundary,
  hardenedOpenAISDKVersion,
} from "@/server/ai/openai/hardened-openai-responses-boundary";
import {
  contentFreeCanonicalDigest,
  freezeProviderExecutionProfile,
} from "@/server/ai/provider-control/provider-execution-profile";
import { personalWireInput } from "../fixtures/conversation-runtime/wire";

const syntheticApiKey = "synthetic-ecr-attempt-service-key";

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function makeWire(operationId: string) {
  const base = personalWireInput();
  return {
    ...base,
    turn: { ...base.turn, operationId },
    snapshot: {
      ...base.snapshot,
      operationId,
      messages: base.snapshot.messages.map((message) => ({
        ...message,
        toolCalls: message.toolCalls.map((call) => ({ ...call, operationId })),
      })),
    },
  };
}

function successfulResponse(
  model: string,
  usage: unknown = {
    input_tokens: 42,
    input_tokens_details: { cached_tokens: 3, cache_write_tokens: 0 },
    output_tokens: 8,
    output_tokens_details: { reasoning_tokens: 2 },
    total_tokens: 50,
  },
) {
  return {
    id: "resp_ecr_attempt_service",
    object: "response",
    status: "completed",
    model,
    output: [
      {
        id: "msg_ecr_attempt_service",
        type: "message",
        role: "assistant",
        status: "completed",
        content: [
          { type: "output_text", text: "A synthetic reply.", annotations: [] },
        ],
      },
    ],
    usage,
  };
}

function successfulMaintenanceResponse(
  model: string,
  action: "proposal" | "no_change",
) {
  const proposal =
    action === "proposal"
      ? {
          action: "upsert_issue",
          issueAlias: null,
          summary: "A synthetic maintenance issue.",
          sourceAliases: ["source_1"],
          perspectives: [
            {
              speakerId: "participant_a",
              statement: "The next review is planned.",
              sourceAliases: ["source_1"],
            },
          ],
        }
      : {
          action: "no_change",
          issueAlias: null,
          summary: null,
          sourceAliases: [],
          perspectives: [],
        };
  return {
    ...successfulResponse(model),
    output: [
      {
        id: "msg_ecr_attempt_maintenance",
        type: "message",
        role: "assistant",
        status: "completed",
        content: [
          {
            type: "output_text",
            text: JSON.stringify(proposal),
            annotations: [],
          },
        ],
      },
    ],
  };
}

type IntegrationEnvironment = ReturnType<typeof parseDemoSessionEnvironment>;

async function createAdmissionFixture(
  connection: DatabaseConnection,
  environment: IntegrationEnvironment,
  fixtureNamespace: string,
  options: Readonly<{
    deadlineAt?: string;
    requestKind?: "conversation" | "summary" | "case_maintenance";
    maintenanceAction?: "proposal" | "no_change";
    responseBody?: unknown;
    responseStatus?: number;
    providerRequestId?: string | null;
    transportError?: Error;
    project?: string | null;
    costPolicyRef?: Readonly<{ revision: string; digest: string }>;
    semanticBreakerId?: string;
    semanticGateSeed?: "wrong_mapping" | "continuity_profile";
    availabilityGate?: typeof providerAvailabilityGates.$inferSelect;
  }> = {},
) {
  const requestKind = options.requestKind ?? "conversation";
  const purpose =
    requestKind === "conversation"
      ? "reply"
      : requestKind === "summary"
        ? "compaction"
        : "case_maintenance";
  const operationId = randomUUID();
  const wire = makeWire(operationId);
  const modelProfile =
    requestKind === "case_maintenance"
      ? {
          ...wire.profile,
          responseFormat: sharedCaseBriefMaintenanceResponseFormatName,
        }
      : wire.profile;
  const maintenanceSafetyIdentifier = `synthetic-maintenance-safety-${operationId}`;
  const fetchCalls: Array<
    Readonly<{ url: string; body: string; clientRequestId: string | null }>
  > = [];
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    const request = input instanceof Request ? input : null;
    const body =
      typeof init?.body === "string"
        ? init.body
        : request
          ? await request.clone().text()
          : "";
    const headers = new Headers(request?.headers ?? init?.headers);
    fetchCalls.push({
      url: request?.url ?? String(input),
      body,
      clientRequestId: headers.get("x-client-request-id"),
    });
    if (options.transportError) throw options.transportError;
    return new Response(
      JSON.stringify(
        options.responseBody ??
          (requestKind === "case_maintenance"
            ? successfulMaintenanceResponse(
                modelProfile.requestedModel,
                options.maintenanceAction ?? "no_change",
              )
            : successfulResponse(modelProfile.requestedModel)),
      ),
      {
        status: options.responseStatus ?? 200,
        headers: {
          "content-type": "application/json",
          ...(options.providerRequestId === null
            ? {}
            : {
                "x-request-id":
                  options.providerRequestId ?? "req_ecr_attempt_service",
              }),
        },
      },
    );
  });
  const boundary = createHardenedOpenAIResponsesRawBoundary({
    environment: {},
    profile: {
      credentialProfileKey: "openai_primary_v1",
      apiKey: syntheticApiKey,
      organization: null,
      project: options.project ?? null,
      timeoutMs: 5_000,
    },
    fetch,
  });
  let preview: ProviderRequestPreview;
  let maintenancePlan: ReturnType<
    typeof createSharedCaseBriefMaintenanceProposal
  > | null = null;
  if (requestKind === "conversation") {
    preview = createInitialConversationRequestPreview(
      buildConversationResponseRequest(wire),
    );
  } else if (requestKind === "summary") {
    const summaryRequest = buildOpenAISummaryResponseRequest(
      {
        systemPrompt: "Summarize this source without adding facts.",
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: "Synthetic source for runtime summary." },
            ],
            timestamp: 1_794_199_200_000,
          },
        ],
      },
      wire.profile,
      13,
      "synthetic-runtime-attempt-summary-safety-id",
    );
    preview = {
      schemaVersion: "provider_request_preview/1",
      serializedRequest: JSON.stringify(summaryRequest),
      priorObservations: [],
    };
  } else {
    const threadId = `maintenance-thread-${operationId}`;
    maintenancePlan = createSharedCaseBriefMaintenanceProposal({
      mode: "ordinary",
      maintenanceInputs: {
        status: "available",
        threadId,
        epoch: "1",
        scopeDigest: digest(`maintenance-scope:${operationId}`),
        briefRevision: "0",
        minimumThroughSeq: "0",
        readThroughSeq: "8",
        participantUserIds: [
          "synthetic-participant-a",
          "synthetic-participant-b",
        ],
        sources: [
          {
            ref: {
              threadId,
              sourceId: `maintenance-source-${operationId}`,
              revision: "1",
              seq: "6",
              author: { kind: "human", actorId: "synthetic-participant-a" },
              eligibilityRevision: "1",
            },
            text: "Synthetic source text for maintenance proposal.",
          },
        ],
        caseBrief: null,
      },
      newIssueId: operationId,
    });
    if (maintenancePlan.status !== "ready") {
      throw new Error("fixture_maintenance_plan_failed");
    }
    const request = buildSharedCaseBriefMaintenanceResponseRequest(
      maintenancePlan,
      modelProfile,
      maintenanceSafetyIdentifier,
    );
    preview = {
      schemaVersion: "provider_request_preview/1",
      serializedRequest: JSON.stringify(request),
      priorObservations: [],
    };
  }
  const profile = freezeConversationRuntimeProviderProfile({
    schemaVersion: "ecr_provider_profile/1",
    credentialProfileKey: boundary.credentialProfileKey,
    projectKeyDigest: boundary.projectKeyDigest,
    sdkVersion: hardenedOpenAISDKVersion,
    boundaryVersion: "hardened_openai_responses_raw_boundary.v1",
    modelProfile,
    allowedReturnedModels: [modelProfile.requestedModel],
    costPolicyRef: options.costPolicyRef ?? {
      revision: "synthetic-ecr-cost-policy-v1",
      digest: digest(`cost-policy:${operationId}`),
    },
  });
  const operationService = createConversationRuntimeOperationService({
    database: connection.database,
    fixtureNamespace,
  });
  const registration: ConversationRuntimeOperationRegistrationInput = {
    operationId,
    scopeKeyDigest: digest(`scope:${operationId}`),
    runtimeRevision: "ecr-attempt-service-integration-v1",
    authorization: {
      state: "authorized",
      revision: 1,
      decisionDigest: digest(`authorization:${operationId}`),
    },
    runPolicy: {
      schemaVersion: "ecr_runtime_run_policy/1",
      revision: "synthetic-run-policy-v1",
      maxProviderAttempts: 1,
      deadlineAt:
        options.deadlineAt ?? new Date(Date.now() + 5 * 60_000).toISOString(),
      approvedProfileDigests: [profile.digest],
    },
    reservation: { inputTokens: 5_000, outputTokens: 1_000, nanoUsd: 100_000 },
    firstNode: {
      logicalNodeKey: "first-conversation-response",
      snapshotId: wire.snapshot.snapshotId,
      purpose,
      profile,
      requestKind,
      preview,
      boundary,
      worstCase: {
        inputTokens: 500,
        outputTokens:
          requestKind === "summary" ? 13 : modelProfile.maxOutputTokens,
        nanoUsd: 50_000,
      },
    },
  };
  const registered = await operationService.register(registration);
  expect(registered.status).toBe("registered");
  if (registered.status !== "registered") {
    throw new Error("fixture_registration_failed");
  }

  const providerService = createProviderOperationService({
    database: connection.database,
    fixtureNamespace,
  });
  const availability =
    options.availabilityGate ??
    (await providerService.registerAvailabilityGate({
      gateId: randomUUID(),
      credentialProfileKey: profile.profile.credentialProfileKey,
      projectKeyDigest: profile.profile.projectKeyDigest,
      endpointClass: "responses",
      state: "available",
      revision: 1,
      notBefore: null,
      reasonCode: "synthetic_gate_approval",
      decisionDigest: digest(`availability:${operationId}`),
    }));
  const attemptService = createConversationRuntimeAttemptService({
    database: connection.database,
    fixtureNamespace,
  });
  let semanticBreakerId: string;
  if (options.semanticBreakerId !== undefined) {
    semanticBreakerId = options.semanticBreakerId;
  } else if (options.semanticGateSeed !== undefined) {
    const breakerId = randomUUID();
    const mappingDigest =
      options.semanticGateSeed === "wrong_mapping"
        ? contentFreeCanonicalDigest("emorapy.ecr_model_mapping.v1", {
            requestedModel: `${profile.profile.modelProfile.requestedModel}-wrong`,
            allowedReturnedModels: profile.profile.allowedReturnedModels,
          })
        : conversationRuntimeModelMappingDigest(profile);
    const continuityProfileDigest =
      options.semanticGateSeed === "continuity_profile"
        ? digest(`r6-continuity:${profile.digest}`)
        : null;
    const [seeded] = await connection.database
      .insert(providerSemanticBreakers)
      .values({
        breakerId,
        qualificationEpochId: null,
        publicQualificationId: null,
        credentialProfileKey: profile.profile.credentialProfileKey,
        projectKeyDigest: profile.profile.projectKeyDigest,
        endpointClass: "responses",
        approvedModelMappingDigest: mappingDigest,
        configFamilyKey: profile.digest,
        providerExecutionProfileDigest: profile.digest,
        breakerClass:
          options.semanticGateSeed === "continuity_profile"
            ? "continuity_profile"
            : "base_transport",
        continuityProfileDigest,
        state: "closed",
        revision: 1,
        reasonCode: "synthetic_profile_approval",
        decisionDigest: digest(`semantic:${operationId}`),
        fixtureNamespace,
      })
      .returning({ breakerId: providerSemanticBreakers.breakerId });
    if (!seeded) throw new Error("fixture_profile_gate_seed_failed");
    semanticBreakerId = seeded.breakerId;
  } else {
    const semantic = await attemptService.registerProfileGate({
      profile,
      decision: {
        reasonCode: "synthetic_profile_approval",
        decisionDigest: digest(`semantic:${operationId}`),
      },
    });
    expect(semantic.status).toBe("registered");
    if (semantic.status !== "registered") {
      throw new Error("fixture_profile_gate_failed");
    }
    semanticBreakerId = semantic.breakerId;
  }

  const binding =
    requestKind === "conversation"
      ? buildConversationInputCountProjection(preview)
      : requestKind === "summary"
        ? buildSummaryInputCountProjection(preview)
        : buildCaseBriefMaintenanceInputCountProjection(preview);
  const makeAuthorize: ConversationRuntimeBeginDispatchInput["authorizeWithin"] =
    async (_transaction, identity) => ({
      status: "authorized",
      proof: {
        operationId: identity.operationId,
        scopeKeyDigest: identity.scopeKeyDigest,
        snapshotId: identity.snapshotId,
        requestDigest: identity.requestDigest,
        executionFence: "1",
        authorityDigest: digest(`authority:${operationId}`),
        leaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
      },
    });
  const makeBeginInput = (
    authorizeWithin = makeAuthorize,
  ): ConversationRuntimeBeginDispatchInput => ({
    operationId,
    nodeId: registered.receipt.firstNode.nodeId,
    snapshotId: wire.snapshot.snapshotId,
    profile,
    requestKind,
    preview,
    expectedAuthorizationRevision: 1,
    expectedBudgetRevision: 1,
    availability: {
      gateId: availability.gateId,
      revision: availability.revision,
    },
    semantic: { breakerId: semanticBreakerId, revision: 1 },
    costEvidence: {
      countEvidence: {
        requestDigest: binding.requestDigest,
        projectionDigest: binding.projectionDigest,
        inputTokens: 42,
        method: "provider_input_tokens",
      },
      costPolicyRef: profile.profile.costPolicyRef,
      worstCase: registered.receipt.firstNode.worstCase,
    },
    boundary,
    authorizeWithin,
  });

  return {
    fixtureNamespace,
    operationId,
    wire,
    fetch,
    fetchCalls,
    boundary,
    preview,
    profile,
    maintenancePlan,
    maintenanceSafetyIdentifier,
    registered,
    availability,
    attemptService,
    semantic: { breakerId: semanticBreakerId },
    makeBeginInput,
  };
}

type AdmissionFixture = Awaited<ReturnType<typeof createAdmissionFixture>>;

async function beginWithReservedBudget(
  fixture: AdmissionFixture,
  database: DatabaseConnection["database"],
  label: string,
  reservedNanoUsd = 50_000,
) {
  const budgetEnvironment = {
    profileId: "standalone_alpha_v1" as const,
    environmentName: `wp13-${label}-${randomUUID().replaceAll("-", "").slice(0, 12)}`,
    hashSecret: `synthetic-wp13-${randomUUID()}-budget-secret`,
  };
  const modelBudgetRepository = createModelBudgetRepository({
    database,
    environment: budgetEnvironment,
  });
  const beginInput = fixture.makeBeginInput();
  const authorize = beginInput.authorizeWithin;
  const issued = await fixture.attemptService.beginDispatch({
    ...beginInput,
    authorizeWithin: async (
      transaction: ConversationRuntimeTransaction,
      identity: ConversationRuntimeAuthorizeIdentity,
    ) => {
      const authorization = await authorize(transaction, identity);
      if (authorization.status !== "authorized") return authorization;
      const reservation = await modelBudgetRepository.reserveAttemptWithin(
        transaction,
        {
          operationId: identity.operationId,
          attemptNumber: fixture.registered.receipt.firstNode.ordinal,
          principalScope: fixture.fixtureNamespace,
          reservedNanoUsd,
        },
      );
      if (reservation.status !== "reserved") return { status: "denied" };
      return {
        ...authorization,
        modelBudgetReservation: reservation.binding,
      };
    },
  });
  return { budgetEnvironment, modelBudgetRepository, issued };
}

function usageBindingFor(
  fixture: AdmissionFixture,
  outputRate = fraction(4),
): ConversationRuntimeUsageBinding {
  return {
    profileDigest: fixture.profile.digest,
    modelProfileRevision: fixture.profile.profile.modelProfile.revision,
    costPolicyRef: fixture.profile.profile.costPolicyRef,
    purpose: "reply",
    classification: "delivered",
    rateVersion: "synthetic-rates-v1",
    rateCard: {
      version: "synthetic-rates-v1",
      provider: "openai",
      model: "gpt-5.6-sol",
      tier: "default",
      currency: "USD",
      nanoUsd: {
        input: fraction(2),
        cachedRead: fraction(1),
        "cacheWrite:30m": fraction(3),
        "cacheWrite:12h": fraction(5),
        output: outputRate,
      },
    } satisfies RateCard,
    toolCounts: {},
  };
}

async function createNonEcrDispatchedAttempt(
  connection: DatabaseConnection,
  fixtureNamespace: string,
): Promise<Readonly<{ graphId: string; nodeId: string; attemptId: string }>> {
  const service = createProviderOperationService({
    database: connection.database,
    fixtureNamespace,
  });
  const projectKeyDigest = digest(`legacy-project:${fixtureNamespace}`);
  const gate = {
    gateId: randomUUID(),
    credentialProfileKey: "openai_primary_v1",
    projectKeyDigest,
    endpointClass: "responses" as const,
    state: "available" as const,
    revision: 1,
    notBefore: null,
    reasonCode: "synthetic_legacy_gate",
    decisionDigest: digest(`legacy-gate:${fixtureNamespace}`),
  };
  await service.registerAvailabilityGate(gate);
  const frozenProfile = freezeProviderExecutionProfile({
    version: "provider_execution_profile.v1",
    credentialProfileKey: "openai_primary_v1",
    projectKeyDigest,
    endpointClass: "responses",
    endpointUrl: "https://api.openai.com/v1/responses",
    approvedModelMapping: {
      version: "synthetic_exact_v1",
      requestedModel: "gpt-5.6-sol",
      allowedReturnedModels: ["gpt-5.6-sol"],
    },
    sdk: { packageName: "openai", version: "6.48.0" },
    boundaryVersion: "hardened_openai_responses_boundary.v1",
    configFamily: { key: "synthetic_responses_v1", version: "v1" },
    pricingFamily: {
      key: "synthetic_pricing",
      version: "v1",
      digest: digest(`legacy-pricing:${fixtureNamespace}`),
    },
    requestPosture: {
      store: false,
      conversation: "absent",
      previousResponseId: "absent",
      truncation: "disabled",
      serviceTier: "default",
      background: false,
      personality: "absent",
      reasoning: {
        context: "current_turn",
        mode: "standard",
        effort: "medium",
        summary: "disabled",
      },
      text: {
        formatDigest: contentFreeCanonicalDigest(
          "emorapy.responses_text_format.v1",
          { type: "text" },
        ),
        verbosity: "medium",
      },
      tools: {
        definitionsDigest: contentFreeCanonicalDigest(
          "emorapy.responses_tools.v1",
          [],
        ),
        count: 0,
        toolChoiceDigest: contentFreeCanonicalDigest(
          "emorapy.responses_tool_choice.v1",
          "none",
        ),
        parallelToolCalls: false,
      },
      includeDigest: contentFreeCanonicalDigest(
        "emorapy.responses_include.v1",
        [],
      ),
      promptCacheKey: "absent",
      promptCacheOptionsDigest: contentFreeCanonicalDigest(
        "emorapy.responses_prompt_cache_options.v1",
        null,
      ),
      promptCacheRetention: "absent",
      maxOutputTokens: 800,
      safetyIdentifier: "required_sha256",
    },
  });
  const breaker = {
    breakerId: randomUUID(),
    providerExecutionProfile: frozenProfile.profile,
    revision: 1,
    reasonCode: "synthetic_legacy_breaker",
    decisionDigest: digest(`legacy-breaker:${fixtureNamespace}`),
  };
  await service.registerSemanticBreaker(breaker);

  const graphId = randomUUID();
  const operationId = randomUUID();
  const nodeId = randomUUID();
  const graph: ProviderOperationGraphRegistration = {
    graphId,
    operationId,
    taskId: "AI-PRI-CONVERSE-001",
    inputProfileId: "private_conversation_v3",
    scopeKeyDigest: digest(`legacy-scope:${fixtureNamespace}`),
    authorization: {
      state: "authorized",
      revision: 1,
      decisionDigest: digest(`legacy-auth:${fixtureNamespace}`),
    },
    budget: {
      reservationId: randomUUID(),
      revision: 1,
      reservedInputTokens: 2_000,
      reservedOutputTokens: 1_000,
      reservedNanoUsd: 100_000,
    },
    nodes: [
      {
        nodeId,
        logicalNodeKey: "generation",
        endpointClass: "responses",
        purpose: "generation",
        projectionHash: digest(`legacy-projection:${fixtureNamespace}`),
        worstCaseInputTokens: 1_000,
        worstCaseOutputTokens: 500,
        worstCaseNanoUsd: 50_000,
        predecessorNodeId: null,
        allowedPredecessorOutcome: null,
        branchGroupKey: null,
      },
    ],
    branches: [],
    availabilityBindings: [
      { nodeId, gateId: gate.gateId, observedRevision: gate.revision },
    ],
    semanticBindings: [
      {
        nodeId,
        breakerId: breaker.breakerId,
        observedRevision: breaker.revision,
        providerExecutionProfileDigest: frozenProfile.digest,
      },
    ],
  };
  await service.registerGraph(graph);
  const dispatched = await service.beginProviderDispatch({
    graphId,
    nodeId,
    expectedAuthorizationRevision: 1,
    expectedBudgetRevision: 1,
    expectedAvailabilityRevision: gate.revision,
    expectedSemanticBreakerRevision: breaker.revision,
    expectedProviderExecutionProfileDigest: frozenProfile.digest,
    providerExecutionProfile: frozenProfile.profile,
  });
  return { graphId, nodeId, attemptId: dispatched.receipt.attemptId };
}

async function expectSqlCause(
  promise: Promise<unknown>,
  expectedMessage: string,
) {
  let caught: unknown;
  try {
    await promise;
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeDefined();
  const cause = (caught as { cause?: { message?: unknown } } | undefined)
    ?.cause;
  expect(typeof cause?.message).toBe("string");
  expect(cause?.message).toContain(expectedMessage);
}

describe("conversation runtime attempt service", () => {
  let connection: DatabaseConnection;
  const environment = parseDemoSessionEnvironment(process.env);

  beforeAll(() => {
    connection = createDatabaseConnection(environment);
  });

  afterAll(async () => {
    await connection.close();
  });

  it("rejects invalid page arguments, catalog digest, and scope before database access", () => {
    const fixtureNamespace = "wp13-rate-cli-preflight";
    const budgetEnvironmentName = "wp13-rate-cli-preflight";
    const environmentSource = {
      APP_ENV: "test",
      NODE_ENV: "test" as const,
      APP_BASE_URL: "http://127.0.0.1:3000",
      LOG_LEVEL: "error",
      DATABASE_URL: "postgresql://synthetic:synthetic@127.0.0.1:1/emorapy_test",
      DEMO_FIXTURE_NAMESPACE: fixtureNamespace,
      RUNTIME_BUDGET_PROFILE: "standalone_alpha_v1",
      RUNTIME_BUDGET_ENVIRONMENT: budgetEnvironmentName,
      RUNTIME_BUDGET_HASH_SECRET:
        "synthetic-wp13-rate-cli-hash-secret-000000000000",
    };
    const catalog = {
      schemaVersion: "ecr_native_rate_catalog/1",
      fixtureNamespace,
      profileVersion: "standalone_alpha_v1",
      environmentName: budgetEnvironmentName,
      entries: [],
    };
    const rawCatalog = JSON.stringify(catalog);
    const catalogDigest = digest(rawCatalog);
    const cliPath =
      "scripts/database/settle-conversation-runtime-budget-page.ts";
    const runCli = (
      arguments_: readonly string[],
      catalogBytes = rawCatalog,
      environmentOverrides: Readonly<Record<string, string | undefined>> = {},
    ) =>
      spawnSync(process.execPath, ["--import", "tsx", cliPath, ...arguments_], {
        cwd: process.cwd(),
        encoding: "utf8",
        timeout: 10_000,
        env: {
          ...environmentSource,
          ...environmentOverrides,
          ECR_MODEL_RATE_CATALOG_JSON: catalogBytes,
        },
      });

    const invalidArguments = runCli([
      "--catalog-sha256",
      catalogDigest,
      "--limit",
      "1",
    ]);
    expect(invalidArguments.status).toBe(1);
    expect(invalidArguments.stdout).toBe("");
    expect(invalidArguments.stderr).toBe(
      '{"event":"conversation_runtime_budget_page_failed","code":"invalid_arguments"}\n',
    );

    const invalidDigest = runCli(
      ["--execute", "--catalog-sha256", "0".repeat(64), "--limit", "1"],
      rawCatalog,
    );
    expect(invalidDigest.status).toBe(1);
    expect(invalidDigest.stdout).toBe("");
    expect(invalidDigest.stderr).toBe(
      '{"event":"conversation_runtime_budget_page_failed","code":"catalog_digest_mismatch"}\n',
    );

    const maxPagesAccepted = runCli(
      [
        "--execute",
        "--catalog-sha256",
        catalogDigest,
        "--limit",
        "1",
        "--max-pages",
        "2",
      ],
      rawCatalog,
    );
    expect(maxPagesAccepted.status).toBe(1);
    expect(maxPagesAccepted.stdout).toBe("");
    expect(maxPagesAccepted.stderr).toBe(
      '{"event":"conversation_runtime_budget_page_failed","code":"database_attestation_failed"}\n',
    );

    const resumeCheckpointAccepted = runCli(
      [
        "--execute",
        "--catalog-sha256",
        catalogDigest,
        "--limit",
        "1",
        "--max-pages",
        "2",
        "--resume-checkpoint",
      ],
      rawCatalog,
      { APP_ENV: "invalid" },
    );
    expect(resumeCheckpointAccepted.status).toBe(1);
    expect(resumeCheckpointAccepted.stdout).toBe("");
    expect(resumeCheckpointAccepted.stderr).toBe(
      '{"event":"conversation_runtime_budget_page_failed","code":"invalid_configuration"}\n',
    );

    const conflictingCheckpointMode = runCli(
      [
        "--execute",
        "--catalog-sha256",
        catalogDigest,
        "--limit",
        "1",
        "--resume-checkpoint",
        "--after",
        "00000000-0000-4000-8000-000000000001",
      ],
      rawCatalog,
      { APP_ENV: "invalid" },
    );
    expect(conflictingCheckpointMode.status).toBe(1);
    expect(conflictingCheckpointMode.stdout).toBe("");
    expect(conflictingCheckpointMode.stderr).toBe(
      '{"event":"conversation_runtime_budget_page_failed","code":"invalid_arguments"}\n',
    );

    const mismatchedCatalog = JSON.stringify({
      ...catalog,
      fixtureNamespace: `${fixtureNamespace}-other`,
    });
    const mismatchedScope = runCli(
      [
        "--execute",
        "--catalog-sha256",
        digest(mismatchedCatalog),
        "--limit",
        "1",
      ],
      mismatchedCatalog,
    );
    expect(mismatchedScope.status).toBe(1);
    expect(mismatchedScope.stdout).toBe("");
    expect(mismatchedScope.stderr).toBe(
      '{"event":"conversation_runtime_budget_page_failed","code":"catalog_scope_mismatch"}\n',
    );
  }, 30_000);

  it("keeps registration, readiness, and B1 on one exact model mapping", async () => {
    const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-runtime-r6-wrong-map-${randomUUID()}`;
    const fixture = await createAdmissionFixture(
      connection,
      environment,
      fixtureNamespace,
      { semanticGateSeed: "wrong_mapping" },
    );
    const registrationInput = {
      profile: fixture.profile,
      decision: {
        reasonCode: "synthetic_profile_approval",
        decisionDigest: digest(`r6-profile-map:${fixture.profile.digest}`),
      },
    };
    const wrongMappingDigest = contentFreeCanonicalDigest(
      "emorapy.ecr_model_mapping.v1",
      {
        requestedModel: `${fixture.profile.profile.modelProfile.requestedModel}-wrong`,
        allowedReturnedModels: fixture.profile.profile.allowedReturnedModels,
      },
    );
    expect(
      await isConversationRuntimeProviderProfileReadyUsing({
        database: connection.database,
        fixtureNamespace,
        profile: fixture.profile,
      }),
    ).toBe(false);
    expect(
      await readConversationRuntimeProviderProfileQualificationUsing({
        database: connection.database,
        fixtureNamespace,
        profile: fixture.profile,
        snapshotTime: new Date(),
      }),
    ).toEqual({
      availability: {
        status: "available",
        gateId: fixture.availability.gateId,
        revision: 1,
      },
      semantic: { status: "conflict" },
    });
    expect(
      await fixture.attemptService.registerProfileGate(registrationInput),
    ).toMatchObject({ status: "conflict" });
    const wrongMappingRows = await connection.database
      .select()
      .from(providerSemanticBreakers)
      .where(
        and(
          eq(providerSemanticBreakers.fixtureNamespace, fixtureNamespace),
          eq(providerSemanticBreakers.configFamilyKey, fixture.profile.digest),
        ),
      );
    expect(wrongMappingRows).toHaveLength(1);
    expect(wrongMappingRows[0]).toMatchObject({
      breakerId: fixture.semantic.breakerId,
      approvedModelMappingDigest: wrongMappingDigest,
      state: "closed",
      revision: 1,
    });

    const markerGateId = randomUUID();
    const baseAuthorizeWithin = fixture.makeBeginInput().authorizeWithin;
    const authorizeWithMarkerImpl: ConversationRuntimeBeginDispatchInput["authorizeWithin"] =
      async (transaction, identity) => {
        await transaction.insert(providerAvailabilityGates).values({
          gateId: markerGateId,
          credentialProfileKey: "openai_callback_marker_v1",
          projectKeyDigest: fixture.profile.profile.projectKeyDigest,
          endpointClass: "responses",
          state: "available",
          revision: 1,
          notBefore: null,
          reasonCode: "synthetic_callback_marker",
          decisionDigest: digest(`callback-marker:${fixture.operationId}`),
          fixtureNamespace,
        });
        return baseAuthorizeWithin(transaction, identity);
      };
    const authorizeWithin = vi.fn(authorizeWithMarkerImpl);
    const deniedDispatch = await fixture.attemptService.beginDispatch(
      fixture.makeBeginInput(authorizeWithin),
    );
    expect(deniedDispatch.status).toBe("denied");
    expect(authorizeWithin).toHaveBeenCalledTimes(1);
    expect(fixture.fetch).not.toHaveBeenCalled();

    const callbackMarkers = await connection.database
      .select()
      .from(providerAvailabilityGates)
      .where(
        and(
          eq(providerAvailabilityGates.fixtureNamespace, fixtureNamespace),
          eq(providerAvailabilityGates.gateId, markerGateId),
        ),
      );
    expect(callbackMarkers).toHaveLength(0);
    const wrongMappingAfterDispatch = await connection.database
      .select()
      .from(providerSemanticBreakers)
      .where(
        and(
          eq(providerSemanticBreakers.fixtureNamespace, fixtureNamespace),
          eq(providerSemanticBreakers.breakerId, fixture.semantic.breakerId),
        ),
      );
    expect(wrongMappingAfterDispatch).toEqual(wrongMappingRows);
    const attemptsAfterDeniedDispatch = await connection.database
      .select()
      .from(providerExposureAttempts)
      .where(
        eq(
          providerExposureAttempts.graphId,
          fixture.registered.receipt.graphId,
        ),
      );
    expect(attemptsAfterDeniedDispatch).toHaveLength(0);

    const openNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-runtime-r6-open-map-${randomUUID()}`;
    const openFixture = await createAdmissionFixture(
      connection,
      environment,
      openNamespace,
    );
    expect(
      await openFixture.attemptService.registerProfileGate({
        profile: openFixture.profile,
        decision: {
          reasonCode: "synthetic_profile_approval",
          decisionDigest: digest(`r6-open-map:${openFixture.profile.digest}`),
        },
      }),
    ).toMatchObject({
      status: "existing",
      breakerId: openFixture.semantic.breakerId,
      profileDigest: openFixture.profile.digest,
      state: "closed",
      revision: 1,
    });
    expect(
      await isConversationRuntimeProviderProfileReadyUsing({
        database: connection.database,
        fixtureNamespace: openNamespace,
        profile: openFixture.profile,
      }),
    ).toBe(true);
    expect(
      await readConversationRuntimeProviderProfileQualificationUsing({
        database: connection.database,
        fixtureNamespace: openNamespace,
        profile: openFixture.profile,
        snapshotTime: new Date(),
      }),
    ).toEqual({
      availability: {
        status: "available",
        gateId: openFixture.availability.gateId,
        revision: 1,
      },
      semantic: {
        status: "closed",
        breakerId: openFixture.semantic.breakerId,
        revision: 1,
      },
    });
    await connection.database
      .update(providerSemanticBreakers)
      .set({
        state: "open",
        revision: 2,
        reasonCode: "synthetic_r6_opened",
        decisionDigest: digest(`r6-opened:${openFixture.profile.digest}`),
      })
      .where(
        eq(providerSemanticBreakers.breakerId, openFixture.semantic.breakerId),
      );
    expect(
      await openFixture.attemptService.registerProfileGate({
        profile: openFixture.profile,
        decision: {
          reasonCode: "synthetic_profile_approval",
          decisionDigest: digest(`r6-open-map:${openFixture.profile.digest}`),
        },
      }),
    ).toMatchObject({
      status: "existing",
      breakerId: openFixture.semantic.breakerId,
      profileDigest: openFixture.profile.digest,
      state: "open",
      revision: 2,
    });
    expect(
      await isConversationRuntimeProviderProfileReadyUsing({
        database: connection.database,
        fixtureNamespace: openNamespace,
        profile: openFixture.profile,
      }),
    ).toBe(false);
    expect(
      await readConversationRuntimeProviderProfileQualificationUsing({
        database: connection.database,
        fixtureNamespace: openNamespace,
        profile: openFixture.profile,
        snapshotTime: new Date(),
      }),
    ).toEqual({
      availability: {
        status: "available",
        gateId: openFixture.availability.gateId,
        revision: 1,
      },
      semantic: {
        status: "open",
        breakerId: openFixture.semantic.breakerId,
        revision: 2,
      },
    });

    const conflictNamespace =
      environment.DEMO_FIXTURE_NAMESPACE +
      "-runtime-r6-breaker-class-" +
      randomUUID();
    const conflictFixture = await createAdmissionFixture(
      connection,
      environment,
      conflictNamespace,
      { semanticGateSeed: "continuity_profile" },
    );
    const conflictInput = {
      profile: conflictFixture.profile,
      decision: {
        reasonCode: "synthetic_profile_approval",
        decisionDigest: digest("r6-conflict:" + conflictFixture.profile.digest),
      },
    };
    const continuityRows = await connection.database
      .select()
      .from(providerSemanticBreakers)
      .where(
        and(
          eq(providerSemanticBreakers.fixtureNamespace, conflictNamespace),
          eq(
            providerSemanticBreakers.configFamilyKey,
            conflictFixture.profile.digest,
          ),
        ),
      );
    expect(continuityRows).toHaveLength(1);
    expect(continuityRows[0]).toMatchObject({
      breakerId: conflictFixture.semantic.breakerId,
      breakerClass: "continuity_profile",
      state: "closed",
      revision: 1,
    });
    expect(
      await conflictFixture.attemptService.registerProfileGate(conflictInput),
    ).toMatchObject({ status: "conflict" });
    expect(
      await isConversationRuntimeProviderProfileReadyUsing({
        database: connection.database,
        fixtureNamespace: conflictNamespace,
        profile: conflictFixture.profile,
      }),
    ).toBe(false);
    expect(
      await readConversationRuntimeProviderProfileQualificationUsing({
        database: connection.database,
        fixtureNamespace: conflictNamespace,
        profile: conflictFixture.profile,
        snapshotTime: new Date(),
      }),
    ).toEqual({
      availability: {
        status: "available",
        gateId: conflictFixture.availability.gateId,
        revision: 1,
      },
      semantic: { status: "conflict" },
    });
    const continuityRowsAfterReplay = await connection.database
      .select({ breakerId: providerSemanticBreakers.breakerId })
      .from(providerSemanticBreakers)
      .where(
        and(
          eq(providerSemanticBreakers.fixtureNamespace, conflictNamespace),
          eq(
            providerSemanticBreakers.configFamilyKey,
            conflictFixture.profile.digest,
          ),
        ),
      );
    expect(continuityRowsAfterReplay).toHaveLength(1);

    await connection.database.insert(providerSemanticBreakers).values({
      ...continuityRows[0]!,
      breakerId: randomUUID(),
      breakerClass: "base_transport",
      continuityProfileDigest: null,
      state: "closed",
      revision: 1,
      decisionDigest: digest("r6-ambiguous:" + conflictFixture.profile.digest),
    });
    expect(
      await conflictFixture.attemptService.registerProfileGate(conflictInput),
    ).toMatchObject({ status: "conflict" });
    const ambiguousRows = await connection.database
      .select()
      .from(providerSemanticBreakers)
      .where(
        and(
          eq(providerSemanticBreakers.fixtureNamespace, conflictNamespace),
          eq(
            providerSemanticBreakers.configFamilyKey,
            conflictFixture.profile.digest,
          ),
        ),
      );
    expect(ambiguousRows).toHaveLength(2);
    expect(ambiguousRows.map((row) => row.breakerClass).sort()).toEqual([
      "base_transport",
      "continuity_profile",
    ]);
    expect(
      await readConversationRuntimeProviderProfileQualificationUsing({
        database: connection.database,
        fixtureNamespace: conflictNamespace,
        profile: conflictFixture.profile,
        snapshotTime: new Date(),
      }),
    ).toMatchObject({
      availability: { status: "available" },
      semantic: { status: "conflict" },
    });

    const concurrentProfile = freezeConversationRuntimeProviderProfile({
      ...conflictFixture.profile.profile,
      costPolicyRef: {
        revision: "synthetic-r6-concurrent",
        digest: digest("r6-concurrent:" + conflictFixture.profile.digest),
      },
    });
    const concurrentInput = {
      profile: concurrentProfile,
      decision: {
        reasonCode: "synthetic_profile_approval",
        decisionDigest: digest("r6-concurrent:" + concurrentProfile.digest),
      },
    };
    const secondConnection = createDatabaseConnection(environment);
    let concurrentResults: Awaited<
      ReturnType<typeof conflictFixture.attemptService.registerProfileGate>
    >[] = [];
    try {
      const competingService = createConversationRuntimeAttemptService({
        database: secondConnection.database,
        fixtureNamespace: conflictNamespace,
      });
      concurrentResults = await Promise.all([
        conflictFixture.attemptService.registerProfileGate(concurrentInput),
        competingService.registerProfileGate(concurrentInput),
      ]);
    } finally {
      await secondConnection.close();
    }
    const concurrentRegistered = concurrentResults.filter(
      (result) => result.status === "registered",
    );
    expect(concurrentRegistered).toHaveLength(1);
    const competingResult = concurrentResults.find(
      (result) => result.status !== "registered",
    );
    expect(["existing", "unavailable"]).toContain(competingResult?.status);
    const concurrentRows = await connection.database
      .select()
      .from(providerSemanticBreakers)
      .where(
        and(
          eq(providerSemanticBreakers.fixtureNamespace, conflictNamespace),
          eq(
            providerSemanticBreakers.configFamilyKey,
            concurrentProfile.digest,
          ),
        ),
      );
    expect(concurrentRows).toHaveLength(1);
    const concurrentReadback =
      await conflictFixture.attemptService.registerProfileGate(concurrentInput);
    expect(concurrentReadback).toMatchObject({
      status: "existing",
      breakerId: concurrentRegistered[0]?.breakerId,
      profileDigest: concurrentProfile.digest,
      state: "closed",
      revision: 1,
    });
  });

  it("commits one admission before a real SDK fake-fetch request", async () => {
    const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-runtime-attempt-${randomUUID()}`;
    const operationId = randomUUID();
    const wire = makeWire(operationId);
    const fetchCalls: Array<
      Readonly<{ url: string; body: string; clientRequestId: string | null }>
    > = [];
    const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
      const request = input instanceof Request ? input : null;
      const body =
        typeof init?.body === "string"
          ? init.body
          : request
            ? await request.clone().text()
            : "";
      const headers = new Headers(request?.headers ?? init?.headers);
      fetchCalls.push({
        url: request?.url ?? String(input),
        body,
        clientRequestId: headers.get("x-client-request-id"),
      });
      return new Response(
        JSON.stringify(successfulResponse(wire.profile.requestedModel, null)),
        {
          status: 200,
          headers: {
            "content-type": "application/json",
            "x-request-id": "req_ecr_attempt_service",
          },
        },
      );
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
    const preview: ProviderRequestPreview =
      createInitialConversationRequestPreview(
        buildConversationResponseRequest(wire),
      );
    const profile = freezeConversationRuntimeProviderProfile({
      schemaVersion: "ecr_provider_profile/1",
      credentialProfileKey: boundary.credentialProfileKey,
      projectKeyDigest: boundary.projectKeyDigest,
      sdkVersion: hardenedOpenAISDKVersion,
      boundaryVersion: "hardened_openai_responses_raw_boundary.v1",
      modelProfile: wire.profile,
      allowedReturnedModels: [wire.profile.requestedModel],
      costPolicyRef: {
        revision: "synthetic-ecr-cost-policy-v1",
        digest: digest(`cost-policy:${operationId}`),
      },
    });
    const operationService = createConversationRuntimeOperationService({
      database: connection.database,
      fixtureNamespace,
    });
    const registration: ConversationRuntimeOperationRegistrationInput = {
      operationId,
      scopeKeyDigest: digest(`scope:${operationId}`),
      runtimeRevision: "ecr-attempt-service-integration-v1",
      authorization: {
        state: "authorized",
        revision: 1,
        decisionDigest: digest(`authorization:${operationId}`),
      },
      runPolicy: {
        schemaVersion: "ecr_runtime_run_policy/1",
        revision: "synthetic-run-policy-v1",
        maxProviderAttempts: 1,
        deadlineAt: new Date(Date.now() + 5 * 60_000).toISOString(),
        approvedProfileDigests: [profile.digest],
      },
      reservation: {
        inputTokens: 5_000,
        outputTokens: 1_000,
        nanoUsd: 100_000,
      },
      firstNode: {
        logicalNodeKey: "first-conversation-response",
        snapshotId: wire.snapshot.snapshotId,
        purpose: "reply",
        profile,
        requestKind: "conversation",
        preview,
        boundary,
        worstCase: {
          inputTokens: 500,
          outputTokens: wire.profile.maxOutputTokens,
          nanoUsd: 50_000,
        },
      },
    };
    const registered = await operationService.register(registration);
    expect(registered.status).toBe("registered");
    if (registered.status !== "registered") return;

    const providerService = createProviderOperationService({
      database: connection.database,
      fixtureNamespace,
    });
    const availability = await providerService.registerAvailabilityGate({
      gateId: randomUUID(),
      credentialProfileKey: profile.profile.credentialProfileKey,
      projectKeyDigest: profile.profile.projectKeyDigest,
      endpointClass: "responses",
      state: "available",
      revision: 1,
      notBefore: null,
      reasonCode: "synthetic_gate_approval",
      decisionDigest: digest(`availability:${operationId}`),
    });
    const attemptService = createConversationRuntimeAttemptService({
      database: connection.database,
      fixtureNamespace,
    });
    const semantic = await attemptService.registerProfileGate({
      profile,
      decision: {
        reasonCode: "synthetic_profile_approval",
        decisionDigest: digest(`semantic:${operationId}`),
      },
    });
    expect(semantic.status).toBe("registered");
    if (semantic.status !== "registered") return;

    const binding = buildConversationInputCountProjection(preview);
    const makeAuthorize =
      (): ConversationRuntimeBeginDispatchInput["authorizeWithin"] =>
      async (_transaction, identity) => ({
        status: "authorized",
        proof: {
          operationId: identity.operationId,
          scopeKeyDigest: identity.scopeKeyDigest,
          snapshotId: identity.snapshotId,
          requestDigest: identity.requestDigest,
          executionFence: "1",
          authorityDigest: digest(`authority:${operationId}`),
          leaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
        },
      });
    const beginInput: ConversationRuntimeBeginDispatchInput = {
      operationId,
      nodeId: registered.receipt.firstNode.nodeId,
      snapshotId: wire.snapshot.snapshotId,
      profile,
      requestKind: "conversation",
      preview,
      expectedAuthorizationRevision: 1,
      expectedBudgetRevision: 1,
      availability: {
        gateId: availability.gateId,
        revision: availability.revision,
      },
      semantic: { breakerId: semantic.breakerId, revision: semantic.revision },
      costEvidence: {
        countEvidence: {
          requestDigest: binding.requestDigest,
          projectionDigest: binding.projectionDigest,
          inputTokens: 42,
          method: "provider_input_tokens",
        },
        costPolicyRef: profile.profile.costPolicyRef,
        worstCase: registered.receipt.firstNode.worstCase,
      },
      boundary,
      authorizeWithin: makeAuthorize(),
    };
    const secondConnection = createDatabaseConnection(environment);
    let releaseFirstCallback = () => {};
    let markFirstCallbackEntered = () => {};
    const firstCallbackEntered = new Promise<void>((resolve) => {
      markFirstCallbackEntered = resolve;
    });
    const holdFirstCallback = new Promise<void>((resolve) => {
      releaseFirstCallback = resolve;
    });
    let callbackCount = 0;
    let competingCallbackCount = 0;
    let firstResult: ConversationRuntimeAttemptServiceResult;
    let competingResult: ConversationRuntimeAttemptServiceResult;
    try {
      const firstAuthorize: ConversationRuntimeBeginDispatchInput["authorizeWithin"] =
        async (transaction, identity) => {
          callbackCount += 1;
          markFirstCallbackEntered();
          await holdFirstCallback;
          return makeAuthorize()(transaction, identity);
        };
      const firstDispatch = attemptService.beginDispatch({
        ...beginInput,
        authorizeWithin: firstAuthorize,
      });
      await firstCallbackEntered;
      const competingService = createConversationRuntimeAttemptService({
        database: secondConnection.database,
        fixtureNamespace,
      });
      const competingAuthorize: ConversationRuntimeBeginDispatchInput["authorizeWithin"] =
        async (transaction, identity) => {
          competingCallbackCount += 1;
          return makeAuthorize()(transaction, identity);
        };
      const competingDispatch = competingService.beginDispatch({
        ...beginInput,
        authorizeWithin: competingAuthorize,
      });
      // Allow the independent connection to start its graph-locking query while
      // the first transaction still owns the graph row.
      await new Promise((resolve) => setTimeout(resolve, 150));
      releaseFirstCallback();
      [firstResult, competingResult] = await Promise.all([
        firstDispatch,
        competingDispatch,
      ]);
    } finally {
      releaseFirstCallback();
      await secondConnection.close();
    }
    expect(firstResult.status).toBe("issued");
    expect(competingResult.status).toBe("replayed");
    const issued = firstResult;
    expect(issued.status).toBe("issued");
    if (issued.status !== "issued") return;
    if (competingResult.status !== "replayed") return;
    expect(competingResult.sendAuthorized).toBe(false);
    expect(competingResult.receipt).toEqual(issued.receipt);
    expect(issued.sendAuthorized).toBe(true);
    expect(issued.receipt.admission.operationId).toBe(operationId);
    expect(issued.receipt.admission.graphId).toBe(registered.receipt.graphId);
    expect(issued.receipt.admission.nodeId).toBe(
      registered.receipt.firstNode.nodeId,
    );
    expect(issued.receipt.admission.attemptId).not.toBe(
      issued.receipt.admission.clientRequestId,
    );
    expect(callbackCount).toBe(1);
    expect(competingCallbackCount).toBe(0);
    expect(fetch).not.toHaveBeenCalled();

    const freshConnection = createDatabaseConnection(environment);
    try {
      const freshService = createConversationRuntimeAttemptService({
        database: freshConnection.database,
        fixtureNamespace,
      });
      const replayCallback = vi.fn(beginInput.authorizeWithin);
      const replayed = await freshService.beginDispatch({
        ...beginInput,
        expectedBudgetRevision: 2,
        availability: { ...beginInput.availability, revision: 99 },
        semantic: { ...beginInput.semantic, revision: 99 },
        authorizeWithin: replayCallback,
      });
      expect(replayed.status).toBe("replayed");
      if (replayed.status === "replayed") {
        expect(replayed.sendAuthorized).toBe(false);
        expect(replayed.receipt).toEqual(issued.receipt);
      }
      expect(replayCallback).not.toHaveBeenCalled();
    } finally {
      await freshConnection.close();
    }

    const alteredRequest = JSON.parse(preview.serializedRequest) as Record<
      string,
      unknown
    >;
    alteredRequest.instructions = `${String(alteredRequest.instructions)} altered`;
    const alteredPreview: ProviderRequestPreview = {
      ...preview,
      serializedRequest: JSON.stringify(alteredRequest),
    };
    const alteredCount = buildConversationInputCountProjection(alteredPreview);
    const alteredPayloadCallback = vi.fn(beginInput.authorizeWithin);
    const alteredPayload = await attemptService.beginDispatch({
      ...beginInput,
      preview: alteredPreview,
      costEvidence: {
        ...beginInput.costEvidence,
        countEvidence: {
          ...beginInput.costEvidence.countEvidence,
          requestDigest: alteredCount.requestDigest,
          projectionDigest: alteredCount.projectionDigest,
        },
      },
      authorizeWithin: alteredPayloadCallback,
    });
    expect(alteredPayload.status).toBe("conflict");
    expect(alteredPayloadCallback).not.toHaveBeenCalled();

    const changedProfile = freezeConversationRuntimeProviderProfile({
      ...profile.profile,
      costPolicyRef: {
        revision: "synthetic-ecr-cost-policy-v2",
        digest: digest(`changed-cost-policy:${operationId}`),
      },
    });
    const changedProfileBinding = bindConversationRuntimeRequest({
      profile: changedProfile,
      requestKind: beginInput.requestKind,
      preview,
      boundary,
    });
    const changedPolicyCallback = vi.fn(beginInput.authorizeWithin);
    const changedPolicy = await attemptService.beginDispatch({
      ...beginInput,
      profile: changedProfile,
      costEvidence: {
        ...beginInput.costEvidence,
        countEvidence: {
          ...beginInput.costEvidence.countEvidence,
          requestDigest: changedProfileBinding.requestDigest,
          projectionDigest: changedProfileBinding.projectionDigest,
        },
        costPolicyRef: changedProfile.profile.costPolicyRef,
      },
      authorizeWithin: changedPolicyCallback,
    });
    expect(changedPolicy.status).toBe("conflict");
    expect(changedPolicyCallback).not.toHaveBeenCalled();

    const [attempt] = await connection.database
      .select()
      .from(providerExposureAttempts)
      .where(
        eq(
          providerExposureAttempts.attemptId,
          issued.receipt.admission.attemptId,
        ),
      );
    const [event] = await connection.database
      .select()
      .from(providerRuntimeAttemptEvents)
      .where(
        and(
          eq(providerRuntimeAttemptEvents.fixtureNamespace, fixtureNamespace),
          eq(
            providerRuntimeAttemptEvents.attemptId,
            issued.receipt.admission.attemptId,
          ),
        ),
      );
    const [reservation] = await connection.database
      .select()
      .from(providerBudgetReservations)
      .where(
        eq(providerBudgetReservations.graphId, registered.receipt.graphId),
      );
    const [availabilityBinding] = await connection.database
      .select()
      .from(providerOperationAvailabilityBindings)
      .where(
        eq(
          providerOperationAvailabilityBindings.nodeId,
          registered.receipt.firstNode.nodeId,
        ),
      );
    const [semanticBinding] = await connection.database
      .select()
      .from(providerOperationSemanticBindings)
      .where(
        eq(
          providerOperationSemanticBindings.nodeId,
          registered.receipt.firstNode.nodeId,
        ),
      );
    const [semanticBreaker] = await connection.database
      .select()
      .from(providerSemanticBreakers)
      .where(eq(providerSemanticBreakers.breakerId, semantic.breakerId));
    const [gate] = await connection.database
      .select()
      .from(providerAvailabilityGates)
      .where(eq(providerAvailabilityGates.gateId, availability.gateId));

    expect(attempt).toMatchObject({
      fixtureNamespace,
      graphId: registered.receipt.graphId,
      nodeId: registered.receipt.firstNode.nodeId,
      clientRequestId: issued.receipt.admission.clientRequestId,
      providerOutcome: "dispatched",
      validationOutcome: "pending",
      publicationOutcome: "withheld",
    });
    expect(event).toMatchObject({
      sequence: 0,
      kind: "admission",
      eventDigest: issued.receipt.eventDigest,
    });
    expect(event?.payload).toEqual(issued.receipt.admission);
    await expectSqlCause(
      connection.database
        .update(providerRuntimeAttemptEvents)
        .set({ eventDigest: event?.eventDigest ?? "0".repeat(64) })
        .where(
          eq(
            providerRuntimeAttemptEvents.attemptId,
            issued.receipt.admission.attemptId,
          ),
        ),
      "provider_operation_immutable_record",
    );
    expect(reservation).toMatchObject({
      revision: 2,
      committedInputTokens: 500,
    });
    expect(availabilityBinding).toMatchObject({
      gateId: availability.gateId,
      observedRevision: 1,
    });
    expect(semanticBinding).toMatchObject({
      breakerId: semantic.breakerId,
      observedRevision: 1,
    });
    expect(semanticBreaker?.state).toBe("closed");
    expect(gate?.state).toBe("available");

    const storedAttempts = await connection.database
      .select()
      .from(providerExposureAttempts)
      .where(eq(providerExposureAttempts.graphId, registered.receipt.graphId));
    const storedEvents = await connection.database
      .select()
      .from(providerRuntimeAttemptEvents)
      .where(
        and(
          eq(providerRuntimeAttemptEvents.fixtureNamespace, fixtureNamespace),
          eq(
            providerRuntimeAttemptEvents.attemptId,
            issued.receipt.admission.attemptId,
          ),
        ),
      );
    expect(storedAttempts).toHaveLength(1);
    expect(storedEvents).toHaveLength(1);
    expect(fetch).not.toHaveBeenCalled();

    const replay = createOpenAIConversationReplay(issued.boundary);
    const outcome = await executeOpenAIConversation({
      ...wire,
      attempt: {
        attemptId: issued.receipt.admission.attemptId,
        ordinal: 1,
        purpose: "reply",
      },
      allowedReturnedModels: profile.profile.allowedReturnedModels,
      boundary: replay.boundary,
      observedAt: () => new Date().toISOString(),
    });
    const outcomeReason = "reason" in outcome ? outcome.reason : outcome.kind;
    expect(
      outcome.kind,
      outcome.kind === "reply"
        ? ""
        : `provider outcome ${outcome.kind}:${outcomeReason}; rawInvoked=${issued.readState().rawInvoked}`,
    ).toBe("reply");
    if (outcome.kind !== "reply") return;
    expect(outcome.reply.operationId).toBe(operationId);
    expect(outcome.reply.snapshotId).toBe(issued.receipt.admission.snapshotId);
    expect(outcome.reply.attemptId).toBe(issued.receipt.admission.attemptId);
    expect(outcome.observation).toMatchObject({
      operationId,
      attemptId: issued.receipt.admission.attemptId,
      ordinal: 1,
      snapshotId: issued.receipt.admission.snapshotId,
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetchCalls).toHaveLength(1);
    expect(fetchCalls[0]?.body).toBe(preview.serializedRequest);
    expect(fetchCalls[0]?.clientRequestId).toBe(
      issued.receipt.admission.clientRequestId,
    );

    await expectSqlCause(
      providerService.recordProviderCompleted({
        attemptId: issued.receipt.admission.attemptId,
        providerRequestId: "req_legacy_writer_attempt",
        usage: { inputTokens: 42, outputTokens: 8, nanoUsd: 1 },
      }),
      "provider_runtime_attempt_result_required_or_mismatch",
    );
    const postLegacyWriterRead = await attemptService.read({
      operationId,
      nodeId: registered.receipt.firstNode.nodeId,
    });
    expect(postLegacyWriterRead.status).toBe("found");
    expect(fetch).toHaveBeenCalledTimes(1);

    const issuedWithFinish = issued as unknown as {
      finish: (
        value: unknown,
      ) => Promise<ConversationRuntimeAttemptFinishResult>;
    };
    const wrongPurposeOutcome = {
      ...outcome,
      observation: {
        ...outcome.observation,
        purpose: "tool_continuation",
      },
    };
    await expect(issuedWithFinish.finish(wrongPurposeOutcome)).resolves.toEqual(
      {
        status: "invalid_input",
      },
    );
    const mismatchedReplyIdentities: unknown[] = [
      {
        ...outcome,
        reply: { ...outcome.reply, operationId: randomUUID() },
      },
      {
        ...outcome,
        reply: { ...outcome.reply, attemptId: randomUUID() },
      },
      {
        ...outcome,
        reply: {
          ...outcome.reply,
          snapshotId: `wrong-${outcome.reply.snapshotId}`,
        },
      },
    ];
    for (const mismatchedReply of mismatchedReplyIdentities) {
      await expect(issuedWithFinish.finish(mismatchedReply)).resolves.toEqual({
        status: "invalid_input",
      });
    }
    const toolCallIdentity = {
      callId: randomUUID(),
      operationId,
      attemptId: issued.receipt.admission.attemptId,
      name: "read_source" as const,
      arguments: { sourceIds: ["synthetic-source-1"] },
      scopeDigest: digest(`tool-scope:${operationId}`),
    };
    const mismatchedToolCallOutcomes: unknown[] = [
      {
        kind: "tool_continuation",
        observation: outcome.observation,
        calls: [{ ...toolCallIdentity, operationId: randomUUID() }],
      },
      {
        kind: "tool_continuation",
        observation: outcome.observation,
        calls: [{ ...toolCallIdentity, attemptId: randomUUID() }],
      },
    ];
    for (const mismatchedToolCall of mismatchedToolCallOutcomes) {
      await expect(
        issuedWithFinish.finish(mismatchedToolCall),
      ).resolves.toEqual({
        status: "invalid_input",
      });
    }
    const concurrentFirstFinishes = await Promise.all([
      issuedWithFinish.finish(outcome),
      issuedWithFinish.finish(outcome),
    ]);
    expect(
      concurrentFirstFinishes.map((result) => result.status).sort(),
    ).toEqual(["recorded", "replayed"]);
    const finishResult = concurrentFirstFinishes.find(
      (result) => result.status === "recorded",
    );
    const concurrentReplay = concurrentFirstFinishes.find(
      (result) => result.status === "replayed",
    );
    expect(finishResult).toMatchObject({
      status: "recorded",
      disposition: "first_terminal",
      event: { sequence: 1, kind: "result" },
    });
    expect(concurrentReplay).toMatchObject({
      status: "replayed",
      disposition: "first_terminal",
      event: { sequence: 1, kind: "result" },
    });
    if (
      finishResult?.status !== "recorded" ||
      concurrentReplay?.status !== "replayed"
    ) {
      return;
    }
    expect(concurrentReplay.event.eventDigest).toBe(
      finishResult.event.eventDigest,
    );
    expect(finishResult).toMatchObject({
      status: "recorded",
      disposition: "first_terminal",
      event: { sequence: 1, kind: "result" },
      receipt: {
        schemaVersion: "ecr_runtime_attempt_receipt/3",
        publicationBinding: null,
        nativeState: {
          providerOutcome: "runtime_known",
          validationOutcome: "validated",
          publicationOutcome: "withheld",
        },
        firstTerminal: {
          sequence: 1,
          payload: { outcomeKind: "reply" },
        },
      },
    });
    const replayedFinish = await issuedWithFinish.finish(outcome);
    expect(replayedFinish).toMatchObject({
      status: "replayed",
      disposition: "first_terminal",
      event: { sequence: 1, kind: "result" },
    });
    const knownThenRecovery = await attemptService.recover({
      operationId,
      nodeId: registered.receipt.firstNode.nodeId,
      attemptId: issued.receipt.admission.attemptId,
      admissionEventDigest: issued.receipt.eventDigest,
    });
    expect(knownThenRecovery).toMatchObject({
      status: "replayed",
      disposition: "first_terminal",
      event: { sequence: 1, kind: "result" },
    });

    const persistedEvents = await connection.database
      .select()
      .from(providerRuntimeAttemptEvents)
      .where(
        and(
          eq(providerRuntimeAttemptEvents.fixtureNamespace, fixtureNamespace),
          eq(
            providerRuntimeAttemptEvents.attemptId,
            issued.receipt.admission.attemptId,
          ),
        ),
      );
    const orderedEvents = [...persistedEvents].sort(
      (left, right) => left.sequence - right.sequence,
    );
    expect(orderedEvents.map((event) => event.sequence)).toEqual([0, 1]);
    const terminalEvent = orderedEvents[1];
    expect(terminalEvent).toMatchObject({
      sequence: 1,
      kind: "result",
    });
    expect(terminalEvent?.payload).toMatchObject({
      schemaVersion: "ecr_runtime_result/1",
      source: "provider",
      operationId,
      graphId: registered.receipt.graphId,
      nodeId: registered.receipt.firstNode.nodeId,
      attemptId: issued.receipt.admission.attemptId,
      admissionEventDigest: issued.receipt.eventDigest,
      outcomeKind: "reply",
      observation: {
        schemaVersion: "attempt/2",
        sendState: "sent",
        outcome: "completed",
        usage: {
          inputTokens: null,
          cachedInputTokens: null,
          outputTokens: null,
          reasoningTokens: null,
          totalTokens: null,
          cacheWriteTokens: null,
          cacheWrite30mTokens: null,
          cacheWrite12hTokens: null,
          final: false,
          tokenSemanticsRevision: "openai_responses_tokens/2",
          rateRevision: null,
        },
      },
    });
    expect(JSON.stringify(terminalEvent?.payload)).not.toContain(
      "A synthetic reply.",
    );

    const plainReplyPayload = finishResult.event.payload;
    if (plainReplyPayload.source !== "provider") {
      throw new Error("Expected the first terminal provider payload.");
    }
    const plainPayloadMatch = await connection.database.execute<{
      matches: boolean;
    }>(sql`
      select provider_runtime_attempt_result_payload_matches_v1(
        ${fixtureNamespace}::text,
        ${issued.receipt.admission.attemptId}::uuid,
        ${finishResult.event.sequence}::bigint,
        ${JSON.stringify(plainReplyPayload)}::jsonb
      ) as matches
    `);
    const plainTerminalMatch = await connection.database.execute<{
      matches: boolean;
    }>(sql`
      select provider_runtime_attempt_first_terminal_matches_v1(
        ${fixtureNamespace}::text,
        ${issued.receipt.admission.attemptId}::uuid,
        ${JSON.stringify(plainReplyPayload)}::jsonb
      ) as matches
    `);
    expect(plainPayloadMatch.rows[0]?.matches).toBe(true);
    expect(plainTerminalMatch.rows[0]?.matches).toBe(true);

    const safetySignalPayload = {
      ...plainReplyPayload,
      resultDigest: contentFreeCanonicalDigest(
        "emorapy.ecr_runtime_result.v1",
        {
          kind: "safety_signal",
          signal: "private_safety_check_requested",
          observation: outcome.observation,
        },
      ),
      outcomeKind: "safety_signal",
      reason: null,
    };
    const plainProfileSafetyPayloadMatch = await connection.database.execute<{
      matches: boolean;
    }>(sql`
        select provider_runtime_attempt_result_payload_matches_v1(
          ${fixtureNamespace}::text,
          ${issued.receipt.admission.attemptId}::uuid,
          ${finishResult.event.sequence}::bigint,
          ${JSON.stringify(safetySignalPayload)}::jsonb
        ) as matches
      `);
    const plainProfileSafetyTerminalMatch = await connection.database.execute<{
      matches: boolean;
    }>(sql`
        select provider_runtime_attempt_first_terminal_matches_v1(
          ${fixtureNamespace}::text,
          ${issued.receipt.admission.attemptId}::uuid,
          ${JSON.stringify(safetySignalPayload)}::jsonb
        ) as matches
      `);
    expect(plainProfileSafetyPayloadMatch.rows[0]?.matches).toBe(false);
    expect(plainProfileSafetyTerminalMatch.rows[0]?.matches).toBe(false);

    const [attemptAfterFinish] = await connection.database
      .select()
      .from(providerExposureAttempts)
      .where(
        eq(
          providerExposureAttempts.attemptId,
          issued.receipt.admission.attemptId,
        ),
      );
    expect(attemptAfterFinish).toMatchObject({
      providerOutcome: "runtime_known",
      validationOutcome: "validated",
      validationOutcomeCode: "runtime_contract_validated",
      publicationOutcome: "withheld",
      providerRequestId: "req_ecr_attempt_service",
      providerHttpStatus: 200,
      actualInputTokens: null,
      actualOutputTokens: null,
      actualNanoUsd: null,
      failureClass: null,
    });
    expect(attemptAfterFinish?.providerTerminalAt).toBeInstanceOf(Date);
    expect(attemptAfterFinish?.validatedAt).toBeInstanceOf(Date);

    const [reservationAfterFinish] = await connection.database
      .select()
      .from(providerBudgetReservations)
      .where(
        eq(providerBudgetReservations.graphId, registered.receipt.graphId),
      );
    expect(reservationAfterFinish).toMatchObject({
      revision: reservation?.revision,
      committedInputTokens: reservation?.committedInputTokens,
      committedOutputTokens: reservation?.committedOutputTokens,
      committedNanoUsd: reservation?.committedNanoUsd,
      reservedInputTokens: reservation?.reservedInputTokens,
      reservedOutputTokens: reservation?.reservedOutputTokens,
      reservedNanoUsd: reservation?.reservedNanoUsd,
    });

    const readConnection = createDatabaseConnection(environment);
    try {
      const recreatedService = createConversationRuntimeAttemptService({
        database: readConnection.database,
        fixtureNamespace,
      });
      const durableRead = await recreatedService.read({
        operationId,
        nodeId: registered.receipt.firstNode.nodeId,
      });
      expect(durableRead.status).toBe("found");
      if (durableRead.status === "found") {
        expect(durableRead.receipt).toMatchObject({
          schemaVersion: "ecr_runtime_attempt_receipt/3",
          publicationBinding: null,
          nativeState: {
            providerOutcome: "runtime_known",
            validationOutcome: "validated",
            publicationOutcome: "withheld",
          },
          firstTerminal: {
            sequence: 1,
            payload: { outcomeKind: "reply" },
          },
        });
        expect(durableRead.receipt.firstTerminal).toEqual(
          (finishResult as { receipt: { firstTerminal: unknown } }).receipt
            .firstTerminal,
        );
      }
    } finally {
      await readConnection.close();
    }
    expect(fetch).toHaveBeenCalledTimes(1);

    await connection.database
      .update(providerAvailabilityGates)
      .set({ state: "blocked", revision: 2 })
      .where(eq(providerAvailabilityGates.gateId, availability.gateId));
    await connection.database
      .update(providerSemanticBreakers)
      .set({ state: "open", revision: 2 })
      .where(eq(providerSemanticBreakers.breakerId, semantic.breakerId));
    await connection.database
      .update(providerOperationAuthorizationFences)
      .set({ state: "revoked", revision: 2 })
      .where(
        eq(
          providerOperationAuthorizationFences.graphId,
          registered.receipt.graphId,
        ),
      );
    const rebuiltService = createConversationRuntimeAttemptService({
      database: connection.database,
      fixtureNamespace,
    });
    const historicalRead = await rebuiltService.read({
      operationId,
      nodeId: registered.receipt.firstNode.nodeId,
    });
    expect(historicalRead.status).toBe("found");
    const historicalReplay = await rebuiltService.beginDispatch({
      ...beginInput,
      expectedBudgetRevision: 2,
      authorizeWithin: vi.fn(beginInput.authorizeWithin),
    });
    expect(historicalReplay.status).toBe("replayed");
    if (historicalReplay.status === "replayed") {
      expect(historicalReplay.sendAuthorized).toBe(false);
      expect(historicalReplay.receipt.admission).toEqual(
        issued.receipt.admission,
      );
      expect(historicalReplay.receipt.eventDigest).toBe(
        issued.receipt.eventDigest,
      );
      expect(historicalReplay.receipt.nativeState).toEqual({
        providerOutcome: "runtime_known",
        validationOutcome: "validated",
        publicationOutcome: "withheld",
      });
      expect(historicalReplay.receipt.firstTerminal).toEqual(
        (finishResult as { receipt: { firstTerminal: unknown } }).receipt
          .firstTerminal,
      );
    }
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("records a summary from the real SDK as a withheld known result", async () => {
    const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-runtime-attempt-summary-${randomUUID()}`;
    const fixture = await createAdmissionFixture(
      connection,
      environment,
      fixtureNamespace,
      { requestKind: "summary" },
    );
    const issued = await fixture.attemptService.beginDispatch(
      fixture.makeBeginInput(),
    );
    expect(issued.status).toBe("issued");
    if (issued.status !== "issued") return;

    const outcome = await executeOpenAISummary({
      context: {
        systemPrompt: "Summarize this source without adding facts.",
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: "Synthetic source for runtime summary." },
            ],
            timestamp: 1_794_199_200_000,
          },
        ],
      },
      source: {
        operationId: fixture.operationId,
        snapshotId: fixture.wire.snapshot.snapshotId,
      },
      attempt: {
        attemptId: issued.receipt.admission.attemptId,
        ordinal: 1,
        purpose: "compaction",
        modelProfileRevision: fixture.wire.profile.revision,
      },
      profile: fixture.wire.profile,
      maxOutputTokens: 13,
      safetyIdentifier: "synthetic-runtime-attempt-summary-safety-id",
      allowedReturnedModels: fixture.profile.profile.allowedReturnedModels,
      boundary: fixture.boundary,
      observedAt: () => "2026-11-09T12:00:00.000Z",
    });
    expect(outcome.kind).toBe("summary");
    expect(fixture.fetch).toHaveBeenCalledTimes(1);

    const finish = await issued.finish(outcome);
    expect(finish).toMatchObject({
      status: "recorded",
      disposition: "first_terminal",
      event: {
        sequence: 1,
        kind: "result",
        payload: {
          source: "provider",
          outcomeKind: "summary",
          observation: { purpose: "compaction", outcome: "completed" },
        },
      },
      receipt: {
        nativeState: {
          providerOutcome: "runtime_known",
          validationOutcome: "validated",
          publicationOutcome: "withheld",
        },
      },
    });
    const resultEvents = await connection.database
      .select()
      .from(providerRuntimeAttemptEvents)
      .where(
        and(
          eq(providerRuntimeAttemptEvents.fixtureNamespace, fixtureNamespace),
          eq(providerRuntimeAttemptEvents.attemptId, issued.receipt.attemptId),
        ),
      );
    expect(resultEvents.map((event) => event.sequence).sort()).toEqual([0, 1]);
    const resultPayload = resultEvents.find(
      (event) => event.sequence === 1,
    )?.payload;
    expect(JSON.stringify(resultPayload)).not.toContain("A synthetic reply.");
    expect(JSON.stringify(resultPayload)).not.toContain(
      "Synthetic source for runtime summary.",
    );
    expect(fixture.fetch).toHaveBeenCalledTimes(1);
  });

  it("records Shared case maintenance proposal and no-change receipts without persisting their content", async () => {
    const cases = [
      {
        action: "proposal" as const,
        outcomeKind: "case_maintenance_proposal" as const,
      },
      {
        action: "no_change" as const,
        outcomeKind: "case_maintenance_no_change" as const,
      },
    ];

    for (const { action, outcomeKind } of cases) {
      const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-runtime-attempt-case-maintenance-${action}-${randomUUID()}`;
      const fixture = await createAdmissionFixture(
        connection,
        environment,
        fixtureNamespace,
        { requestKind: "case_maintenance", maintenanceAction: action },
      );
      const plan = fixture.maintenancePlan;
      expect(plan?.status).toBe("ready");
      if (!plan || plan.status !== "ready") return;

      const beginInput = fixture.makeBeginInput();
      const issued = await fixture.attemptService.beginDispatch(beginInput);
      expect(issued.status).toBe("issued");
      if (issued.status !== "issued") return;
      expect(issued.receipt.admission).toMatchObject({
        ordinal: 1,
        purpose: "case_maintenance",
        profileDigest: fixture.profile.digest,
        requestDigest: expect.any(String),
      });

      const outcome = await executeOpenAICaseBriefMaintenance({
        plan,
        operation: {
          operationId: fixture.operationId,
          snapshotId: fixture.wire.snapshot.snapshotId,
        },
        attempt: {
          attemptId: issued.receipt.admission.attemptId,
          ordinal: 1,
          purpose: "case_maintenance",
          modelProfileRevision: fixture.profile.profile.modelProfile.revision,
        },
        profile: fixture.profile.profile.modelProfile,
        safetyIdentifier: fixture.maintenanceSafetyIdentifier,
        allowedReturnedModels: fixture.profile.profile.allowedReturnedModels,
        boundary: issued.boundary,
        observedAt: () => "2026-11-09T12:00:00.000Z",
      });
      expect(outcome.kind).toBe(action);
      if (outcome.kind !== action) return;
      expect(outcome.observation).toMatchObject({
        operationId: fixture.operationId,
        attemptId: issued.receipt.admission.attemptId,
        purpose: "case_maintenance",
        ordinal: 1,
        sendState: "sent",
        outcome: "completed",
      });
      expect(fixture.fetch).toHaveBeenCalledTimes(1);
      expect(fixture.fetchCalls).toHaveLength(1);
      expect(fixture.fetchCalls[0]?.body).toBe(
        fixture.preview.serializedRequest,
      );
      expect(fixture.fetchCalls[0]?.clientRequestId).toBe(
        issued.receipt.admission.clientRequestId,
      );

      const finish = await issued.finish(outcome);
      expect(finish).toMatchObject({
        status: "recorded",
        disposition: "first_terminal",
        event: {
          sequence: 1,
          kind: "result",
          payload: {
            source: "provider",
            outcomeKind,
            observation: {
              purpose: "case_maintenance",
              sendState: "sent",
              outcome: "completed",
            },
          },
        },
        receipt: {
          nativeState: {
            providerOutcome: "runtime_known",
            validationOutcome: "validated",
            publicationOutcome: "withheld",
          },
        },
      });
      if (
        finish.status !== "recorded" ||
        finish.event.payload.source !== "provider"
      ) {
        return;
      }
      expect(finish.event.payload.resultDigest).toBe(
        contentFreeCanonicalDigest("emorapy.ecr_runtime_result.v1", outcome),
      );
      expect(JSON.stringify(finish.event.payload)).not.toContain(
        "Synthetic source text for maintenance proposal.",
      );
      expect(JSON.stringify(finish.event.payload)).not.toContain(
        "A synthetic maintenance issue.",
      );
      expect(JSON.stringify(finish.event.payload)).not.toContain(
        "The next review is planned.",
      );

      const wrongLanePayload = {
        ...finish.event.payload,
        outcomeKind: "reply",
      };
      const wrongLaneResult = await connection.database.execute<{
        matches: boolean;
      }>(sql`
        select provider_runtime_attempt_result_payload_matches_v1(
          ${fixtureNamespace}::text,
          ${issued.receipt.admission.attemptId}::uuid,
          1::bigint,
          ${JSON.stringify(wrongLanePayload)}::jsonb
        ) as matches
      `);
      const wrongLaneTerminal = await connection.database.execute<{
        matches: boolean;
      }>(sql`
        select provider_runtime_attempt_first_terminal_matches_v1(
          ${fixtureNamespace}::text,
          ${issued.receipt.admission.attemptId}::uuid,
          ${JSON.stringify(wrongLanePayload)}::jsonb
        ) as matches
      `);
      expect(wrongLaneResult.rows[0]?.matches).toBe(false);
      expect(wrongLaneTerminal.rows[0]?.matches).toBe(false);

      const readConnection = createDatabaseConnection(environment);
      try {
        const reader = createConversationRuntimeAttemptService({
          database: readConnection.database,
          fixtureNamespace,
        });
        const durable = await reader.read({
          operationId: fixture.operationId,
          nodeId: fixture.registered.receipt.firstNode.nodeId,
        });
        expect(durable).toMatchObject({
          status: "found",
          nativeState: {
            providerOutcome: "runtime_known",
            validationOutcome: "validated",
            publicationOutcome: "withheld",
          },
          receipt: {
            firstTerminal: {
              payload: {
                outcomeKind,
                observation: { purpose: "case_maintenance" },
              },
            },
          },
        });
      } finally {
        await readConnection.close();
      }

      const replay = await fixture.attemptService.beginDispatch(beginInput);
      expect(replay).toMatchObject({
        status: "replayed",
        sendAuthorized: false,
      });
      expect(fixture.fetch).toHaveBeenCalledTimes(1);
    }
  });

  it("records incomplete usage for a Shared case maintenance attempt", async () => {
    const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-runtime-attempt-case-maintenance-incomplete-${randomUUID()}`;
    const responseBody = {
      ...successfulMaintenanceResponse("gpt-5.6-sol", "proposal"),
      status: "incomplete",
    };
    const fixture = await createAdmissionFixture(
      connection,
      environment,
      fixtureNamespace,
      { requestKind: "case_maintenance", responseBody },
    );
    const issued = await fixture.attemptService.beginDispatch(
      fixture.makeBeginInput(),
    );
    expect(issued.status).toBe("issued");
    if (issued.status !== "issued") return;
    const plan = fixture.maintenancePlan;
    if (!plan || plan.status !== "ready") return;

    const outcome = await executeOpenAICaseBriefMaintenance({
      plan,
      operation: {
        operationId: fixture.operationId,
        snapshotId: fixture.wire.snapshot.snapshotId,
      },
      attempt: {
        attemptId: issued.receipt.admission.attemptId,
        ordinal: 1,
        purpose: "case_maintenance",
        modelProfileRevision: fixture.profile.profile.modelProfile.revision,
      },
      profile: fixture.profile.profile.modelProfile,
      safetyIdentifier: fixture.maintenanceSafetyIdentifier,
      allowedReturnedModels: fixture.profile.profile.allowedReturnedModels,
      boundary: issued.boundary,
      observedAt: () => "2026-11-09T12:00:00.000Z",
    });
    expect(outcome).toMatchObject({
      kind: "failed_known",
      reason: "provider_incomplete",
      observation: {
        purpose: "case_maintenance",
        sendState: "sent",
        outcome: "failed_known",
        usage: {
          inputTokens: 42,
          outputTokens: 8,
          final: true,
          tokenSemanticsRevision: "openai_responses_tokens/2",
        },
      },
    });
    expect(fixture.fetch).toHaveBeenCalledTimes(1);

    const finish = await issued.finish(outcome);
    expect(finish).toMatchObject({
      status: "recorded",
      disposition: "first_terminal",
      event: {
        sequence: 1,
        payload: {
          outcomeKind: "failed_known",
          reason: "provider_incomplete",
          observation: {
            usage: { inputTokens: 42, outputTokens: 8, final: true },
          },
        },
      },
      receipt: {
        nativeState: {
          providerOutcome: "runtime_known",
          validationOutcome: "rejected",
          publicationOutcome: "withheld",
        },
      },
    });
  });

  it("keeps a Shared case maintenance transport result unknown and does not resend on replay", async () => {
    const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-runtime-attempt-case-maintenance-unknown-${randomUUID()}`;
    const fixture = await createAdmissionFixture(
      connection,
      environment,
      fixtureNamespace,
      {
        requestKind: "case_maintenance",
        transportError: new Error("synthetic maintenance transport reset"),
      },
    );
    const beginInput = fixture.makeBeginInput();
    const issued = await fixture.attemptService.beginDispatch(beginInput);
    expect(issued.status).toBe("issued");
    if (issued.status !== "issued") return;
    const plan = fixture.maintenancePlan;
    if (!plan || plan.status !== "ready") return;

    const outcome = await executeOpenAICaseBriefMaintenance({
      plan,
      operation: {
        operationId: fixture.operationId,
        snapshotId: fixture.wire.snapshot.snapshotId,
      },
      attempt: {
        attemptId: issued.receipt.admission.attemptId,
        ordinal: 1,
        purpose: "case_maintenance",
        modelProfileRevision: fixture.profile.profile.modelProfile.revision,
      },
      profile: fixture.profile.profile.modelProfile,
      safetyIdentifier: fixture.maintenanceSafetyIdentifier,
      allowedReturnedModels: fixture.profile.profile.allowedReturnedModels,
      boundary: issued.boundary,
      observedAt: () => "2026-11-09T12:00:00.000Z",
    });
    expect(outcome).toMatchObject({
      kind: "outcome_unknown",
      observation: {
        purpose: "case_maintenance",
        outcome: "outcome_unknown",
      },
    });
    expect(fixture.fetch).toHaveBeenCalledTimes(1);

    const finish = await issued.finish(outcome);
    expect(finish).toMatchObject({
      status: "recorded",
      disposition: "first_terminal",
      event: {
        sequence: 1,
        payload: {
          outcomeKind: "outcome_unknown",
          observation: {
            purpose: "case_maintenance",
            outcome: "outcome_unknown",
          },
        },
      },
      receipt: {
        nativeState: {
          providerOutcome: "delivery_unknown",
          validationOutcome: "rejected",
          publicationOutcome: "withheld",
        },
      },
    });
    expect(
      await fixture.attemptService.beginDispatch(beginInput),
    ).toMatchObject({
      status: "replayed",
      sendAuthorized: false,
    });
    expect(fixture.fetch).toHaveBeenCalledTimes(1);
  });

  it("records a tool continuation from the real SDK without persisting call bodies", async () => {
    const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-runtime-attempt-tool-${randomUUID()}`;
    const fixture = await createAdmissionFixture(
      connection,
      environment,
      fixtureNamespace,
      {
        responseBody: {
          ...successfulResponse("gpt-5.6-sol", null),
          output: [
            {
              id: "fc_ecr_runtime_tool",
              type: "function_call",
              call_id: "call_ecr_runtime_tool",
              name: "read_source",
              arguments: JSON.stringify({ sourceIds: ["private-source-body"] }),
              status: "completed",
            },
          ],
        },
      },
    );
    const issued = await fixture.attemptService.beginDispatch(
      fixture.makeBeginInput(),
    );
    expect(issued.status).toBe("issued");
    if (issued.status !== "issued") return;

    const outcome = await executeOpenAIConversation({
      ...fixture.wire,
      attempt: {
        attemptId: issued.receipt.admission.attemptId,
        ordinal: 1,
        purpose: "reply",
      },
      allowedReturnedModels: fixture.profile.profile.allowedReturnedModels,
      boundary: createOpenAIConversationReplay(issued.boundary).boundary,
      observedAt: () => "2026-11-09T12:00:00.000Z",
    });
    expect(outcome.kind).toBe("tool_continuation");
    if (outcome.kind !== "tool_continuation") return;
    expect(outcome.observation.purpose).toBe("reply");
    expect(outcome.calls[0]).toMatchObject({
      operationId: fixture.operationId,
      attemptId: issued.receipt.attemptId,
    });
    expect(fixture.fetch).toHaveBeenCalledTimes(1);

    const finish = await issued.finish(outcome);
    expect(finish).toMatchObject({
      status: "recorded",
      disposition: "first_terminal",
      event: {
        sequence: 1,
        kind: "result",
        payload: {
          source: "provider",
          outcomeKind: "tool_continuation",
        },
      },
      receipt: {
        nativeState: {
          providerOutcome: "runtime_known",
          validationOutcome: "validated",
          publicationOutcome: "withheld",
        },
      },
    });
    const [resultEvent] = await connection.database
      .select()
      .from(providerRuntimeAttemptEvents)
      .where(
        and(
          eq(providerRuntimeAttemptEvents.fixtureNamespace, fixtureNamespace),
          eq(providerRuntimeAttemptEvents.attemptId, issued.receipt.attemptId),
          eq(providerRuntimeAttemptEvents.sequence, 1),
        ),
      );
    expect(JSON.stringify(resultEvent?.payload)).not.toContain(
      "private-source-body",
    );
    expect(fixture.fetch).toHaveBeenCalledTimes(1);
  });

  it("records a known provider failure with null actuals and an unreleased hold", async () => {
    const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-runtime-attempt-known-failure-${randomUUID()}`;
    const fixture = await createAdmissionFixture(
      connection,
      environment,
      fixtureNamespace,
      {
        responseBody: {
          error: {
            message: "Synthetic rate limit.",
            type: "rate_limit_error",
            code: "rate_limit_exceeded",
          },
        },
        responseStatus: 429,
        providerRequestId: "req_ecr_known_failure",
      },
    );
    const budget = await beginWithReservedBudget(
      fixture,
      connection.database,
      "known-failure",
    );
    const issued = budget.issued;
    expect(issued.status).toBe("issued");
    if (issued.status !== "issued") return;

    const outcome = await executeOpenAIConversation({
      ...fixture.wire,
      attempt: {
        attemptId: issued.receipt.admission.attemptId,
        ordinal: 1,
        purpose: "reply",
      },
      allowedReturnedModels: fixture.profile.profile.allowedReturnedModels,
      boundary: createOpenAIConversationReplay(issued.boundary).boundary,
      observedAt: () => "2026-11-09T12:00:00.000Z",
    });
    expect(outcome).toMatchObject({
      kind: "failed_known",
      reason: "provider_rate_limit",
      observation: {
        sendState: "sent",
        outcome: "failed_known",
        httpStatus: 429,
        providerRequestId: "req_ecr_known_failure",
      },
    });
    expect(fixture.fetch).toHaveBeenCalledTimes(1);

    const finish = await issued.finish(outcome);
    expect(finish).toMatchObject({
      status: "recorded",
      disposition: "first_terminal",
      event: {
        sequence: 1,
        payload: {
          outcomeKind: "failed_known",
          reason: "provider_rate_limit",
        },
      },
      receipt: {
        nativeState: {
          providerOutcome: "runtime_known",
          validationOutcome: "rejected",
          publicationOutcome: "withheld",
        },
      },
    });
    const [attempt] = await connection.database
      .select()
      .from(providerExposureAttempts)
      .where(eq(providerExposureAttempts.attemptId, issued.receipt.attemptId));
    expect(attempt).toMatchObject({
      providerOutcome: "runtime_known",
      validationOutcome: "rejected",
      validationOutcomeCode: "runtime_provider_failed",
      failureClass: "provider_rate_limit",
      providerRequestId: "req_ecr_known_failure",
      providerHttpStatus: 429,
      actualInputTokens: null,
      actualOutputTokens: null,
      actualNanoUsd: null,
      publicationOutcome: "withheld",
    });
    const settlement = await settleConversationRuntimeModelBudgetAttempt({
      database: connection.database,
      fixtureNamespace,
      operationId: fixture.operationId,
      nodeId: fixture.registered.receipt.firstNode.nodeId,
      modelBudgetRepository: budget.modelBudgetRepository,
      usageBinding: usageBindingFor(fixture),
    });
    expect(settlement).toMatchObject({ status: "pending" });
    const [decision] = await connection.database
      .select()
      .from(runtimeModelBudgetDecisions)
      .where(eq(runtimeModelBudgetDecisions.operationId, fixture.operationId));
    const [attemptBinding] = await connection.database
      .select()
      .from(runtimeModelBudgetAttemptBindings)
      .where(
        eq(
          runtimeModelBudgetAttemptBindings.attemptId,
          issued.receipt.attemptId,
        ),
      );
    const [spendCounter] = await connection.database
      .select()
      .from(runtimeModelBudgetCounters)
      .where(
        and(
          eq(
            runtimeModelBudgetCounters.environmentName,
            budget.budgetEnvironment.environmentName,
          ),
          eq(runtimeModelBudgetCounters.boundary, "environment_spend_day"),
        ),
      );
    expect(decision).toMatchObject({
      state: "reserved",
      settledNanoUsd: null,
    });
    expect(attemptBinding?.settlementEvidence).toBeNull();
    expect(spendCounter?.usedUnits).toBe(50_000);
    expect(fixture.fetch).toHaveBeenCalledTimes(1);
  });

  it("records a pre-raw not-sent result and seals the unused send capability", async () => {
    const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-runtime-attempt-not-sent-${randomUUID()}`;
    const fixture = await createAdmissionFixture(
      connection,
      environment,
      fixtureNamespace,
    );
    const budget = await beginWithReservedBudget(
      fixture,
      connection.database,
      "not-sent",
    );
    const issued = budget.issued;
    expect(issued.status).toBe("issued");
    if (issued.status !== "issued") return;

    const abortController = new AbortController();
    abortController.abort();
    const outcome = await executeOpenAIConversation({
      ...fixture.wire,
      attempt: {
        attemptId: issued.receipt.admission.attemptId,
        ordinal: 1,
        purpose: "reply",
      },
      allowedReturnedModels: fixture.profile.profile.allowedReturnedModels,
      boundary: issued.boundary,
      observedAt: () => "2026-11-09T12:00:00.000Z",
      abortSignal: abortController.signal,
    });
    expect(outcome).toMatchObject({
      kind: "not_sent",
      reason: "pre_aborted",
      observation: { sendState: "not_sent", outcome: "failed_known" },
    });
    expect(issued.readState()).toMatchObject({ rawInvoked: false });
    expect(fixture.fetch).not.toHaveBeenCalled();

    const finish = await issued.finish(outcome);
    expect(finish).toMatchObject({
      status: "recorded",
      disposition: "first_terminal",
      event: {
        sequence: 1,
        payload: { outcomeKind: "not_sent", reason: "pre_aborted" },
      },
      receipt: {
        nativeState: {
          providerOutcome: "runtime_known",
          validationOutcome: "rejected",
          publicationOutcome: "withheld",
        },
      },
    });
    if (finish.status !== "recorded") return;
    const notSentRead = await connection.database.transaction((transaction) =>
      readConversationRuntimeAttemptWithEventsUsing(transaction, {
        fixtureNamespace,
        operationId: fixture.operationId,
        nodeId: fixture.registered.receipt.firstNode.nodeId,
      }),
    );
    expect(notSentRead.status).toBe("found");
    if (notSentRead.status !== "found") return;
    const notSentSelection = selectConversationRuntimeUsageObservation({
      fixtureNamespace,
      receipt: notSentRead.receipt,
      resultEvents: notSentRead.resultEvents,
      binding: {
        classification: "synthetic_not_sent",
        rateVersion: null,
        toolCounts: undefined,
      },
    });
    expect(notSentSelection).toMatchObject({
      status: "ready",
      kind: "not_sent",
      reason: "pre_aborted",
      sourceEvent: {
        sequence: 1,
        eventDigest: finish.event.eventDigest,
      },
    });
    expect(notSentSelection).not.toHaveProperty("observation");
    const notSentOperationObservation = await connection.database.transaction(
      (transaction) =>
        prepareConversationRuntimeOperationUsageObservationsUsing(
          transaction,
          { fixtureNamespace, operationId: fixture.operationId },
          [],
        ),
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );
    const notSentRecord = notSentRead.resultEvents[0];
    if (!notSentRecord) {
      throw new Error("Expected the pre-raw not-sent event in the operation.");
    }
    expect(notSentOperationObservation).toEqual({
      status: "verified",
      operationId: fixture.operationId,
      graphId: fixture.registered.receipt.graphId,
      publication: null,
      attempts: [
        {
          ordinal: 1,
          attemptId: issued.receipt.attemptId,
          outcome: {
            status: "not_sent",
            reason: "pre_aborted",
            sourceEvent: {
              fixtureNamespace,
              operationId: fixture.operationId,
              graphId: fixture.registered.receipt.graphId,
              nodeId: fixture.registered.receipt.firstNode.nodeId,
              attemptId: issued.receipt.attemptId,
              admissionEventDigest: issued.receipt.eventDigest,
              sequence: 1,
              eventDigest: finish.event.eventDigest,
              createdAt: notSentRecord.createdAt,
            },
          },
        },
      ],
    });
    expect(issued.readState()).toMatchObject({
      state: "sealed",
      rawInvoked: false,
    });
    const retryAfterFinish = await executeOpenAIConversation({
      ...fixture.wire,
      attempt: {
        attemptId: issued.receipt.admission.attemptId,
        ordinal: 1,
        purpose: "reply",
      },
      allowedReturnedModels: fixture.profile.profile.allowedReturnedModels,
      boundary: createOpenAIConversationReplay(issued.boundary).boundary,
      observedAt: () => "2026-11-09T12:00:00.000Z",
    });
    expect(retryAfterFinish).toMatchObject({
      kind: "not_sent",
      reason: "invalid_contract",
      observation: { sendState: "not_sent", outcome: "failed_known" },
    });
    expect(fixture.fetch).not.toHaveBeenCalled();
    const [attempt] = await connection.database
      .select()
      .from(providerExposureAttempts)
      .where(eq(providerExposureAttempts.attemptId, issued.receipt.attemptId));
    expect(attempt).toMatchObject({
      providerOutcome: "runtime_known",
      validationOutcome: "rejected",
      validationOutcomeCode: "runtime_not_sent",
      failureClass: "pre_aborted",
      providerRequestId: null,
      providerHttpStatus: null,
      actualInputTokens: null,
      actualOutputTokens: null,
      actualNanoUsd: null,
      publicationOutcome: "withheld",
    });
    const settlement = await settleConversationRuntimeModelBudgetAttempt({
      database: connection.database,
      fixtureNamespace,
      operationId: fixture.operationId,
      nodeId: fixture.registered.receipt.firstNode.nodeId,
      modelBudgetRepository: budget.modelBudgetRepository,
      rateCatalog: [],
    });
    expect(settlement).toEqual({ status: "settled", actualNanoUsd: 0 });
    const [decision] = await connection.database
      .select()
      .from(runtimeModelBudgetDecisions)
      .where(eq(runtimeModelBudgetDecisions.operationId, fixture.operationId));
    const [attemptBinding] = await connection.database
      .select()
      .from(runtimeModelBudgetAttemptBindings)
      .where(
        eq(
          runtimeModelBudgetAttemptBindings.attemptId,
          issued.receipt.attemptId,
        ),
      );
    const counters = await connection.database
      .select()
      .from(runtimeModelBudgetCounters)
      .where(
        eq(
          runtimeModelBudgetCounters.environmentName,
          budget.budgetEnvironment.environmentName,
        ),
      );
    expect(decision).toMatchObject({ state: "settled", settledNanoUsd: 0 });
    expect(attemptBinding?.settlementEvidence).toMatchObject({
      schemaVersion: "native_model_budget_settlement/1",
      kind: "not_sent",
      sourceEvent: { sequence: 1 },
    });
    expect(counters).toHaveLength(5);
    expect(
      counters
        .filter(({ boundary }) => boundary !== "environment_spend_day")
        .map(({ usedUnits }) => usedUnits),
    ).toEqual([1, 1, 1, 1]);
    expect(
      counters.find(({ boundary }) => boundary === "environment_spend_day")
        ?.usedUnits,
    ).toBe(0);
    expect(fixture.fetch).not.toHaveBeenCalled();
  });

  it("keeps a recovered unknown as first terminal when a late reply arrives", async () => {
    const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-runtime-attempt-recovery-late-${randomUUID()}`;
    const fixture = await createAdmissionFixture(
      connection,
      environment,
      fixtureNamespace,
    );
    const issued = await fixture.attemptService.beginDispatch(
      fixture.makeBeginInput(),
    );
    expect(issued.status).toBe("issued");
    if (issued.status !== "issued") return;

    const outcome = await executeOpenAIConversation({
      ...fixture.wire,
      attempt: {
        attemptId: issued.receipt.admission.attemptId,
        ordinal: 1,
        purpose: "reply",
      },
      allowedReturnedModels: fixture.profile.profile.allowedReturnedModels,
      boundary: createOpenAIConversationReplay(issued.boundary).boundary,
      observedAt: () => "2026-11-09T12:00:00.000Z",
    });
    expect(outcome.kind).toBe("reply");
    expect(fixture.fetch).toHaveBeenCalledTimes(1);

    const recovered = await fixture.attemptService.recover({
      operationId: fixture.operationId,
      nodeId: fixture.registered.receipt.firstNode.nodeId,
      attemptId: issued.receipt.attemptId,
      admissionEventDigest: issued.receipt.eventDigest,
    });
    expect(recovered).toMatchObject({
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
      },
    });
    if (
      recovered.status !== "recorded" ||
      recovered.disposition !== "first_terminal"
    ) {
      throw new Error("Expected recovery to persist the first terminal.");
    }

    const late = await issued.finish(outcome);
    expect(late).toMatchObject({
      status: "recorded",
      disposition: "late_observation",
      event: {
        sequence: 2,
        kind: "observation",
        payload: { source: "provider", outcomeKind: "reply" },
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
          payload: { source: "recovery", reason: "recovery_without_result" },
        },
      },
    });
    if (late.status !== "recorded" || late.disposition !== "late_observation") {
      throw new Error("Expected the late reply to persist as an observation.");
    }
    const replayedLate = await issued.finish(outcome);
    expect(replayedLate).toMatchObject({
      status: "replayed",
      disposition: "late_observation",
      event: { sequence: 2, kind: "observation" },
    });
    if (
      replayedLate.status !== "replayed" ||
      replayedLate.disposition !== "late_observation"
    ) {
      throw new Error("Expected the late reply replay to reuse its event.");
    }
    expect(replayedLate.event.eventDigest).toBe(late.event.eventDigest);
    const events = await connection.database
      .select()
      .from(providerRuntimeAttemptEvents)
      .where(
        and(
          eq(providerRuntimeAttemptEvents.fixtureNamespace, fixtureNamespace),
          eq(providerRuntimeAttemptEvents.attemptId, issued.receipt.attemptId),
        ),
      );
    expect(events.map((event) => event.sequence).sort()).toEqual([0, 1, 2]);
    expect(events).toHaveLength(3);
    const [attempt] = await connection.database
      .select()
      .from(providerExposureAttempts)
      .where(eq(providerExposureAttempts.attemptId, issued.receipt.attemptId));
    expect(attempt).toMatchObject({
      providerOutcome: "delivery_unknown",
      validationOutcome: "rejected",
      validationOutcomeCode: "runtime_delivery_unknown",
      failureClass: "recovery_without_result",
      providerRequestId: null,
      providerHttpStatus: null,
      actualInputTokens: null,
      actualOutputTokens: null,
      actualNanoUsd: null,
      publicationOutcome: "withheld",
    });
    expect(fixture.fetch).toHaveBeenCalledTimes(1);

    const existingRead = await fixture.attemptService.read({
      operationId: fixture.operationId,
      nodeId: fixture.registered.receipt.firstNode.nodeId,
    });
    expect(existingRead.status).toBe("found");
    expect(Object.keys(existingRead).sort()).toEqual([
      "nativeState",
      "receipt",
      "status",
    ]);

    const observed = await connection.database.transaction(
      async (transaction) => {
        await transaction.execute(
          sql`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ`,
        );
        return readConversationRuntimeAttemptWithEventsUsing(transaction, {
          fixtureNamespace,
          operationId: fixture.operationId,
          nodeId: fixture.registered.receipt.firstNode.nodeId,
        });
      },
    );
    expect(observed.status).toBe("found");
    if (observed.status !== "found") return;
    expect(observed.receipt.firstTerminal).toEqual({
      sequence: recovered.event.sequence,
      kind: recovered.event.kind,
      eventDigest: recovered.event.eventDigest,
      payload: recovered.event.payload,
    });
    expect(observed.resultEvents).toHaveLength(2);
    expect(observed.resultEvents.map(({ event }) => event.sequence)).toEqual([
      1, 2,
    ]);
    const lateRecord = observed.resultEvents[1];
    if (
      lateRecord?.event.payload.source !== "provider" ||
      lateRecord.event.payload.outcomeKind !== "reply"
    ) {
      throw new Error("Expected the provider reply as the late observation.");
    }
    expect(lateRecord.event.payload.observation).toMatchObject({
      schemaVersion: "attempt/2",
      effectiveServiceTier: null,
      usage: {
        inputTokens: 42,
        cachedInputTokens: 3,
        outputTokens: 8,
        reasoningTokens: 2,
        totalTokens: 50,
        cacheWriteTokens: 0,
        cacheWrite30mTokens: null,
        cacheWrite12hTokens: null,
        final: true,
        tokenSemanticsRevision: "openai_responses_tokens/2",
        rateRevision: null,
      },
    });

    const persistedEvents = await connection.database.execute<{
      sequence: string;
      kind: string;
      event_digest: string;
      created_at_iso: string;
    }>(sql`
      select sequence::text as sequence, kind, event_digest,
             to_char(
               created_at at time zone 'UTC',
               'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'
             ) as created_at_iso
        from provider_runtime_attempt_events
       where fixture_namespace = ${fixtureNamespace}::text
         and attempt_id = ${issued.receipt.admission.attemptId}::uuid
         and sequence >= 1
       order by sequence
    `);
    expect(
      observed.resultEvents.map(({ event, createdAt }) => ({
        sequence: String(event.sequence),
        kind: event.kind,
        eventDigest: event.eventDigest,
        createdAt,
      })),
    ).toEqual(
      persistedEvents.rows.map((event) => ({
        sequence: event.sequence,
        kind: event.kind,
        eventDigest: event.event_digest,
        createdAt: `${event.created_at_iso.slice(0, 23)}Z`,
      })),
    );

    const wrongNamespace = await connection.database.transaction(
      async (transaction) => {
        await transaction.execute(
          sql`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ`,
        );
        return readConversationRuntimeAttemptWithEventsUsing(transaction, {
          fixtureNamespace: `${fixtureNamespace}-wrong`,
          operationId: fixture.operationId,
          nodeId: fixture.registered.receipt.firstNode.nodeId,
        });
      },
    );
    expect(wrongNamespace).toEqual({ status: "not_found" });

    const eventsAfterReplay = await connection.database
      .select()
      .from(providerRuntimeAttemptEvents)
      .where(
        and(
          eq(providerRuntimeAttemptEvents.fixtureNamespace, fixtureNamespace),
          eq(providerRuntimeAttemptEvents.attemptId, issued.receipt.attemptId),
        ),
      );
    expect(eventsAfterReplay).toHaveLength(3);
    expect(eventsAfterReplay.map((event) => event.sequence).sort()).toEqual([
      0, 1, 2,
    ]);
  });

  it("maps a recovered late provider result to stable Usage cost without changing its first terminal", async () => {
    const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-runtime-attempt-usage-late-${randomUUID()}`;
    const responseBody = {
      ...successfulResponse("gpt-5.6-sol", {
        input_tokens: 42,
        input_tokens_details: {
          cached_tokens: 3,
          cache_write_tokens: 5,
          cache_write_tokens_details: {
            ttl_30m_tokens: 2,
            ttl_12h_tokens: 3,
          },
        },
        output_tokens: 8,
        output_tokens_details: { reasoning_tokens: 2 },
        total_tokens: 50,
      }),
      service_tier: "default",
    };
    const fixture = await createAdmissionFixture(
      connection,
      environment,
      fixtureNamespace,
      {
        project: "proj_synthetic_wp13_rate_selection",
        responseBody,
      },
    );
    const operationScope = {
      fixtureNamespace,
      operationId: fixture.operationId,
    };
    const beforePhysicalAttempt = await connection.database.transaction(
      (transaction) =>
        readConversationRuntimeOperationUsageUsing(transaction, operationScope),
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );
    expect(beforePhysicalAttempt).toEqual({
      status: "verified",
      operationId: fixture.operationId,
      graphId: fixture.registered.receipt.graphId,
      attempts: [],
      publication: null,
    });

    const budget = await beginWithReservedBudget(
      fixture,
      connection.database,
      "usage-late",
    );
    const issued = budget.issued;
    expect(issued.status).toBe("issued");
    if (issued.status !== "issued") return;

    const outcome = await executeOpenAIConversation({
      ...fixture.wire,
      attempt: {
        attemptId: issued.receipt.admission.attemptId,
        ordinal: 1,
        purpose: "reply",
      },
      allowedReturnedModels: fixture.profile.profile.allowedReturnedModels,
      boundary: createOpenAIConversationReplay(issued.boundary).boundary,
      observedAt: () => "2026-11-09T12:00:00.000Z",
    });
    expect(outcome.kind).toBe("reply");
    if (
      outcome.kind !== "reply" ||
      outcome.observation.schemaVersion !== "attempt/2"
    ) {
      throw new Error("Expected a complete synthetic reply observation.");
    }
    expect(fixture.fetch).toHaveBeenCalledTimes(1);

    const recovered = await fixture.attemptService.recover({
      operationId: fixture.operationId,
      nodeId: fixture.registered.receipt.firstNode.nodeId,
      attemptId: issued.receipt.attemptId,
      admissionEventDigest: issued.receipt.eventDigest,
    });
    expect(recovered).toMatchObject({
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
    });
    if (
      recovered.status !== "recorded" ||
      recovered.disposition !== "first_terminal"
    ) {
      throw new Error("Expected the recovery result to remain first terminal.");
    }

    const unknownObservation = await issued.finish({
      kind: "outcome_unknown",
      observation: {
        ...outcome.observation,
        sendState: "unknown",
        providerRequestId: null,
        outcome: "outcome_unknown",
      },
      reason: "provider_transport",
    });
    expect(unknownObservation).toMatchObject({
      status: "recorded",
      disposition: "late_observation",
      event: {
        sequence: 2,
        kind: "observation",
        payload: {
          source: "provider",
          outcomeKind: "outcome_unknown",
          observation: { sendState: "unknown" },
        },
      },
    });

    const sentUnknownObservation = await issued.finish({
      kind: "outcome_unknown",
      observation: {
        ...outcome.observation,
        sendState: "sent",
        outcome: "outcome_unknown",
      },
      reason: "provider_transport",
    });
    expect(sentUnknownObservation).toMatchObject({
      status: "recorded",
      disposition: "late_observation",
      event: {
        sequence: 3,
        kind: "observation",
        payload: {
          source: "provider",
          outcomeKind: "outcome_unknown",
          observation: { sendState: "sent" },
        },
      },
    });

    const rateBoundaryFixture = await createAdmissionFixture(
      connection,
      environment,
      fixtureNamespace,
      {
        project: "proj_synthetic_wp13_rate_selection",
        costPolicyRef: fixture.profile.profile.costPolicyRef,
        semanticBreakerId: fixture.semantic.breakerId,
        responseBody,
        availabilityGate: fixture.availability,
      },
    );
    const rateBoundaryBudget = await beginWithReservedBudget(
      rateBoundaryFixture,
      connection.database,
      "usage-late-new-rate",
    );
    const rateBoundaryIssued = rateBoundaryBudget.issued;
    expect(rateBoundaryIssued.status).toBe("issued");
    if (rateBoundaryIssued.status !== "issued") return;
    const rateBoundaryOutcome = await executeOpenAIConversation({
      ...rateBoundaryFixture.wire,
      attempt: {
        attemptId: rateBoundaryIssued.receipt.admission.attemptId,
        ordinal: 1,
        purpose: "reply",
      },
      allowedReturnedModels:
        rateBoundaryFixture.profile.profile.allowedReturnedModels,
      boundary: createOpenAIConversationReplay(rateBoundaryIssued.boundary)
        .boundary,
      observedAt: () => "2026-11-09T12:00:00.000Z",
    });
    expect(rateBoundaryOutcome.kind).toBe("reply");
    if (
      rateBoundaryOutcome.kind !== "reply" ||
      rateBoundaryOutcome.observation.schemaVersion !== "attempt/2"
    ) {
      throw new Error("Expected a second complete synthetic reply.");
    }
    const rateBoundaryFinish =
      await rateBoundaryIssued.finish(rateBoundaryOutcome);
    expect(rateBoundaryFinish).toMatchObject({
      status: "recorded",
      disposition: "first_terminal",
    });
    const rateBoundaryRead = await connection.database.transaction(
      async (transaction) =>
        readConversationRuntimeAttemptWithEventsUsing(transaction, {
          fixtureNamespace,
          operationId: rateBoundaryFixture.operationId,
          nodeId: rateBoundaryFixture.registered.receipt.firstNode.nodeId,
        }),
    );
    expect(rateBoundaryRead.status).toBe("found");
    if (rateBoundaryRead.status !== "found") return;
    expect(rateBoundaryFixture.fetch).toHaveBeenCalledTimes(1);

    const snapshotInput = {
      fixtureNamespace,
      operationId: fixture.operationId,
      nodeId: fixture.registered.receipt.firstNode.nodeId,
    };
    const snapshotRoundTrip = await connection.database.transaction(
      async (transaction) => {
        const before =
          await readConversationRuntimeAttemptWithEventsInSnapshotUsing(
            transaction,
            snapshotInput,
          );
        expect(before.status).toBe("found");
        if (before.status !== "found") {
          throw new Error("Expected the initial readonly snapshot read.");
        }
        expect(before.resultEvents.map(({ event }) => event.sequence)).toEqual([
          1, 2, 3,
        ]);
        const operationBefore =
          await readConversationRuntimeOperationUsageUsing(
            transaction,
            operationScope,
          );
        expect(operationBefore.status).toBe("verified");
        if (operationBefore.status !== "verified") {
          throw new Error("Expected the initial operation usage snapshot.");
        }
        expect(operationBefore).toMatchObject({
          operationId: fixture.operationId,
          graphId: fixture.registered.receipt.graphId,
          attempts: [
            {
              ordinal: 1,
              nodeId: fixture.registered.receipt.firstNode.nodeId,
              attemptId: issued.receipt.admission.attemptId,
              publication: null,
            },
          ],
          publication: null,
        });
        expect(
          operationBefore.attempts[0]?.usage.map(
            ({ sourceEvent }) => sourceEvent.sequence,
          ),
        ).toEqual([1, 2, 3]);

        const late = await issued.finish(outcome);
        if (
          late.status !== "recorded" ||
          late.disposition !== "late_observation"
        ) {
          throw new Error(
            "Expected the late reply to persist as an observation.",
          );
        }

        const after =
          await readConversationRuntimeAttemptWithEventsInSnapshotUsing(
            transaction,
            snapshotInput,
          );
        expect(after.status).toBe("found");
        if (after.status !== "found") {
          throw new Error("Expected the repeat readonly snapshot read.");
        }
        expect(after.resultEvents.map(({ event }) => event.sequence)).toEqual([
          1, 2, 3,
        ]);
        expect(after).toEqual(before);
        const operationAfter = await readConversationRuntimeOperationUsageUsing(
          transaction,
          operationScope,
        );
        expect(operationAfter).toEqual(operationBefore);
        return late;
      },
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );
    const late = snapshotRoundTrip;
    expect(late).toMatchObject({
      status: "recorded",
      disposition: "late_observation",
      event: {
        sequence: 4,
        kind: "observation",
        payload: {
          source: "provider",
          outcomeKind: "reply",
          observation: {
            schemaVersion: "attempt/2",
            purpose: "reply",
            provider: "openai",
            effectiveServiceTier: "default",
            usage: {
              inputTokens: 42,
              cachedInputTokens: 3,
              outputTokens: 8,
              reasoningTokens: 2,
              totalTokens: 50,
              cacheWriteTokens: 5,
              cacheWrite30mTokens: 2,
              cacheWrite12hTokens: 3,
              final: true,
            },
          },
        },
      },
    });
    if (late.status !== "recorded" || late.disposition !== "late_observation") {
      throw new Error("Expected the late reply to persist as an observation.");
    }

    const observed = await connection.database.transaction(
      async (transaction) => {
        await transaction.execute(
          sql`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ`,
        );
        return readConversationRuntimeAttemptWithEventsUsing(transaction, {
          fixtureNamespace,
          operationId: fixture.operationId,
          nodeId: fixture.registered.receipt.firstNode.nodeId,
        });
      },
    );
    const newSnapshot = await connection.database.transaction(
      (transaction) =>
        readConversationRuntimeAttemptWithEventsInSnapshotUsing(
          transaction,
          snapshotInput,
        ),
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );
    const operationSnapshot = await connection.database.transaction(
      (transaction) =>
        readConversationRuntimeOperationUsageUsing(transaction, operationScope),
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );
    expect(operationSnapshot.status).toBe("verified");
    if (operationSnapshot.status !== "verified") return;
    expect(operationSnapshot.attempts).toHaveLength(1);
    expect(
      operationSnapshot.attempts[0]?.usage.map(
        ({ sourceEvent }) => sourceEvent.sequence,
      ),
    ).toEqual([1, 2, 3, 4]);
    expect(operationSnapshot.publication).toBeNull();
    const wrongOperationNamespace = await connection.database.transaction(
      (transaction) =>
        readConversationRuntimeOperationUsageUsing(transaction, {
          fixtureNamespace: `${fixtureNamespace}-wrong`,
          operationId: fixture.operationId,
        }),
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );
    expect(wrongOperationNamespace).toEqual({ status: "not_found" });

    expect(observed.status).toBe("found");
    expect(newSnapshot).toEqual(observed);
    if (observed.status !== "found") return;
    expect(observed).toMatchObject({
      rateSelectionBasis: {
        dispatchedAt: expect.stringMatching(
          /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/,
        ),
        projectKeyDigest: fixture.profile.profile.projectKeyDigest,
        modelProfileRevision: fixture.profile.profile.modelProfile.revision,
      },
    });
    expect(
      observed.rateSelectionBasis.dispatchedAt <
        rateBoundaryRead.rateSelectionBasis.dispatchedAt,
    ).toBe(true);
    expect(observed.receipt.firstTerminal).toEqual({
      sequence: recovered.event.sequence,
      kind: recovered.event.kind,
      eventDigest: recovered.event.eventDigest,
      payload: recovered.event.payload,
    });
    expect(observed.resultEvents.map(({ event }) => event.sequence)).toEqual([
      1, 2, 3, 4,
    ]);

    const wrongIsolation = await connection.database.transaction(
      (transaction) =>
        readConversationRuntimeAttemptWithEventsInSnapshotUsing(
          transaction,
          snapshotInput,
        ),
      { isolationLevel: "read committed", accessMode: "read only" },
    );
    expect(wrongIsolation).toEqual({ status: "unavailable" });
    const wrongOperationIsolation = await connection.database.transaction(
      (transaction) =>
        readConversationRuntimeOperationUsageUsing(transaction, operationScope),
      { isolationLevel: "read committed", accessMode: "read only" },
    );
    expect(wrongOperationIsolation).toEqual({ status: "unavailable" });
    const writableSnapshot = await connection.database.transaction(
      (transaction) =>
        readConversationRuntimeAttemptWithEventsInSnapshotUsing(
          transaction,
          snapshotInput,
        ),
      { isolationLevel: "repeatable read", accessMode: "read write" },
    );
    expect(writableSnapshot).toEqual({ status: "unavailable" });
    const writableOperationSnapshot = await connection.database.transaction(
      (transaction) =>
        readConversationRuntimeOperationUsageUsing(transaction, operationScope),
      { isolationLevel: "repeatable read", accessMode: "read write" },
    );
    expect(writableOperationSnapshot).toEqual({ status: "unavailable" });
    const recoveryEvent = observed.resultEvents[0];
    const unknownRecord = observed.resultEvents[1];
    const sentUnknownRecord = observed.resultEvents[2];
    const lateRecord = observed.resultEvents[3];
    if (
      recoveryEvent?.event.payload.source !== "recovery" ||
      unknownRecord?.event.payload.source !== "provider" ||
      sentUnknownRecord?.event.payload.source !== "provider" ||
      lateRecord?.event.payload.source !== "provider"
    ) {
      throw new Error("Expected recovery and provider observation events.");
    }
    expect(Date.parse(lateRecord.createdAt)).toBeGreaterThan(
      Date.parse(rateBoundaryRead.rateSelectionBasis.dispatchedAt),
    );
    expect(unknownRecord.event.payload.outcomeKind).toBe("outcome_unknown");
    expect(sentUnknownRecord.event.payload.outcomeKind).toBe("outcome_unknown");

    const providerObservation = lateRecord.event.payload.observation;
    const lateEvidence = readConversationRuntimeUsageEvidence({
      fixtureNamespace,
      receipt: observed.receipt,
      resultEvent: lateRecord,
    });
    expect(lateEvidence).toEqual({
      status: "observed",
      sourceEvent: {
        fixtureNamespace,
        operationId: fixture.operationId,
        graphId: issued.receipt.graphId,
        nodeId: fixture.registered.receipt.firstNode.nodeId,
        attemptId: issued.receipt.attemptId,
        admissionEventDigest: issued.receipt.eventDigest,
        sequence: 4,
        eventDigest: lateRecord.event.eventDigest,
        createdAt: lateRecord.createdAt,
      },
      provider: "openai",
      providerRequestId: providerObservation.providerRequestId,
      returnedModel: "gpt-5.6-sol",
      effectiveServiceTier: "default",
      outcome: "completed",
      purpose: "reply",
      modelProfileRevision: fixture.profile.profile.modelProfile.revision,
      observedAt: providerObservation.observedAt,
      usage: {
        inputTokens: 42,
        cachedInputTokens: 3,
        outputTokens: 8,
        reasoningTokens: 2,
        totalTokens: 50,
        cacheWriteTokens: 5,
        cacheWrite30mTokens: 2,
        cacheWrite12hTokens: 3,
        final: true,
      },
    });
    if (lateEvidence.status !== "observed") {
      throw new Error("Expected the late provider usage to be observed.");
    }

    const binding = usageBindingFor(fixture);
    const known = mapConversationRuntimeUsage({
      fixtureNamespace,
      receipt: observed.receipt,
      resultEvent: lateRecord,
      binding,
    });
    expect(known).toMatchObject({
      status: "known",
      sourceEvent: {
        fixtureNamespace,
        operationId: fixture.operationId,
        graphId: issued.receipt.graphId,
        nodeId: fixture.registered.receipt.firstNode.nodeId,
        attemptId: issued.receipt.attemptId,
        admissionEventDigest: issued.receipt.eventDigest,
        sequence: 4,
        eventDigest: lateRecord.event.eventDigest,
        createdAt: lateRecord.createdAt,
      },
      observation: {
        version: "1",
        provider: "openai",
        operationId: fixture.operationId,
        attemptId: issued.receipt.attemptId,
        sequence: 4,
        model: "gpt-5.6-sol",
        tier: "default",
        sourceAt: lateRecord.event.payload.observation.observedAt,
        final: true,
        classification: "delivered",
        rateVersion: "synthetic-rates-v1",
        input: 42,
        cachedRead: 3,
        cacheWrites: { "30m": 2, "12h": 3 },
        output: 8,
        reasoning: 2,
        total: 50,
        tools: {},
      },
      valuation: { status: "known", amount: fraction(124) },
    });
    if (known.status !== "known") return;

    const prepareObservations = (
      bindings: readonly {
        attemptId: string;
        classification: string;
        rateVersion: string | null;
        toolCounts?: Readonly<Record<string, number>>;
      }[],
    ) =>
      connection.database.transaction(
        (transaction) =>
          prepareConversationRuntimeOperationUsageObservationsUsing(
            transaction,
            operationScope,
            bindings,
          ),
        { isolationLevel: "repeatable read", accessMode: "read only" },
      );
    const observationBinding = {
      attemptId: issued.receipt.attemptId,
      classification: binding.classification,
      rateVersion: binding.rateVersion,
      toolCounts: binding.toolCounts,
    };
    const preparedObservations = await prepareObservations([
      observationBinding,
    ]);
    const expectedObserveEventId = contentFreeCanonicalDigest(
      "emorapy.wp13_usage_observe_event.v1",
      {
        fixtureNamespace,
        operationId: fixture.operationId,
        graphId: fixture.registered.receipt.graphId,
        nodeId: fixture.registered.receipt.firstNode.nodeId,
        attemptId: issued.receipt.attemptId,
        admissionEventDigest: issued.receipt.eventDigest,
        sequence: 4,
        eventDigest: lateRecord.event.eventDigest,
      },
    );
    expect(preparedObservations).toEqual({
      status: "verified",
      operationId: fixture.operationId,
      graphId: fixture.registered.receipt.graphId,
      publication: null,
      attempts: [
        {
          ordinal: 1,
          attemptId: issued.receipt.attemptId,
          outcome: {
            status: "prepared",
            sourceEvent: known.sourceEvent,
            command: {
              type: "observe",
              eventId: expectedObserveEventId,
              observation: known.observation,
            },
          },
        },
      ],
    });
    const unpublishedSettlementReadiness =
      await connection.database.transaction(
        (transaction) =>
          readConversationRuntimeReplyUsageSettlementReadinessUsing(
            transaction,
            operationScope,
            [observationBinding],
            [
              {
                eventId: expectedObserveEventId,
                observation: known.observation,
              },
            ],
          ),
        { isolationLevel: "repeatable read", accessMode: "read only" },
      );
    expect(unpublishedSettlementReadiness).toEqual({
      status: "pending",
      reason: "publication_missing",
    });
    const readonlyReadinessOnReadWrite = await connection.database.transaction(
      (transaction) =>
        readConversationRuntimeReplyUsageSettlementReadinessUsing(
          transaction,
          operationScope,
          [observationBinding],
          [
            {
              eventId: expectedObserveEventId,
              observation: known.observation,
            },
          ],
        ),
      { isolationLevel: "read committed", accessMode: "read write" },
    );
    expect(readonlyReadinessOnReadWrite).toEqual({ status: "unavailable" });
    const lockedReadinessOnReadOnly = await connection.database.transaction(
      (transaction) =>
        readConversationRuntimeReplyUsageSettlementReadinessForUpdateUsing(
          transaction,
          operationScope,
          [observationBinding],
          [
            {
              eventId: expectedObserveEventId,
              observation: known.observation,
            },
          ],
        ),
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );
    expect(lockedReadinessOnReadOnly).toEqual({ status: "unavailable" });
    const lockedUnpublishedSettlementReadiness =
      await connection.database.transaction(
        (transaction) =>
          readConversationRuntimeReplyUsageSettlementReadinessForUpdateUsing(
            transaction,
            operationScope,
            [observationBinding],
            [
              {
                eventId: expectedObserveEventId,
                observation: known.observation,
              },
            ],
          ),
        { isolationLevel: "read committed", accessMode: "read write" },
      );
    expect(lockedUnpublishedSettlementReadiness).toEqual({
      status: "pending",
      reason: "publication_missing",
    });
    expect(await prepareObservations([observationBinding])).toEqual(
      preparedObservations,
    );
    expect(
      await prepareObservations([observationBinding, observationBinding]),
    ).toEqual({ status: "invalid_input" });
    expect(
      await prepareObservations([
        { ...observationBinding, attemptId: randomUUID() },
      ]),
    ).toEqual({ status: "invalid_input" });
    expect(await prepareObservations([])).toEqual({
      status: "verified",
      operationId: fixture.operationId,
      graphId: fixture.registered.receipt.graphId,
      publication: null,
      attempts: [
        {
          ordinal: 1,
          attemptId: issued.receipt.attemptId,
          outcome: { status: "pending", reason: "missing_binding" },
        },
      ],
    });

    const normalizedWithoutRateCard = normalizeConversationRuntimeObservedUsage(
      lateEvidence,
      {
        classification: binding.classification,
        rateVersion: binding.rateVersion,
        toolCounts: binding.toolCounts,
      },
    );
    expect(normalizedWithoutRateCard.status).toBe("normalized");
    if (normalizedWithoutRateCard.status !== "normalized") return;
    expect(normalizedWithoutRateCard.normalized).toEqual({
      observation: known.observation,
      status: "complete",
      reasons: [],
      quantities: {
        input: 34,
        cachedRead: 3,
        "cacheWrite:30m": 2,
        "cacheWrite:12h": 3,
        output: 8,
      },
    });
    const normalizedWithoutConfirmedVersion =
      normalizeConversationRuntimeObservedUsage(lateEvidence, {
        classification: binding.classification,
        rateVersion: null,
        toolCounts: binding.toolCounts,
      });
    expect(normalizedWithoutConfirmedVersion).toEqual({
      status: "pending",
      reason: "missing_rate_binding",
      sourceEvent: lateEvidence.sourceEvent,
    });
    expect(normalizedWithoutConfirmedVersion).not.toHaveProperty("observation");

    const recoveryProjection = mapConversationRuntimeUsage({
      fixtureNamespace,
      receipt: observed.receipt,
      resultEvent: recoveryEvent,
      binding,
    });
    expect(recoveryProjection).toMatchObject({
      status: "pending",
      reason: "recovery_without_result",
      sourceEvent: {
        sequence: 1,
        eventDigest: recoveryEvent.event.eventDigest,
      },
    });
    const recoveryEvidence = readConversationRuntimeUsageEvidence({
      fixtureNamespace,
      receipt: observed.receipt,
      resultEvent: recoveryEvent,
    });
    expect(recoveryEvidence).toEqual({
      status: "pending",
      reason: "recovery_without_result",
      sourceEvent: {
        fixtureNamespace,
        operationId: fixture.operationId,
        graphId: issued.receipt.graphId,
        nodeId: fixture.registered.receipt.firstNode.nodeId,
        attemptId: issued.receipt.attemptId,
        admissionEventDigest: issued.receipt.eventDigest,
        sequence: 1,
        eventDigest: recoveryEvent.event.eventDigest,
        createdAt: recoveryEvent.createdAt,
      },
    });
    expect(
      mapConversationRuntimeUsage({
        fixtureNamespace,
        receipt: observed.receipt,
        resultEvent: unknownRecord,
        binding,
      }),
    ).toMatchObject({
      status: "pending",
      reason: "send_state_unresolved",
      sourceEvent: {
        sequence: 2,
        eventDigest: unknownRecord.event.eventDigest,
      },
    });
    expect(
      mapConversationRuntimeUsage({
        fixtureNamespace,
        receipt: observed.receipt,
        resultEvent: sentUnknownRecord,
        binding,
      }),
    ).toMatchObject({ status: "pending", reason: "provider_outcome_unknown" });
    for (const [record, reason] of [
      [unknownRecord, "send_state_unresolved"],
      [sentUnknownRecord, "provider_outcome_unknown"],
    ] as const) {
      const evidence = readConversationRuntimeUsageEvidence({
        fixtureNamespace,
        receipt: observed.receipt,
        resultEvent: record,
      });
      expect(evidence).toMatchObject({ status: "pending", reason });
      expect(evidence).not.toHaveProperty("usage");
    }
    expect(
      mapConversationRuntimeUsage({
        fixtureNamespace: `${fixtureNamespace}-wrong`,
        receipt: observed.receipt,
        resultEvent: lateRecord,
        binding,
      }),
    ).toEqual({ status: "invalid_scope", reason: "event_scope_mismatch" });
    expect(
      readConversationRuntimeUsageEvidence({
        fixtureNamespace: `${fixtureNamespace}-wrong`,
        receipt: observed.receipt,
        resultEvent: lateRecord,
      }),
    ).toEqual({ status: "invalid_scope", reason: "event_scope_mismatch" });
    expect(
      mapConversationRuntimeUsage({
        fixtureNamespace,
        receipt: observed.receipt,
        resultEvent: lateRecord,
      }),
    ).toMatchObject({ status: "pending", reason: "missing_binding" });
    const bindingWithoutRate = { ...binding, rateCard: undefined };
    expect(
      mapConversationRuntimeUsage({
        fixtureNamespace,
        receipt: observed.receipt,
        resultEvent: lateRecord,
        binding: bindingWithoutRate,
      }),
    ).toMatchObject({ status: "pending", reason: "missing_rate" });

    const providerPayload = lateRecord.event.payload;
    if (providerPayload.source !== "provider") {
      throw new Error(
        "Expected a provider payload for mapper boundary checks.",
      );
    }
    const notSentPayload = {
      ...providerPayload,
      outcomeKind: "not_sent" as const,
      reason: "pre_aborted" as const,
      observation: {
        ...providerPayload.observation,
        sendState: "not_sent" as const,
        outcome: "failed_known" as const,
        usage: {
          ...providerPayload.observation.usage,
          inputTokens: null,
          cachedInputTokens: null,
          outputTokens: null,
          reasoningTokens: null,
          totalTokens: null,
          cacheWriteTokens: null,
          cacheWrite30mTokens: null,
          cacheWrite12hTokens: null,
        },
      },
    };
    const notSentEventDigest = contentFreeCanonicalDigest(
      "emorapy.ecr_runtime_attempt_event.v1",
      { kind: "result", payload: notSentPayload },
    );
    const notSentRecord = {
      ...lateRecord,
      event: conversationRuntimeAttemptResultEventSchema.parse({
        ...lateRecord.event,
        payload: notSentPayload,
        eventDigest: notSentEventDigest,
      }),
    };
    const notSentEvidence = readConversationRuntimeUsageEvidence({
      fixtureNamespace,
      receipt: observed.receipt,
      resultEvent: notSentRecord,
    });
    expect(notSentEvidence).toEqual({
      status: "not_sent",
      reason: "pre_aborted",
      sourceEvent: {
        fixtureNamespace,
        operationId: fixture.operationId,
        graphId: issued.receipt.graphId,
        nodeId: fixture.registered.receipt.firstNode.nodeId,
        attemptId: issued.receipt.attemptId,
        admissionEventDigest: issued.receipt.eventDigest,
        sequence: 4,
        eventDigest: notSentEventDigest,
        createdAt: lateRecord.createdAt,
      },
    });
    expect(
      mapConversationRuntimeUsage({
        fixtureNamespace,
        receipt: observed.receipt,
        resultEvent: notSentRecord,
      }),
    ).toEqual(notSentEvidence);

    const withObservation = (
      observation: typeof providerPayload.observation,
    ) => {
      const payload = { ...providerPayload, observation };
      const eventDigest = contentFreeCanonicalDigest(
        "emorapy.ecr_runtime_attempt_event.v1",
        { kind: "result", payload },
      );
      return {
        ...lateRecord,
        event: conversationRuntimeAttemptResultEventSchema.parse({
          ...lateRecord.event,
          payload,
          eventDigest,
        }),
      };
    };
    const nonfinalRecord = withObservation({
      ...providerPayload.observation,
      usage: { ...providerPayload.observation.usage, final: false },
    });
    const foreignSnapshotRecord = withObservation({
      ...providerPayload.observation,
      snapshotId: randomUUID(),
    });
    expect(
      mapConversationRuntimeUsage({
        fixtureNamespace,
        receipt: observed.receipt,
        resultEvent: foreignSnapshotRecord,
        binding,
      }),
    ).toEqual({
      status: "invalid_scope",
      reason: "observation_scope_mismatch",
    });
    expect(
      mapConversationRuntimeUsage({
        fixtureNamespace,
        receipt: observed.receipt,
        resultEvent: nonfinalRecord,
        binding,
      }),
    ).toMatchObject({ status: "pending", reason: "nonfinal_usage" });
    const missingTierRecord = withObservation({
      ...providerPayload.observation,
      effectiveServiceTier: null,
    });
    expect(
      mapConversationRuntimeUsage({
        fixtureNamespace,
        receipt: observed.receipt,
        resultEvent: missingTierRecord,
        binding,
      }),
    ).toMatchObject({ status: "pending", reason: "missing_tier" });
    const contradictoryTtlRecord = withObservation({
      ...providerPayload.observation,
      usage: {
        ...providerPayload.observation.usage,
        cacheWrite30mTokens: 1,
      },
    });
    expect(
      mapConversationRuntimeUsage({
        fixtureNamespace,
        receipt: observed.receipt,
        resultEvent: contradictoryTtlRecord,
        binding,
      }),
    ).toMatchObject({ status: "pending", reason: "cache_write_ttl_mismatch" });

    const replayedLate = await issued.finish(outcome);
    expect(replayedLate).toMatchObject({
      status: "replayed",
      disposition: "late_observation",
      event: { sequence: 4, kind: "observation" },
    });
    if (
      replayedLate.status !== "replayed" ||
      replayedLate.disposition !== "late_observation"
    ) {
      throw new Error(
        "Expected replay to reuse the persisted late observation.",
      );
    }
    expect(replayedLate.event.eventDigest).toBe(late.event.eventDigest);
    const operationAfterReplay = await connection.database.transaction(
      (transaction) =>
        readConversationRuntimeOperationUsageUsing(transaction, operationScope),
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );
    expect(operationAfterReplay).toEqual(operationSnapshot);
    const sameFactOutcome = {
      ...outcome,
      observation: {
        ...outcome.observation,
        observedAt: "2026-11-09T12:00:01.000Z",
      },
    };
    const sameFactObservation = await issued.finish(sameFactOutcome);
    expect(sameFactObservation).toMatchObject({
      status: "recorded",
      disposition: "late_observation",
      event: { sequence: 5, kind: "observation" },
    });
    if (
      sameFactObservation.status !== "recorded" ||
      sameFactObservation.disposition !== "late_observation"
    ) {
      throw new Error(
        "Expected the distinct same-fact observation to persist.",
      );
    }
    expect(sameFactObservation.event.eventDigest).not.toBe(
      late.event.eventDigest,
    );
    const reread = await connection.database.transaction(
      async (transaction) => {
        await transaction.execute(
          sql`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ`,
        );
        return readConversationRuntimeAttemptWithEventsUsing(transaction, {
          fixtureNamespace,
          operationId: fixture.operationId,
          nodeId: fixture.registered.receipt.firstNode.nodeId,
        });
      },
    );
    expect(reread.status).toBe("found");
    if (reread.status !== "found") return;
    expect(reread.receipt.firstTerminal).toEqual(
      observed.receipt.firstTerminal,
    );
    expect(reread.resultEvents.map(({ event }) => event.eventDigest)).toEqual([
      ...observed.resultEvents.map(({ event }) => event.eventDigest),
      sameFactObservation.event.eventDigest,
    ]);
    expect(reread.resultEvents.map(({ event }) => event.sequence)).toEqual([
      1, 2, 3, 4, 5,
    ]);
    const rereadLate = reread.resultEvents[3];
    if (rereadLate?.event.payload.source !== "provider") {
      throw new Error("Expected the provider observation after replay.");
    }
    expect(
      mapConversationRuntimeUsage({
        fixtureNamespace,
        receipt: reread.receipt,
        resultEvent: rereadLate,
        binding,
      }),
    ).toEqual(known);
    const sameFactRecord = reread.resultEvents[4];
    if (sameFactRecord?.event.payload.source !== "provider") {
      throw new Error("Expected the second same-fact provider observation.");
    }
    const observationSelectionBinding = {
      classification: binding.classification,
      rateVersion: binding.rateVersion,
      toolCounts: binding.toolCounts,
    };
    expect(
      selectConversationRuntimeUsageObservation({
        fixtureNamespace,
        receipt: reread.receipt,
        resultEvents: reread.resultEvents.slice(0, 3),
        binding: observationSelectionBinding,
      }),
    ).toEqual({ status: "pending", reason: "final_evidence_unavailable" });
    expect(
      selectConversationRuntimeUsageObservation({
        fixtureNamespace: `${fixtureNamespace}-wrong`,
        receipt: reread.receipt,
        resultEvents: reread.resultEvents,
        binding: observationSelectionBinding,
      }),
    ).toEqual({ status: "pending", reason: "event_scope_mismatch" });
    expect(
      selectConversationRuntimeUsageObservation({
        fixtureNamespace,
        receipt: reread.receipt,
        resultEvents: reread.resultEvents,
        binding: observationSelectionBinding,
      }),
    ).toEqual({
      status: "ready",
      kind: "usage",
      sourceEvent: known.sourceEvent,
      observation: known.observation,
    });
    expect(await prepareObservations([observationBinding])).toEqual(
      preparedObservations,
    );
    const sameFactProjection = mapConversationRuntimeUsage({
      fixtureNamespace,
      receipt: reread.receipt,
      resultEvent: sameFactRecord,
      binding,
    });
    expect(sameFactProjection).toMatchObject({
      status: "known",
      sourceEvent: { sequence: 5 },
      valuation: { status: "known", amount: fraction(124) },
    });
    if (sameFactProjection.status !== "known" || known.status !== "known") {
      throw new Error("Expected both same-fact projections to be known.");
    }
    expect(sameFactProjection.observation.requestId).toBe(
      known.observation.requestId,
    );

    const oldRateBase = usageBindingFor(fixture, fraction(1, 1_000)).rateCard;
    const newRateBase = usageBindingFor(
      rateBoundaryFixture,
      fraction(8),
    ).rateCard;
    if (!oldRateBase || !newRateBase) {
      throw new Error("Expected synthetic rate cards for both projects.");
    }
    const oldRateCard: RateCard = {
      ...oldRateBase,
      version: "synthetic-rates-v2-old",
    };
    const settlementBinding = usageBindingFor(fixture, fraction(1, 1_000));
    const newRateCard: RateCard = {
      ...newRateBase,
      version: "synthetic-rates-v2-new",
    };
    const rateCatalog = [
      {
        projectKeyDigest: fixture.profile.profile.projectKeyDigest,
        costPolicyRef: fixture.profile.profile.costPolicyRef,
        validFrom: "2020-01-01T00:00:00.000Z",
        validTo: rateBoundaryRead.rateSelectionBasis.dispatchedAt,
        rateCard: oldRateCard,
      },
      {
        projectKeyDigest: rateBoundaryFixture.profile.profile.projectKeyDigest,
        costPolicyRef: rateBoundaryFixture.profile.profile.costPolicyRef,
        validFrom: rateBoundaryRead.rateSelectionBasis.dispatchedAt,
        validTo: null,
        rateCard: newRateCard,
      },
    ] as const;
    expect(rateBoundaryFixture.profile.profile.projectKeyDigest).toBe(
      fixture.profile.profile.projectKeyDigest,
    );
    expect(rateBoundaryFixture.profile.profile.costPolicyRef).toEqual(
      fixture.profile.profile.costPolicyRef,
    );
    const wrongProjectCatalog = rateCatalog.map((entry) => ({
      ...entry,
      projectKeyDigest: digest("synthetic-wrong-project-rate-catalog"),
    }));
    const wrongCostPolicyCatalog = rateCatalog.map((entry) => ({
      ...entry,
      costPolicyRef: {
        ...entry.costPolicyRef,
        digest: digest("synthetic-wrong-cost-policy-rate-catalog"),
      },
    }));
    const ambiguousCatalog = [...rateCatalog, { ...rateCatalog[0] }] as const;
    const conflictingVersionCatalog = [
      ...rateCatalog,
      {
        ...rateCatalog[0],
        rateCard: {
          ...oldRateCard,
          nanoUsd: {
            ...oldRateCard.nanoUsd,
            output: fraction(2),
          },
        },
      },
    ] as const;
    const rotatedEnvironment = {
      ...budget.budgetEnvironment,
      hashSecret: `synthetic-wp13-rotated-${randomUUID()}-budget-secret`,
    };
    const rotatedRepository = createModelBudgetRepository({
      database: connection.database,
      environment: rotatedEnvironment,
    });
    const settlementInput = {
      database: connection.database,
      fixtureNamespace,
      operationId: fixture.operationId,
      nodeId: fixture.registered.receipt.firstNode.nodeId,
      modelBudgetRepository: rotatedRepository,
      rateCatalog,
    };
    await expect(
      settleConversationRuntimeModelBudgetAttempt({
        ...settlementInput,
        rateCatalog: wrongProjectCatalog,
      }),
    ).resolves.toMatchObject({ status: "pending" });
    await expect(
      settleConversationRuntimeModelBudgetAttempt({
        ...settlementInput,
        rateCatalog: wrongCostPolicyCatalog,
      }),
    ).resolves.toMatchObject({ status: "pending" });
    await expect(
      settleConversationRuntimeModelBudgetAttempt({
        ...settlementInput,
        rateCatalog: ambiguousCatalog,
      }),
    ).resolves.toMatchObject({ status: "pending" });
    await expect(
      settleConversationRuntimeModelBudgetAttempt({
        ...settlementInput,
        rateCatalog: conflictingVersionCatalog,
      }),
    ).resolves.toMatchObject({ status: "pending" });
    const [unsettledBinding] = await connection.database
      .select()
      .from(runtimeModelBudgetAttemptBindings)
      .where(
        eq(
          runtimeModelBudgetAttemptBindings.attemptId,
          issued.receipt.attemptId,
        ),
      );
    expect(unsettledBinding?.settlementEvidence).toBeNull();
    const [unsettledDecision] = await connection.database
      .select()
      .from(runtimeModelBudgetDecisions)
      .where(eq(runtimeModelBudgetDecisions.operationId, fixture.operationId));
    expect(unsettledDecision?.state).toBe("reserved");
    const [settlement, concurrentSettlement] = await Promise.all([
      settleConversationRuntimeModelBudgetAttempt(settlementInput),
      settleConversationRuntimeModelBudgetAttempt(settlementInput),
    ]);
    expect([settlement.status, concurrentSettlement.status].sort()).toEqual([
      "replayed",
      "settled",
    ]);
    if (
      (settlement.status !== "settled" && settlement.status !== "replayed") ||
      (concurrentSettlement.status !== "settled" &&
        concurrentSettlement.status !== "replayed")
    ) {
      throw new Error("Expected concurrent settlement to finish or replay.");
    }
    expect(settlement.actualNanoUsd).toBe(93);
    expect(concurrentSettlement.actualNanoUsd).toBe(93);
    await expect(
      settleConversationRuntimeModelBudgetAttempt(settlementInput),
    ).resolves.toMatchObject({ status: "replayed", actualNanoUsd: 93 });

    const rateBoundarySettlement =
      await settleConversationRuntimeModelBudgetAttempt({
        database: connection.database,
        fixtureNamespace,
        operationId: rateBoundaryFixture.operationId,
        nodeId: rateBoundaryFixture.registered.receipt.firstNode.nodeId,
        modelBudgetRepository: rateBoundaryBudget.modelBudgetRepository,
        rateCatalog,
      });
    expect(rateBoundarySettlement).toEqual({
      status: "settled",
      actualNanoUsd: 156,
    });

    const [settledDecision] = await connection.database
      .select()
      .from(runtimeModelBudgetDecisions)
      .where(eq(runtimeModelBudgetDecisions.operationId, fixture.operationId));
    const [settledBinding] = await connection.database
      .select()
      .from(runtimeModelBudgetAttemptBindings)
      .where(
        eq(
          runtimeModelBudgetAttemptBindings.attemptId,
          issued.receipt.attemptId,
        ),
      );
    const settledCounters = await connection.database
      .select()
      .from(runtimeModelBudgetCounters)
      .where(
        eq(
          runtimeModelBudgetCounters.environmentName,
          budget.budgetEnvironment.environmentName,
        ),
      );
    expect(settledDecision).toMatchObject({
      state: "settled",
      reservedNanoUsd: 50_000,
      settledNanoUsd: 93,
    });
    const {
      provider,
      requestId,
      model,
      tier,
      input,
      cachedRead,
      cacheWrites,
      output,
      reasoning,
      total,
      tools,
    } = known.observation;
    if (
      requestId === null ||
      model === null ||
      tier === null ||
      input === null ||
      cachedRead === null ||
      cacheWrites === null ||
      output === null ||
      reasoning === null ||
      total === null ||
      tools === null
    ) {
      throw new Error(
        "Expected complete normalized Usage facts for settlement.",
      );
    }
    const rateCardDigest = contentFreeCanonicalDigest(
      "emorapy.wp13_native_rate_card.v1",
      oldRateCard,
    );
    const providerFactDigest = contentFreeCanonicalDigest(
      "emorapy.wp13_native_usage_fact.v1",
      {
        provider,
        requestId,
        model,
        tier,
        classification: "provider_usage",
        rateVersion: oldRateCard.version,
        rateCardDigest,
        input,
        cachedRead,
        cacheWrites,
        output,
        reasoning,
        total,
        tools,
        exactNanoUsd: fraction(11_501, 125),
      },
    );
    expect(settledBinding?.settlementEvidence).toMatchObject({
      schemaVersion: "native_model_budget_settlement/1",
      kind: "usage",
      sourceEvent: {
        sequence: 4,
        eventDigest: lateRecord.event.eventDigest,
      },
      rateVersion: "synthetic-rates-v2-old",
      rateCardDigest: contentFreeCanonicalDigest(
        "emorapy.wp13_native_rate_card.v1",
        oldRateCard,
      ),
      providerFactDigest,
      exactNanoUsd: fraction(11_501, 125),
    });
    const [rateBoundaryBinding] = await connection.database
      .select()
      .from(runtimeModelBudgetAttemptBindings)
      .where(
        eq(
          runtimeModelBudgetAttemptBindings.attemptId,
          rateBoundaryIssued.receipt.attemptId,
        ),
      );
    expect(rateBoundaryBinding?.settlementEvidence).toMatchObject({
      kind: "usage",
      rateVersion: "synthetic-rates-v2-new",
      rateCardDigest: contentFreeCanonicalDigest(
        "emorapy.wp13_native_rate_card.v1",
        newRateCard,
      ),
    });
    expect(settledCounters).toHaveLength(5);
    expect(
      settledCounters
        .filter(({ boundary }) => boundary !== "environment_spend_day")
        .map(({ usedUnits }) => usedUnits),
    ).toEqual([1, 1, 1, 1]);
    const storedSpend = settledCounters.find(
      ({ boundary }) => boundary === "environment_spend_day",
    );
    expect(storedSpend?.usedUnits).toBe(93);
    expect(storedSpend?.scopeHash).toBe(settledBinding?.spendScopeHash);

    const conflictingOutcome = {
      ...outcome,
      observation: {
        ...outcome.observation,
        usage: {
          ...outcome.observation.usage,
          outputTokens: 9,
          totalTokens: 51,
        },
      },
    };
    const conflictingLate = await issued.finish(conflictingOutcome);
    expect(conflictingLate).toMatchObject({
      status: "recorded",
      disposition: "late_observation",
      event: { sequence: 6, kind: "observation" },
    });
    const conflictRead = await connection.database.transaction(
      async (transaction) =>
        readConversationRuntimeAttemptWithEventsUsing(transaction, {
          fixtureNamespace,
          operationId: fixture.operationId,
          nodeId: fixture.registered.receipt.firstNode.nodeId,
        }),
    );
    expect(conflictRead.status).toBe("found");
    if (conflictRead.status !== "found") return;
    expect(
      conflictRead.resultEvents.map(({ event }) => event.sequence),
    ).toEqual([1, 2, 3, 4, 5, 6]);
    const conflictingRecord = conflictRead.resultEvents[5];
    if (conflictingRecord?.event.payload.source !== "provider") {
      throw new Error("Expected the second provider usage observation.");
    }
    expect(
      selectConversationRuntimeUsageObservation({
        fixtureNamespace,
        receipt: conflictRead.receipt,
        resultEvents: conflictRead.resultEvents,
        binding: observationSelectionBinding,
      }),
    ).toEqual({ status: "conflict" });
    expect(await prepareObservations([observationBinding])).toMatchObject({
      status: "verified",
      attempts: [
        {
          ordinal: 1,
          attemptId: issued.receipt.attemptId,
          outcome: { status: "conflict" },
        },
      ],
    });
    const conflictingProjection = mapConversationRuntimeUsage({
      fixtureNamespace,
      receipt: conflictRead.receipt,
      resultEvent: conflictingRecord,
      binding: settlementBinding,
    });
    expect(conflictingProjection).toMatchObject({
      status: "known",
      valuation: { status: "known", amount: fraction(92_009, 1_000) },
    });
    const settledProjection = mapConversationRuntimeUsage({
      fixtureNamespace,
      receipt: conflictRead.receipt,
      resultEvent: conflictRead.resultEvents[3]!,
      binding: settlementBinding,
    });
    expect(settledProjection).toMatchObject({
      status: "known",
      valuation: { status: "known", amount: fraction(11_501, 125) },
    });
    if (
      conflictingProjection.status !== "known" ||
      settledProjection.status !== "known"
    ) {
      throw new Error("Expected both conflicting usage observations to value.");
    }
    const roundedAmount = (value: { n: string; d: string }) =>
      Number((BigInt(value.n) + BigInt(value.d) - 1n) / BigInt(value.d));
    expect(roundedAmount(conflictingProjection.valuation.amount)).toBe(93);
    expect(roundedAmount(settledProjection.valuation.amount)).toBe(93);
    expect(conflictingProjection).not.toEqual(settledProjection);
    await expect(
      settleConversationRuntimeModelBudgetAttempt(settlementInput),
    ).resolves.toEqual({ status: "conflict" });
    const [decisionAfterConflict] = await connection.database
      .select()
      .from(runtimeModelBudgetDecisions)
      .where(eq(runtimeModelBudgetDecisions.operationId, fixture.operationId));
    const [bindingAfterConflict] = await connection.database
      .select()
      .from(runtimeModelBudgetAttemptBindings)
      .where(
        eq(
          runtimeModelBudgetAttemptBindings.attemptId,
          issued.receipt.attemptId,
        ),
      );
    const [spendAfterConflict] = await connection.database
      .select()
      .from(runtimeModelBudgetCounters)
      .where(
        and(
          eq(
            runtimeModelBudgetCounters.environmentName,
            budget.budgetEnvironment.environmentName,
          ),
          eq(runtimeModelBudgetCounters.boundary, "environment_spend_day"),
        ),
      );
    expect(decisionAfterConflict?.settledNanoUsd).toBe(93);
    expect(bindingAfterConflict?.settlementEvidence).toEqual(
      settledBinding?.settlementEvidence,
    );
    expect(spendAfterConflict?.usedUnits).toBe(93);
    expect(fixture.fetch).toHaveBeenCalledTimes(1);
  });

  it("serializes and resumes native budget settlement sweep checkpoints", async () => {
    const result = await connection.database.execute<{
      relation: string | null;
    }>(
      sql`select to_regclass('public.runtime_model_budget_settlement_checkpoints')::text as relation`,
    );

    expect(result.rows[0]?.relation).toBe(
      "runtime_model_budget_settlement_checkpoints",
    );

    const secondConnection = createDatabaseConnection(environment);
    const firstClient = await connection.pool.connect();
    const secondClient = await secondConnection.pool.connect();
    const fixtureNamespace = `wp13-ckpt-${randomUUID().replaceAll("-", "").slice(0, 12)}`;
    const environmentName = `wp13-ckpt-${randomUUID().replaceAll("-", "").slice(0, 12)}`;
    const input: ModelBudgetSettlementCheckpointInput = {
      fixtureNamespace,
      profileVersion: "standalone_alpha_v1",
      environmentName,
      catalogDigest: "a".repeat(64),
    };
    const otherScope = {
      ...input,
      environmentName: `${environmentName}-other`,
    };
    const firstCursor = "10000000-0000-4000-8000-000000000000";
    const earlierCursor = "0f000000-0000-4000-8000-000000000000";
    const changedDigestInput = { ...input, catalogDigest: "b".repeat(64) };
    const handles = new Map<
      ModelBudgetSettlementCheckpointHandle,
      typeof firstClient | typeof secondClient
    >();
    const open = async (
      client: typeof firstClient | typeof secondClient,
      scope: ModelBudgetSettlementCheckpointInput,
    ) => {
      const opened = await openModelBudgetSettlementCheckpointUsing(
        client,
        scope,
      );
      if (opened.status === "acquired") handles.set(opened.handle, client);
      return opened;
    };
    const release = async (handle: ModelBudgetSettlementCheckpointHandle) => {
      const released =
        await releaseModelBudgetSettlementCheckpointUsing(handle);
      expect(released).toEqual({ status: "released" });
      handles.delete(handle);
    };

    try {
      const [first, sameClientOpen] = await Promise.all([
        open(firstClient, input),
        open(firstClient, input),
      ]);
      expect(first).toMatchObject({ status: "acquired", afterAttemptId: null });
      if (first.status !== "acquired") return;

      expect(sameClientOpen).toEqual({ status: "busy" });
      expect(await open(secondClient, input)).toEqual({ status: "busy" });
      const isolated = await open(secondClient, otherScope);
      expect(isolated).toMatchObject({
        status: "acquired",
        afterAttemptId: null,
      });
      if (isolated.status !== "acquired") return;

      expect(
        await saveModelBudgetSettlementCheckpointUsing(
          first.handle,
          "not-a-uuid",
        ),
      ).toEqual({ status: "invalid_input" });
      expect(
        await saveModelBudgetSettlementCheckpointUsing(
          first.handle,
          firstCursor,
        ),
      ).toEqual({ status: "saved", afterAttemptId: firstCursor });
      expect(
        await saveModelBudgetSettlementCheckpointUsing(
          first.handle,
          earlierCursor,
        ),
      ).toEqual({ status: "cursor_not_advancing" });
      const nextCursor = "20000000-0000-4000-8000-000000000000";
      const inFlightSave = saveModelBudgetSettlementCheckpointUsing(
        first.handle,
        nextCursor,
      );
      const overlappingSave = saveModelBudgetSettlementCheckpointUsing(
        first.handle,
        "30000000-0000-4000-8000-000000000000",
      );
      const releaseDuringSave = releaseModelBudgetSettlementCheckpointUsing(
        first.handle,
      );
      const [inFlightResult, overlappingResult, releaseResult] =
        await Promise.all([inFlightSave, overlappingSave, releaseDuringSave]);
      expect(inFlightResult).toEqual({
        status: "saved",
        afterAttemptId: nextCursor,
      });
      expect(overlappingResult).toEqual({ status: "busy" });
      expect(releaseResult).toEqual({ status: "released" });
      handles.delete(first.handle);
      expect(
        await saveModelBudgetSettlementCheckpointUsing(
          first.handle,
          "20000000-0000-4000-8000-000000000000",
        ),
      ).toEqual({ status: "stale_handle" });

      const resumed = await open(secondClient, input);
      expect(resumed).toMatchObject({
        status: "acquired",
        afterAttemptId: nextCursor,
      });
      if (resumed.status !== "acquired") return;
      await release(resumed.handle);

      const newCatalog = await open(secondClient, changedDigestInput);
      expect(newCatalog).toMatchObject({
        status: "acquired",
        afterAttemptId: null,
      });
      if (newCatalog.status !== "acquired") return;
      expect(
        await saveModelBudgetSettlementCheckpointUsing(
          newCatalog.handle,
          earlierCursor,
        ),
      ).toEqual({ status: "saved", afterAttemptId: earlierCursor });
      await release(newCatalog.handle);

      const restarted = await open(secondClient, changedDigestInput);
      expect(restarted).toMatchObject({
        status: "acquired",
        afterAttemptId: earlierCursor,
      });
      if (restarted.status !== "acquired") return;
      expect(
        await saveModelBudgetSettlementCheckpointUsing(restarted.handle, null),
      ).toEqual({ status: "saved", afterAttemptId: null });
      await release(restarted.handle);

      const cleared = await open(secondClient, changedDigestInput);
      expect(cleared).toMatchObject({
        status: "acquired",
        afterAttemptId: null,
      });
      if (cleared.status === "acquired") await release(cleared.handle);
      await release(isolated.handle);
    } finally {
      for (const handle of handles.keys()) {
        await releaseModelBudgetSettlementCheckpointUsing(handle);
      }
      firstClient.release();
      secondClient.release();
      await secondConnection.close();
    }
  });

  it("pages native budget settlement candidates without blocking later attempts", async () => {
    const fixtureNamespace = `wp13-rate-cli-${randomUUID()}`;
    const otherFixtureNamespace = `${fixtureNamespace}-other`;
    const project = "proj_synthetic_wp13_rate_batch";
    const budgetEnvironment = {
      profileId: "standalone_alpha_v1" as const,
      environmentName: `wp13-batch-${randomUUID().replaceAll("-", "").slice(0, 12)}`,
      hashSecret: `synthetic-wp13-${randomUUID()}-budget-secret`,
    };
    const modelBudgetRepository = createModelBudgetRepository({
      database: connection.database,
      environment: budgetEnvironment,
    });
    const otherBudgetEnvironment = {
      ...budgetEnvironment,
      environmentName: `wp13-other-${randomUUID().replaceAll("-", "").slice(0, 12)}`,
      hashSecret: `synthetic-wp13-${randomUUID()}-other-budget-secret`,
    };
    const otherModelBudgetRepository = createModelBudgetRepository({
      database: connection.database,
      environment: otherBudgetEnvironment,
    });
    const successfulTieredResponse = {
      ...successfulResponse("gpt-5.6-sol"),
      service_tier: "default",
    };
    const createBatchFixture = (
      namespace: string,
      availabilityGate?: typeof providerAvailabilityGates.$inferSelect,
    ) =>
      createAdmissionFixture(connection, environment, namespace, {
        responseBody: successfulTieredResponse,
        project,
        ...(availabilityGate === undefined ? {} : { availabilityGate }),
      });
    const availabilityFixture = await createAdmissionFixture(
      connection,
      environment,
      fixtureNamespace,
      { responseBody: successfulTieredResponse, project },
    );
    const fixtures = [
      availabilityFixture,
      await createBatchFixture(
        fixtureNamespace,
        availabilityFixture.availability,
      ),
      await createBatchFixture(
        fixtureNamespace,
        availabilityFixture.availability,
      ),
      await createBatchFixture(
        fixtureNamespace,
        availabilityFixture.availability,
      ),
      await createBatchFixture(
        fixtureNamespace,
        availabilityFixture.availability,
      ),
      await createBatchFixture(
        fixtureNamespace,
        availabilityFixture.availability,
      ),
      await createBatchFixture(otherFixtureNamespace),
    ];
    const [
      firstFixture,
      secondFixture,
      thirdFixture,
      lateFixture,
      noResultFixture,
      preSettledFixture,
      otherNamespaceFixture,
    ] = fixtures;
    if (
      !firstFixture ||
      !secondFixture ||
      !thirdFixture ||
      !lateFixture ||
      !noResultFixture ||
      !preSettledFixture ||
      !otherNamespaceFixture
    ) {
      throw new Error("Expected all native budget batch fixtures.");
    }
    const otherBudgetFixture = await createBatchFixture(
      fixtureNamespace,
      availabilityFixture.availability,
    );
    const checkpointFixture = await createBatchFixture(
      fixtureNamespace,
      availabilityFixture.availability,
    );
    const managedFixture = await createBatchFixture(
      otherFixtureNamespace,
      otherNamespaceFixture.availability,
    );

    const begin = async (
      fixture: AdmissionFixture,
      repository = modelBudgetRepository,
    ) => {
      const beginInput = fixture.makeBeginInput();
      const authorize = beginInput.authorizeWithin;
      return fixture.attemptService.beginDispatch({
        ...beginInput,
        authorizeWithin: async (
          transaction: ConversationRuntimeTransaction,
          identity: ConversationRuntimeAuthorizeIdentity,
        ) => {
          const authorization = await authorize(transaction, identity);
          if (authorization.status !== "authorized") return authorization;
          const reservation = await repository.reserveAttemptWithin(
            transaction,
            {
              operationId: identity.operationId,
              attemptNumber: fixture.registered.receipt.firstNode.ordinal,
              principalScope: fixture.fixtureNamespace,
              reservedNanoUsd: 50_000,
            },
          );
          if (reservation.status !== "reserved") return { status: "denied" };
          return {
            ...authorization,
            modelBudgetReservation: reservation.binding,
          };
        },
      });
    };
    const issued: ConversationRuntimeAttemptServiceResult[] = [];
    for (const fixture of fixtures) issued.push(await begin(fixture));
    const [
      firstIssued,
      secondIssued,
      thirdIssued,
      lateIssued,
      noResultIssued,
      preSettledIssued,
      otherNamespaceIssued,
    ] = issued;
    if (
      firstIssued?.status !== "issued" ||
      secondIssued?.status !== "issued" ||
      thirdIssued?.status !== "issued" ||
      lateIssued?.status !== "issued" ||
      noResultIssued?.status !== "issued" ||
      preSettledIssued?.status !== "issued" ||
      otherNamespaceIssued?.status !== "issued"
    ) {
      throw new Error("Expected all native budget attempts to be issued.");
    }
    const otherBudgetIssued = await begin(
      otherBudgetFixture,
      otherModelBudgetRepository,
    );
    if (otherBudgetIssued.status !== "issued") {
      throw new Error("Expected the other budget scope attempt to be issued.");
    }
    const checkpointIssued = await begin(
      checkpointFixture,
      otherModelBudgetRepository,
    );
    if (checkpointIssued.status !== "issued") {
      throw new Error("Expected the checkpoint scope attempt to be issued.");
    }
    const managedIssued = await begin(managedFixture);
    if (managedIssued.status !== "issued") {
      throw new Error("Expected the managed checkpoint attempt to be issued.");
    }

    const execute = async (
      fixture: AdmissionFixture,
      attempt: Extract<
        ConversationRuntimeAttemptServiceResult,
        { status: "issued" }
      >,
    ) => {
      const outcome = await executeOpenAIConversation({
        ...fixture.wire,
        attempt: {
          attemptId: attempt.receipt.admission.attemptId,
          ordinal: 1,
          purpose: "reply",
        },
        allowedReturnedModels: fixture.profile.profile.allowedReturnedModels,
        boundary: createOpenAIConversationReplay(attempt.boundary).boundary,
        observedAt: () => "2026-11-09T12:00:00.000Z",
      });
      if (
        outcome.kind !== "reply" ||
        outcome.observation.schemaVersion !== "attempt/2"
      ) {
        throw new Error("Expected a complete synthetic reply observation.");
      }
      return outcome;
    };
    const firstOutcome = await execute(firstFixture, firstIssued);
    const secondOutcome = await execute(secondFixture, secondIssued);
    const thirdOutcome = await execute(thirdFixture, thirdIssued);
    const lateOutcome = await execute(lateFixture, lateIssued);
    const preSettledOutcome = await execute(
      preSettledFixture,
      preSettledIssued,
    );
    const otherOutcome = await execute(
      otherNamespaceFixture,
      otherNamespaceIssued,
    );
    const otherBudgetOutcome = await execute(
      otherBudgetFixture,
      otherBudgetIssued,
    );
    const checkpointOutcome = await execute(
      checkpointFixture,
      checkpointIssued,
    );
    const managedOutcome = await execute(managedFixture, managedIssued);
    for (const outcome of [
      firstOutcome,
      secondOutcome,
      thirdOutcome,
      lateOutcome,
      preSettledOutcome,
      otherOutcome,
    ]) {
      expect(outcome.observation).toMatchObject({
        effectiveServiceTier: "default",
        usage: { final: true },
      });
    }

    for (const [attempt, outcome] of [
      [firstIssued, firstOutcome],
      [secondIssued, secondOutcome],
      [thirdIssued, thirdOutcome],
      [otherNamespaceIssued, otherOutcome],
    ] as const) {
      const finished = await attempt.finish(outcome);
      expect(finished.status).toBe("recorded");
    }
    const preSettledTerminal = await preSettledIssued.finish(preSettledOutcome);
    expect(preSettledTerminal.status).toBe("recorded");
    const otherBudgetTerminal =
      await otherBudgetIssued.finish(otherBudgetOutcome);
    expect(otherBudgetTerminal.status).toBe("recorded");
    const checkpointTerminal = await checkpointIssued.finish(checkpointOutcome);
    expect(checkpointTerminal.status).toBe("recorded");
    const managedTerminal = await managedIssued.finish(managedOutcome);
    expect(managedTerminal.status).toBe("recorded");
    const recovered = await lateFixture.attemptService.recover({
      operationId: lateFixture.operationId,
      nodeId: lateFixture.registered.receipt.firstNode.nodeId,
      attemptId: lateIssued.receipt.attemptId,
      admissionEventDigest: lateIssued.receipt.eventDigest,
    });
    expect(recovered).toMatchObject({
      status: "recorded",
      disposition: "first_terminal",
      event: { sequence: 1, payload: { source: "recovery" } },
    });
    const settledBeforeBatch =
      await settleConversationRuntimeModelBudgetAttempt({
        database: connection.database,
        fixtureNamespace,
        operationId: preSettledFixture.operationId,
        nodeId: preSettledFixture.registered.receipt.firstNode.nodeId,
        modelBudgetRepository,
        usageBinding: usageBindingFor(preSettledFixture),
      });
    expect(settledBeforeBatch).toEqual({
      status: "settled",
      actualNanoUsd: 113,
    });

    let invalidDatabaseCalls = 0;
    const noQueryDatabase = {
      select: () => {
        invalidDatabaseCalls += 1;
        throw new Error("invalid input must stop before database access");
      },
      transaction: () => {
        invalidDatabaseCalls += 1;
        throw new Error("invalid input must stop before database access");
      },
    } as unknown as typeof connection.database;
    const invalid = await settleConversationRuntimeModelBudgetBatch({
      database: noQueryDatabase,
      modelBudgetRepository,
      fixtureNamespace: " ",
      limit: 2,
      afterAttemptId: null,
      resolveUsageBinding: () => null,
    });
    expect(invalid).toEqual({ status: "invalid_input" });

    const batchInputBase = {
      database: noQueryDatabase,
      modelBudgetRepository,
      fixtureNamespace,
      limit: 2,
      afterAttemptId: null,
    };
    const missingStrategy = await settleConversationRuntimeModelBudgetBatch(
      batchInputBase as Parameters<
        typeof settleConversationRuntimeModelBudgetBatch
      >[0],
    );
    const conflictingStrategies =
      await settleConversationRuntimeModelBudgetBatch({
        ...batchInputBase,
        resolveUsageBinding: () => null,
        rateCatalog: [],
      } as unknown as Parameters<
        typeof settleConversationRuntimeModelBudgetBatch
      >[0]);
    expect(missingStrategy).toEqual({ status: "invalid_input" });
    expect(conflictingStrategies).toEqual({ status: "invalid_input" });
    expect(invalidDatabaseCalls).toBe(0);

    const fixturesByOperation = new Map<string, AdmissionFixture>(
      fixtures.map((fixture) => [fixture.operationId, fixture]),
    );
    const resolverFailure = await settleConversationRuntimeModelBudgetBatch({
      database: connection.database,
      modelBudgetRepository,
      fixtureNamespace,
      limit: 1,
      afterAttemptId: null,
      resolveUsageBinding: () => {
        throw new Error("synthetic private binding diagnostic");
      },
    });
    expect(resolverFailure).toMatchObject({
      status: "completed",
      items: [
        {
          settlement: { status: "pending", reason: "settlement_unavailable" },
        },
      ],
    });
    expect(JSON.stringify(resolverFailure)).not.toContain(
      "synthetic private binding diagnostic",
    );

    const knownAttemptIds = [
      firstIssued.receipt.attemptId,
      secondIssued.receipt.attemptId,
      thirdIssued.receipt.attemptId,
      lateIssued.receipt.attemptId,
    ].sort();
    const observedScopedAttemptIds: string[] = [];
    const scopedCandidates = await settleConversationRuntimeModelBudgetBatch({
      database: connection.database,
      modelBudgetRepository,
      fixtureNamespace,
      limit: 50,
      afterAttemptId: null,
      resolveUsageBinding: (candidate) => {
        observedScopedAttemptIds.push(candidate.attemptId);
        return null;
      },
    });
    expect(scopedCandidates.status).toBe("completed");
    expect(observedScopedAttemptIds).toEqual(knownAttemptIds);
    expect(observedScopedAttemptIds).not.toContain(
      otherBudgetIssued.receipt.attemptId,
    );
    expect(observedScopedAttemptIds).not.toContain(
      noResultIssued.receipt.attemptId,
    );

    const missingBindingAttemptId = knownAttemptIds.find(
      (attemptId) => attemptId !== lateIssued.receipt.attemptId,
    );
    const resolveUsageBinding = (
      candidate: ConversationRuntimeBudgetSettlementBatchCandidate,
    ) => {
      if (candidate.attemptId === missingBindingAttemptId) return null;
      const fixture = fixturesByOperation.get(candidate.operationId);
      return fixture ? usageBindingFor(fixture) : null;
    };
    const firstPage = await settleConversationRuntimeModelBudgetBatch({
      database: connection.database,
      modelBudgetRepository,
      fixtureNamespace,
      limit: 2,
      afterAttemptId: null,
      resolveUsageBinding,
    });
    expect(firstPage.status).toBe("completed");
    if (firstPage.status !== "completed") return;
    expect(firstPage.items.map(({ attemptId }) => attemptId)).toEqual(
      knownAttemptIds.slice(0, 2),
    );
    expect(firstPage.items).toHaveLength(2);
    expect(firstPage.hasMore).toBe(true);
    expect(firstPage.nextCursor).toBe(firstPage.items[1]?.attemptId);

    const secondPage = await settleConversationRuntimeModelBudgetBatch({
      database: connection.database,
      modelBudgetRepository,
      fixtureNamespace,
      limit: 2,
      afterAttemptId: firstPage.nextCursor,
      resolveUsageBinding,
    });
    expect(secondPage.status).toBe("completed");
    if (secondPage.status !== "completed") return;
    expect(secondPage.items.map(({ attemptId }) => attemptId)).toEqual(
      knownAttemptIds.slice(2),
    );
    expect(secondPage.hasMore).toBe(false);
    expect(secondPage.nextCursor).toBeNull();
    const pageItems = [...firstPage.items, ...secondPage.items];
    expect(
      pageItems.find(({ attemptId }) => attemptId === missingBindingAttemptId)
        ?.settlement,
    ).toEqual({
      status: "pending",
      reason: "usage_binding_unavailable",
    });
    const settledPageItems = pageItems.filter(
      ({ settlement }) =>
        settlement.status === "settled" || settlement.status === "replayed",
    );
    expect(settledPageItems).toHaveLength(2);
    const lateBeforeObservation = [
      ...firstPage.items,
      ...secondPage.items,
    ].find(({ attemptId }) => attemptId === lateIssued.receipt.attemptId);
    expect(lateBeforeObservation?.settlement.status).toBe("pending");

    const lateRecorded = await lateIssued.finish(lateOutcome);
    expect(lateRecorded).toMatchObject({
      status: "recorded",
      disposition: "late_observation",
      event: { sequence: 2, kind: "observation" },
    });
    const noResultOutcome = await execute(noResultFixture, noResultIssued);
    const noResultTerminal = await noResultIssued.finish(noResultOutcome);
    expect(noResultTerminal.status).toBe("recorded");
    const batchRateCard = usageBindingFor(firstFixture).rateCard;
    if (!batchRateCard) throw new Error("Expected a synthetic rate card.");
    const entries = [
      firstFixture,
      secondFixture,
      thirdFixture,
      lateFixture,
      noResultFixture,
    ].map((fixture) => ({
      projectKeyDigest: fixture.profile.profile.projectKeyDigest,
      costPolicyRef: fixture.profile.profile.costPolicyRef,
      validFrom: "2020-01-01T00:00:00.000Z",
      validTo: null,
      rateCard: batchRateCard,
    }));
    const scope = {
      fixtureNamespace,
      profileVersion: budgetEnvironment.profileId,
      environmentName: budgetEnvironment.environmentName,
    };
    const runPage = (
      rateEntries: typeof entries,
      afterAttemptId: string | null,
      expected: {
        settled: number;
        pending: number;
        nextCursor: string | null;
        pagesProcessed?: number;
      },
      maxPages?: number,
    ) => {
      const rates = JSON.stringify({
        schemaVersion: "ecr_native_rate_catalog/1",
        ...scope,
        entries: rateEntries,
      });
      const catalogDigest = digest(rates);
      const child = spawnSync(
        process.execPath,
        [
          "--import",
          "tsx",
          "scripts/database/settle-conversation-runtime-budget-page.ts",
          "--execute",
          "--catalog-sha256",
          catalogDigest,
          "--limit",
          "1",
          ...(maxPages === undefined ? [] : ["--max-pages", String(maxPages)]),
          ...(afterAttemptId ? ["--after", afterAttemptId] : []),
        ],
        {
          cwd: process.cwd(),
          encoding: "utf8",
          timeout: 10_000,
          env: {
            NODE_ENV: "test",
            APP_ENV: "test",
            APP_BASE_URL: "http://127.0.0.1:3000",
            LOG_LEVEL: "error",
            DATABASE_URL: environment.DATABASE_URL,
            DEMO_FIXTURE_NAMESPACE: fixtureNamespace,
            RUNTIME_BUDGET_PROFILE: budgetEnvironment.profileId,
            RUNTIME_BUDGET_ENVIRONMENT: budgetEnvironment.environmentName,
            RUNTIME_BUDGET_HASH_SECRET: budgetEnvironment.hashSecret,
            ECR_MODEL_RATE_CATALOG_JSON: rates,
          },
        },
      );
      expect(child.stderr).toBe("");
      expect(child.status).toBe(0);
      expect(JSON.parse(child.stdout)).toEqual({
        event:
          maxPages === undefined
            ? "conversation_runtime_budget_page_completed"
            : "conversation_runtime_budget_sweep_completed",
        ...(maxPages === undefined
          ? {}
          : { pagesProcessed: expected.pagesProcessed }),
        scope,
        catalogDigest,
        statusCounts: {
          settled: expected.settled,
          replayed: 0,
          pending: expected.pending,
          conflict: 0,
        },
        candidateCount: expected.settled + expected.pending,
        hasMore: expected.nextCursor !== null,
        nextCursor: expected.nextCursor,
      });
    };
    const runPreviewPage = (
      rateEntries: typeof entries,
      limit: number,
    ): Readonly<{ receipt: unknown; catalogDigest: string }> => {
      const rates = JSON.stringify({
        schemaVersion: "ecr_native_rate_catalog/1",
        ...scope,
        entries: rateEntries,
      });
      const catalogDigest = digest(rates);
      const child = spawnSync(
        process.execPath,
        [
          "--import",
          "tsx",
          "scripts/database/settle-conversation-runtime-budget-page.ts",
          "--preview",
          "--catalog-sha256",
          catalogDigest,
          "--limit",
          String(limit),
        ],
        {
          cwd: process.cwd(),
          encoding: "utf8",
          timeout: 10_000,
          env: {
            NODE_ENV: "test",
            APP_ENV: "test",
            APP_BASE_URL: "http://127.0.0.1:3000",
            LOG_LEVEL: "error",
            DATABASE_URL: environment.DATABASE_URL,
            DEMO_FIXTURE_NAMESPACE: fixtureNamespace,
            RUNTIME_BUDGET_PROFILE: budgetEnvironment.profileId,
            RUNTIME_BUDGET_ENVIRONMENT: budgetEnvironment.environmentName,
            RUNTIME_BUDGET_HASH_SECRET: budgetEnvironment.hashSecret,
            ECR_MODEL_RATE_CATALOG_JSON: rates,
          },
        },
      );
      expect(child.stderr).toBe("");
      expect(child.status).toBe(0);
      return { receipt: JSON.parse(child.stdout), catalogDigest };
    };
    if (!missingBindingAttemptId) {
      throw new Error("Expected a known attempt without a usage binding.");
    }
    const entriesByAttemptId = new Map([
      [firstIssued.receipt.attemptId, entries[0]!],
      [secondIssued.receipt.attemptId, entries[1]!],
      [thirdIssued.receipt.attemptId, entries[2]!],
      [lateIssued.receipt.attemptId, entries[3]!],
      [noResultIssued.receipt.attemptId, entries[4]!],
    ]);
    const sweepCandidateIds = [
      missingBindingAttemptId,
      lateIssued.receipt.attemptId,
      noResultIssued.receipt.attemptId,
    ].sort();
    const [
      firstSweepCandidateId,
      secondSweepCandidateId,
      thirdSweepCandidateId,
    ] = sweepCandidateIds;
    if (
      !firstSweepCandidateId ||
      !secondSweepCandidateId ||
      !thirdSweepCandidateId ||
      !(firstSweepCandidateId < secondSweepCandidateId) ||
      !(secondSweepCandidateId < thirdSweepCandidateId)
    ) {
      throw new Error("Expected three strictly ordered UUID sweep candidates.");
    }
    const sweepEntries = [secondSweepCandidateId, thirdSweepCandidateId].map(
      (attemptId) => {
        const entry = entriesByAttemptId.get(attemptId);
        if (!entry) throw new Error("Expected the candidate rate entry.");
        return entry;
      },
    );
    runPage([], null, {
      settled: 0,
      pending: 1,
      nextCursor: firstSweepCandidateId,
    });
    runPage(
      sweepEntries,
      null,
      {
        settled: 1,
        pending: 1,
        nextCursor: secondSweepCandidateId,
        pagesProcessed: 2,
      },
      2,
    );
    runPage(
      sweepEntries,
      secondSweepCandidateId,
      { settled: 1, pending: 0, nextCursor: null, pagesProcessed: 1 },
      2,
    );
    runPage(
      sweepEntries,
      null,
      { settled: 0, pending: 1, nextCursor: null, pagesProcessed: 1 },
      2,
    );
    if (settledBeforeBatch.status !== "settled") {
      throw new Error("Expected the pre-settled amount for preview parity.");
    }
    const fixturesByAttemptId = new Map<string, AdmissionFixture>([
      [firstIssued.receipt.attemptId, firstFixture],
      [secondIssued.receipt.attemptId, secondFixture],
      [thirdIssued.receipt.attemptId, thirdFixture],
      [lateIssued.receipt.attemptId, lateFixture],
      [noResultIssued.receipt.attemptId, noResultFixture],
    ]);
    const previewFixture = fixturesByAttemptId.get(firstSweepCandidateId);
    if (!previewFixture) {
      throw new Error("Expected the remaining preview candidate fixture.");
    }
    const readPreviewTargetState = async () => {
      const [binding] = await connection.database
        .select({
          settlementEvidence:
            runtimeModelBudgetAttemptBindings.settlementEvidence,
        })
        .from(runtimeModelBudgetAttemptBindings)
        .where(
          eq(
            runtimeModelBudgetAttemptBindings.attemptId,
            firstSweepCandidateId,
          ),
        );
      const [decision] = await connection.database
        .select({
          state: runtimeModelBudgetDecisions.state,
          settledNanoUsd: runtimeModelBudgetDecisions.settledNanoUsd,
        })
        .from(runtimeModelBudgetDecisions)
        .where(
          and(
            eq(
              runtimeModelBudgetDecisions.profileVersion,
              budgetEnvironment.profileId,
            ),
            eq(
              runtimeModelBudgetDecisions.environmentName,
              budgetEnvironment.environmentName,
            ),
            eq(
              runtimeModelBudgetDecisions.operationId,
              previewFixture.operationId,
            ),
            eq(
              runtimeModelBudgetDecisions.attemptNumber,
              previewFixture.registered.receipt.firstNode.ordinal,
            ),
          ),
        );
      return {
        settlementEvidence: binding?.settlementEvidence ?? null,
        decision: decision ?? null,
      };
    };
    const beforePreview = await readPreviewTargetState();
    expect(beforePreview).toMatchObject({
      settlementEvidence: null,
      decision: { state: "reserved", settledNanoUsd: null },
    });
    const preview = runPreviewPage(entries, 1);
    expect(preview.receipt).toEqual({
      event: "conversation_runtime_budget_page_previewed",
      scope,
      catalogDigest: preview.catalogDigest,
      candidateCount: 1,
      estimableCount: 1,
      pendingCount: 0,
      conflictCount: 0,
      estimatedNanoUsd: String(settledBeforeBatch.actualNanoUsd),
      hasMore: false,
    });
    expect(await readPreviewTargetState()).toEqual(beforePreview);
    const unresolvedPreview = runPreviewPage([], 1);
    expect(unresolvedPreview.receipt).toEqual({
      event: "conversation_runtime_budget_page_previewed",
      scope,
      catalogDigest: unresolvedPreview.catalogDigest,
      candidateCount: 1,
      estimableCount: 0,
      pendingCount: 1,
      conflictCount: 0,
      estimatedNanoUsd: "0",
      hasMore: false,
    });
    expect(await readPreviewTargetState()).toEqual(beforePreview);
    const previewContinuation = spawnSync(
      process.execPath,
      [
        "--import",
        "tsx",
        "scripts/database/settle-conversation-runtime-budget-page.ts",
        "--preview",
        "--catalog-sha256",
        preview.catalogDigest,
        "--limit",
        "1",
        "--after",
        firstSweepCandidateId,
      ],
      { cwd: process.cwd(), encoding: "utf8", timeout: 10_000 },
    );
    expect(previewContinuation.status).toBe(1);
    expect(previewContinuation.stdout).toBe("");
    expect(JSON.parse(previewContinuation.stderr)).toEqual({
      event: "conversation_runtime_budget_page_failed",
      code: "invalid_arguments",
    });

    runPage(entries, null, { settled: 1, pending: 0, nextCursor: null });
    const afterExecution = await readPreviewTargetState();
    expect(afterExecution.settlementEvidence).not.toBeNull();
    expect(afterExecution.decision?.state).toBe("settled");
    expect(String(afterExecution.decision?.settledNanoUsd)).toBe(
      String(settledBeforeBatch.actualNanoUsd),
    );
    runPage(entries, null, { settled: 0, pending: 0, nextCursor: null });

    const checkpointClient = await connection.pool.connect();
    const checkpointHandles = new Set<ModelBudgetSettlementCheckpointHandle>();
    let discardCheckpointClient = false;
    try {
      const checkpointDatabase = drizzle(checkpointClient, { schema });
      const checkpointRepository = createModelBudgetRepository({
        database: checkpointDatabase,
        environment: otherBudgetEnvironment,
      });
      const checkpointScope = {
        fixtureNamespace,
        profileVersion: otherBudgetEnvironment.profileId,
        environmentName: otherBudgetEnvironment.environmentName,
      };
      const checkpointFixturesByAttemptId = new Map([
        [otherBudgetIssued.receipt.attemptId, otherBudgetFixture],
        [checkpointIssued.receipt.attemptId, checkpointFixture],
      ]);
      const checkpointAttemptIds = [
        ...checkpointFixturesByAttemptId.keys(),
      ].sort();
      const firstCheckpointAttemptId = checkpointAttemptIds[0];
      const secondCheckpointAttemptId = checkpointAttemptIds[1];
      if (!firstCheckpointAttemptId || !secondCheckpointAttemptId) {
        throw new Error("Expected two checkpoint batch attempts.");
      }
      const secondCheckpointFixture = checkpointFixturesByAttemptId.get(
        secondCheckpointAttemptId,
      );
      if (!secondCheckpointFixture) {
        throw new Error("Expected the later checkpoint batch fixture.");
      }
      const secondCheckpointBinding = usageBindingFor(secondCheckpointFixture);
      const checkpointDigest = digest(
        JSON.stringify({
          schemaVersion: "wp13_test_settlement_resolver/1",
          scope: checkpointScope,
          bindings: [
            { attemptId: firstCheckpointAttemptId, status: "pending" },
            {
              attemptId: secondCheckpointAttemptId,
              status: "usage",
              binding: secondCheckpointBinding,
            },
          ],
        }),
      );
      const checkpointInput = {
        ...checkpointScope,
        catalogDigest: checkpointDigest,
      } satisfies ModelBudgetSettlementCheckpointInput;
      const openCheckpoint = async () => {
        const opened = await openModelBudgetSettlementCheckpointUsing(
          checkpointClient,
          checkpointInput,
        );
        expect(opened.status).toBe("acquired");
        if (opened.status !== "acquired") {
          throw new Error("Expected the settlement checkpoint lock.");
        }
        checkpointHandles.add(opened.handle);
        return opened;
      };
      const releaseCheckpoint = async (
        handle: ModelBudgetSettlementCheckpointHandle,
      ) => {
        const released =
          await releaseModelBudgetSettlementCheckpointUsing(handle);
        if (released.status === "released") checkpointHandles.delete(handle);
        else discardCheckpointClient = true;
        expect(released).toEqual({ status: "released" });
      };
      const checkpointResolver = (
        candidate: ConversationRuntimeBudgetSettlementBatchCandidate,
      ) => {
        if (candidate.attemptId === firstCheckpointAttemptId) return null;
        const fixture = checkpointFixturesByAttemptId.get(candidate.attemptId);
        return fixture ? usageBindingFor(fixture) : null;
      };

      const firstCheckpoint = await openCheckpoint();
      expect(firstCheckpoint.afterAttemptId).toBeNull();
      const firstCheckpointPage =
        await settleConversationRuntimeModelBudgetBatch({
          database: checkpointDatabase,
          modelBudgetRepository: checkpointRepository,
          fixtureNamespace,
          limit: 1,
          afterAttemptId: firstCheckpoint.afterAttemptId,
          resolveUsageBinding: checkpointResolver,
        });
      expect(firstCheckpointPage).toMatchObject({
        status: "completed",
        hasMore: true,
        nextCursor: firstCheckpointAttemptId,
        items: [
          {
            attemptId: firstCheckpointAttemptId,
            settlement: {
              status: "pending",
              reason: "usage_binding_unavailable",
            },
          },
        ],
      });
      expect(
        await saveModelBudgetSettlementCheckpointUsing(
          firstCheckpoint.handle,
          firstCheckpointAttemptId,
        ),
      ).toEqual({
        status: "saved",
        afterAttemptId: firstCheckpointAttemptId,
      });
      await releaseCheckpoint(firstCheckpoint.handle);

      const resumedCheckpoint = await openCheckpoint();
      expect(resumedCheckpoint.afterAttemptId).toBe(firstCheckpointAttemptId);
      const secondCheckpointPage =
        await settleConversationRuntimeModelBudgetBatch({
          database: checkpointDatabase,
          modelBudgetRepository: checkpointRepository,
          fixtureNamespace,
          limit: 1,
          afterAttemptId: resumedCheckpoint.afterAttemptId,
          resolveUsageBinding: checkpointResolver,
        });
      expect(secondCheckpointPage).toMatchObject({
        status: "completed",
        hasMore: false,
        nextCursor: null,
        items: [
          {
            attemptId: secondCheckpointAttemptId,
            settlement: { status: "settled", actualNanoUsd: 113 },
          },
        ],
      });
      const [secondDecisionBeforeRescan] = await checkpointDatabase
        .select({
          state: runtimeModelBudgetDecisions.state,
          settledNanoUsd: runtimeModelBudgetDecisions.settledNanoUsd,
        })
        .from(runtimeModelBudgetDecisions)
        .where(
          eq(
            runtimeModelBudgetDecisions.operationId,
            secondCheckpointFixture.operationId,
          ),
        );
      const [secondBindingBeforeRescan] = await checkpointDatabase
        .select({
          settlementEvidence:
            runtimeModelBudgetAttemptBindings.settlementEvidence,
        })
        .from(runtimeModelBudgetAttemptBindings)
        .where(
          eq(
            runtimeModelBudgetAttemptBindings.attemptId,
            secondCheckpointAttemptId,
          ),
        );
      const counterBeforeRescan = await checkpointDatabase
        .select({
          boundary: runtimeModelBudgetCounters.boundary,
          scopeHash: runtimeModelBudgetCounters.scopeHash,
          windowStart: runtimeModelBudgetCounters.windowStart,
          usedUnits: runtimeModelBudgetCounters.usedUnits,
        })
        .from(runtimeModelBudgetCounters)
        .where(
          and(
            eq(
              runtimeModelBudgetCounters.profileVersion,
              otherBudgetEnvironment.profileId,
            ),
            eq(
              runtimeModelBudgetCounters.environmentName,
              otherBudgetEnvironment.environmentName,
            ),
          ),
        );
      await releaseCheckpoint(resumedCheckpoint.handle);

      // Deliberately leave the committed second page cursor unsaved. Resume
      // from the last durable cursor and prove the committed attempt is not
      // charged or returned again.
      const lostCursorCheckpoint = await openCheckpoint();
      expect(lostCursorCheckpoint.afterAttemptId).toBe(
        firstCheckpointAttemptId,
      );
      const lostCursorPage = await settleConversationRuntimeModelBudgetBatch({
        database: checkpointDatabase,
        modelBudgetRepository: checkpointRepository,
        fixtureNamespace,
        limit: 1,
        afterAttemptId: lostCursorCheckpoint.afterAttemptId,
        resolveUsageBinding: checkpointResolver,
      });
      expect(lostCursorPage).toEqual({
        status: "completed",
        items: [],
        hasMore: false,
        nextCursor: null,
      });
      const [secondDecisionAfterRescan] = await checkpointDatabase
        .select({
          state: runtimeModelBudgetDecisions.state,
          settledNanoUsd: runtimeModelBudgetDecisions.settledNanoUsd,
        })
        .from(runtimeModelBudgetDecisions)
        .where(
          eq(
            runtimeModelBudgetDecisions.operationId,
            secondCheckpointFixture.operationId,
          ),
        );
      const [secondBindingAfterRescan] = await checkpointDatabase
        .select({
          settlementEvidence:
            runtimeModelBudgetAttemptBindings.settlementEvidence,
        })
        .from(runtimeModelBudgetAttemptBindings)
        .where(
          eq(
            runtimeModelBudgetAttemptBindings.attemptId,
            secondCheckpointAttemptId,
          ),
        );
      const counterAfterRescan = await checkpointDatabase
        .select({
          boundary: runtimeModelBudgetCounters.boundary,
          scopeHash: runtimeModelBudgetCounters.scopeHash,
          windowStart: runtimeModelBudgetCounters.windowStart,
          usedUnits: runtimeModelBudgetCounters.usedUnits,
        })
        .from(runtimeModelBudgetCounters)
        .where(
          and(
            eq(
              runtimeModelBudgetCounters.profileVersion,
              otherBudgetEnvironment.profileId,
            ),
            eq(
              runtimeModelBudgetCounters.environmentName,
              otherBudgetEnvironment.environmentName,
            ),
          ),
        );
      expect(secondDecisionAfterRescan).toEqual(secondDecisionBeforeRescan);
      expect(secondBindingAfterRescan).toEqual(secondBindingBeforeRescan);
      expect(counterAfterRescan).toEqual(counterBeforeRescan);
      await releaseCheckpoint(lostCursorCheckpoint.handle);
    } finally {
      for (const handle of checkpointHandles) {
        const released =
          await releaseModelBudgetSettlementCheckpointUsing(handle);
        if (released.status !== "released") discardCheckpointClient = true;
      }
      checkpointClient.release(discardCheckpointClient);
    }

    const managedFixtures = [otherNamespaceFixture, managedFixture];
    const managedAttemptsById = new Map([
      [otherNamespaceIssued.receipt.attemptId, otherNamespaceFixture],
      [managedIssued.receipt.attemptId, managedFixture],
    ]);
    const managedAttemptIds = [...managedAttemptsById.keys()].sort();
    const firstManagedAttemptId = managedAttemptIds[0];
    const secondManagedAttemptId = managedAttemptIds[1];
    if (!firstManagedAttemptId || !secondManagedAttemptId) {
      throw new Error("Expected two managed checkpoint candidates.");
    }
    const managedEntries = managedFixtures.map((fixture) => {
      const rateCard = usageBindingFor(fixture).rateCard;
      if (!rateCard) throw new Error("Expected a managed fixture rate card.");
      return {
        projectKeyDigest: fixture.profile.profile.projectKeyDigest,
        costPolicyRef: fixture.profile.profile.costPolicyRef,
        validFrom: "2020-01-01T00:00:00.000Z",
        validTo: null,
        rateCard,
      };
    });
    const managedScope = {
      fixtureNamespace: otherFixtureNamespace,
      profileVersion: budgetEnvironment.profileId,
      environmentName: budgetEnvironment.environmentName,
    };
    const managedRawCatalog = JSON.stringify({
      schemaVersion: "ecr_native_rate_catalog/1",
      ...managedScope,
      entries: managedEntries,
    });
    const managedCatalogDigest = digest(managedRawCatalog);
    const managedCheckpointInput = {
      ...managedScope,
      catalogDigest: managedCatalogDigest,
    } satisfies ModelBudgetSettlementCheckpointInput;
    const managedCliPath =
      "scripts/database/settle-conversation-runtime-budget-page.ts";
    const runManagedCheckpoint = (maxPages?: number) =>
      spawnSync(
        process.execPath,
        [
          "--import",
          "tsx",
          managedCliPath,
          "--execute",
          "--catalog-sha256",
          managedCatalogDigest,
          "--limit",
          "1",
          ...(maxPages === undefined ? [] : ["--max-pages", String(maxPages)]),
          "--resume-checkpoint",
        ],
        {
          cwd: process.cwd(),
          encoding: "utf8",
          timeout: 10_000,
          env: {
            NODE_ENV: "test",
            APP_ENV: "test",
            APP_BASE_URL: "http://127.0.0.1:3000",
            LOG_LEVEL: "error",
            DATABASE_URL: environment.DATABASE_URL,
            DEMO_FIXTURE_NAMESPACE: managedScope.fixtureNamespace,
            RUNTIME_BUDGET_PROFILE: budgetEnvironment.profileId,
            RUNTIME_BUDGET_ENVIRONMENT: budgetEnvironment.environmentName,
            RUNTIME_BUDGET_HASH_SECRET: budgetEnvironment.hashSecret,
            ECR_MODEL_RATE_CATALOG_JSON: managedRawCatalog,
          },
        },
      );
    const readManagedSettlementState = async () =>
      Promise.all(
        managedFixtures.map(async (fixture) => {
          const [decision] = await connection.database
            .select({
              state: runtimeModelBudgetDecisions.state,
              settledNanoUsd: runtimeModelBudgetDecisions.settledNanoUsd,
            })
            .from(runtimeModelBudgetDecisions)
            .where(
              and(
                eq(
                  runtimeModelBudgetDecisions.profileVersion,
                  budgetEnvironment.profileId,
                ),
                eq(
                  runtimeModelBudgetDecisions.environmentName,
                  budgetEnvironment.environmentName,
                ),
                eq(
                  runtimeModelBudgetDecisions.operationId,
                  fixture.operationId,
                ),
              ),
            );
          const [binding] = await connection.database
            .select({
              settlementEvidence:
                runtimeModelBudgetAttemptBindings.settlementEvidence,
            })
            .from(runtimeModelBudgetAttemptBindings)
            .where(
              eq(
                runtimeModelBudgetAttemptBindings.attemptId,
                fixture === otherNamespaceFixture
                  ? otherNamespaceIssued.receipt.attemptId
                  : managedIssued.receipt.attemptId,
              ),
            );
          return {
            operationId: fixture.operationId,
            decision,
            settlementEvidence: binding?.settlementEvidence ?? null,
          };
        }),
      );
    const readManagedCheckpoint = () =>
      connection.database
        .select({
          catalogDigest: runtimeModelBudgetSettlementCheckpoints.catalogDigest,
          afterAttemptId:
            runtimeModelBudgetSettlementCheckpoints.afterAttemptId,
        })
        .from(runtimeModelBudgetSettlementCheckpoints)
        .where(
          and(
            eq(
              runtimeModelBudgetSettlementCheckpoints.fixtureNamespace,
              managedScope.fixtureNamespace,
            ),
            eq(
              runtimeModelBudgetSettlementCheckpoints.profileVersion,
              managedScope.profileVersion,
            ),
            eq(
              runtimeModelBudgetSettlementCheckpoints.environmentName,
              managedScope.environmentName,
            ),
          ),
        );

    expect(await readManagedCheckpoint()).toEqual([]);
    const managedBeforeBusy = await readManagedSettlementState();
    expect(managedBeforeBusy).toHaveLength(2);
    expect(managedBeforeBusy.map(({ decision }) => decision?.state)).toEqual([
      "reserved",
      "reserved",
    ]);
    const busyClient = await connection.pool.connect();
    try {
      const busyLock = await openModelBudgetSettlementCheckpointUsing(
        busyClient,
        managedCheckpointInput,
      );
      expect(busyLock.status).toBe("acquired");
      if (busyLock.status !== "acquired") {
        throw new Error("Expected the checkpoint busy probe lock.");
      }
      const busyChild = runManagedCheckpoint();
      expect(busyChild.stderr).toBe("");
      expect(busyChild.status).toBe(0);
      expect(JSON.parse(busyChild.stdout)).toEqual({
        event: "conversation_runtime_budget_checkpoint_busy",
        scope: managedScope,
        catalogDigest: managedCatalogDigest,
      });
      expect(await readManagedSettlementState()).toEqual(managedBeforeBusy);
      expect(await readManagedCheckpoint()).toEqual([]);
      expect(
        await releaseModelBudgetSettlementCheckpointUsing(busyLock.handle),
      ).toEqual({ status: "released" });
    } finally {
      busyClient.release();
    }

    const firstManagedRun = runManagedCheckpoint();
    expect(firstManagedRun.stderr).toBe("");
    expect(firstManagedRun.status).toBe(0);
    expect(JSON.parse(firstManagedRun.stdout)).toEqual({
      event: "conversation_runtime_budget_checkpoint_sweep_completed",
      scope: managedScope,
      catalogDigest: managedCatalogDigest,
      statusCounts: { settled: 1, replayed: 0, pending: 0, conflict: 0 },
      candidateCount: 1,
      pagesProcessed: 1,
      unavailableAttemptCount: 0,
      hasMore: true,
      nextCursor: firstManagedAttemptId,
    });
    expect(await readManagedCheckpoint()).toEqual([
      {
        catalogDigest: managedCatalogDigest,
        afterAttemptId: firstManagedAttemptId,
      },
    ]);

    const resumedManagedRun = runManagedCheckpoint(2);
    expect(resumedManagedRun.stderr).toBe("");
    expect(resumedManagedRun.status).toBe(0);
    expect(JSON.parse(resumedManagedRun.stdout)).toEqual({
      event: "conversation_runtime_budget_checkpoint_sweep_completed",
      scope: managedScope,
      catalogDigest: managedCatalogDigest,
      statusCounts: { settled: 1, replayed: 0, pending: 0, conflict: 0 },
      candidateCount: 1,
      pagesProcessed: 1,
      unavailableAttemptCount: 0,
      hasMore: false,
      nextCursor: null,
    });
    expect(await readManagedCheckpoint()).toEqual([
      { catalogDigest: managedCatalogDigest, afterAttemptId: null },
    ]);
    const managedAfterSweep = await readManagedSettlementState();
    expect(managedAfterSweep.map(({ decision }) => decision?.state)).toEqual([
      "settled",
      "settled",
    ]);
    expect(
      managedAfterSweep.map(({ decision }) => decision?.settledNanoUsd),
    ).toEqual([113, 113]);
    for (const { settlementEvidence } of managedAfterSweep) {
      expect(settlementEvidence).toMatchObject({
        kind: "usage",
        rateVersion: "synthetic-rates-v1",
      });
    }

    const [lateDecision] = await connection.database
      .select()
      .from(runtimeModelBudgetDecisions)
      .where(
        eq(runtimeModelBudgetDecisions.operationId, lateFixture.operationId),
      );
    expect(lateDecision).toMatchObject({
      settledNanoUsd: 113,
      state: "settled",
    });
    const [lateSettledBinding] = await connection.database
      .select()
      .from(runtimeModelBudgetAttemptBindings)
      .where(
        eq(
          runtimeModelBudgetAttemptBindings.attemptId,
          lateIssued.receipt.attemptId,
        ),
      );
    expect(lateSettledBinding?.settlementEvidence).toMatchObject({
      kind: "usage",
      rateVersion: batchRateCard.version,
    });
  }, 30_000);

  it("stores a transport unknown without releasing budget or enabling a resend", async () => {
    const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-runtime-attempt-transport-unknown-${randomUUID()}`;
    const fixture = await createAdmissionFixture(
      connection,
      environment,
      fixtureNamespace,
      { transportError: new Error("synthetic transport failure") },
    );
    const issued = await fixture.attemptService.beginDispatch(
      fixture.makeBeginInput(),
    );
    expect(issued.status).toBe("issued");
    if (issued.status !== "issued") return;

    const outcome = await executeOpenAIConversation({
      ...fixture.wire,
      attempt: {
        attemptId: issued.receipt.admission.attemptId,
        ordinal: 1,
        purpose: "reply",
      },
      allowedReturnedModels: fixture.profile.profile.allowedReturnedModels,
      boundary: createOpenAIConversationReplay(issued.boundary).boundary,
      observedAt: () => "2026-11-09T12:00:00.000Z",
    });
    expect(outcome.kind).toBe("outcome_unknown");
    if (outcome.kind !== "outcome_unknown") return;
    expect(outcome.observation.outcome).toBe("outcome_unknown");
    expect(fixture.fetch).toHaveBeenCalledTimes(1);

    const finish = await issued.finish(outcome);
    expect(finish).toMatchObject({
      status: "recorded",
      disposition: "first_terminal",
      event: {
        sequence: 1,
        payload: { outcomeKind: "outcome_unknown" },
      },
      receipt: {
        nativeState: {
          providerOutcome: "delivery_unknown",
          validationOutcome: "rejected",
          publicationOutcome: "withheld",
        },
      },
    });
    const [attempt] = await connection.database
      .select()
      .from(providerExposureAttempts)
      .where(eq(providerExposureAttempts.attemptId, issued.receipt.attemptId));
    expect(attempt).toMatchObject({
      providerOutcome: "delivery_unknown",
      validationOutcome: "rejected",
      validationOutcomeCode: "runtime_delivery_unknown",
      failureClass: outcome.reason,
      actualInputTokens: null,
      actualOutputTokens: null,
      actualNanoUsd: null,
      publicationOutcome: "withheld",
    });
    const [reservation] = await connection.database
      .select()
      .from(providerBudgetReservations)
      .where(
        eq(
          providerBudgetReservations.graphId,
          fixture.registered.receipt.graphId,
        ),
      );
    expect(reservation?.state).toBe("reserved");
    expect(fixture.fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    "missing_availability",
    "blocked_availability",
    "stale_availability",
    "future_availability",
    "open_semantic",
    "stale_semantic",
    "insufficient_budget",
  ] as const)(
    "denies %s and rolls back callback effects",
    async (scenarioName) => {
      const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-runtime-attempt-${scenarioName}-${randomUUID()}`;
      const fixture = await createAdmissionFixture(
        connection,
        environment,
        fixtureNamespace,
      );
      let beginInput = fixture.makeBeginInput();

      if (scenarioName === "missing_availability") {
        expect(
          await readConversationRuntimeProviderProfileQualificationUsing({
            database: connection.database,
            fixtureNamespace: `${fixtureNamespace}-absent`,
            profile: fixture.profile,
            snapshotTime: new Date(),
          }),
        ).toEqual({
          availability: { status: "absent" },
          semantic: { status: "absent" },
        });
        beginInput = {
          ...beginInput,
          availability: { ...beginInput.availability, gateId: randomUUID() },
        };
      } else if (scenarioName === "blocked_availability") {
        await connection.database
          .update(providerAvailabilityGates)
          .set({ state: "blocked", revision: 2 })
          .where(
            eq(providerAvailabilityGates.gateId, fixture.availability.gateId),
          );
        expect(
          await readConversationRuntimeProviderProfileQualificationUsing({
            database: connection.database,
            fixtureNamespace,
            profile: fixture.profile,
            snapshotTime: new Date(),
          }),
        ).toEqual({
          availability: {
            status: "blocked",
            gateId: fixture.availability.gateId,
            revision: 2,
          },
          semantic: {
            status: "closed",
            breakerId: fixture.semantic.breakerId,
            revision: 1,
          },
        });
      } else if (scenarioName === "stale_availability") {
        beginInput = {
          ...beginInput,
          availability: { ...beginInput.availability, revision: 1 },
        };
      } else if (scenarioName === "future_availability") {
        const snapshotTime = new Date();
        const notBefore = new Date(snapshotTime.getTime() + 5 * 60_000);
        await connection.database
          .update(providerAvailabilityGates)
          .set({ revision: 2, notBefore })
          .where(
            eq(providerAvailabilityGates.gateId, fixture.availability.gateId),
          );
        expect(
          await readConversationRuntimeProviderProfileQualificationUsing({
            database: connection.database,
            fixtureNamespace,
            profile: fixture.profile,
            snapshotTime,
          }),
        ).toEqual({
          availability: {
            status: "not-yet-available",
            gateId: fixture.availability.gateId,
            revision: 2,
            notBefore: notBefore.toISOString(),
          },
          semantic: {
            status: "closed",
            breakerId: fixture.semantic.breakerId,
            revision: 1,
          },
        });
      } else if (scenarioName === "open_semantic") {
        await connection.database
          .update(providerSemanticBreakers)
          .set({ state: "open", revision: 2 })
          .where(
            eq(providerSemanticBreakers.breakerId, fixture.semantic.breakerId),
          );
      } else if (scenarioName === "stale_semantic") {
        beginInput = {
          ...beginInput,
          semantic: { ...beginInput.semantic, revision: 2 },
        };
      } else {
        await connection.database
          .update(providerBudgetReservations)
          .set({ committedInputTokens: 4_600, revision: 2 })
          .where(
            eq(
              providerBudgetReservations.graphId,
              fixture.registered.receipt.graphId,
            ),
          );
        beginInput = { ...beginInput, expectedBudgetRevision: 2 };
      }

      if (
        [
          "blocked_availability",
          "future_availability",
          "open_semantic",
          "stale_semantic",
          "insufficient_budget",
        ].includes(scenarioName)
      ) {
        beginInput = {
          ...beginInput,
          availability: {
            ...beginInput.availability,
            revision:
              scenarioName === "blocked_availability" ||
              scenarioName === "future_availability"
                ? 3
                : 2,
          },
        };
      }
      const [beforeGate] = await connection.database
        .select()
        .from(providerAvailabilityGates)
        .where(
          eq(providerAvailabilityGates.gateId, fixture.availability.gateId),
        );
      expect(beforeGate).toBeDefined();
      const markerDate = new Date("2000-01-01T00:00:00.000Z");
      const modelBudgetEnvironment =
        scenarioName === "open_semantic"
          ? {
              profileId: "standalone_alpha_v1" as const,
              environmentName: `wp13-attempt-${randomUUID().replaceAll("-", "").slice(0, 16)}`,
              hashSecret: `synthetic-wp13-${randomUUID()}-budget-secret`,
            }
          : null;
      const modelBudgetRepository = modelBudgetEnvironment
        ? createModelBudgetRepository({
            database: connection.database,
            environment: modelBudgetEnvironment,
          })
        : null;
      let reservedBudgetDecisionId: string | null = null;
      const authorizeWithMarkerImpl: ConversationRuntimeBeginDispatchInput["authorizeWithin"] =
        async (transaction, identity) => {
          let modelBudgetReservation:
            { decisionId: string; spendScopeHash: string } | undefined;
          if (scenarioName === "open_semantic") {
            if (!modelBudgetRepository) {
              return { status: "unavailable" as const };
            }
            const budgetResult =
              await modelBudgetRepository.reserveAttemptWithin(transaction, {
                operationId: identity.operationId,
                attemptNumber: 1,
                principalScope: fixtureNamespace,
                reservedNanoUsd: 50_000,
              });
            if (budgetResult.status !== "reserved") {
              return { status: "denied" as const };
            }
            modelBudgetReservation = budgetResult.binding;
            reservedBudgetDecisionId = budgetResult.binding.decisionId;
          }
          const [gateBeforeMarker] = await transaction
            .select()
            .from(providerAvailabilityGates)
            .where(
              eq(providerAvailabilityGates.gateId, fixture.availability.gateId),
            );
          if (!gateBeforeMarker) return { status: "unavailable" as const };
          await transaction
            .update(providerAvailabilityGates)
            .set({
              revision: gateBeforeMarker.revision + 1,
              updatedAt: markerDate,
            })
            .where(
              eq(providerAvailabilityGates.gateId, fixture.availability.gateId),
            );
          expect(Object.isFrozen(identity)).toBe(true);
          expect(Reflect.set(identity, "operationId", randomUUID())).toBe(
            false,
          );
          return {
            status: "authorized",
            proof: {
              operationId: identity.operationId,
              scopeKeyDigest: identity.scopeKeyDigest,
              snapshotId: identity.snapshotId,
              requestDigest: identity.requestDigest,
              executionFence: "1",
              authorityDigest: digest(`authority:${fixture.operationId}`),
              leaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
            },
            ...(modelBudgetReservation ? { modelBudgetReservation } : {}),
          };
        };
      const authorizeWithMarker = vi.fn(authorizeWithMarkerImpl);
      beginInput = { ...beginInput, authorizeWithin: authorizeWithMarker };

      const result = await fixture.attemptService.beginDispatch(beginInput);
      expect(result.status).toBe("denied");
      expect(authorizeWithMarker).toHaveBeenCalledTimes(1);
      expect(fixture.fetch).not.toHaveBeenCalled();

      const [afterGate] = await connection.database
        .select()
        .from(providerAvailabilityGates)
        .where(
          eq(providerAvailabilityGates.gateId, fixture.availability.gateId),
        );
      expect(afterGate).toMatchObject({
        state: beforeGate?.state,
        revision: beforeGate?.revision,
      });
      expect(afterGate?.updatedAt).toEqual(beforeGate?.updatedAt);
      const attempts = await connection.database
        .select()
        .from(providerExposureAttempts)
        .where(
          eq(
            providerExposureAttempts.graphId,
            fixture.registered.receipt.graphId,
          ),
        );
      const events = await connection.database
        .select()
        .from(providerRuntimeAttemptEvents)
        .where(
          eq(providerRuntimeAttemptEvents.fixtureNamespace, fixtureNamespace),
        );
      const [reservation] = await connection.database
        .select()
        .from(providerBudgetReservations)
        .where(
          eq(
            providerBudgetReservations.graphId,
            fixture.registered.receipt.graphId,
          ),
        );
      expect(attempts).toHaveLength(0);
      expect(events).toHaveLength(0);
      if (scenarioName === "open_semantic") {
        expect(reservedBudgetDecisionId).toMatch(/^[0-9a-f-]{36}$/i);
        if (!reservedBudgetDecisionId || !modelBudgetEnvironment) {
          throw new Error("Expected a reserved model budget before rollback.");
        }
        const budgetDecisions = await connection.database
          .select()
          .from(runtimeModelBudgetDecisions)
          .where(
            eq(
              runtimeModelBudgetDecisions.decisionId,
              reservedBudgetDecisionId,
            ),
          );
        const budgetCounters = await connection.database
          .select()
          .from(runtimeModelBudgetCounters)
          .where(
            eq(
              runtimeModelBudgetCounters.environmentName,
              modelBudgetEnvironment.environmentName,
            ),
          );
        const attemptBindings = await connection.database
          .select()
          .from(runtimeModelBudgetAttemptBindings)
          .where(
            eq(
              runtimeModelBudgetAttemptBindings.decisionId,
              reservedBudgetDecisionId,
            ),
          );
        expect(budgetDecisions).toHaveLength(0);
        expect(budgetCounters).toHaveLength(0);
        expect(attemptBindings).toHaveLength(0);
      }
      if (scenarioName === "insufficient_budget") {
        expect(reservation).toMatchObject({
          revision: 2,
          committedInputTokens: 4_600,
        });
      } else {
        expect(reservation).toMatchObject({
          revision: 1,
          committedInputTokens: 0,
        });
      }
    },
  );

  it.each(["expired_run", "expired_lease"] as const)(
    "denies %s without committing callback marker",
    async (scenarioName) => {
      const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-runtime-attempt-${scenarioName}-${randomUUID()}`;
      const fixture = await createAdmissionFixture(
        connection,
        environment,
        fixtureNamespace,
        scenarioName === "expired_run"
          ? { deadlineAt: new Date(Date.now() - 60_000).toISOString() }
          : {},
      );
      const [beforeGate] = await connection.database
        .select()
        .from(providerAvailabilityGates)
        .where(
          eq(providerAvailabilityGates.gateId, fixture.availability.gateId),
        );
      const markerDate = new Date("2000-01-01T00:00:00.000Z");
      const authorizeWithMarkerImpl: ConversationRuntimeBeginDispatchInput["authorizeWithin"] =
        async (transaction, identity) => {
          const [gateBeforeMarker] = await transaction
            .select()
            .from(providerAvailabilityGates)
            .where(
              eq(providerAvailabilityGates.gateId, fixture.availability.gateId),
            );
          if (!gateBeforeMarker) return { status: "unavailable" as const };
          await transaction
            .update(providerAvailabilityGates)
            .set({
              revision: gateBeforeMarker.revision + 1,
              updatedAt: markerDate,
            })
            .where(
              eq(providerAvailabilityGates.gateId, fixture.availability.gateId),
            );
          return {
            status: "authorized",
            proof: {
              operationId: identity.operationId,
              scopeKeyDigest: identity.scopeKeyDigest,
              snapshotId: identity.snapshotId,
              requestDigest: identity.requestDigest,
              executionFence: "1",
              authorityDigest: digest(`authority:${fixture.operationId}`),
              leaseExpiresAt:
                scenarioName === "expired_lease"
                  ? new Date(Date.now() - 60_000).toISOString()
                  : new Date(Date.now() + 60_000).toISOString(),
            },
          };
        };
      const authorizeWithMarker = vi.fn(authorizeWithMarkerImpl);
      const result = await fixture.attemptService.beginDispatch({
        ...fixture.makeBeginInput(authorizeWithMarker),
        availability: { ...fixture.makeBeginInput().availability, revision: 2 },
      });
      expect(result.status).toBe("denied");
      expect(authorizeWithMarker).toHaveBeenCalledTimes(1);
      const [afterGate] = await connection.database
        .select()
        .from(providerAvailabilityGates)
        .where(
          eq(providerAvailabilityGates.gateId, fixture.availability.gateId),
        );
      expect(afterGate).toMatchObject({
        state: beforeGate?.state,
        revision: beforeGate?.revision,
      });
      expect(afterGate?.updatedAt).toEqual(beforeGate?.updatedAt);
      const attempts = await connection.database
        .select()
        .from(providerExposureAttempts)
        .where(
          eq(
            providerExposureAttempts.graphId,
            fixture.registered.receipt.graphId,
          ),
        );
      expect(attempts).toHaveLength(0);
      expect(fixture.fetch).not.toHaveBeenCalled();
    },
  );

  it("isolates read and dispatch across namespaces", async () => {
    const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-runtime-attempt-owner-${randomUUID()}`;
    const fixture = await createAdmissionFixture(
      connection,
      environment,
      fixtureNamespace,
    );
    const foreignService = createConversationRuntimeAttemptService({
      database: connection.database,
      fixtureNamespace: `${fixtureNamespace}-other`,
    });
    const foreignRead = await foreignService.read({
      operationId: fixture.operationId,
      nodeId: fixture.registered.receipt.firstNode.nodeId,
    });
    let callbackCount = 0;
    const foreignDispatch = await foreignService.beginDispatch(
      fixture.makeBeginInput(async () => {
        callbackCount += 1;
        return { status: "unavailable" };
      }),
    );
    expect(foreignRead.status).toBe("not_found");
    expect(foreignDispatch.status).toBe("not_found");
    expect(callbackCount).toBe(0);
    expect(fixture.fetch).not.toHaveBeenCalled();
  });

  it("rejects a native ECR attempt without its admission event", async () => {
    const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-runtime-attempt-no-event-${randomUUID()}`;
    const fixture = await createAdmissionFixture(
      connection,
      environment,
      fixtureNamespace,
    );
    const attemptId = randomUUID();
    await expectSqlCause(
      connection.database.transaction(async (transaction) => {
        await transaction.insert(providerExposureAttempts).values({
          attemptId,
          graphId: fixture.registered.receipt.graphId,
          nodeId: fixture.registered.receipt.firstNode.nodeId,
          clientRequestId: randomUUID(),
          providerOutcome: "dispatched",
          validationOutcome: "pending",
          publicationOutcome: "withheld",
          fixtureNamespace,
        });
      }),
      "provider_runtime_attempt_result_required_or_mismatch",
    );
    const attempts = await connection.database
      .select()
      .from(providerExposureAttempts)
      .where(
        eq(
          providerExposureAttempts.graphId,
          fixture.registered.receipt.graphId,
        ),
      );
    expect(attempts).toHaveLength(0);

    const issued = await fixture.attemptService.beginDispatch(
      fixture.makeBeginInput(),
    );
    expect(issued.status).toBe("issued");
    if (issued.status !== "issued") return;
    await expectSqlCause(
      connection.database.insert(providerRuntimeAttemptEvents).values({
        fixtureNamespace,
        attemptId: issued.receipt.attemptId,
        sequence: 1,
        kind: "result",
        payload: {
          schemaVersion: "ecr_runtime_result/1",
          source: "recovery",
          operationId: fixture.operationId,
          graphId: issued.receipt.graphId,
          nodeId: randomUUID(),
          attemptId: issued.receipt.attemptId,
          admissionEventDigest: issued.receipt.eventDigest,
          resultDigest: digest(`wrong-node-result:${issued.receipt.attemptId}`),
          reason: "recovery_without_result",
        },
        eventDigest: digest(`wrong-node-event:${issued.receipt.attemptId}`),
      }),
      "provider_runtime_attempt_result_mismatch",
    );
    await expect(
      connection.pool.query(
        `UPDATE provider_exposure_attempts
         SET provider_outcome = 'runtime_known',
             provider_terminal_at = clock_timestamp(),
             validation_outcome = 'validated',
             validation_outcome_code = 'runtime_contract_validated',
             validated_at = clock_timestamp(),
             publication_outcome = 'withheld',
             failure_class = NULL,
             actual_input_tokens = NULL,
             actual_output_tokens = NULL,
             actual_nano_usd = NULL
         WHERE fixture_namespace = $1 AND attempt_id = $2`,
        [fixtureNamespace, issued.receipt.attemptId],
      ),
    ).rejects.toThrow(/provider_runtime_attempt_result_required_or_mismatch/);
    const [stillDispatched] = await connection.database
      .select()
      .from(providerExposureAttempts)
      .where(eq(providerExposureAttempts.attemptId, issued.receipt.attemptId));
    expect(stillDispatched?.providerOutcome).toBe("dispatched");
    expect(stillDispatched?.validationOutcome).toBe("pending");
  });

  it("rejects runtime_known on a non-ECR provider attempt", async () => {
    const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-runtime-attempt-non-ecr-runtime-known-${randomUUID()}`;
    const legacy = await createNonEcrDispatchedAttempt(
      connection,
      fixtureNamespace,
    );
    await expect(
      connection.pool.query(
        `UPDATE provider_exposure_attempts
         SET provider_outcome = 'runtime_known',
             provider_terminal_at = clock_timestamp(),
             validation_outcome = 'validated',
             validation_outcome_code = 'runtime_contract_validated',
             validated_at = clock_timestamp(),
             publication_outcome = 'withheld',
             failure_class = NULL,
             actual_input_tokens = NULL,
             actual_output_tokens = NULL,
             actual_nano_usd = NULL
         WHERE fixture_namespace = $1 AND attempt_id = $2`,
        [fixtureNamespace, legacy.attemptId],
      ),
    ).rejects.toThrow(/provider_runtime_non_ecr_runtime_known_forbidden/);
    const [attempt] = await connection.database
      .select()
      .from(providerExposureAttempts)
      .where(eq(providerExposureAttempts.attemptId, legacy.attemptId));
    expect(attempt?.providerOutcome).toBe("dispatched");
    expect(attempt?.validationOutcome).toBe("pending");
  });
});
