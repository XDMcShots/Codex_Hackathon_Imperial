import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { eq, sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { parseDemoSessionEnvironment } from "@/server/config/demo-session-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import {
  providerBudgetReservations,
  providerCountAdmissionBindings,
  providerCountAdmissionReceipts,
  providerCountedGenerationBindings,
  providerCountReconciliationBreakers,
  providerCountReconciliationReceipts,
  providerContinuityValidationReceipts,
  providerExposureAttempts,
  providerAvailabilityGates,
  providerInputTokenCountReceipts,
  providerOperationAvailabilityBindings,
  providerOperationBranches,
  providerOperationGraphs,
  providerNodeBudgetTruth,
  providerSemanticBreakers,
  providerSemanticValidationReceipts,
} from "@/server/data/schema";
import {
  countAssistedAdmissionProfileVersion,
  evaluateCountAssistedPreCountDecision,
  freezeCountAssistedAdmissionProfile,
  type CountAssistedAdmissionProfile,
} from "@/server/ai/provider-control/count-assisted-admission-policy";
import { countedOpenAIResponsesReconciliationProfileDigest } from "@/server/ai/provider-control/counted-openai-responses-generation-projection";
import {
  createDeterministicProviderBoundFakeTransport,
  createDeterministicProviderFakeTransport,
  type ProviderBoundTransport,
  type DeterministicProviderFakeTransport,
} from "@/server/ai/provider-control/deterministic-provider-fake-transport";
import type {
  ProviderInputTokenCountOutcome,
  ProviderInputTokenCountTransport,
} from "@/server/ai/provider-control/openai-input-token-count-transport";
import {
  contentFreeCanonicalDigest,
  freezeProviderExecutionProfile,
  type ProviderSemanticEvidence,
} from "@/server/ai/provider-control/provider-execution-profile";
import {
  freezeProviderContinuityLifecycleEvidence,
  providerContinuityEvidenceVersion,
  providerContinuityLifecycleEvidenceVersion,
  type ProviderContinuityEvidence,
} from "@/server/ai/provider-control/provider-continuity-compatibility-profile";
import { capturePrivateCandidateRawReplayEnvelope } from "@/server/ai/contracts/private-candidate-responses-projection";
import {
  createProviderOperationService,
  type ProviderOperationGraphRegistration,
} from "@/server/runtime/provider-operation-service";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

describe("provider operation truth and exposure kernel", () => {
  let connection: DatabaseConnection;
  const environment = parseDemoSessionEnvironment(process.env);
  const runNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-provider-operation-${randomUUID()}`;

  beforeAll(async () => {
    connection = createDatabaseConnection(environment);
    await migrate(connection.database, { migrationsFolder });
  });

  afterAll(async () => {
    await connection.close();
  });

  function service(namespace = `${runNamespace}-${randomUUID()}`) {
    return {
      namespace,
      value: createProviderOperationService({
        database: connection.database,
        fixtureNamespace: namespace,
      }),
    };
  }

  function singleNodeGraph(
    label: string,
    overrides: Partial<ProviderOperationGraphRegistration> = {},
  ): ProviderOperationGraphRegistration {
    const operationId = randomUUID();
    const graphId = randomUUID();
    const nodeId = randomUUID();
    return {
      graphId,
      operationId,
      taskId: "AI-PRI-CONVERSE-001",
      inputProfileId: "private_conversation_v3",
      scopeKeyDigest: digest(`scope:${label}`),
      authorization: {
        state: "authorized",
        revision: 1,
        decisionDigest: digest(`authorization:${label}`),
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
          projectionHash: digest(`projection:${label}`),
          worstCaseInputTokens: 1_000,
          worstCaseOutputTokens: 500,
          worstCaseNanoUsd: 50_000,
          predecessorNodeId: null,
          allowedPredecessorOutcome: null,
          branchGroupKey: null,
        },
      ],
      branches: [],
      ...overrides,
    };
  }

  function dispatchInput(
    graph: ProviderOperationGraphRegistration,
    nodeId = graph.nodes[0]!.nodeId,
    budgetRevision = graph.budget.revision,
  ) {
    return {
      graphId: graph.graphId,
      nodeId,
      expectedAuthorizationRevision: graph.authorization.revision,
      expectedBudgetRevision: budgetRevision,
    } as const;
  }

  function providerExecutionProfile(projectKeyDigest: string) {
    return freezeProviderExecutionProfile({
      version: "provider_execution_profile.v1",
      credentialProfileKey: "openai_primary_v1",
      projectKeyDigest,
      endpointClass: "responses",
      endpointUrl: "https://api.openai.com/v1/responses",
      approvedModelMapping: {
        version: "gpt_5_6_sol_exact_v1",
        requestedModel: "gpt-5.6-sol",
        allowedReturnedModels: ["gpt-5.6-sol"],
      },
      sdk: { packageName: "openai", version: "6.48.0" },
      boundaryVersion: "hardened_openai_responses_boundary.v1",
      configFamily: { key: "responses_exact_v1", version: "v1" },
      pricingFamily: {
        key: "synthetic_pricing",
        version: "v1",
        digest: digest("synthetic-pricing"),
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
  }

  function semanticEvidence(
    profileDigest: string,
    overrides: Partial<ProviderSemanticEvidence> = {},
  ): ProviderSemanticEvidence {
    return {
      version: "provider_semantic_evidence.v1",
      providerExecutionProfileDigest: profileDigest,
      returnedModel: "gpt-5.6-sol",
      effectiveServiceTier: "default",
      store: "not_returned_by_endpoint_contract",
      conversation: "absent_or_null",
      previousResponseId: "absent_or_null",
      background: "false",
      truncation: "disabled",
      reasoningContext: "current_turn",
      reasoningMode: "standard",
      reasoningEffort: "medium",
      reasoningSummary: "null",
      textVerbosity: "medium",
      returnedTextFormatDigest: contentFreeCanonicalDigest(
        "emorapy.responses_text_format.v1",
        { type: "text" },
      ),
      returnedToolsCount: 0,
      returnedToolsDigest: contentFreeCanonicalDigest(
        "emorapy.responses_tools.v1",
        [],
      ),
      returnedToolChoiceDigest: contentFreeCanonicalDigest(
        "emorapy.responses_tool_choice.v1",
        "none",
      ),
      parallelToolCalls: "false",
      maxOutputTokens: 800,
      safetyIdentifierPosture: "not_returned_by_endpoint",
      promptCacheKey: "not_returned_by_endpoint",
      promptCacheOptions: "not_returned_by_endpoint",
      promptCacheRetention: "not_returned_by_endpoint",
      temperature: "absent_or_null",
      topP: "absent_or_null",
      user: "not_returned_by_endpoint",
      inputTokens: 800,
      outputTokens: 300,
      totalTokens: 1_100,
      cachedInputTokens: 0,
      cacheWriteTokens: 0,
      reasoningTokens: 50,
      ...overrides,
    };
  }

  async function availabilityBoundGraph(label: string) {
    const target = service();
    const gate = {
      gateId: randomUUID(),
      credentialProfileKey: "openai_primary_v1",
      projectKeyDigest: digest(`provider-project:${label}`),
      endpointClass: "responses" as const,
      state: "available" as const,
      revision: 1,
      notBefore: null,
      reasonCode: "attested",
      decisionDigest: digest(`availability-decision:${label}`),
    };
    await target.value.registerAvailabilityGate(gate);
    const frozenProfile = providerExecutionProfile(gate.projectKeyDigest);
    const breaker = {
      breakerId: randomUUID(),
      providerExecutionProfile: frozenProfile.profile,
      revision: 1,
      reasonCode: "attested",
      decisionDigest: digest(`semantic-decision:${label}`),
    };
    await target.value.registerSemanticBreaker(breaker);
    const graph = singleNodeGraph(label, {
      availabilityBindings: [
        {
          nodeId: "placeholder",
          gateId: gate.gateId,
          observedRevision: gate.revision,
        },
      ],
    });
    graph.availabilityBindings = [
      {
        nodeId: graph.nodes[0]!.nodeId,
        gateId: gate.gateId,
        observedRevision: gate.revision,
      },
    ];
    graph.semanticBindings = [
      {
        nodeId: graph.nodes[0]!.nodeId,
        breakerId: breaker.breakerId,
        observedRevision: breaker.revision,
        providerExecutionProfileDigest: frozenProfile.digest,
      },
    ];
    await target.value.registerGraph(graph);
    return {
      target,
      gate,
      graph,
      breaker,
      providerExecutionProfile: frozenProfile.profile,
      providerExecutionProfileDigest: frozenProfile.digest,
    };
  }

  function providerDispatchInput(
    registered: Awaited<ReturnType<typeof availabilityBoundGraph>>,
    graph = registered.graph,
    expectedAvailabilityRevision = registered.gate.revision,
  ) {
    return {
      ...dispatchInput(graph),
      expectedAvailabilityRevision,
      expectedSemanticBreakerRevision: registered.breaker.revision,
      expectedProviderExecutionProfileDigest:
        registered.providerExecutionProfileDigest,
      providerExecutionProfile: registered.providerExecutionProfile,
    } as const;
  }

  async function continuityBoundGraph(label: string) {
    const target = service();
    const projectKeyDigest = digest(`continuity-provider-project:${label}`);
    const gate = {
      gateId: randomUUID(),
      credentialProfileKey: "openai_primary_v1",
      projectKeyDigest,
      endpointClass: "responses" as const,
      state: "available" as const,
      revision: 1,
      notBefore: null,
      reasonCode: "attested",
      decisionDigest: digest(`continuity-availability:${label}`),
    };
    await target.value.registerAvailabilityGate(gate);
    const execution = providerExecutionProfile(projectKeyDigest);
    const baseBreaker = {
      breakerId: randomUUID(),
      providerExecutionProfile: execution.profile,
      revision: 1,
      reasonCode: "attested",
      decisionDigest: digest(`continuity-base-breaker:${label}`),
    };
    await target.value.registerSemanticBreaker(baseBreaker);
    const continuityBreaker = await target.value.registerContinuityBreaker({
      breakerId: randomUUID(),
      providerExecutionProfile: execution.profile,
      operationalProfileDigest:
        "e33c1c224ab8c4e97f24b9825dd9ad41224c9f91188c97455e1cfbfc33ab4d9a",
      revision: 1,
      reasonCode: "attested",
      decisionDigest: digest(`continuity-breaker:${label}`),
    });
    const graph = singleNodeGraph(label);
    const nodeId = graph.nodes[0]!.nodeId;
    graph.availabilityBindings = [
      { nodeId, gateId: gate.gateId, observedRevision: gate.revision },
    ];
    graph.semanticBindings = [
      {
        nodeId,
        breakerId: baseBreaker.breakerId,
        observedRevision: baseBreaker.revision,
        providerExecutionProfileDigest: execution.digest,
      },
    ];
    graph.continuityBindings = [
      {
        nodeId,
        breakerId: continuityBreaker.breaker.breakerId,
        observedRevision: continuityBreaker.breaker.revision,
        providerExecutionProfileDigest: execution.digest,
        continuityProfileDigest:
          continuityBreaker.breaker.continuityProfileDigest!,
      },
    ];
    await target.value.registerGraph(graph);
    return {
      target,
      graph,
      gate,
      execution,
      baseBreaker,
      continuityBreaker: continuityBreaker.breaker,
      continuityProfile: continuityBreaker.continuityProfile,
    };
  }

  function continuityDispatchInput(
    registered: Awaited<ReturnType<typeof continuityBoundGraph>>,
    graph = registered.graph,
  ) {
    return {
      ...dispatchInput(graph),
      expectedAvailabilityRevision: registered.gate.revision,
      expectedSemanticBreakerRevision: registered.baseBreaker.revision,
      expectedProviderExecutionProfileDigest: registered.execution.digest,
      expectedContinuityBreakerRevision: registered.continuityBreaker.revision,
      expectedContinuityProfileDigest:
        registered.continuityBreaker.continuityProfileDigest!,
    } as const;
  }

  async function registerAdditionalContinuityGraph(
    registered: Awaited<ReturnType<typeof continuityBoundGraph>>,
    label: string,
  ) {
    const graph = singleNodeGraph(label);
    const nodeId = graph.nodes[0]!.nodeId;
    graph.availabilityBindings = [
      {
        nodeId,
        gateId: registered.gate.gateId,
        observedRevision: registered.gate.revision,
      },
    ];
    graph.semanticBindings = [
      {
        nodeId,
        breakerId: registered.baseBreaker.breakerId,
        observedRevision: registered.baseBreaker.revision,
        providerExecutionProfileDigest: registered.execution.digest,
      },
    ];
    graph.continuityBindings = [
      {
        nodeId,
        breakerId: registered.continuityBreaker.breakerId,
        observedRevision: registered.continuityBreaker.revision,
        providerExecutionProfileDigest: registered.execution.digest,
        continuityProfileDigest:
          registered.continuityBreaker.continuityProfileDigest!,
      },
    ];
    await registered.target.value.registerGraph(graph);
    return graph;
  }

  function continuityEvidence(
    registered: Awaited<ReturnType<typeof continuityBoundGraph>>,
    label: string,
    semanticOverrides: Partial<ProviderSemanticEvidence> = {},
    lifecycleDecision: "validated" | "rejected" = "validated",
  ): ProviderContinuityEvidence {
    const scope = {
      principalScopeDigest: digest(`continuity-principal:${label}`),
      contextSegmentDigest: digest(`continuity-segment:${label}`),
      continuityEpoch: 3,
      eligibilityEpoch: 5,
    };
    const rawReplayEnvelope = capturePrivateCandidateRawReplayEnvelope(scope, {
      id: `resp_${digest(label).slice(0, 16)}`,
      status: "completed",
      output: [
        {
          id: `rs_${digest(`${label}:reasoning`).slice(0, 16)}`,
          type: "reasoning",
          status: "completed",
          summary: [],
          encrypted_content: `opaque-private-canary-${label}`,
        },
        {
          id: `msg_${digest(`${label}:message`).slice(0, 16)}`,
          type: "message",
          role: "assistant",
          status: "completed",
          phase: "final_answer",
          content: [
            {
              type: "output_text",
              text: `private-response-canary-${label}`,
              annotations: [],
            },
          ],
        },
      ],
    });
    return {
      version: providerContinuityEvidenceVersion,
      continuityProfileDigest:
        registered.continuityBreaker.continuityProfileDigest!,
      providerExecutionProfileDigest: registered.execution.digest,
      operationalProfileDigest:
        registered.continuityProfile.operationalProfileDigest,
      semanticEvidence: semanticEvidence(
        registered.execution.digest,
        semanticOverrides,
      ),
      rawReplayEnvelope,
      lifecycleEvidence: freezeProviderContinuityLifecycleEvidence({
        version: providerContinuityLifecycleEvidenceVersion,
        continuityProfileDigest:
          registered.continuityBreaker.continuityProfileDigest!,
        providerExecutionProfileDigest: registered.execution.digest,
        operationalProfileDigest:
          registered.continuityProfile.operationalProfileDigest,
        ...scope,
        sourceVersionClosureDigest: digest(`source-closure:${label}`),
        dependencyClosureDigest: digest(`dependency-closure:${label}`),
        chronologyClosureDigest: digest(`chronology-closure:${label}`),
        invalidationDecision: lifecycleDecision,
      }),
      dependencyDepth: 3,
      coverageEntries: 20,
    };
  }

  async function inputTokenCountBoundGraph(label: string) {
    const target = service();
    const projectKeyDigest = digest(`provider-project:${label}`);
    const gate = {
      gateId: randomUUID(),
      credentialProfileKey: "openai_primary_v1",
      projectKeyDigest,
      endpointClass: "input_tokens" as const,
      state: "available" as const,
      revision: 1,
      notBefore: null,
      reasonCode: "attested",
      decisionDigest: digest(`input-count-availability:${label}`),
    };
    await target.value.registerAvailabilityGate(gate);
    const frozenProfile = providerExecutionProfile(projectKeyDigest);
    const breaker = {
      breakerId: randomUUID(),
      providerExecutionProfile: frozenProfile.profile,
      revision: 1,
      reasonCode: "attested",
      decisionDigest: digest(`input-count-semantic-base:${label}`),
    };
    await target.value.registerSemanticBreaker(breaker);
    const projectionDigest = digest(`input-count-projection:${label}`);
    const graph = singleNodeGraph(label, {
      nodes: [
        {
          nodeId: randomUUID(),
          logicalNodeKey: "input_token_count",
          endpointClass: "input_tokens",
          purpose: "admission_count",
          projectionHash: projectionDigest,
          worstCaseInputTokens: 0,
          worstCaseOutputTokens: 0,
          worstCaseNanoUsd: 50_000,
          predecessorNodeId: null,
          allowedPredecessorOutcome: null,
          branchGroupKey: null,
        },
      ],
    });
    graph.availabilityBindings = [
      {
        nodeId: graph.nodes[0]!.nodeId,
        gateId: gate.gateId,
        observedRevision: gate.revision,
      },
    ];
    graph.semanticBindings = [
      {
        nodeId: graph.nodes[0]!.nodeId,
        breakerId: breaker.breakerId,
        observedRevision: breaker.revision,
        providerExecutionProfileDigest: frozenProfile.digest,
      },
    ];
    await target.value.registerGraph(graph);
    return {
      target,
      gate,
      graph,
      breaker,
      projectionDigest,
      providerExecutionProfile: frozenProfile.profile,
      providerExecutionProfileDigest: frozenProfile.digest,
    };
  }

  function inputTokenCountTransport(
    outcome: ProviderInputTokenCountOutcome,
    beforeHandoff?: (attemptId: string) => Promise<void>,
  ): ProviderInputTokenCountTransport {
    let handoffs = 0;
    return {
      async handoff(envelope) {
        handoffs += 1;
        await beforeHandoff?.(envelope.attemptId);
        return outcome;
      },
      handoffCount: () => handoffs,
    };
  }

  function inputTokenCountDispatchInput(
    registered: Awaited<ReturnType<typeof inputTokenCountBoundGraph>>,
  ) {
    return {
      ...dispatchInput(registered.graph),
      expectedAvailabilityRevision: registered.gate.revision,
      expectedSemanticBreakerRevision: registered.breaker.revision,
      expectedProviderExecutionProfileDigest:
        registered.providerExecutionProfileDigest,
      providerExecutionProfile: registered.providerExecutionProfile,
      projectionDigest: registered.projectionDigest,
    } as const;
  }

  async function countedGenerationBoundGraph(label: string) {
    const target = service();
    const projectKeyDigest = digest(`counted-generation-project:${label}`);
    const profile = providerExecutionProfile(projectKeyDigest);
    const responseGate = {
      gateId: randomUUID(),
      credentialProfileKey: "openai_primary_v1",
      projectKeyDigest,
      endpointClass: "responses" as const,
      state: "available" as const,
      revision: 1,
      notBefore: null,
      reasonCode: "attested",
      decisionDigest: digest(`counted-generation-response-gate:${label}`),
    };
    const countGate = {
      ...responseGate,
      gateId: randomUUID(),
      endpointClass: "input_tokens" as const,
      decisionDigest: digest(`counted-generation-count-gate:${label}`),
    };
    await target.value.registerAvailabilityGate(responseGate);
    await target.value.registerAvailabilityGate(countGate);
    const baseBreaker = {
      breakerId: randomUUID(),
      providerExecutionProfile: profile.profile,
      revision: 1,
      reasonCode: "attested",
      decisionDigest: digest(`counted-generation-base-breaker:${label}`),
    };
    await target.value.registerSemanticBreaker(baseBreaker);
    const reconciliationProfileDigest =
      countedOpenAIResponsesReconciliationProfileDigest(profile.digest);
    const countBreaker = {
      breakerId: randomUUID(),
      providerExecutionProfile: profile.profile,
      reconciliationProfileDigest,
      revision: 1,
      reasonCode: "attested",
      decisionDigest: digest(`counted-generation-count-breaker:${label}`),
    };
    await target.value.registerCountReconciliationBreaker(countBreaker);

    const countNodeId = randomUUID();
    const generationNodeId = randomUUID();
    const countProjectionDigest = digest(`count-projection:${label}`);
    const generationProjectionDigest = digest(`generation-projection:${label}`);
    const bundleDigest = digest(`counted-generation-bundle:${label}`);
    const graph = singleNodeGraph(label, {
      budget: {
        reservationId: randomUUID(),
        revision: 1,
        reservedInputTokens: 2_000,
        reservedOutputTokens: 1_000,
        reservedNanoUsd: 100_000,
      },
      nodes: [
        {
          nodeId: countNodeId,
          logicalNodeKey: "input_token_count",
          endpointClass: "input_tokens",
          purpose: "admission_count",
          projectionHash: countProjectionDigest,
          worstCaseInputTokens: 0,
          worstCaseOutputTokens: 0,
          worstCaseNanoUsd: 10_000,
          predecessorNodeId: null,
          allowedPredecessorOutcome: null,
          branchGroupKey: null,
        },
        {
          nodeId: generationNodeId,
          logicalNodeKey: "reconciliation_generation",
          endpointClass: "responses",
          purpose: "reconciliation_generation",
          projectionHash: generationProjectionDigest,
          worstCaseInputTokens: 1_000,
          worstCaseOutputTokens: 500,
          worstCaseNanoUsd: 50_000,
          predecessorNodeId: countNodeId,
          allowedPredecessorOutcome: "validated_count",
          branchGroupKey: null,
        },
      ],
      availabilityBindings: [
        {
          nodeId: countNodeId,
          gateId: countGate.gateId,
          observedRevision: countGate.revision,
        },
        {
          nodeId: generationNodeId,
          gateId: responseGate.gateId,
          observedRevision: responseGate.revision,
        },
      ],
      semanticBindings: [
        {
          nodeId: countNodeId,
          breakerId: baseBreaker.breakerId,
          observedRevision: baseBreaker.revision,
          providerExecutionProfileDigest: profile.digest,
        },
        {
          nodeId: generationNodeId,
          breakerId: baseBreaker.breakerId,
          observedRevision: baseBreaker.revision,
          providerExecutionProfileDigest: profile.digest,
        },
      ],
      countedGenerationBindings: [
        {
          nodeId: generationNodeId,
          countNodeId,
          breakerId: countBreaker.breakerId,
          observedRevision: countBreaker.revision,
          providerExecutionProfileDigest: profile.digest,
          bundleDigest,
          countProjectionDigest,
          generationProjectionDigest,
        },
      ],
    });
    await target.value.registerGraph(graph);
    return {
      target,
      graph,
      profile,
      responseGate,
      countGate,
      baseBreaker,
      countBreaker,
      countNodeId,
      generationNodeId,
      countProjectionDigest,
      generationProjectionDigest,
      bundleDigest,
    };
  }

  function countedGenerationCountDispatchInput(
    registered: Awaited<ReturnType<typeof countedGenerationBoundGraph>>,
  ) {
    return {
      ...dispatchInput(registered.graph, registered.countNodeId),
      expectedAvailabilityRevision: registered.countGate.revision,
      expectedSemanticBreakerRevision: registered.baseBreaker.revision,
      expectedProviderExecutionProfileDigest: registered.profile.digest,
      providerExecutionProfile: registered.profile.profile,
      projectionDigest: registered.countProjectionDigest,
    } as const;
  }

  function countedGenerationDispatchInput(
    registered: Awaited<ReturnType<typeof countedGenerationBoundGraph>>,
  ) {
    return {
      ...dispatchInput(registered.graph, registered.generationNodeId, 3),
      expectedAvailabilityRevision: registered.responseGate.revision,
      expectedSemanticBreakerRevision: registered.baseBreaker.revision,
      expectedProviderExecutionProfileDigest: registered.profile.digest,
      expectedCountReconciliationBreakerRevision:
        registered.countBreaker.revision,
      expectedCountedGenerationBundleDigest: registered.bundleDigest,
      providerExecutionProfile: registered.profile.profile,
    } as const;
  }

  async function registerAdditionalCountedGenerationGraph(
    registered: Awaited<ReturnType<typeof countedGenerationBoundGraph>>,
    label: string,
  ) {
    const countNodeId = randomUUID();
    const generationNodeId = randomUUID();
    const countProjectionDigest = digest(`count-projection:${label}`);
    const generationProjectionDigest = digest(`generation-projection:${label}`);
    const bundleDigest = digest(`counted-generation-bundle:${label}`);
    const graph = singleNodeGraph(label, {
      budget: {
        reservationId: randomUUID(),
        revision: 1,
        reservedInputTokens: 2_000,
        reservedOutputTokens: 1_000,
        reservedNanoUsd: 100_000,
      },
      nodes: [
        {
          nodeId: countNodeId,
          logicalNodeKey: "input_token_count",
          endpointClass: "input_tokens",
          purpose: "admission_count",
          projectionHash: countProjectionDigest,
          worstCaseInputTokens: 0,
          worstCaseOutputTokens: 0,
          worstCaseNanoUsd: 10_000,
          predecessorNodeId: null,
          allowedPredecessorOutcome: null,
          branchGroupKey: null,
        },
        {
          nodeId: generationNodeId,
          logicalNodeKey: "reconciliation_generation",
          endpointClass: "responses",
          purpose: "reconciliation_generation",
          projectionHash: generationProjectionDigest,
          worstCaseInputTokens: 1_000,
          worstCaseOutputTokens: 500,
          worstCaseNanoUsd: 50_000,
          predecessorNodeId: countNodeId,
          allowedPredecessorOutcome: "validated_count",
          branchGroupKey: null,
        },
      ],
      availabilityBindings: [
        {
          nodeId: countNodeId,
          gateId: registered.countGate.gateId,
          observedRevision: registered.countGate.revision,
        },
        {
          nodeId: generationNodeId,
          gateId: registered.responseGate.gateId,
          observedRevision: registered.responseGate.revision,
        },
      ],
      semanticBindings: [
        {
          nodeId: countNodeId,
          breakerId: registered.baseBreaker.breakerId,
          observedRevision: registered.baseBreaker.revision,
          providerExecutionProfileDigest: registered.profile.digest,
        },
        {
          nodeId: generationNodeId,
          breakerId: registered.baseBreaker.breakerId,
          observedRevision: registered.baseBreaker.revision,
          providerExecutionProfileDigest: registered.profile.digest,
        },
      ],
      countedGenerationBindings: [
        {
          nodeId: generationNodeId,
          countNodeId,
          breakerId: registered.countBreaker.breakerId,
          observedRevision: registered.countBreaker.revision,
          providerExecutionProfileDigest: registered.profile.digest,
          bundleDigest,
          countProjectionDigest,
          generationProjectionDigest,
        },
      ],
    });
    await registered.target.value.registerGraph(graph);
    return {
      ...registered,
      graph,
      countNodeId,
      generationNodeId,
      countProjectionDigest,
      generationProjectionDigest,
      bundleDigest,
    };
  }

  async function completeCountedGeneration(
    registered: Awaited<ReturnType<typeof countedGenerationBoundGraph>>,
    countedInputTokens: number,
    generatedInputTokens: number,
  ) {
    const countResult = await registered.target.value.executeInputTokenCount(
      countedGenerationCountDispatchInput(registered),
      inputTokenCountTransport({
        kind: "completed",
        providerRequestId: `fake_count_${randomUUID()}`,
        responseObject: "response.input_tokens",
        inputTokens: countedInputTokens,
        metadata: { httpStatus: 200 },
      }),
    );
    const generationTransport = createDeterministicProviderBoundFakeTransport({
      outcome: {
        kind: "completed",
        providerRequestId: `fake_generation_${randomUUID()}`,
        usage: {
          inputTokens: generatedInputTokens,
          outputTokens: 300,
          nanoUsd: 30_000,
        },
        semanticEvidence: semanticEvidence(registered.profile.digest, {
          inputTokens: generatedInputTokens,
          totalTokens: generatedInputTokens + 300,
        }),
      },
    });
    const generationResult =
      await registered.target.value.executeWithProviderTransport(
        countedGenerationDispatchInput(registered),
        generationTransport,
      );
    return { countResult, generationResult, generationTransport };
  }

  function countAdmissionProfile(
    registered: Awaited<ReturnType<typeof countedGenerationBoundGraph>>,
  ): CountAssistedAdmissionProfile {
    return {
      version: countAssistedAdmissionProfileVersion,
      providerExecutionProfileDigest: registered.profile.digest,
      reconciliationProfileDigest:
        countedOpenAIResponsesReconciliationProfileDigest(
          registered.profile.digest,
        ),
      requestedModel: "gpt-5.6-sol",
      serviceTier: "default",
      capability: {
        contextWindowTokens: 2_000,
        maxInputTokens: 1_500,
        maxOutputTokens: 800,
      },
      product: {
        maxInputTokens: 800,
        maxTotalTokens: 1_300,
        minimumOutputRunwayTokens: 100,
        maxRequestNanoUsd: 200_000,
      },
      pricing: {
        version: "synthetic_count_admission_v1",
        uncachedInputNanoUsdPerToken: 100,
        outputNanoUsdPerToken: 200,
        tiers: [
          {
            key: "synthetic_standard",
            upToInputTokens: null,
            inputMultiplierNumerator: 1,
            inputMultiplierDenominator: 1,
            outputMultiplierNumerator: 1,
            outputMultiplierDenominator: 1,
          },
        ],
      },
      countExposure: {
        reuse: "prohibited",
        costPosture: "retained_unknown",
        reserveNanoUsd: 10_000,
      },
    };
  }

  async function countAdmissionBoundGraph(label: string) {
    const registered = await countedGenerationBoundGraph(
      `${label}-qualification`,
    );
    const qualificationGeneration = await completeCountedGeneration(
      registered,
      800,
      800,
    );
    const qualification =
      await registered.target.value.recordCountToGenerationReconciliation({
        generationAttemptId:
          qualificationGeneration.generationResult.receipt.attemptId,
        expectedBundleDigest: registered.bundleDigest,
      });
    const admissionProfile = countAdmissionProfile(registered);
    const frozenAdmissionProfile =
      freezeCountAssistedAdmissionProfile(admissionProfile);
    const preCountBounds = {
      lowerBoundInputTokens: 790,
      upperBoundInputTokens: 810,
      reservedOutputTokens: 500,
    } as const;
    const preCountDecision = evaluateCountAssistedPreCountDecision(
      frozenAdmissionProfile,
      preCountBounds,
    );
    expect(preCountDecision.decision).toBe("count_required");

    const countNodeId = randomUUID();
    const primaryNodeId = randomUUID();
    const fallbackNodeId = randomUUID();
    const countProjectionDigest = digest(`admission-count:${label}`);
    const primaryProjectionDigest = digest(`admission-primary:${label}`);
    const fallbackProjectionDigest = digest(`admission-fallback:${label}`);
    const bundleDigest = digest(`admission-bundle:${label}`);
    const branchGroupKey = "count_admission";
    const graph = singleNodeGraph(label, {
      budget: {
        reservationId: randomUUID(),
        revision: 1,
        reservedInputTokens: 2_000,
        reservedOutputTokens: 1_000,
        reservedNanoUsd: 500_000,
      },
      nodes: [
        {
          nodeId: countNodeId,
          logicalNodeKey: "input_token_count",
          endpointClass: "input_tokens",
          purpose: "admission_count",
          projectionHash: countProjectionDigest,
          worstCaseInputTokens: 0,
          worstCaseOutputTokens: 0,
          worstCaseNanoUsd: 10_000,
          predecessorNodeId: null,
          allowedPredecessorOutcome: null,
          branchGroupKey: null,
        },
        {
          nodeId: primaryNodeId,
          logicalNodeKey: "counted_primary_generation",
          endpointClass: "responses",
          purpose: "reconciliation_generation",
          projectionHash: primaryProjectionDigest,
          worstCaseInputTokens: 800,
          worstCaseOutputTokens: 500,
          worstCaseNanoUsd: 180_000,
          predecessorNodeId: countNodeId,
          allowedPredecessorOutcome: "validated_fit",
          branchGroupKey,
        },
        {
          nodeId: fallbackNodeId,
          logicalNodeKey: "predeclared_exact_fallback_generation",
          endpointClass: "responses",
          purpose: "generation",
          projectionHash: fallbackProjectionDigest,
          worstCaseInputTokens: 500,
          worstCaseOutputTokens: 500,
          worstCaseNanoUsd: 150_000,
          predecessorNodeId: countNodeId,
          allowedPredecessorOutcome: "validated_over_limit",
          branchGroupKey,
        },
      ],
      branches: [{ branchGroupKey, version: 1 }],
      availabilityBindings: [
        {
          nodeId: countNodeId,
          gateId: registered.countGate.gateId,
          observedRevision: registered.countGate.revision,
        },
        {
          nodeId: primaryNodeId,
          gateId: registered.responseGate.gateId,
          observedRevision: registered.responseGate.revision,
        },
        {
          nodeId: fallbackNodeId,
          gateId: registered.responseGate.gateId,
          observedRevision: registered.responseGate.revision,
        },
      ],
      semanticBindings: [
        {
          nodeId: countNodeId,
          breakerId: registered.baseBreaker.breakerId,
          observedRevision: registered.baseBreaker.revision,
          providerExecutionProfileDigest: registered.profile.digest,
        },
        {
          nodeId: primaryNodeId,
          breakerId: registered.baseBreaker.breakerId,
          observedRevision: registered.baseBreaker.revision,
          providerExecutionProfileDigest: registered.profile.digest,
        },
        {
          nodeId: fallbackNodeId,
          breakerId: registered.baseBreaker.breakerId,
          observedRevision: registered.baseBreaker.revision,
          providerExecutionProfileDigest: registered.profile.digest,
        },
      ],
      countedGenerationBindings: [
        {
          nodeId: primaryNodeId,
          countNodeId,
          breakerId: registered.countBreaker.breakerId,
          observedRevision: registered.countBreaker.revision,
          providerExecutionProfileDigest: registered.profile.digest,
          bundleDigest,
          countProjectionDigest,
          generationProjectionDigest: primaryProjectionDigest,
        },
      ],
      countAdmissionBindings: [
        {
          bindingId: randomUUID(),
          countNodeId,
          primaryNodeId,
          fallbackNodeId,
          branchGroupKey,
          admissionProfileDigest: frozenAdmissionProfile.digest,
          providerExecutionProfileDigest: registered.profile.digest,
          reconciliationProfileDigest:
            countedOpenAIResponsesReconciliationProfileDigest(
              registered.profile.digest,
            ),
          preCountDecisionDigest: preCountDecision.decisionDigest,
          qualificationEvidenceDigest: qualification.evidenceDigest,
          countExposureReserveNanoUsd: 10_000,
          primaryProjectionDigest,
          fallbackProjectionDigest,
        },
      ],
    });
    await registered.target.value.registerGraph(graph);
    return {
      ...registered,
      graph,
      admissionProfile,
      frozenAdmissionProfile,
      preCountBounds,
      preCountDecision,
      qualification,
      countNodeId,
      primaryNodeId,
      fallbackNodeId,
      countProjectionDigest,
      primaryProjectionDigest,
      fallbackProjectionDigest,
      bundleDigest,
      branchGroupKey,
    };
  }

  function countAdmissionCountDispatchInput(
    registered: Awaited<ReturnType<typeof countAdmissionBoundGraph>>,
  ) {
    return {
      ...dispatchInput(registered.graph, registered.countNodeId),
      expectedAvailabilityRevision: registered.countGate.revision,
      expectedSemanticBreakerRevision: registered.baseBreaker.revision,
      expectedProviderExecutionProfileDigest: registered.profile.digest,
      providerExecutionProfile: registered.profile.profile,
      projectionDigest: registered.countProjectionDigest,
    } as const;
  }

  function countAdmissionGenerationDispatchInput(
    registered: Awaited<ReturnType<typeof countAdmissionBoundGraph>>,
    nodeId: string,
  ) {
    const primary = nodeId === registered.primaryNodeId;
    return {
      ...dispatchInput(registered.graph, nodeId, 3),
      expectedBranchVersion: 2,
      expectedAvailabilityRevision: registered.responseGate.revision,
      expectedSemanticBreakerRevision: registered.baseBreaker.revision,
      expectedProviderExecutionProfileDigest: registered.profile.digest,
      ...(primary
        ? {
            expectedCountReconciliationBreakerRevision:
              registered.countBreaker.revision,
            expectedCountedGenerationBundleDigest: registered.bundleDigest,
          }
        : {}),
      providerExecutionProfile: registered.profile.profile,
    } as const;
  }

  async function registerAdditionalBoundGraph(
    registered: Awaited<ReturnType<typeof availabilityBoundGraph>>,
    label: string,
  ) {
    const graph = singleNodeGraph(label);
    graph.availabilityBindings = [
      {
        nodeId: graph.nodes[0]!.nodeId,
        gateId: registered.gate.gateId,
        observedRevision: registered.gate.revision,
      },
    ];
    graph.semanticBindings = [
      {
        nodeId: graph.nodes[0]!.nodeId,
        breakerId: registered.breaker.breakerId,
        observedRevision: registered.breaker.revision,
        providerExecutionProfileDigest:
          registered.providerExecutionProfileDigest,
      },
    ];
    await registered.target.value.registerGraph(graph);
    return graph;
  }

  function completedProviderTransport(
    registered: Awaited<ReturnType<typeof availabilityBoundGraph>>,
    evidenceOverrides: Partial<ProviderSemanticEvidence> = {},
  ) {
    return createDeterministicProviderBoundFakeTransport({
      outcome: {
        kind: "completed",
        providerRequestId: `fake_req_${randomUUID()}`,
        usage: { inputTokens: 800, outputTokens: 300, nanoUsd: 30_000 },
        semanticEvidence: semanticEvidence(
          registered.providerExecutionProfileDigest,
          evidenceOverrides,
        ),
      },
    });
  }

  it("[EMO-CTX-PROVIDER-032] writes ahead, records an immutable count receipt, and never fabricates generation usage", async () => {
    const registered = await inputTokenCountBoundGraph("input-count-success");
    let stateBeforeHandoff: string | undefined;
    const transport = inputTokenCountTransport(
      {
        kind: "completed",
        providerRequestId: `fake_count_${randomUUID()}`,
        responseObject: "response.input_tokens",
        inputTokens: 1_234,
        metadata: { httpStatus: 200 },
      },
      async (attemptId) => {
        const [attempt] = await connection.database
          .select({ providerOutcome: providerExposureAttempts.providerOutcome })
          .from(providerExposureAttempts)
          .where(eq(providerExposureAttempts.attemptId, attemptId));
        stateBeforeHandoff = attempt?.providerOutcome;
      },
    );

    const result = await registered.target.value.executeInputTokenCount(
      inputTokenCountDispatchInput(registered),
      transport,
    );
    const [attempt] = await connection.database
      .select()
      .from(providerExposureAttempts)
      .where(eq(providerExposureAttempts.attemptId, result.receipt.attemptId));
    const [receipt] = await connection.database
      .select()
      .from(providerInputTokenCountReceipts)
      .where(
        eq(providerInputTokenCountReceipts.attemptId, result.receipt.attemptId),
      );
    const [reservation] = await connection.database
      .select()
      .from(providerBudgetReservations)
      .where(eq(providerBudgetReservations.graphId, registered.graph.graphId));

    expect(stateBeforeHandoff).toBe("dispatched");
    expect(transport.handoffCount()).toBe(1);
    expect(result.receipt).toMatchObject({
      providerOutcome: "count_completed",
      validationOutcome: "validated",
      validationOutcomeCode: "validated_count",
      publicationOutcome: "withheld",
    });
    expect(attempt).toMatchObject({
      actualInputTokens: null,
      actualOutputTokens: null,
      actualNanoUsd: null,
    });
    expect(receipt).toMatchObject({
      projectionDigest: registered.projectionDigest,
      providerExecutionProfileDigest: registered.providerExecutionProfileDigest,
      receiptVersion: "provider_input_token_count_receipt.v1",
      responseObject: "response.input_tokens",
      inputTokens: 1_234,
      observedAvailabilityRevision: 1,
      observedSemanticRevision: 1,
      providerHttpStatus: 200,
    });
    expect(reservation).toMatchObject({
      state: "retained_unknown",
      committedNanoUsd: 50_000,
      actualInputTokens: 0,
      actualOutputTokens: 0,
      actualNanoUsd: 0,
    });
    expect(JSON.stringify(receipt)).not.toContain("input-count-success");
    await expect(
      registered.target.value.publishValidatedAttempt({
        attemptId: result.receipt.attemptId,
      }),
    ).rejects.toMatchObject({ code: "budget_not_publishable" });
  });

  it("[EMO-CTX-PROVIDER-033] gives stale or blocked input-count authority zero handoffs", async () => {
    const registered = await inputTokenCountBoundGraph("input-count-blocked");
    await registered.target.value.transitionAvailabilityGate({
      gateId: registered.gate.gateId,
      expectedRevision: registered.gate.revision,
      nextState: "blocked",
      notBefore: null,
      reasonCode: "operator_blocked",
      decisionDigest: digest("input-count-blocked-transition"),
    });
    const transport = inputTokenCountTransport({
      kind: "completed",
      providerRequestId: `fake_count_${randomUUID()}`,
      responseObject: "response.input_tokens",
      inputTokens: 1,
      metadata: { httpStatus: 200 },
    });

    await expect(
      registered.target.value.executeInputTokenCount(
        inputTokenCountDispatchInput(registered),
        transport,
      ),
    ).rejects.toMatchObject({ code: "availability_revision_stale" });
    expect(transport.handoffCount()).toBe(0);
  });

  it("[EMO-CTX-PROVIDER-034] permits one input-count handoff across duplicate workers", async () => {
    const registered = await inputTokenCountBoundGraph("input-count-race");
    const transport = inputTokenCountTransport({
      kind: "completed",
      providerRequestId: `fake_count_${randomUUID()}`,
      responseObject: "response.input_tokens",
      inputTokens: 777,
      metadata: { httpStatus: 200 },
    });
    const input = inputTokenCountDispatchInput(registered);

    const results = await Promise.all([
      registered.target.value.executeInputTokenCount(input, transport),
      registered.target.value.executeInputTokenCount(input, transport),
    ]);

    expect(transport.handoffCount()).toBe(1);
    expect(results.map((result) => result.disposition).sort()).toEqual([
      "dispatched",
      "replayed",
    ]);
    expect(
      new Set(results.map((result) => result.receipt.attemptId)).size,
    ).toBe(1);
  });

  it("[EMO-CTX-PROVIDER-035] makes an ambiguous post-dispatch count failure terminal without retry", async () => {
    const registered = await inputTokenCountBoundGraph("input-count-unknown");
    let handoffs = 0;
    const transport: ProviderInputTokenCountTransport = {
      async handoff() {
        handoffs += 1;
        throw new Error("synthetic_post_dispatch_ambiguity");
      },
      handoffCount: () => handoffs,
    };

    const result = await registered.target.value.executeInputTokenCount(
      inputTokenCountDispatchInput(registered),
      transport,
    );
    const replay = await registered.target.value.executeInputTokenCount(
      inputTokenCountDispatchInput(registered),
      transport,
    );

    expect(transport.handoffCount()).toBe(1);
    expect(result.receipt.providerOutcome).toBe("delivery_unknown");
    expect(replay).toMatchObject({
      disposition: "replayed",
      receipt: { providerOutcome: "delivery_unknown" },
    });
  });

  it("[EMO-CTX-PROVIDER-036] isolates input-count invalid responses from the Responses semantic breaker", async () => {
    const registered = await inputTokenCountBoundGraph("input-count-invalid");
    const transport = inputTokenCountTransport({
      kind: "failed",
      failureClass: "provider_invalid_response",
      providerRequestId: `fake_count_${randomUUID()}`,
      metadata: { httpStatus: 200 },
    });

    const result = await registered.target.value.executeInputTokenCount(
      inputTokenCountDispatchInput(registered),
      transport,
    );
    const [breaker] = await connection.database
      .select()
      .from(providerSemanticBreakers)
      .where(
        eq(providerSemanticBreakers.breakerId, registered.breaker.breakerId),
      );
    const [gate] = await connection.database
      .select()
      .from(providerAvailabilityGates)
      .where(eq(providerAvailabilityGates.gateId, registered.gate.gateId));
    const [reservation] = await connection.database
      .select()
      .from(providerBudgetReservations)
      .where(eq(providerBudgetReservations.graphId, registered.graph.graphId));

    expect(result.receipt).toMatchObject({
      providerOutcome: "failed",
      validationOutcome: "rejected",
      validationOutcomeCode: "provider_invalid_response",
    });
    expect(breaker).toMatchObject({ state: "closed", revision: 1 });
    expect(gate).toMatchObject({
      endpointClass: "input_tokens",
      state: "available",
      revision: 1,
    });
    expect(reservation).toMatchObject({
      state: "retained_unknown",
      actualInputTokens: 0,
      actualOutputTokens: 0,
      actualNanoUsd: 0,
    });
  });

  it("[EMO-CTX-PROVIDER-037] rejects direct-SQL count receipt mutation, deletion, and receiptless completion", async () => {
    const registered = await inputTokenCountBoundGraph("input-count-db-guard");
    const result = await registered.target.value.executeInputTokenCount(
      inputTokenCountDispatchInput(registered),
      inputTokenCountTransport({
        kind: "completed",
        providerRequestId: `fake_count_${randomUUID()}`,
        responseObject: "response.input_tokens",
        inputTokens: 456,
        metadata: { httpStatus: 200 },
      }),
    );

    await expect(
      connection.database.execute(sql`
        update provider_input_token_count_receipts
        set input_tokens = 457
        where fixture_namespace = ${registered.target.namespace}
          and attempt_id = ${result.receipt.attemptId}
      `),
    ).rejects.toThrow();
    await expect(
      connection.database.execute(sql`
        delete from provider_input_token_count_receipts
        where fixture_namespace = ${registered.target.namespace}
          and attempt_id = ${result.receipt.attemptId}
      `),
    ).rejects.toThrow();

    const receiptless = await inputTokenCountBoundGraph(
      "input-count-receiptless",
    );
    const dispatched = await receiptless.target.value.beginProviderDispatch(
      inputTokenCountDispatchInput(receiptless),
    );
    await expect(
      connection.database.execute(sql`
        update provider_exposure_attempts
        set provider_request_id = ${`fake_count_${randomUUID()}`},
            provider_outcome = 'count_completed',
            validation_outcome = 'validated',
            validation_outcome_code = 'validated_count',
            publication_outcome = 'withheld',
            provider_terminal_at = now(),
            validated_at = now()
        where fixture_namespace = ${receiptless.target.namespace}
          and attempt_id = ${dispatched.receipt.attemptId}
      `),
    ).rejects.toThrow();
  });

  it("[EMO-CTX-PROVIDER-038] rejects cross-profile count authority before any graph can dispatch", async () => {
    const target = service();
    const gate = {
      gateId: randomUUID(),
      credentialProfileKey: "openai_primary_v1",
      projectKeyDigest: digest("count-authority-project-a"),
      endpointClass: "input_tokens" as const,
      state: "available" as const,
      revision: 1,
      notBefore: null,
      reasonCode: "attested",
      decisionDigest: digest("count-authority-gate"),
    };
    await target.value.registerAvailabilityGate(gate);
    const frozenProfile = providerExecutionProfile(
      digest("count-authority-project-b"),
    );
    const breaker = {
      breakerId: randomUUID(),
      providerExecutionProfile: frozenProfile.profile,
      revision: 1,
      reasonCode: "attested",
      decisionDigest: digest("count-authority-breaker"),
    };
    await target.value.registerSemanticBreaker(breaker);
    const graph = singleNodeGraph("count-authority-mismatch", {
      nodes: [
        {
          nodeId: randomUUID(),
          logicalNodeKey: "input_token_count",
          endpointClass: "input_tokens",
          purpose: "admission_count",
          projectionHash: digest("count-authority-projection"),
          worstCaseInputTokens: 0,
          worstCaseOutputTokens: 0,
          worstCaseNanoUsd: 1,
          predecessorNodeId: null,
          allowedPredecessorOutcome: null,
          branchGroupKey: null,
        },
      ],
    });
    graph.availabilityBindings = [
      {
        nodeId: graph.nodes[0]!.nodeId,
        gateId: gate.gateId,
        observedRevision: gate.revision,
      },
    ];
    graph.semanticBindings = [
      {
        nodeId: graph.nodes[0]!.nodeId,
        breakerId: breaker.breakerId,
        observedRevision: breaker.revision,
        providerExecutionProfileDigest: frozenProfile.digest,
      },
    ];

    await expect(target.value.registerGraph(graph)).rejects.toThrow();
    const rows = await connection.database
      .select({ graphId: providerOperationGraphs.graphId })
      .from(providerOperationGraphs)
      .where(eq(providerOperationGraphs.graphId, graph.graphId));
    expect(rows).toHaveLength(0);
  });

  it("[EMO-CTX-PROVIDER-040] durably reconciles one pre-frozen count and generation identity without granting publication", async () => {
    const registered = await countedGenerationBoundGraph(
      "counted-generation-equal",
    );
    const { countResult, generationResult, generationTransport } =
      await completeCountedGeneration(registered, 800, 800);
    const receipt =
      await registered.target.value.recordCountToGenerationReconciliation({
        generationAttemptId: generationResult.receipt.attemptId,
        expectedBundleDigest: registered.bundleDigest,
      });
    const replay =
      await registered.target.value.recordCountToGenerationReconciliation({
        generationAttemptId: generationResult.receipt.attemptId,
        expectedBundleDigest: registered.bundleDigest,
      });
    const [binding] = await connection.database
      .select()
      .from(providerCountedGenerationBindings)
      .where(
        eq(
          providerCountedGenerationBindings.nodeId,
          registered.generationNodeId,
        ),
      );
    const [breaker] = await connection.database
      .select()
      .from(providerCountReconciliationBreakers)
      .where(
        eq(
          providerCountReconciliationBreakers.breakerId,
          registered.countBreaker.breakerId,
        ),
      );
    const [reservation] = await connection.database
      .select()
      .from(providerBudgetReservations)
      .where(eq(providerBudgetReservations.graphId, registered.graph.graphId));

    expect(generationTransport.handoffCount()).toBe(1);
    expect(countResult.receipt.validationOutcomeCode).toBe("validated_count");
    expect(generationResult.receipt).toMatchObject({
      providerOutcome: "completed",
      validationOutcome: "validated",
      publicationOutcome: "withheld",
      countReconciliationBreakerId: registered.countBreaker.breakerId,
      countReconciliationBreakerRevision: 1,
      countedGenerationBundleDigest: registered.bundleDigest,
    });
    expect(binding).toMatchObject({
      countNodeId: registered.countNodeId,
      bundleDigest: registered.bundleDigest,
      countProjectionDigest: registered.countProjectionDigest,
      generationProjectionDigest: registered.generationProjectionDigest,
    });
    expect(receipt).toMatchObject({
      countAttemptId: countResult.receipt.attemptId,
      generationAttemptId: generationResult.receipt.attemptId,
      decision: "reconciled_equal",
      outcomeCode: "count_usage_equal",
      countedInputTokens: 800,
      generatedInputTokens: 800,
      observedBreakerRevision: 1,
      resultingBreakerRevision: 1,
    });
    expect(replay).toEqual(receipt);
    expect(breaker).toMatchObject({ state: "closed", revision: 1 });
    expect(reservation).toMatchObject({
      state: "reserved",
      committedNanoUsd: 60_000,
      actualInputTokens: 800,
      actualOutputTokens: 300,
      actualNanoUsd: 30_000,
    });
    expect(JSON.stringify(receipt)).not.toContain("counted-generation-equal");
    await expect(
      registered.target.value.publishValidatedAttempt({
        attemptId: generationResult.receipt.attemptId,
      }),
    ).rejects.toMatchObject({
      code: "count_assisted_publication_not_authorized",
    });
  });

  it("[EMO-CTX-PROVIDER-041] opens only the count-reconciliation breaker on zero-tolerance mismatch and fences later generation", async () => {
    const registered = await countedGenerationBoundGraph(
      "counted-generation-mismatch",
    );
    const later = await registerAdditionalCountedGenerationGraph(
      registered,
      "counted-generation-after-mismatch",
    );
    const { generationResult } = await completeCountedGeneration(
      registered,
      800,
      801,
    );
    const receipt =
      await registered.target.value.recordCountToGenerationReconciliation({
        generationAttemptId: generationResult.receipt.attemptId,
        expectedBundleDigest: registered.bundleDigest,
      });
    const [countBreaker] = await connection.database
      .select()
      .from(providerCountReconciliationBreakers)
      .where(
        eq(
          providerCountReconciliationBreakers.breakerId,
          registered.countBreaker.breakerId,
        ),
      );
    const [baseBreaker] = await connection.database
      .select()
      .from(providerSemanticBreakers)
      .where(
        eq(
          providerSemanticBreakers.breakerId,
          registered.baseBreaker.breakerId,
        ),
      );

    expect(receipt).toMatchObject({
      decision: "rejected_mismatch",
      outcomeCode: "count_usage_mismatch",
      countedInputTokens: 800,
      generatedInputTokens: 801,
      observedBreakerRevision: 1,
      resultingBreakerRevision: 2,
    });
    expect(countBreaker).toMatchObject({ state: "open", revision: 2 });
    expect(baseBreaker).toMatchObject({ state: "closed", revision: 1 });
    expect(generationResult.receipt.publicationOutcome).toBe("withheld");

    const peer = service(registered.target.namespace).value;
    await peer.executeInputTokenCount(
      countedGenerationCountDispatchInput(later),
      inputTokenCountTransport({
        kind: "completed",
        providerRequestId: `fake_count_${randomUUID()}`,
        responseObject: "response.input_tokens",
        inputTokens: 800,
        metadata: { httpStatus: 200 },
      }),
    );
    const mustNotRun = createDeterministicProviderBoundFakeTransport({
      outcome: { kind: "failed", failureClass: "must_not_run" },
    });
    await expect(
      peer.executeWithProviderTransport(
        countedGenerationDispatchInput(later),
        mustNotRun,
      ),
    ).rejects.toMatchObject({
      code: "count_reconciliation_breaker_not_current",
    });
    expect(mustNotRun.handoffCount()).toBe(0);
  });

  it("[EMO-CTX-PROVIDER-042] treats failed or identity-mismatched generations as non-comparable without opening the count breaker", async () => {
    const registered = await countedGenerationBoundGraph(
      "counted-generation-not-comparable",
    );
    await registered.target.value.executeInputTokenCount(
      countedGenerationCountDispatchInput(registered),
      inputTokenCountTransport({
        kind: "completed",
        providerRequestId: `fake_count_${randomUUID()}`,
        responseObject: "response.input_tokens",
        inputTokens: 800,
        metadata: { httpStatus: 200 },
      }),
    );
    const failed = await registered.target.value.executeWithProviderTransport(
      countedGenerationDispatchInput(registered),
      createDeterministicProviderBoundFakeTransport({
        outcome: {
          kind: "failed",
          failureClass: "provider_permission",
        },
      }),
    );

    await expect(
      registered.target.value.recordCountToGenerationReconciliation({
        generationAttemptId: failed.receipt.attemptId,
        expectedBundleDigest: registered.bundleDigest,
      }),
    ).rejects.toMatchObject({
      code: "count_reconciliation_generation_not_comparable",
    });
    await expect(
      registered.target.value.recordCountToGenerationReconciliation({
        generationAttemptId: failed.receipt.attemptId,
        expectedBundleDigest: digest("wrong-bundle"),
      }),
    ).rejects.toMatchObject({ code: "count_reconciliation_identity_mismatch" });
    const [breaker] = await connection.database
      .select()
      .from(providerCountReconciliationBreakers)
      .where(
        eq(
          providerCountReconciliationBreakers.breakerId,
          registered.countBreaker.breakerId,
        ),
      );
    expect(breaker).toMatchObject({ state: "closed", revision: 1 });
  });

  it("[EMO-CTX-PROVIDER-043] rejects direct-SQL reconciliation mutation, binding drift, and breaker reset", async () => {
    const registered = await countedGenerationBoundGraph(
      "counted-generation-db-guards",
    );
    const { generationResult } = await completeCountedGeneration(
      registered,
      800,
      801,
    );
    await registered.target.value.recordCountToGenerationReconciliation({
      generationAttemptId: generationResult.receipt.attemptId,
      expectedBundleDigest: registered.bundleDigest,
    });

    await expect(
      connection.database.execute(sql`
        update provider_count_reconciliation_receipts
        set counted_input_tokens = 801
        where fixture_namespace = ${registered.target.namespace}
          and generation_attempt_id = ${generationResult.receipt.attemptId}
      `),
    ).rejects.toThrow();
    await expect(
      connection.database.execute(sql`
        update provider_counted_generation_bindings
        set bundle_digest = ${digest("mutated-bundle")}
        where fixture_namespace = ${registered.target.namespace}
          and node_id = ${registered.generationNodeId}
      `),
    ).rejects.toThrow();
    await expect(
      connection.database.execute(sql`
        update provider_exposure_attempts
        set counted_generation_bundle_digest = ${digest("mutated-attempt")}
        where fixture_namespace = ${registered.target.namespace}
          and attempt_id = ${generationResult.receipt.attemptId}
      `),
    ).rejects.toThrow();
    await expect(
      connection.database.execute(sql`
        update provider_count_reconciliation_breakers
        set state = 'closed', revision = 3
        where fixture_namespace = ${registered.target.namespace}
          and breaker_id = ${registered.countBreaker.breakerId}
      `),
    ).rejects.toThrow();
  });

  it("[EMO-CTX-PROVIDER-044] rejects a non-canonical reconciliation profile and crossed count-generation identity", async () => {
    const registered = await countedGenerationBoundGraph(
      "counted-generation-crossed-identity",
    );
    await expect(
      registered.target.value.registerCountReconciliationBreaker({
        breakerId: randomUUID(),
        providerExecutionProfile: registered.profile.profile,
        reconciliationProfileDigest: digest("non-canonical-profile"),
        revision: 1,
        reasonCode: "attested",
        decisionDigest: digest("non-canonical-profile-decision"),
      }),
    ).rejects.toMatchObject({
      code: "count_reconciliation_profile_digest_mismatch",
    });

    const graph = singleNodeGraph("counted-generation-crossed-graph", {
      budget: {
        reservationId: randomUUID(),
        revision: 1,
        reservedInputTokens: 2_000,
        reservedOutputTokens: 1_000,
        reservedNanoUsd: 100_000,
      },
      nodes: [
        {
          nodeId: randomUUID(),
          logicalNodeKey: "input_token_count",
          endpointClass: "input_tokens",
          purpose: "admission_count",
          projectionHash: digest("crossed-count-projection"),
          worstCaseInputTokens: 0,
          worstCaseOutputTokens: 0,
          worstCaseNanoUsd: 10_000,
          predecessorNodeId: null,
          allowedPredecessorOutcome: null,
          branchGroupKey: null,
        },
      ],
    });
    const countNode = graph.nodes[0]!;
    const generationNode = {
      nodeId: randomUUID(),
      logicalNodeKey: "reconciliation_generation",
      endpointClass: "responses" as const,
      purpose: "reconciliation_generation" as const,
      projectionHash: digest("crossed-generation-projection"),
      worstCaseInputTokens: 1_000,
      worstCaseOutputTokens: 500,
      worstCaseNanoUsd: 50_000,
      predecessorNodeId: countNode.nodeId,
      allowedPredecessorOutcome: "validated_count" as const,
      branchGroupKey: null,
    };
    graph.nodes.push(generationNode);
    graph.availabilityBindings = [
      {
        nodeId: countNode.nodeId,
        gateId: registered.countGate.gateId,
        observedRevision: registered.countGate.revision,
      },
      {
        nodeId: generationNode.nodeId,
        gateId: registered.responseGate.gateId,
        observedRevision: registered.responseGate.revision,
      },
    ];
    graph.semanticBindings = [
      {
        nodeId: countNode.nodeId,
        breakerId: registered.baseBreaker.breakerId,
        observedRevision: registered.baseBreaker.revision,
        providerExecutionProfileDigest: registered.profile.digest,
      },
      {
        nodeId: generationNode.nodeId,
        breakerId: registered.baseBreaker.breakerId,
        observedRevision: registered.baseBreaker.revision,
        providerExecutionProfileDigest: registered.profile.digest,
      },
    ];
    graph.countedGenerationBindings = [
      {
        nodeId: generationNode.nodeId,
        countNodeId: countNode.nodeId,
        breakerId: registered.countBreaker.breakerId,
        observedRevision: registered.countBreaker.revision,
        providerExecutionProfileDigest: registered.profile.digest,
        bundleDigest: digest("crossed-bundle"),
        countProjectionDigest: digest("not-the-count-node-projection"),
        generationProjectionDigest: generationNode.projectionHash,
      },
    ];

    await expect(
      registered.target.value.registerGraph(graph),
    ).rejects.toMatchObject({
      code: "counted_generation_binding_topology_invalid",
    });
    const rows = await connection.database
      .select({ graphId: providerOperationGraphs.graphId })
      .from(providerOperationGraphs)
      .where(eq(providerOperationGraphs.graphId, graph.graphId));
    expect(rows).toHaveLength(0);
  });

  it("[EMO-CTX-PROVIDER-045] rejects a direct-SQL receipt whose decision and outcome shape disagree", async () => {
    const registered = await countedGenerationBoundGraph(
      "counted-generation-receipt-shape",
    );
    const { countResult, generationResult } = await completeCountedGeneration(
      registered,
      700,
      700,
    );

    await expect(
      connection.database.insert(providerCountReconciliationReceipts).values({
        generationAttemptId: generationResult.receipt.attemptId,
        countAttemptId: countResult.receipt.attemptId,
        graphId: registered.graph.graphId,
        breakerId: registered.countBreaker.breakerId,
        observedBreakerRevision: 1,
        resultingBreakerRevision: 1,
        providerExecutionProfileDigest: registered.profile.digest,
        bundleDigest: registered.bundleDigest,
        countProjectionDigest: registered.countProjectionDigest,
        generationProjectionDigest: registered.generationProjectionDigest,
        receiptVersion: "provider_count_reconciliation_receipt.v1",
        decision: "reconciled_equal",
        outcomeCode: "count_usage_mismatch",
        countedInputTokens: 700,
        generatedInputTokens: 700,
        evidenceDigest: digest("invalid-reconciliation-shape"),
        fixtureNamespace: registered.target.namespace,
      }),
    ).rejects.toThrow();
  });

  it("[EMO-CTX-PROVIDER-046] selects only an exact-count-fit primary and settles generation while retaining unknown count exposure", async () => {
    const registered = await countAdmissionBoundGraph(
      "count-admission-primary",
    );
    const countResult = await registered.target.value.executeInputTokenCount(
      countAdmissionCountDispatchInput(registered),
      inputTokenCountTransport({
        kind: "completed",
        providerRequestId: `fake_count_${randomUUID()}`,
        responseObject: "response.input_tokens",
        inputTokens: 800,
        metadata: { httpStatus: 200 },
      }),
    );
    const admission =
      await registered.target.value.decideCountAssistedAdmission({
        graphId: registered.graph.graphId,
        branchGroupKey: registered.branchGroupKey,
        expectedBranchVersion: 1,
        admissionProfile: registered.admissionProfile,
        preCountBounds: registered.preCountBounds,
        fallback: {
          projectionDigest: registered.fallbackProjectionDigest,
          upperBoundInputTokens: 500,
          reservedOutputTokens: 500,
        },
      });
    const generation =
      await registered.target.value.executeWithProviderTransport(
        countAdmissionGenerationDispatchInput(
          registered,
          registered.primaryNodeId,
        ),
        createDeterministicProviderBoundFakeTransport({
          outcome: {
            kind: "completed",
            providerRequestId: `fake_generation_${randomUUID()}`,
            usage: { inputTokens: 800, outputTokens: 300, nanoUsd: 1 },
            semanticEvidence: semanticEvidence(registered.profile.digest, {
              inputTokens: 800,
              outputTokens: 300,
              totalTokens: 1_100,
            }),
          },
        }),
      );
    await registered.target.value.recordCountToGenerationReconciliation({
      generationAttemptId: generation.receipt.attemptId,
      expectedBundleDigest: registered.bundleDigest,
    });
    const settlement =
      await registered.target.value.settleCountAssistedGenerationBudget({
        generationAttemptId: generation.receipt.attemptId,
        admissionProfile: registered.admissionProfile,
      });
    const nodeBudgets = await connection.database
      .select()
      .from(providerNodeBudgetTruth)
      .where(eq(providerNodeBudgetTruth.graphId, registered.graph.graphId));
    const [reservation] = await connection.database
      .select()
      .from(providerBudgetReservations)
      .where(eq(providerBudgetReservations.graphId, registered.graph.graphId));

    expect(countResult.receipt.validationOutcomeCode).toBe("validated_count");
    expect(admission).toMatchObject({
      fitDecision: "validated_fit",
      branchState: "primary_selected",
      selectedNodeId: registered.primaryNodeId,
      outcomeCode: "counted_primary_selected",
      countedInputTokens: 800,
      maximumCostNanoUsd: 180_000,
    });
    expect(settlement).toMatchObject({
      nodeId: registered.primaryNodeId,
      state: "settled",
      costPosture: "actual_known",
      actualInputTokens: 800,
      actualOutputTokens: 300,
      actualNanoUsd: 140_000,
      graphBudgetState: "retained_unknown",
    });
    expect(nodeBudgets).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          nodeId: registered.countNodeId,
          state: "retained_unknown",
          costPosture: "retained_unknown",
          actualNanoUsd: null,
        }),
        expect.objectContaining({
          nodeId: registered.primaryNodeId,
          state: "settled",
          actualNanoUsd: 140_000,
        }),
        expect.objectContaining({
          nodeId: registered.fallbackNodeId,
          state: "released",
          costPosture: "released",
        }),
      ]),
    );
    expect(reservation).toMatchObject({
      state: "retained_unknown",
      actualNanoUsd: 140_000,
    });
    await expect(
      registered.target.value.publishValidatedAttempt({
        attemptId: generation.receipt.attemptId,
      }),
    ).rejects.toMatchObject({
      code: "count_assisted_publication_not_authorized",
    });
  });

  it("[EMO-CTX-PROVIDER-047] selects one predeclared locally safe fallback when the primary count is over limit", async () => {
    const registered = await countAdmissionBoundGraph(
      "count-admission-fallback",
    );
    await registered.target.value.executeInputTokenCount(
      countAdmissionCountDispatchInput(registered),
      inputTokenCountTransport({
        kind: "completed",
        providerRequestId: `fake_count_${randomUUID()}`,
        responseObject: "response.input_tokens",
        inputTokens: 801,
        metadata: { httpStatus: 200 },
      }),
    );
    const admission =
      await registered.target.value.decideCountAssistedAdmission({
        graphId: registered.graph.graphId,
        branchGroupKey: registered.branchGroupKey,
        expectedBranchVersion: 1,
        admissionProfile: registered.admissionProfile,
        preCountBounds: registered.preCountBounds,
        fallback: {
          projectionDigest: registered.fallbackProjectionDigest,
          upperBoundInputTokens: 500,
          reservedOutputTokens: 500,
        },
      });
    const generation =
      await registered.target.value.executeWithProviderTransport(
        countAdmissionGenerationDispatchInput(
          registered,
          registered.fallbackNodeId,
        ),
        createDeterministicProviderBoundFakeTransport({
          outcome: {
            kind: "completed",
            providerRequestId: `fake_fallback_${randomUUID()}`,
            usage: { inputTokens: 500, outputTokens: 200, nanoUsd: 1 },
            semanticEvidence: semanticEvidence(registered.profile.digest, {
              inputTokens: 500,
              outputTokens: 200,
              totalTokens: 700,
            }),
          },
        }),
      );
    const settlement =
      await registered.target.value.settleCountAssistedGenerationBudget({
        generationAttemptId: generation.receipt.attemptId,
        admissionProfile: registered.admissionProfile,
      });

    expect(admission).toMatchObject({
      fitDecision: "validated_over_limit",
      branchState: "fallback_selected",
      selectedNodeId: registered.fallbackNodeId,
      selectedProjectionDigest: registered.fallbackProjectionDigest,
      outcomeCode: "predeclared_fallback_selected",
    });
    expect(settlement).toMatchObject({
      state: "settled",
      actualNanoUsd: 90_000,
      graphBudgetState: "retained_unknown",
    });
    const primaryAttempts = await connection.database
      .select()
      .from(providerExposureAttempts)
      .where(eq(providerExposureAttempts.nodeId, registered.primaryNodeId));
    expect(primaryAttempts).toHaveLength(0);
    await expect(
      registered.target.value.publishValidatedAttempt({
        attemptId: generation.receipt.attemptId,
      }),
    ).rejects.toMatchObject({
      code: "count_assisted_publication_not_authorized",
    });
  });

  it("[EMO-CTX-PROVIDER-048] rejects admission bypass, profile drift, and mutable budget truth", async () => {
    const registered = await countAdmissionBoundGraph("count-admission-guards");
    await expect(
      connection.database.execute(sql`
        update provider_operation_branches
        set state = 'primary_selected',
            selected_node_id = ${registered.primaryNodeId},
            version = version + 1
        where fixture_namespace = ${registered.target.namespace}
          and graph_id = ${registered.graph.graphId}
          and branch_group_key = ${registered.branchGroupKey}
      `),
    ).rejects.toThrow();
    const [branchAfterDirectBypass] = await connection.database
      .select()
      .from(providerOperationBranches)
      .where(eq(providerOperationBranches.graphId, registered.graph.graphId));
    expect(branchAfterDirectBypass).toMatchObject({
      state: "pending",
      selectedNodeId: null,
      version: 1,
    });
    await expect(
      connection.database.execute(sql`
        update provider_count_admission_bindings
        set admission_profile_digest = ${digest("mutated-profile")}
        where fixture_namespace = ${registered.target.namespace}
          and graph_id = ${registered.graph.graphId}
      `),
    ).rejects.toThrow();
    const [registeredBinding] = await connection.database
      .select()
      .from(providerCountAdmissionBindings)
      .where(
        eq(providerCountAdmissionBindings.graphId, registered.graph.graphId),
      );
    expect(registeredBinding).toBeDefined();
    await expect(
      connection.database.transaction(async (transaction) => {
        await transaction
          .update(providerOperationBranches)
          .set({ state: "terminated", selectedNodeId: null, version: 2 })
          .where(
            eq(providerOperationBranches.graphId, registered.graph.graphId),
          );
        await transaction.insert(providerCountAdmissionReceipts).values({
          decisionId: randomUUID(),
          bindingId: registeredBinding!.bindingId,
          graphId: registered.graph.graphId,
          countAttemptId: null,
          branchGroupKey: registered.branchGroupKey,
          admissionProfileDigest: registered.frozenAdmissionProfile.digest,
          fitDecision: "not_evaluated",
          branchState: "terminated",
          outcomeCode: "count_unavailable",
          countedInputTokens: null,
          reservedOutputTokens: null,
          effectiveInputLimit: null,
          pricingTierKey: null,
          maximumCostNanoUsd: null,
          selectedNodeId: null,
          selectedProjectionDigest: null,
          decisionDigest: digest("forged-unavailable-decision"),
          fixtureNamespace: registered.target.namespace,
        });
      }),
    ).rejects.toThrow();
    await expect(
      registered.target.value.selectBranch({
        graphId: registered.graph.graphId,
        branchGroupKey: registered.branchGroupKey,
        selectedNodeId: registered.primaryNodeId,
        selection: "primary_selected",
        expectedVersion: 1,
      }),
    ).rejects.toMatchObject({
      code: "count_admission_branch_requires_canonical_decision",
    });
    await registered.target.value.executeInputTokenCount(
      countAdmissionCountDispatchInput(registered),
      inputTokenCountTransport({
        kind: "completed",
        providerRequestId: `fake_count_${randomUUID()}`,
        responseObject: "response.input_tokens",
        inputTokens: 800,
        metadata: { httpStatus: 200 },
      }),
    );
    await expect(
      registered.target.value.decideCountAssistedAdmission({
        graphId: registered.graph.graphId,
        branchGroupKey: registered.branchGroupKey,
        expectedBranchVersion: 1,
        admissionProfile: {
          ...registered.admissionProfile,
          serviceTier: "flex",
        },
        preCountBounds: registered.preCountBounds,
        fallback: {
          projectionDigest: registered.fallbackProjectionDigest,
          upperBoundInputTokens: 500,
          reservedOutputTokens: 500,
        },
      }),
    ).rejects.toMatchObject({
      code: "count_admission_profile_identity_mismatch",
    });
    await expect(
      connection.database.execute(sql`
        update provider_node_budget_truth
        set state = 'settled', cost_posture = 'released'
        where fixture_namespace = ${registered.target.namespace}
          and node_id = ${registered.primaryNodeId}
      `),
    ).rejects.toThrow();
    const bindings = await connection.database
      .select()
      .from(providerCountAdmissionBindings)
      .where(
        eq(providerCountAdmissionBindings.graphId, registered.graph.graphId),
      );
    const receipts = await connection.database
      .select()
      .from(providerCountAdmissionReceipts)
      .where(
        eq(providerCountAdmissionReceipts.graphId, registered.graph.graphId),
      );
    expect(bindings).toHaveLength(1);
    expect(receipts).toHaveLength(0);
  });

  it("[EMO-CTX-PROVIDER-049] terminates a delivery-unknown count without generation and retains only count exposure", async () => {
    const registered = await countAdmissionBoundGraph(
      "count-admission-delivery-unknown",
    );
    const countResult = await registered.target.value.executeInputTokenCount(
      countAdmissionCountDispatchInput(registered),
      inputTokenCountTransport({
        kind: "delivery_unknown",
        failureClass: "synthetic_ambiguous_timeout",
      }),
    );
    const termination =
      await registered.target.value.terminateCountAssistedAdmission({
        graphId: registered.graph.graphId,
        branchGroupKey: registered.branchGroupKey,
        expectedBranchVersion: 1,
        admissionProfile: registered.admissionProfile,
      });
    const nodeBudgets = await connection.database
      .select()
      .from(providerNodeBudgetTruth)
      .where(eq(providerNodeBudgetTruth.graphId, registered.graph.graphId));
    const [reservation] = await connection.database
      .select()
      .from(providerBudgetReservations)
      .where(eq(providerBudgetReservations.graphId, registered.graph.graphId));
    const generationAttempts = await connection.database
      .select()
      .from(providerExposureAttempts)
      .where(sql`${providerExposureAttempts.graphId} = ${registered.graph.graphId}
        and ${providerExposureAttempts.nodeId} in (${registered.primaryNodeId}, ${registered.fallbackNodeId})`);

    expect(countResult.receipt.providerOutcome).toBe("delivery_unknown");
    expect(termination).toMatchObject({
      fitDecision: "not_evaluated",
      branchState: "terminated",
      outcomeCode: "count_delivery_unknown",
      selectedNodeId: null,
    });
    expect(generationAttempts).toHaveLength(0);
    expect(nodeBudgets).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          nodeId: registered.countNodeId,
          state: "retained_unknown",
          costPosture: "retained_unknown",
        }),
        expect.objectContaining({
          nodeId: registered.primaryNodeId,
          state: "released",
        }),
        expect.objectContaining({
          nodeId: registered.fallbackNodeId,
          state: "released",
        }),
      ]),
    );
    expect(reservation?.state).toBe("retained_unknown");
  });

  it("[EMO-CTX-PROVIDER-050] terminates an unavailable count before exposure and releases every node budget", async () => {
    const registered = await countAdmissionBoundGraph(
      "count-admission-unavailable",
    );
    await registered.target.value.transitionAvailabilityGate({
      gateId: registered.countGate.gateId,
      expectedRevision: registered.countGate.revision,
      nextState: "blocked",
      notBefore: null,
      reasonCode: "synthetic_count_unavailable",
      decisionDigest: digest("count-unavailable-transition"),
    });
    const termination =
      await registered.target.value.terminateCountAssistedAdmission({
        graphId: registered.graph.graphId,
        branchGroupKey: registered.branchGroupKey,
        expectedBranchVersion: 1,
        admissionProfile: registered.admissionProfile,
      });
    const nodeBudgets = await connection.database
      .select()
      .from(providerNodeBudgetTruth)
      .where(eq(providerNodeBudgetTruth.graphId, registered.graph.graphId));
    const [reservation] = await connection.database
      .select()
      .from(providerBudgetReservations)
      .where(eq(providerBudgetReservations.graphId, registered.graph.graphId));
    const attempts = await connection.database
      .select()
      .from(providerExposureAttempts)
      .where(eq(providerExposureAttempts.graphId, registered.graph.graphId));

    expect(termination.outcomeCode).toBe("count_unavailable");
    expect(attempts).toHaveLength(0);
    expect(nodeBudgets).toHaveLength(3);
    expect(nodeBudgets.every((budget) => budget.state === "released")).toBe(
      true,
    );
    expect(reservation?.state).toBe("released");
  });

  it("[EMO-CTX-PROVIDER-051] distinguishes stale count authority from endpoint unavailability", async () => {
    const registered = await countAdmissionBoundGraph("count-admission-stale");
    await registered.target.value.transitionAvailabilityGate({
      gateId: registered.countGate.gateId,
      expectedRevision: registered.countGate.revision,
      nextState: "available",
      notBefore: null,
      reasonCode: "synthetic_revision_advanced",
      decisionDigest: digest("count-stale-transition"),
    });
    const termination =
      await registered.target.value.terminateCountAssistedAdmission({
        graphId: registered.graph.graphId,
        branchGroupKey: registered.branchGroupKey,
        expectedBranchVersion: 1,
        admissionProfile: registered.admissionProfile,
      });

    expect(termination).toMatchObject({
      branchState: "terminated",
      outcomeCode: "count_stale",
    });
  });

  it("[EMO-CTX-PROVIDER-052] gives an open reconciliation breaker precedence over stale revision state", async () => {
    const registered = await countAdmissionBoundGraph(
      "count-admission-breaker-blocked",
    );
    await connection.database
      .update(providerCountReconciliationBreakers)
      .set({
        state: "open",
        revision: registered.countBreaker.revision + 1,
        reasonCode: "synthetic_breaker_open",
        decisionDigest: digest("count-breaker-open-transition"),
        updatedAt: new Date(),
      })
      .where(
        eq(
          providerCountReconciliationBreakers.breakerId,
          registered.countBreaker.breakerId,
        ),
      );
    const termination =
      await registered.target.value.terminateCountAssistedAdmission({
        graphId: registered.graph.graphId,
        branchGroupKey: registered.branchGroupKey,
        expectedBranchVersion: 1,
        admissionProfile: registered.admissionProfile,
      });

    expect(termination).toMatchObject({
      branchState: "terminated",
      outcomeCode: "count_breaker_blocked",
    });
  });

  it("[EMO-CTX-PROVIDER-053] retains completed count exposure when neither primary nor fallback is safe", async () => {
    const registered = await countAdmissionBoundGraph(
      "count-admission-no-safe-fallback",
    );
    await registered.target.value.executeInputTokenCount(
      countAdmissionCountDispatchInput(registered),
      inputTokenCountTransport({
        kind: "completed",
        providerRequestId: `fake_count_${randomUUID()}`,
        responseObject: "response.input_tokens",
        inputTokens: 801,
        metadata: { httpStatus: 200 },
      }),
    );
    const admission =
      await registered.target.value.decideCountAssistedAdmission({
        graphId: registered.graph.graphId,
        branchGroupKey: registered.branchGroupKey,
        expectedBranchVersion: 1,
        admissionProfile: registered.admissionProfile,
        preCountBounds: registered.preCountBounds,
        fallback: {
          projectionDigest: registered.fallbackProjectionDigest,
          upperBoundInputTokens: 900,
          reservedOutputTokens: 500,
        },
      });
    const nodeBudgets = await connection.database
      .select()
      .from(providerNodeBudgetTruth)
      .where(eq(providerNodeBudgetTruth.graphId, registered.graph.graphId));
    const [reservation] = await connection.database
      .select()
      .from(providerBudgetReservations)
      .where(eq(providerBudgetReservations.graphId, registered.graph.graphId));
    const generationAttempts = await connection.database
      .select()
      .from(providerExposureAttempts)
      .where(sql`${providerExposureAttempts.graphId} = ${registered.graph.graphId}
        and ${providerExposureAttempts.nodeId} in (${registered.primaryNodeId}, ${registered.fallbackNodeId})`);

    expect(admission).toMatchObject({
      fitDecision: "validated_over_limit",
      branchState: "terminated",
      outcomeCode: "counted_over_limit_no_safe_fallback",
      selectedNodeId: null,
    });
    expect(generationAttempts).toHaveLength(0);
    expect(nodeBudgets).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          nodeId: registered.countNodeId,
          state: "retained_unknown",
        }),
        expect.objectContaining({
          nodeId: registered.primaryNodeId,
          state: "released",
        }),
        expect.objectContaining({
          nodeId: registered.fallbackNodeId,
          state: "released",
        }),
      ]),
    );
    expect(reservation?.state).toBe("retained_unknown");
  });

  it("[EMO-CTX-PROVIDER-001] persists the complete graph and reservation before the first fake handoff", async () => {
    const target = service();
    const graph = singleNodeGraph("write-ahead");
    await target.value.registerGraph(graph);
    let observedState: string | undefined;

    const transport = createDeterministicProviderFakeTransport({
      outcome: {
        kind: "completed",
        providerRequestId: `fake_req_${randomUUID()}`,
        usage: { inputTokens: 900, outputTokens: 400, nanoUsd: 40_000 },
      },
      beforeHandoff: async ({ attemptId }) => {
        const [attempt] = await connection.database
          .select({ providerOutcome: providerExposureAttempts.providerOutcome })
          .from(providerExposureAttempts)
          .where(eq(providerExposureAttempts.attemptId, attemptId));
        observedState = attempt?.providerOutcome;
      },
    });

    const result = await target.value.executeWithTransport(
      dispatchInput(graph),
      transport,
    );

    expect(observedState).toBe("dispatched");
    expect(result.receipt).toMatchObject({
      graphId: graph.graphId,
      nodeId: graph.nodes[0]!.nodeId,
      providerOutcome: "completed",
      validationOutcome: "pending",
      publicationOutcome: "withheld",
    });
    expect(transport.handoffCount()).toBe(1);
  });

  it("[EMO-CTX-PROVIDER-002] performs zero handoff when authorization, budget, or revision fencing fails", async () => {
    const target = service();
    const denied = singleNodeGraph("denied", {
      authorization: {
        state: "denied",
        revision: 1,
        decisionDigest: digest("authorization:denied"),
      },
    });
    await target.value.registerGraph(denied);
    const transport = createDeterministicProviderFakeTransport({
      outcome: { kind: "failed", failureClass: "synthetic_failure" },
    });

    await expect(
      target.value.executeWithTransport(dispatchInput(denied), transport),
    ).rejects.toMatchObject({ code: "authorization_not_current" });
    expect(transport.handoffCount()).toBe(0);

    const insufficient = singleNodeGraph("insufficient", {
      budget: {
        reservationId: randomUUID(),
        revision: 1,
        reservedInputTokens: 10,
        reservedOutputTokens: 10,
        reservedNanoUsd: 10,
      },
    });
    await target.value.registerGraph(insufficient);
    await expect(
      target.value.executeWithTransport(dispatchInput(insufficient), transport),
    ).rejects.toMatchObject({ code: "budget_reservation_insufficient" });
    await expect(
      target.value.beginDispatch({
        ...dispatchInput(singleNodeGraph("missing")),
        graphId: insufficient.graphId,
        nodeId: insufficient.nodes[0]!.nodeId,
        expectedBudgetRevision: 2,
      }),
    ).rejects.toMatchObject({ code: "budget_revision_stale" });
    expect(transport.handoffCount()).toBe(0);
  });

  it("[EMO-CTX-PROVIDER-003] collapses duplicate workers to one exposure across service instances", async () => {
    const namespace = `${runNamespace}-duplicate-${randomUUID()}`;
    const first = service(namespace).value;
    const second = service(namespace).value;
    const graph = singleNodeGraph("duplicate-worker");
    await first.registerGraph(graph);

    const outcomes = await Promise.all([
      first.beginDispatch(dispatchInput(graph)),
      second.beginDispatch(dispatchInput(graph)),
    ]);

    expect(outcomes.map((outcome) => outcome.disposition).sort()).toEqual([
      "dispatched",
      "replayed",
    ]);
    expect(
      new Set(outcomes.map((outcome) => outcome.receipt.attemptId)).size,
    ).toBe(1);
    const attempts = await connection.database
      .select()
      .from(providerExposureAttempts)
      .where(eq(providerExposureAttempts.nodeId, graph.nodes[0]!.nodeId));
    expect(attempts).toHaveLength(1);
  });

  it("[EMO-CTX-PROVIDER-004] selects only one mutually exclusive branch by compare-and-swap", async () => {
    const target = service();
    const base = singleNodeGraph("branch-race");
    const primaryId = randomUUID();
    const fallbackId = randomUUID();
    const graph: ProviderOperationGraphRegistration = {
      ...base,
      nodes: [
        {
          ...base.nodes[0]!,
          nodeId: primaryId,
          logicalNodeKey: "primary",
          branchGroupKey: "generation",
        },
        {
          ...base.nodes[0]!,
          nodeId: fallbackId,
          logicalNodeKey: "fallback",
          branchGroupKey: "generation",
        },
      ],
      branches: [{ branchGroupKey: "generation", version: 1 }],
    };
    await target.value.registerGraph(graph);

    const results = await Promise.allSettled([
      target.value.selectBranch({
        graphId: graph.graphId,
        branchGroupKey: "generation",
        selectedNodeId: primaryId,
        selection: "primary_selected",
        expectedVersion: 1,
      }),
      target.value.selectBranch({
        graphId: graph.graphId,
        branchGroupKey: "generation",
        selectedNodeId: fallbackId,
        selection: "fallback_selected",
        expectedVersion: 1,
      }),
    ]);

    expect(
      results.filter((result) => result.status === "fulfilled"),
    ).toHaveLength(1);
    expect(
      results.filter((result) => result.status === "rejected"),
    ).toHaveLength(1);
  });

  it("[EMO-CTX-PROVIDER-005] rejects a node whose exact predecessor outcome does not match", async () => {
    const target = service();
    const base = singleNodeGraph("wrong-predecessor");
    const countNode = base.nodes[0]!;
    const generationNode = {
      ...countNode,
      nodeId: randomUUID(),
      logicalNodeKey: "primary-generation",
      projectionHash: digest("projection:wrong-predecessor:generation"),
      predecessorNodeId: countNode.nodeId,
      allowedPredecessorOutcome: "validated_fit" as const,
    };
    const graph = { ...base, nodes: [countNode, generationNode] };
    await target.value.registerGraph(graph);
    const countDispatch = await target.value.beginDispatch(
      dispatchInput(graph),
    );
    await target.value.recordProviderCompleted({
      attemptId: countDispatch.receipt.attemptId,
      providerRequestId: `fake_req_${randomUUID()}`,
      usage: { inputTokens: 1, outputTokens: 0, nanoUsd: 1 },
    });
    await target.value.recordValidation({
      attemptId: countDispatch.receipt.attemptId,
      decision: "validated",
      outcomeCode: "validated_over_limit",
    });

    await expect(
      target.value.beginDispatch(
        dispatchInput(graph, generationNode.nodeId, 2),
      ),
    ).rejects.toMatchObject({ code: "predecessor_outcome_mismatch" });
  });

  it("[EMO-CTX-PROVIDER-006] makes ambiguous timeout terminal and retains unknown budget exposure", async () => {
    const target = service();
    const graph = singleNodeGraph("delivery-unknown");
    await target.value.registerGraph(graph);
    const transport = createDeterministicProviderFakeTransport({
      outcome: { kind: "delivery_unknown", failureClass: "ambiguous_timeout" },
    });

    const result = await target.value.executeWithTransport(
      dispatchInput(graph),
      transport,
    );
    expect(result.receipt).toMatchObject({
      providerOutcome: "delivery_unknown",
      validationOutcome: "rejected",
      publicationOutcome: "withheld",
      failureClass: "ambiguous_timeout",
    });
    await expect(
      target.value.recordProviderCompleted({
        attemptId: result.receipt.attemptId,
        providerRequestId: `fake_req_${randomUUID()}`,
        usage: { inputTokens: 1, outputTokens: 1, nanoUsd: 1 },
      }),
    ).rejects.toMatchObject({ code: "provider_outcome_terminal" });

    const [reservation] = await connection.database
      .select()
      .from(providerBudgetReservations)
      .where(eq(providerBudgetReservations.graphId, graph.graphId));
    expect(reservation).toMatchObject({ state: "retained_unknown" });
  });

  it("[EMO-CTX-PROVIDER-007] recovers a crash-after-dispatch as delivery_unknown without redispatch", async () => {
    const target = service();
    const graph = singleNodeGraph("crash-after-dispatch");
    await target.value.registerGraph(graph);
    const dispatched = await target.value.beginDispatch(dispatchInput(graph));

    const recovered = await target.value.recoverDispatchedAttempt({
      attemptId: dispatched.receipt.attemptId,
      failureClass: "worker_crash_after_dispatch",
    });
    const replay = await target.value.beginDispatch(dispatchInput(graph));

    expect(recovered.providerOutcome).toBe("delivery_unknown");
    expect(replay.disposition).toBe("replayed");
    expect(replay.receipt.providerOutcome).toBe("delivery_unknown");
  });

  it("[EMO-CTX-PROVIDER-008] keeps completion, validation, and publication as separate fail-closed transitions", async () => {
    const target = service();
    const graph = singleNodeGraph("publication");
    await target.value.registerGraph(graph);
    const dispatched = await target.value.beginDispatch(dispatchInput(graph));
    const completed = await target.value.recordProviderCompleted({
      attemptId: dispatched.receipt.attemptId,
      providerRequestId: `fake_req_${randomUUID()}`,
      usage: { inputTokens: 800, outputTokens: 300, nanoUsd: 30_000 },
    });

    expect(completed).toMatchObject({
      providerOutcome: "completed",
      validationOutcome: "pending",
      publicationOutcome: "withheld",
    });
    await expect(
      target.value.publishValidatedAttempt({
        attemptId: dispatched.receipt.attemptId,
      }),
    ).rejects.toMatchObject({ code: "attempt_not_validated" });

    await target.value.recordValidation({
      attemptId: dispatched.receipt.attemptId,
      decision: "validated",
      outcomeCode: "validated",
    });
    const published = await target.value.publishValidatedAttempt({
      attemptId: dispatched.receipt.attemptId,
    });
    expect(published.publicationOutcome).toBe("published");
  });

  it("[EMO-CTX-PROVIDER-009] exposes only bounded content-free receipts", async () => {
    const target = service();
    const graph = singleNodeGraph("content-free");
    await target.value.registerGraph(graph);
    const dispatch = await target.value.beginDispatch(dispatchInput(graph));
    const serialized = JSON.stringify(dispatch.receipt);

    expect(serialized).not.toContain("scope:content-free");
    expect(serialized).not.toContain("projection:content-free");
    expect(dispatch.receipt).not.toHaveProperty("content");
    expect(dispatch.receipt).not.toHaveProperty("prompt");
    expect(dispatch.receipt).not.toHaveProperty("input");
    expect(dispatch.receipt).not.toHaveProperty("output");
    expect(dispatch.receipt.clientRequestId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    await expect(
      target.value.recordProviderFailed({
        attemptId: dispatch.receipt.attemptId,
        failureClass: "raw private conversation text",
      }),
    ).rejects.toMatchObject({ code: "provider_failure_invalid" });
  });

  it("[EMO-CTX-PROVIDER-010] performs no fake handoff when a crash occurs before the dispatch fence commits", async () => {
    const target = service();
    const graph = singleNodeGraph("crash-before-dispatch");
    await target.value.registerGraph(graph);
    const transport: DeterministicProviderFakeTransport =
      createDeterministicProviderFakeTransport({
        outcome: { kind: "failed", failureClass: "must_not_run" },
      });

    await expect(
      target.value.executeWithTransport(
        { ...dispatchInput(graph), expectedAuthorizationRevision: 999 },
        transport,
      ),
    ).rejects.toMatchObject({ code: "authorization_revision_stale" });
    expect(transport.handoffCount()).toBe(0);
  });

  it("[EMO-CTX-PROVIDER-011] records an actual-usage overrun and blocks validation and publication", async () => {
    const target = service();
    const graph = singleNodeGraph("budget-overrun");
    await target.value.registerGraph(graph);
    const dispatched = await target.value.beginDispatch(dispatchInput(graph));
    const completed = await target.value.recordProviderCompleted({
      attemptId: dispatched.receipt.attemptId,
      providerRequestId: `fake_req_${randomUUID()}`,
      usage: { inputTokens: 2_001, outputTokens: 1_001, nanoUsd: 100_001 },
    });

    expect(completed).toMatchObject({
      providerOutcome: "completed",
      validationOutcome: "pending",
      publicationOutcome: "withheld",
    });
    const [reservation] = await connection.database
      .select()
      .from(providerBudgetReservations)
      .where(eq(providerBudgetReservations.graphId, graph.graphId));
    expect(reservation?.state).toBe("overrun");
    await expect(
      target.value.recordValidation({
        attemptId: dispatched.receipt.attemptId,
        decision: "validated",
        outcomeCode: "validated",
      }),
    ).rejects.toMatchObject({ code: "budget_not_publishable" });
  });

  it("[EMO-CTX-PROVIDER-012] enforces immutable and fail-closed transitions at the database boundary", async () => {
    const target = service();
    const graph = singleNodeGraph("database-boundary");
    await target.value.registerGraph(graph);
    const dispatched = await target.value.beginDispatch(dispatchInput(graph));

    await expect(
      connection.pool.query(
        `UPDATE provider_exposure_attempts
         SET validation_outcome = 'validated',
             validation_outcome_code = 'validated',
             validated_at = current_timestamp
         WHERE attempt_id = $1`,
        [dispatched.receipt.attemptId],
      ),
    ).rejects.toThrow();
    await expect(
      connection.pool.query(
        `UPDATE provider_operation_graphs
         SET task_id = 'AI-PRI-REFLECT-001'
         WHERE graph_id = $1`,
        [graph.graphId],
      ),
    ).rejects.toThrow(/provider_operation_immutable_record/);

    await target.value.recoverDispatchedAttempt({
      attemptId: dispatched.receipt.attemptId,
      failureClass: "ambiguous_timeout",
    });
    await expect(
      connection.pool.query(
        `UPDATE provider_exposure_attempts
         SET provider_outcome = 'completed',
             provider_request_id = $2,
             provider_terminal_at = current_timestamp,
             failure_class = NULL,
             actual_input_tokens = 1,
             actual_output_tokens = 1,
             actual_nano_usd = 1,
             validation_outcome = 'pending',
             validation_outcome_code = NULL,
             validated_at = NULL
         WHERE attempt_id = $1`,
        [dispatched.receipt.attemptId, `fake_req_${randomUUID()}`],
      ),
    ).rejects.toThrow(/provider_exposure_attempt_provider_terminal/);
  });

  it("[EMO-CTX-PROVIDER-013] rechecks the database authorization fence immediately before dispatch", async () => {
    const target = service();
    const graph = singleNodeGraph("authorization-reduction");
    await target.value.registerGraph(graph);
    await target.value.reduceAuthorization({
      graphId: graph.graphId,
      expectedRevision: 1,
      nextState: "revoked",
      decisionDigest: digest("authorization:reduced"),
    });
    const transport = createDeterministicProviderFakeTransport({
      outcome: { kind: "failed", failureClass: "must_not_run" },
    });

    await expect(
      target.value.executeWithTransport(dispatchInput(graph), transport),
    ).rejects.toMatchObject({ code: "authorization_revision_stale" });
    expect(transport.handoffCount()).toBe(0);
  });

  it("runs product authorization within the dispatch transaction before shared fences and skips it on replay", async () => {
    const target = service();
    const deniedBySharedFence = singleNodeGraph("product-fence-order", {
      authorization: {
        state: "denied",
        revision: 1,
        decisionDigest: digest("authorization:product-fence-order"),
      },
    });
    await target.value.registerGraph(deniedBySharedFence);
    let fenceCallbackRuns = 0;
    let fenceCallbackSawNoAttempt = false;
    const transport = createDeterministicProviderFakeTransport({
      outcome: { kind: "failed", failureClass: "must_not_run" },
    });

    await expect(
      target.value.executeWithTransport(
        {
          ...dispatchInput(deniedBySharedFence),
          authorizeWithin: async (transaction) => {
            fenceCallbackRuns += 1;
            const [attempt] = await transaction
              .select({ attemptId: providerExposureAttempts.attemptId })
              .from(providerExposureAttempts)
              .where(
                eq(
                  providerExposureAttempts.nodeId,
                  deniedBySharedFence.nodes[0]!.nodeId,
                ),
              )
              .limit(1);
            fenceCallbackSawNoAttempt = attempt === undefined;
          },
        },
        transport,
      ),
    ).rejects.toMatchObject({ code: "authorization_not_current" });
    expect(fenceCallbackRuns).toBe(1);
    expect(fenceCallbackSawNoAttempt).toBe(true);
    expect(transport.handoffCount()).toBe(0);
    const deniedByFenceAttempts = await connection.database
      .select({ attemptId: providerExposureAttempts.attemptId })
      .from(providerExposureAttempts)
      .where(
        eq(
          providerExposureAttempts.nodeId,
          deniedBySharedFence.nodes[0]!.nodeId,
        ),
      );
    expect(deniedByFenceAttempts).toHaveLength(0);

    const deniedByProduct = singleNodeGraph("product-callback-denial");
    await target.value.registerGraph(deniedByProduct);
    let productCallbackSawNoAttempt = false;
    await expect(
      target.value.executeWithTransport(
        {
          ...dispatchInput(deniedByProduct),
          authorizeWithin: async (transaction) => {
            const [attempt] = await transaction
              .select({ attemptId: providerExposureAttempts.attemptId })
              .from(providerExposureAttempts)
              .where(
                eq(
                  providerExposureAttempts.nodeId,
                  deniedByProduct.nodes[0]!.nodeId,
                ),
              )
              .limit(1);
            productCallbackSawNoAttempt = attempt === undefined;
            throw new Error("product_authority_denied");
          },
        },
        transport,
      ),
    ).rejects.toThrow("product_authority_denied");
    expect(productCallbackSawNoAttempt).toBe(true);
    expect(transport.handoffCount()).toBe(0);
    const deniedByProductAttempts = await connection.database
      .select({ attemptId: providerExposureAttempts.attemptId })
      .from(providerExposureAttempts)
      .where(
        eq(providerExposureAttempts.nodeId, deniedByProduct.nodes[0]!.nodeId),
      );
    expect(deniedByProductAttempts).toHaveLength(0);

    const replayedGraph = singleNodeGraph("product-callback-replay");
    await target.value.registerGraph(replayedGraph);
    const firstDispatch = await target.value.beginDispatch(
      dispatchInput(replayedGraph),
    );
    let replayCallbackRuns = 0;
    const replay = await target.value.beginDispatch({
      ...dispatchInput(replayedGraph),
      authorizeWithin: async () => {
        replayCallbackRuns += 1;
        throw new Error("product_authority_must_not_rerun_on_replay");
      },
    });
    expect(replay.disposition).toBe("replayed");
    expect(replay.receipt.attemptId).toBe(firstDispatch.receipt.attemptId);
    expect(replayCallbackRuns).toBe(0);
  });

  it("rolls validated publication back with the caller transaction and allows a later transaction to publish", async () => {
    const target = service();
    const graph = singleNodeGraph("caller-transaction-publication");
    await target.value.registerGraph(graph);
    const dispatched = await target.value.beginDispatch(dispatchInput(graph));
    await target.value.recordProviderCompleted({
      attemptId: dispatched.receipt.attemptId,
      providerRequestId: `fake_req_${randomUUID()}`,
      usage: { inputTokens: 800, outputTokens: 300, nanoUsd: 30_000 },
    });
    await target.value.recordValidation({
      attemptId: dispatched.receipt.attemptId,
      decision: "validated",
      outcomeCode: "validated",
    });

    await expect(
      connection.database.transaction(async (transaction) => {
        const published = await target.value.publishValidatedAttempt(
          { attemptId: dispatched.receipt.attemptId },
          transaction,
        );
        expect(published.publicationOutcome).toBe("published");
        throw new Error("synthetic_product_transaction_failure");
      }),
    ).rejects.toThrow("synthetic_product_transaction_failure");

    const [afterRollback] = await connection.database
      .select({
        publicationOutcome: providerExposureAttempts.publicationOutcome,
        publishedAt: providerExposureAttempts.publishedAt,
      })
      .from(providerExposureAttempts)
      .where(
        eq(providerExposureAttempts.attemptId, dispatched.receipt.attemptId),
      );
    expect(afterRollback).toMatchObject({
      publicationOutcome: "withheld",
      publishedAt: null,
    });

    const published = await connection.database.transaction((transaction) =>
      target.value.publishValidatedAttempt(
        { attemptId: dispatched.receipt.attemptId },
        transaction,
      ),
    );
    expect(published.publicationOutcome).toBe("published");
    const [afterCommit] = await connection.database
      .select({
        publicationOutcome: providerExposureAttempts.publicationOutcome,
        publishedAt: providerExposureAttempts.publishedAt,
      })
      .from(providerExposureAttempts)
      .where(
        eq(providerExposureAttempts.attemptId, dispatched.receipt.attemptId),
      );
    expect(afterCommit?.publicationOutcome).toBe("published");
    expect(afterCommit?.publishedAt).toBeInstanceOf(Date);
  });

  it("[EMO-CTX-PROVIDER-014] binds the available gate revision into immutable operation and attempt truth", async () => {
    const registered = await availabilityBoundGraph("availability-binding");

    const dispatch = await registered.target.value.beginProviderDispatch(
      providerDispatchInput(registered),
    );

    expect(dispatch.receipt).toMatchObject({
      providerOutcome: "dispatched",
      availabilityGateId: registered.gate.gateId,
      availabilityRevision: registered.gate.revision,
      semanticBreakerId: registered.breaker.breakerId,
      semanticBreakerRevision: registered.breaker.revision,
      providerExecutionProfileDigest: registered.providerExecutionProfileDigest,
    });
  });

  it("[EMO-CTX-PROVIDER-015] makes blocked, future-notBefore, and stale availability perform zero handoff", async () => {
    const blocked = await availabilityBoundGraph("availability-blocked");
    await blocked.target.value.transitionAvailabilityGate({
      gateId: blocked.gate.gateId,
      expectedRevision: 1,
      nextState: "blocked",
      notBefore: null,
      reasonCode: "provider_authentication",
      decisionDigest: digest("availability:block"),
    });
    const transport = createDeterministicProviderBoundFakeTransport({
      outcome: { kind: "failed", failureClass: "must_not_run" },
    });

    await expect(
      blocked.target.value.executeWithProviderTransport(
        providerDispatchInput(blocked),
        transport,
      ),
    ).rejects.toMatchObject({ code: "availability_revision_stale" });
    expect(transport.handoffCount()).toBe(0);

    const delayed = await availabilityBoundGraph("availability-not-before");
    const future = new Date(Date.now() + 60_000);
    await delayed.target.value.transitionAvailabilityGate({
      gateId: delayed.gate.gateId,
      expectedRevision: 1,
      nextState: "available",
      notBefore: future,
      reasonCode: "provider_rate_limit",
      decisionDigest: digest("availability:delay"),
    });
    const delayedGraph = singleNodeGraph("availability-not-before-v2", {
      availabilityBindings: [],
    });
    delayedGraph.availabilityBindings = [
      {
        nodeId: delayedGraph.nodes[0]!.nodeId,
        gateId: delayed.gate.gateId,
        observedRevision: 2,
      },
    ];
    delayedGraph.semanticBindings = [
      {
        nodeId: delayedGraph.nodes[0]!.nodeId,
        breakerId: delayed.breaker.breakerId,
        observedRevision: delayed.breaker.revision,
        providerExecutionProfileDigest: delayed.providerExecutionProfileDigest,
      },
    ];
    await delayed.target.value.registerGraph(delayedGraph);

    await expect(
      delayed.target.value.executeWithProviderTransport(
        providerDispatchInput(delayed, delayedGraph, 2),
        transport,
      ),
    ).rejects.toMatchObject({ code: "availability_not_before" });
    expect(transport.handoffCount()).toBe(0);
  });

  it("[EMO-CTX-PROVIDER-016] serializes availability-open versus dispatch across replicas", async () => {
    const registered = await availabilityBoundGraph("availability-race");
    const peer = service(registered.target.namespace).value;
    const transport = createDeterministicProviderBoundFakeTransport({
      outcome: { kind: "failed", failureClass: "synthetic_provider_failure" },
    });

    const [dispatch, transition] = await Promise.allSettled([
      registered.target.value.executeWithProviderTransport(
        providerDispatchInput(registered),
        transport,
      ),
      peer.transitionAvailabilityGate({
        gateId: registered.gate.gateId,
        expectedRevision: 1,
        nextState: "blocked",
        notBefore: null,
        reasonCode: "provider_permission",
        decisionDigest: digest("availability:race:block"),
      }),
    ]);

    expect(transition.status).toBe("fulfilled");
    expect(transport.handoffCount()).toBeLessThanOrEqual(1);
    if (dispatch.status === "fulfilled") {
      expect(dispatch.value.receipt.availabilityRevision).toBe(1);
    } else {
      expect(dispatch.reason).toMatchObject({
        code: "availability_revision_stale",
      });
      expect(transport.handoffCount()).toBe(0);
    }
    const [currentGate] = await connection.database
      .select()
      .from(providerAvailabilityGates)
      .where(eq(providerAvailabilityGates.gateId, registered.gate.gateId));
    expect(currentGate).toMatchObject({ state: "blocked", revision: 2 });
  });

  it("[EMO-CTX-PROVIDER-017] makes a provider-transport exception after dispatch terminal and non-replayable", async () => {
    const registered = await availabilityBoundGraph(
      "provider-transport-unknown",
    );
    const transport: ProviderBoundTransport = {
      providerHandoff: async () => {
        throw new Error("synthetic post-dispatch transport exception");
      },
      handoffCount: () => 1,
    };

    const result = await registered.target.value.executeWithProviderTransport(
      providerDispatchInput(registered),
      transport,
    );
    const replay = await registered.target.value.beginProviderDispatch(
      providerDispatchInput(registered),
    );

    expect(result.receipt).toMatchObject({
      providerOutcome: "delivery_unknown",
      failureClass: "transport_outcome_unknown",
      availabilityGateId: registered.gate.gateId,
      availabilityRevision: registered.gate.revision,
    });
    expect(replay.disposition).toBe("replayed");
    expect(replay.receipt.providerOutcome).toBe("delivery_unknown");
  });

  it("[EMO-CTX-PROVIDER-018] persists content-safe provider metadata and freezes it at terminal outcome", async () => {
    const registered = await availabilityBoundGraph("provider-metadata");
    const transport = createDeterministicProviderBoundFakeTransport({
      outcome: {
        kind: "failed",
        failureClass: "provider_rate_limit",
        providerRequestId: "req_metadata_018",
        metadata: {
          httpStatus: 429,
          retryAfterMs: 2_000,
          rateLimitLimitRequests: 60,
          rateLimitRemainingRequests: 0,
          rateLimitResetRequestsMs: 1_000,
        },
      },
    });

    const result = await registered.target.value.executeWithProviderTransport(
      providerDispatchInput(registered),
      transport,
    );
    const [persisted] = await connection.database
      .select()
      .from(providerExposureAttempts)
      .where(eq(providerExposureAttempts.attemptId, result.receipt.attemptId));

    expect(transport.handoffCount()).toBe(1);
    expect(result.receipt).toMatchObject({
      providerOutcome: "failed",
      providerRequestId: "req_metadata_018",
      providerMetadata: {
        httpStatus: 429,
        retryAfterMs: 2_000,
        rateLimitLimitRequests: 60,
        rateLimitRemainingRequests: 0,
        rateLimitResetRequestsMs: 1_000,
      },
    });
    expect(persisted).toMatchObject({
      providerHttpStatus: 429,
      retryAfterMs: 2_000,
      rateLimitLimitRequests: 60,
      rateLimitRemainingRequests: 0,
      rateLimitResetRequestsMs: 1_000,
    });
    await expect(
      connection.pool.query(
        `UPDATE provider_exposure_attempts
         SET retry_after_ms = 3000
         WHERE attempt_id = $1`,
        [result.receipt.attemptId],
      ),
    ).rejects.toThrow(/provider_exposure_attempt_provider_terminal/);
  });

  it("[EMO-CTX-PROVIDER-019] enforces gate, binding, and namespace invariants at the database boundary", async () => {
    const source = await availabilityBoundGraph("availability-db-source");

    await expect(
      connection.pool.query(
        `UPDATE provider_availability_gates
         SET state = 'blocked', reason_code = 'provider_permission'
         WHERE gate_id = $1`,
        [source.gate.gateId],
      ),
    ).rejects.toThrow(/provider_availability_gate_transition_invalid/);
    await expect(
      connection.pool.query(
        `UPDATE provider_availability_gates
         SET credential_profile_key = 'different_profile', revision = revision + 1
         WHERE gate_id = $1`,
        [source.gate.gateId],
      ),
    ).rejects.toThrow(/provider_availability_gate_identity_immutable/);
    await expect(
      connection.pool.query(
        `UPDATE provider_operation_availability_bindings
         SET observed_revision = observed_revision + 1
         WHERE node_id = $1`,
        [source.graph.nodes[0]!.nodeId],
      ),
    ).rejects.toThrow(/provider_operation_immutable_record/);

    const target = service();
    const graph = singleNodeGraph("availability-db-cross-namespace");
    await target.value.registerGraph(graph);
    await expect(
      connection.pool.query(
        `INSERT INTO provider_operation_availability_bindings
           (node_id, graph_id, gate_id, observed_revision, fixture_namespace)
         VALUES ($1, $2, $3, $4, $5)`,
        [
          graph.nodes[0]!.nodeId,
          graph.graphId,
          source.gate.gateId,
          source.gate.revision,
          target.namespace,
        ],
      ),
    ).rejects.toThrow(/provider_operation_availability_bindings_gate_fk/);
    const rows = await connection.database
      .select()
      .from(providerOperationAvailabilityBindings)
      .where(
        eq(
          providerOperationAvailabilityBindings.nodeId,
          graph.nodes[0]!.nodeId,
        ),
      );
    expect(rows).toHaveLength(0);
  });

  it("[EMO-CTX-PROVIDER-020] rejects invalid provider availability revisions before dispatch", async () => {
    const registered = await availabilityBoundGraph(
      "availability-revision-validation",
    );
    const transport = createDeterministicProviderBoundFakeTransport({
      outcome: { kind: "failed", failureClass: "must_not_run" },
    });

    await expect(
      registered.target.value.executeWithProviderTransport(
        {
          ...providerDispatchInput(registered),
          expectedAvailabilityRevision: 0,
        },
        transport,
      ),
    ).rejects.toMatchObject({ code: "provider_fence_revision_invalid" });
    expect(transport.handoffCount()).toBe(0);

    const genericTransport = createDeterministicProviderFakeTransport({
      outcome: { kind: "failed", failureClass: "must_not_run" },
    });
    await expect(
      registered.target.value.executeWithTransport(
        dispatchInput(registered.graph),
        genericTransport,
      ),
    ).rejects.toMatchObject({ code: "availability_revision_required" });
    expect(genericTransport.handoffCount()).toBe(0);

    await expect(
      connection.pool.query(
        `INSERT INTO provider_exposure_attempts
           (attempt_id, graph_id, node_id, client_request_id,
            provider_outcome, validation_outcome, publication_outcome,
            fixture_namespace)
         VALUES ($1, $2, $3, $4, 'dispatched', 'pending', 'withheld', $5)`,
        [
          randomUUID(),
          registered.graph.graphId,
          registered.graph.nodes[0]!.nodeId,
          randomUUID(),
          registered.target.namespace,
        ],
      ),
    ).rejects.toThrow(
      /provider_exposure_attempt_availability_binding_required/,
    );
  });

  it("[EMO-CTX-PROVIDER-021] validates and publishes a response only under the same closed semantic profile revision", async () => {
    const registered = await availabilityBoundGraph("semantic-valid");
    const transport = completedProviderTransport(registered);

    const result = await registered.target.value.executeWithProviderTransport(
      providerDispatchInput(registered),
      transport,
    );
    const [semanticReceipt] = await connection.database
      .select()
      .from(providerSemanticValidationReceipts)
      .where(
        eq(
          providerSemanticValidationReceipts.attemptId,
          result.receipt.attemptId,
        ),
      );

    expect(transport.handoffCount()).toBe(1);
    expect(result.receipt).toMatchObject({
      providerOutcome: "completed",
      validationOutcome: "validated",
      validationOutcomeCode: "semantic_profile_validated",
      publicationOutcome: "withheld",
      semanticBreakerId: registered.breaker.breakerId,
      semanticBreakerRevision: 1,
      providerExecutionProfileDigest: registered.providerExecutionProfileDigest,
    });
    expect(semanticReceipt).toMatchObject({
      decision: "validated",
      outcomeCode: "semantic_profile_validated",
      observedBreakerRevision: 1,
      resultingBreakerRevision: 1,
      returnedModel: "gpt-5.6-sol",
      effectiveServiceTier: "default",
      storeEvidence: "not_returned_by_endpoint_contract",
      cachedInputTokens: 0,
      cacheWriteTokens: 0,
      semanticEvidenceDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    const published = await registered.target.value.publishValidatedAttempt({
      attemptId: result.receipt.attemptId,
    });
    expect(published.publicationOutcome).toBe("published");
  });

  it("[EMO-CTX-PROVIDER-022] atomically opens only the affected breaker on deterministic model drift and denies later handoff", async () => {
    const registered = await availabilityBoundGraph("semantic-model-drift");
    const laterGraph = await registerAdditionalBoundGraph(
      registered,
      "semantic-model-drift-later",
    );
    const drifted = completedProviderTransport(registered, {
      returnedModel: "gpt-5.6-sol-unapproved",
    });

    const result = await registered.target.value.executeWithProviderTransport(
      providerDispatchInput(registered),
      drifted,
    );
    const [breaker] = await connection.database
      .select()
      .from(providerSemanticBreakers)
      .where(
        eq(providerSemanticBreakers.breakerId, registered.breaker.breakerId),
      );
    const denied = completedProviderTransport(registered);

    expect(result.receipt).toMatchObject({
      validationOutcome: "rejected",
      validationOutcomeCode: "semantic_returned_model_mismatch",
      publicationOutcome: "withheld",
    });
    expect(breaker).toMatchObject({
      state: "open",
      revision: 2,
      reasonCode: "semantic_returned_model_mismatch",
    });
    await expect(
      registered.target.value.executeWithProviderTransport(
        providerDispatchInput(registered, laterGraph),
        denied,
      ),
    ).rejects.toMatchObject({ code: "semantic_breaker_not_current" });
    expect(denied.handoffCount()).toBe(0);
  });

  it("[EMO-CTX-PROVIDER-023] records unavailable endpoint evidence explicitly without fabricating returned values", async () => {
    const registered = await availabilityBoundGraph("semantic-unavailable");
    const transport = completedProviderTransport(registered, {
      conversation: "not_returned_by_endpoint",
      previousResponseId: "not_returned_by_endpoint",
      background: "not_returned_by_endpoint",
      truncation: "not_returned_by_endpoint",
      reasoningContext: "not_returned_by_endpoint",
      reasoningMode: "not_returned_by_endpoint",
      reasoningEffort: "not_returned_by_endpoint",
      reasoningSummary: "not_returned_by_endpoint",
      textVerbosity: "not_returned_by_endpoint",
    });

    const result = await registered.target.value.executeWithProviderTransport(
      providerDispatchInput(registered),
      transport,
    );
    const [receipt] = await connection.database
      .select()
      .from(providerSemanticValidationReceipts)
      .where(
        eq(
          providerSemanticValidationReceipts.attemptId,
          result.receipt.attemptId,
        ),
      );

    expect(result.receipt.validationOutcome).toBe("validated");
    expect(receipt).toMatchObject({
      conversationEvidence: "not_returned_by_endpoint",
      previousResponseEvidence: "not_returned_by_endpoint",
      backgroundEvidence: "not_returned_by_endpoint",
      truncationEvidence: "not_returned_by_endpoint",
      reasoningContextEvidence: "not_returned_by_endpoint",
      textVerbosityEvidence: "not_returned_by_endpoint",
    });
  });

  it("[EMO-CTX-PROVIDER-024] opens the breaker when semantic usage evidence does not match durable completion usage", async () => {
    const registered = await availabilityBoundGraph("semantic-usage-drift");
    const transport = completedProviderTransport(registered, {
      inputTokens: 799,
      totalTokens: 1_099,
    });

    const result = await registered.target.value.executeWithProviderTransport(
      providerDispatchInput(registered),
      transport,
    );
    const [breaker] = await connection.database
      .select()
      .from(providerSemanticBreakers)
      .where(
        eq(providerSemanticBreakers.breakerId, registered.breaker.breakerId),
      );

    expect(result.receipt).toMatchObject({
      validationOutcome: "rejected",
      validationOutcomeCode: "semantic_usage_receipt_mismatch",
      publicationOutcome: "withheld",
    });
    expect(breaker).toMatchObject({ state: "open", revision: 2 });
  });

  it("[EMO-CTX-PROVIDER-028] atomically opens the breaker for a malformed provider response and denies later handoff", async () => {
    const registered = await availabilityBoundGraph(
      "semantic-malformed-response",
    );
    const laterGraph = await registerAdditionalBoundGraph(
      registered,
      "semantic-malformed-response-later",
    );
    const malformed = createDeterministicProviderBoundFakeTransport({
      outcome: {
        kind: "failed",
        failureClass: "provider_invalid_response",
        providerRequestId: `fake_req_${randomUUID()}`,
      },
    });

    const result = await registered.target.value.executeWithProviderTransport(
      providerDispatchInput(registered),
      malformed,
    );
    const [breaker] = await connection.database
      .select()
      .from(providerSemanticBreakers)
      .where(
        eq(providerSemanticBreakers.breakerId, registered.breaker.breakerId),
      );
    const denied = completedProviderTransport(registered);

    expect(result.receipt).toMatchObject({
      providerOutcome: "failed",
      validationOutcome: "rejected",
      validationOutcomeCode: "provider_invalid_response",
      failureClass: "provider_invalid_response",
      publicationOutcome: "withheld",
    });
    expect(breaker).toMatchObject({
      state: "open",
      revision: 2,
      reasonCode: "provider_invalid_response",
    });
    await expect(
      registered.target.value.executeWithProviderTransport(
        providerDispatchInput(registered, laterGraph),
        denied,
      ),
    ).rejects.toMatchObject({ code: "semantic_breaker_not_current" });
    expect(denied.handoffCount()).toBe(0);
  });

  it("[EMO-CTX-PROVIDER-029] rejects missing promised service-tier evidence and opens the breaker", async () => {
    const registered = await availabilityBoundGraph(
      "semantic-missing-service-tier",
    );
    const transport = completedProviderTransport(registered, {
      effectiveServiceTier: "not_returned_by_endpoint",
    });

    const result = await registered.target.value.executeWithProviderTransport(
      providerDispatchInput(registered),
      transport,
    );
    const [breaker] = await connection.database
      .select()
      .from(providerSemanticBreakers)
      .where(
        eq(providerSemanticBreakers.breakerId, registered.breaker.breakerId),
      );

    expect(result.receipt).toMatchObject({
      validationOutcome: "rejected",
      validationOutcomeCode: "semantic_service_tier_mismatch",
      publicationOutcome: "withheld",
    });
    expect(breaker).toMatchObject({
      state: "open",
      revision: 2,
      reasonCode: "semantic_service_tier_mismatch",
    });
  });

  it("[EMO-CTX-PROVIDER-030] detects returned tool-definition drift even when the tool count is unchanged", async () => {
    const registered = await availabilityBoundGraph(
      "semantic-tool-definition-drift",
    );
    const transport = completedProviderTransport(registered, {
      returnedToolsDigest: digest("different-empty-tool-contract"),
    });

    const result = await registered.target.value.executeWithProviderTransport(
      providerDispatchInput(registered),
      transport,
    );

    expect(result.receipt).toMatchObject({
      validationOutcome: "rejected",
      validationOutcomeCode: "semantic_tools_mismatch",
      publicationOutcome: "withheld",
    });
  });

  it("[EMO-CTX-PROVIDER-025] serializes breaker-open against dispatch and fences every late publication", async () => {
    const registered = await availabilityBoundGraph("semantic-open-race");
    const lateGraph = await registerAdditionalBoundGraph(
      registered,
      "semantic-open-race-late",
    );
    const peer = service(registered.target.namespace).value;
    const openingDispatch = await registered.target.value.beginProviderDispatch(
      providerDispatchInput(registered),
    );
    await registered.target.value.recordProviderCompleted({
      attemptId: openingDispatch.receipt.attemptId,
      providerRequestId: `fake_req_${randomUUID()}`,
      usage: { inputTokens: 800, outputTokens: 300, nanoUsd: 30_000 },
    });
    const lateTransport = completedProviderTransport(registered);

    const [opening, late] = await Promise.allSettled([
      registered.target.value.recordSemanticValidation({
        attemptId: openingDispatch.receipt.attemptId,
        providerExecutionProfile: registered.providerExecutionProfile,
        semanticEvidence: semanticEvidence(
          registered.providerExecutionProfileDigest,
          { effectiveServiceTier: "flex" },
        ),
      }),
      peer.executeWithProviderTransport(
        providerDispatchInput(registered, lateGraph),
        lateTransport,
      ),
    ]);

    expect(opening.status).toBe("fulfilled");
    expect(lateTransport.handoffCount()).toBeLessThanOrEqual(1);
    if (late.status === "fulfilled") {
      expect(late.value.receipt.publicationOutcome).toBe("withheld");
      await expect(
        peer.publishValidatedAttempt({
          attemptId: late.value.receipt.attemptId,
        }),
      ).rejects.toMatchObject({ code: "semantic_breaker_not_current" });
    } else {
      expect(late.reason).toMatchObject({
        code: "semantic_breaker_not_current",
      });
      expect(lateTransport.handoffCount()).toBe(0);
    }
  });

  it("[EMO-CTX-PROVIDER-026] enforces semantic breaker identity, binding, and no-reset invariants at the database boundary", async () => {
    const registered = await availabilityBoundGraph("semantic-db-boundary");

    await expect(
      connection.pool.query(
        `UPDATE provider_operation_semantic_bindings
         SET observed_revision = observed_revision + 1
         WHERE node_id = $1`,
        [registered.graph.nodes[0]!.nodeId],
      ),
    ).rejects.toThrow(/provider_operation_immutable_record/);
    await expect(
      connection.pool.query(
        `UPDATE provider_semantic_breakers
         SET state = 'open', reason_code = 'semantic_manual_open'
         WHERE breaker_id = $1`,
        [registered.breaker.breakerId],
      ),
    ).rejects.toThrow(/provider_semantic_breaker_transition_invalid/);
    await expect(
      connection.pool.query(
        `INSERT INTO provider_exposure_attempts
           (attempt_id, graph_id, node_id, client_request_id,
            availability_gate_id, availability_revision,
            provider_outcome, validation_outcome, publication_outcome,
            fixture_namespace)
         VALUES ($1, $2, $3, $4, $5, $6,
                 'dispatched', 'pending', 'withheld', $7)`,
        [
          randomUUID(),
          registered.graph.graphId,
          registered.graph.nodes[0]!.nodeId,
          randomUUID(),
          registered.gate.gateId,
          registered.gate.revision,
          registered.target.namespace,
        ],
      ),
    ).rejects.toThrow(/provider_exposure_attempt_semantic_binding_required/);

    await registered.target.value.executeWithProviderTransport(
      providerDispatchInput(registered),
      completedProviderTransport(registered, {
        cacheWriteTokens: 1,
      }),
    );
    await expect(
      connection.pool.query(
        `UPDATE provider_semantic_breakers
         SET state = 'closed', revision = revision + 1,
             reason_code = 'implicit_reset'
         WHERE breaker_id = $1`,
        [registered.breaker.breakerId],
      ),
    ).rejects.toThrow(/provider_semantic_breaker_transition_invalid/);
  });

  it("[EMO-CTX-PROVIDER-027] keeps semantic receipts content-free and immutable", async () => {
    const registered = await availabilityBoundGraph("semantic-content-free");
    const result = await registered.target.value.executeWithProviderTransport(
      providerDispatchInput(registered),
      completedProviderTransport(registered),
    );
    const [receipt] = await connection.database
      .select()
      .from(providerSemanticValidationReceipts)
      .where(
        eq(
          providerSemanticValidationReceipts.attemptId,
          result.receipt.attemptId,
        ),
      );
    const serialized = JSON.stringify(receipt);

    expect(serialized).not.toContain("semantic-content-free");
    expect(serialized).not.toContain("private-request-body-canary");
    expect(serialized).not.toContain("private-response-body-canary");
    expect(receipt).not.toHaveProperty("content");
    await expect(
      connection.pool.query(
        `UPDATE provider_semantic_validation_receipts
         SET returned_model = 'gpt-5.6-sol-mutated'
         WHERE attempt_id = $1`,
        [result.receipt.attemptId],
      ),
    ).rejects.toThrow(/provider_operation_immutable_record/);
  });

  it("[EMO-CTX-PROVIDER-075] validates independent base and continuity fences without enabling provider transport", async () => {
    const registered = await continuityBoundGraph("continuity-valid");
    const transport = createDeterministicProviderBoundFakeTransport({
      outcome: {
        kind: "completed",
        providerRequestId: `fake_req_${randomUUID()}`,
        usage: { inputTokens: 800, outputTokens: 300, nanoUsd: 30_000 },
        semanticEvidence: semanticEvidence(registered.execution.digest),
      },
    });
    await expect(
      registered.target.value.executeWithProviderTransport(
        {
          ...continuityDispatchInput(registered),
          providerExecutionProfile: registered.execution.profile,
        },
        transport,
      ),
    ).rejects.toMatchObject({ code: "continuity_runtime_not_enabled" });
    expect(transport.handoffCount()).toBe(0);
    const genericTransport = createDeterministicProviderFakeTransport({
      outcome: {
        kind: "failed",
        failureClass: "must_not_handoff",
      },
    });
    await expect(
      registered.target.value.executeWithTransport(
        continuityDispatchInput(registered),
        genericTransport,
      ),
    ).rejects.toMatchObject({ code: "continuity_runtime_not_enabled" });
    expect(genericTransport.handoffCount()).toBe(0);

    const dispatch = await registered.target.value.beginDispatch(
      continuityDispatchInput(registered),
    );
    await registered.target.value.recordProviderCompleted({
      attemptId: dispatch.receipt.attemptId,
      providerRequestId: `fake_req_${randomUUID()}`,
      usage: { inputTokens: 800, outputTokens: 300, nanoUsd: 30_000 },
    });
    const validated = await registered.target.value.recordContinuityValidation({
      attemptId: dispatch.receipt.attemptId,
      providerExecutionProfile: registered.execution.profile,
      continuityProfile: registered.continuityProfile,
      continuityEvidence: continuityEvidence(registered, "continuity-valid"),
    });
    const [baseReceipt] = await connection.database
      .select()
      .from(providerSemanticValidationReceipts)
      .where(
        eq(
          providerSemanticValidationReceipts.attemptId,
          dispatch.receipt.attemptId,
        ),
      );
    const [continuityReceipt] = await connection.database
      .select()
      .from(providerContinuityValidationReceipts)
      .where(
        eq(
          providerContinuityValidationReceipts.attemptId,
          dispatch.receipt.attemptId,
        ),
      );

    expect(validated).toMatchObject({
      validationOutcome: "validated",
      validationOutcomeCode: "continuity_profile_validated",
      publicationOutcome: "withheld",
    });
    expect(baseReceipt).toMatchObject({
      decision: "validated",
      outcomeCode: "semantic_profile_validated",
    });
    expect(continuityReceipt).toMatchObject({
      decision: "validated",
      outcomeCode: "continuity_profile_validated",
      observedBreakerRevision: 1,
      resultingBreakerRevision: 1,
    });
    const serialized = JSON.stringify(continuityReceipt);
    expect(serialized).not.toContain("private-response-canary");
    expect(serialized).not.toContain("opaque-private-canary");
  });

  it("[EMO-CTX-PROVIDER-076] opens only the continuity breaker for lifecycle invalidation", async () => {
    const registered = await continuityBoundGraph("continuity-invalidation");
    const laterGraph = await registerAdditionalContinuityGraph(
      registered,
      "continuity-invalidation-later",
    );
    const dispatch = await registered.target.value.beginDispatch(
      continuityDispatchInput(registered),
    );
    await registered.target.value.recordProviderCompleted({
      attemptId: dispatch.receipt.attemptId,
      providerRequestId: `fake_req_${randomUUID()}`,
      usage: { inputTokens: 800, outputTokens: 300, nanoUsd: 30_000 },
    });
    const result = await registered.target.value.recordContinuityValidation({
      attemptId: dispatch.receipt.attemptId,
      providerExecutionProfile: registered.execution.profile,
      continuityProfile: registered.continuityProfile,
      continuityEvidence: continuityEvidence(
        registered,
        "continuity-invalidation",
        {},
        "rejected",
      ),
    });
    const breakers = await connection.database
      .select()
      .from(providerSemanticBreakers)
      .where(
        eq(
          providerSemanticBreakers.fixtureNamespace,
          registered.target.namespace,
        ),
      );

    expect(result).toMatchObject({
      validationOutcome: "rejected",
      validationOutcomeCode: "continuity_lifecycle_evidence_rejected",
    });
    expect(
      breakers.find(
        (breaker) => breaker.breakerId === registered.baseBreaker.breakerId,
      ),
    ).toMatchObject({ state: "closed", revision: 1 });
    expect(
      breakers.find(
        (breaker) =>
          breaker.breakerId === registered.continuityBreaker.breakerId,
      ),
    ).toMatchObject({ state: "open", revision: 2 });
    await expect(
      registered.target.value.beginDispatch(
        continuityDispatchInput(registered, laterGraph),
      ),
    ).rejects.toMatchObject({ code: "continuity_breaker_not_current" });
  });

  it("[EMO-CTX-PROVIDER-077] opens only the base breaker for common provider drift", async () => {
    const registered = await continuityBoundGraph("continuity-base-drift");
    const dispatch = await registered.target.value.beginDispatch(
      continuityDispatchInput(registered),
    );
    await registered.target.value.recordProviderCompleted({
      attemptId: dispatch.receipt.attemptId,
      providerRequestId: `fake_req_${randomUUID()}`,
      usage: { inputTokens: 800, outputTokens: 300, nanoUsd: 30_000 },
    });
    const result = await registered.target.value.recordContinuityValidation({
      attemptId: dispatch.receipt.attemptId,
      providerExecutionProfile: registered.execution.profile,
      continuityProfile: registered.continuityProfile,
      continuityEvidence: continuityEvidence(
        registered,
        "continuity-base-drift",
        { returnedModel: "unapproved-model" },
      ),
    });
    const breakers = await connection.database
      .select()
      .from(providerSemanticBreakers)
      .where(
        eq(
          providerSemanticBreakers.fixtureNamespace,
          registered.target.namespace,
        ),
      );

    expect(result).toMatchObject({
      validationOutcome: "rejected",
      validationOutcomeCode: "semantic_returned_model_mismatch",
    });
    expect(
      breakers.find(
        (breaker) => breaker.breakerId === registered.baseBreaker.breakerId,
      ),
    ).toMatchObject({ state: "open", revision: 2 });
    expect(
      breakers.find(
        (breaker) =>
          breaker.breakerId === registered.continuityBreaker.breakerId,
      ),
    ).toMatchObject({ state: "closed", revision: 1 });
  });

  it("[EMO-CTX-PROVIDER-078] preserves continuity binding and receipt identity at the database boundary", async () => {
    const registered = await continuityBoundGraph("continuity-db-boundary");
    await expect(
      connection.pool.query(
        `INSERT INTO provider_exposure_attempts
           (attempt_id, graph_id, node_id, client_request_id,
            availability_gate_id, availability_revision,
            semantic_breaker_id, semantic_breaker_revision,
            provider_execution_profile_digest,
            provider_outcome, validation_outcome, publication_outcome,
            fixture_namespace)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9,
                 'dispatched', 'pending', 'withheld', $10)`,
        [
          randomUUID(),
          registered.graph.graphId,
          registered.graph.nodes[0]!.nodeId,
          randomUUID(),
          registered.gate.gateId,
          registered.gate.revision,
          registered.baseBreaker.breakerId,
          registered.baseBreaker.revision,
          registered.execution.digest,
          registered.target.namespace,
        ],
      ),
    ).rejects.toThrow(/provider_exposure_attempt_continuity_binding_required/);
    const dispatch = await registered.target.value.beginDispatch(
      continuityDispatchInput(registered),
    );
    await registered.target.value.recordProviderCompleted({
      attemptId: dispatch.receipt.attemptId,
      providerRequestId: `fake_req_${randomUUID()}`,
      usage: { inputTokens: 800, outputTokens: 300, nanoUsd: 30_000 },
    });
    await registered.target.value.recordContinuityValidation({
      attemptId: dispatch.receipt.attemptId,
      providerExecutionProfile: registered.execution.profile,
      continuityProfile: registered.continuityProfile,
      continuityEvidence: continuityEvidence(
        registered,
        "continuity-db-boundary",
      ),
    });

    await expect(
      connection.pool.query(
        `UPDATE provider_operation_continuity_bindings
         SET observed_revision = 2
         WHERE node_id = $1`,
        [registered.graph.nodes[0]!.nodeId],
      ),
    ).rejects.toThrow(/provider_operation_immutable_record/);
    await expect(
      connection.pool.query(
        `UPDATE provider_continuity_validation_receipts
         SET outcome_code = 'mutated'
         WHERE attempt_id = $1`,
        [dispatch.receipt.attemptId],
      ),
    ).rejects.toThrow(/provider_operation_immutable_record/);
  });

  it("[EMO-CTX-PROVIDER-079] rechecks the continuity breaker before every late publication", async () => {
    const registered = await continuityBoundGraph("continuity-late-publish");
    const openingGraph = await registerAdditionalContinuityGraph(
      registered,
      "continuity-late-publish-opening",
    );
    const publishableDispatch = await registered.target.value.beginDispatch(
      continuityDispatchInput(registered),
    );
    await registered.target.value.recordProviderCompleted({
      attemptId: publishableDispatch.receipt.attemptId,
      providerRequestId: `fake_req_${randomUUID()}`,
      usage: { inputTokens: 800, outputTokens: 300, nanoUsd: 30_000 },
    });
    await registered.target.value.recordContinuityValidation({
      attemptId: publishableDispatch.receipt.attemptId,
      providerExecutionProfile: registered.execution.profile,
      continuityProfile: registered.continuityProfile,
      continuityEvidence: continuityEvidence(
        registered,
        "continuity-late-publish-valid",
      ),
    });

    const openingDispatch = await registered.target.value.beginDispatch(
      continuityDispatchInput(registered, openingGraph),
    );
    await registered.target.value.recordProviderCompleted({
      attemptId: openingDispatch.receipt.attemptId,
      providerRequestId: `fake_req_${randomUUID()}`,
      usage: { inputTokens: 800, outputTokens: 300, nanoUsd: 30_000 },
    });
    await registered.target.value.recordContinuityValidation({
      attemptId: openingDispatch.receipt.attemptId,
      providerExecutionProfile: registered.execution.profile,
      continuityProfile: registered.continuityProfile,
      continuityEvidence: continuityEvidence(
        registered,
        "continuity-late-publish-opening",
        {},
        "rejected",
      ),
    });

    await expect(
      registered.target.value.publishValidatedAttempt({
        attemptId: publishableDispatch.receipt.attemptId,
      }),
    ).rejects.toMatchObject({ code: "continuity_breaker_not_current" });
  });

  it("[EMO-CTX-PROVIDER-080] durably rejects over-limit evidence instead of rolling back the breaker", async () => {
    const registered = await continuityBoundGraph("continuity-growth-reject");
    const dispatch = await registered.target.value.beginDispatch(
      continuityDispatchInput(registered),
    );
    await registered.target.value.recordProviderCompleted({
      attemptId: dispatch.receipt.attemptId,
      providerRequestId: `fake_req_${randomUUID()}`,
      usage: { inputTokens: 800, outputTokens: 300, nanoUsd: 30_000 },
    });
    const rejectedEvidence = {
      ...continuityEvidence(registered, "continuity-growth-reject"),
      dependencyDepth: 9,
    };
    const result = await registered.target.value.recordContinuityValidation({
      attemptId: dispatch.receipt.attemptId,
      providerExecutionProfile: registered.execution.profile,
      continuityProfile: registered.continuityProfile,
      continuityEvidence: rejectedEvidence,
    });
    const [receipt] = await connection.database
      .select()
      .from(providerContinuityValidationReceipts)
      .where(
        eq(
          providerContinuityValidationReceipts.attemptId,
          dispatch.receipt.attemptId,
        ),
      );
    const [breaker] = await connection.database
      .select()
      .from(providerSemanticBreakers)
      .where(
        eq(
          providerSemanticBreakers.breakerId,
          registered.continuityBreaker.breakerId,
        ),
      );

    expect(result).toMatchObject({
      validationOutcome: "rejected",
      validationOutcomeCode: "continuity_growth_limit_exceeded",
    });
    expect(receipt).toMatchObject({
      decision: "rejected",
      dependencyDepth: 9,
    });
    expect(breaker).toMatchObject({ state: "open", revision: 2 });
  });
});
