import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { and, eq, sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { buildPrivateConversationCandidateInput } from "@/server/ai/contracts/model-input-vnext-private-candidate-profile";
import {
  providerBatchReconciliationProfileDigest,
  type ProviderBatchEndpointClass,
  type ProviderBatchManifestInput,
  type ProviderBatchObservation,
} from "@/server/ai/provider-control/provider-batch-reconciliation-profile";
import {
  frozenProviderFilesLifecycleProfile,
  providerFilesLifecycleProfileDigest,
} from "@/server/ai/provider-control/provider-files-lifecycle-profile";
import {
  assembleProviderFictionalCandidateWaveRoots,
  freezeProviderFictionalCandidateWaveProfile,
  frozenProviderFictionalCandidateExecutionProfile,
  reconcileProviderFictionalCandidateWaveRoots,
} from "@/server/ai/provider-control/provider-fictional-candidate-execution-assembly";
import { parseDemoSessionEnvironment } from "@/server/config/demo-session-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import {
  providerBatchFileBindings,
  providerBatchObservations,
  providerBatchReconciliationReceipts,
  providerBatchResultItems,
  providerBudgetReservations,
  providerFileResources,
} from "@/server/data/schema";
import { createProviderBatchReconciliationService } from "@/server/runtime/provider-batch-reconciliation-service";
import { createProviderFileLifecycleService } from "@/server/runtime/provider-file-lifecycle-service";
import {
  createProviderOperationService,
  type ProviderOperationGraphRegistration,
} from "@/server/runtime/provider-operation-service";

import {
  createCtx006a3EvaluationProjection,
  ctx006a3HoldoutScenarios,
  projectCtx006a3CandidateScenario,
} from "../../scripts/evaluation/ctx006a3-private-cap48-independent-holdout";
import { generateCtx006a4ReadinessReport } from "../../scripts/evaluation/ctx006a4-private-candidate-manifest-readiness";
import { createCtx006a5ProjectionScope } from "../../scripts/evaluation/ctx006a5-private-provider-native-roundtrip";
import { ctx006a6ProfileDigest } from "../../scripts/evaluation/ctx006a6-private-provider-replay-operational-profile";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function batchOutput(
  customId: string,
  label: string,
  body: Record<string, unknown> = {
    id: `resp_${digest(`${label}:response`).slice(0, 16)}`,
    object: "response",
  },
) {
  return JSON.stringify({
    id: `batch_req_${digest(`${label}:batch-request`).slice(0, 16)}`,
    custom_id: customId,
    response: {
      status_code: 200,
      request_id: `req_${digest(`${label}:request`).slice(0, 16)}`,
      body,
    },
    error: null,
  });
}

function semanticResponse(label: string) {
  return {
    id: `resp_${label}`,
    object: "response",
    status: "completed",
    model: "gpt-5.6-sol",
    output: [
      {
        id: `msg_${label}`,
        type: "message",
        role: "assistant",
        status: "completed",
        phase: "final_answer",
        content: [
          {
            type: "output_text",
            text: `Fictional integration output ${label}.`,
            annotations: [],
          },
        ],
      },
    ],
    parallel_tool_calls: false,
    previous_response_id: null,
    reasoning: {
      context: "current_turn",
      mode: "standard",
      effort: "medium",
      summary: null,
    },
    service_tier: "default",
    store: false,
    temperature: null,
    text: { format: null, verbosity: "medium" },
    tool_choice: "none",
    tools: [],
    top_p: null,
    truncation: "disabled",
    background: false,
    max_output_tokens: 800,
    safety_identifier: digest(`safety:${label}`),
    prompt_cache_key: null,
    prompt_cache_options: { mode: "explicit" },
    prompt_cache_retention: null,
    user: null,
    usage: {
      input_tokens: 100,
      input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 },
      output_tokens: 20,
      output_tokens_details: { reasoning_tokens: 10 },
      total_tokens: 120,
    },
  };
}

function e5Exact(messageCap: 24 | 48) {
  return createCtx006a3EvaluationProjection(
    projectCtx006a3CandidateScenario(ctx006a3HoldoutScenarios[0]!),
    messageCap,
  );
}

function e5Candidate(projection: ReturnType<typeof e5Exact>) {
  return buildPrivateConversationCandidateInput({
    exactProjectionId: projection.candidateProfile,
    messageCap: projection.messageCap,
    operationId: projection.operationId,
    currentSourceId: projection.currentSourceId,
    transcript: projection.transcript,
    memory: projection.memory,
    providerReplayItems: [],
  });
}

function e5Assembly() {
  const cap24 = e5Exact(24);
  const cap48 = e5Exact(48);
  const profile = freezeProviderFictionalCandidateWaveProfile({
    candidateManifestDigest: generateCtx006a4ReadinessReport().manifestDigest,
    operationalProfileDigest: ctx006a6ProfileDigest,
    providerExecutionProfile:
      frozenProviderFictionalCandidateExecutionProfile.profile,
    filesLifecycleProfileDigest: providerFilesLifecycleProfileDigest,
    batchProfileDigest: providerBatchReconciliationProfileDigest,
  });
  return {
    profile,
    assembly: assembleProviderFictionalCandidateWaveRoots({
      waveProfile: profile,
      providerExecutionProfile:
        frozenProviderFictionalCandidateExecutionProfile.profile,
      cap24: {
        candidate: e5Candidate(cap24),
        scope: createCtx006a5ProjectionScope(cap24),
        safetyIdentifier: digest("e5:cap24:safety"),
      },
      cap48: {
        candidate: e5Candidate(cap48),
        scope: createCtx006a5ProjectionScope(cap48),
        safetyIdentifier: digest("e5:cap48:safety"),
      },
      budget: {
        worstCaseInputTokens: 16_000,
        worstCaseOutputTokens: 1_600,
        worstCaseNanoUsd: 500_000_000,
      },
    }),
  };
}

function batchError(customId: string, code: string) {
  return JSON.stringify({
    id: `batch_req_${digest(`${customId}:batch-error`).slice(0, 16)}`,
    custom_id: customId,
    response: null,
    error: { code, message: "Fictional provider error." },
  });
}

type EndpointClass =
  "files_create" | "files_content" | ProviderBatchEndpointClass;

const purposeByEndpoint = {
  files_create: "file_upload",
  files_content: "file_content_ingestion",
  batches_create: "batch_create",
  batches_retrieve: "batch_retrieve",
  batches_cancel: "batch_cancel",
} as const;

describe("provider Batch reconciliation control", () => {
  let connection: DatabaseConnection;
  const environment = parseDemoSessionEnvironment(process.env);
  const runNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-provider-batch-${randomUUID()}`;

  beforeAll(async () => {
    connection = createDatabaseConnection(environment);
    await migrate(connection.database, { migrationsFolder });
  });

  afterAll(async () => {
    await connection.close();
  });

  async function registeredBatch(
    label: string,
    override?: Readonly<{
      inputContent: string;
      manifest: ProviderBatchManifestInput;
    }>,
  ) {
    const namespace = `${runNamespace}-${label}-${randomUUID()}`;
    const operation = createProviderOperationService({
      database: connection.database,
      fixtureNamespace: namespace,
    });
    const files = createProviderFileLifecycleService({
      database: connection.database,
      fixtureNamespace: namespace,
    });
    const batches = createProviderBatchReconciliationService({
      database: connection.database,
      fixtureNamespace: namespace,
    });
    const graphId = randomUUID();
    const endpoints: EndpointClass[] = [
      "files_create",
      "files_content",
      "batches_create",
      "batches_retrieve",
      "batches_cancel",
      "files_content",
      "files_content",
    ];
    const logicalKeys = [
      "input_file_create",
      "input_file_content",
      "batch_create",
      "batch_retrieve",
      "batch_cancel",
      "output_file_content",
      "error_file_content",
    ];
    const gates = new Map<string, { gateId: string }>();
    for (const endpointClass of [...new Set(endpoints)]) {
      const gate = {
        gateId: randomUUID(),
        credentialProfileKey: "openai_primary_v1",
        projectKeyDigest:
          "9e86ac9f30a76c6aa7ec85b731cf4fde7b69cb45ba6da1484a55bf0f3d3e7c0a",
        endpointClass,
        state: "available" as const,
        revision: 1,
        notBefore: null,
        reasonCode: "fictional_attested",
        decisionDigest: digest(`${label}:${endpointClass}:availability`),
      };
      await operation.registerAvailabilityGate(gate);
      gates.set(endpointClass, gate);
    }
    const batchBudget = override?.manifest.budget ?? {
      worstCaseInputTokens: 100,
      worstCaseOutputTokens: 20,
      worstCaseNanoUsd: 1_000,
    };
    const nodes = endpoints.map((endpointClass, index) => ({
      nodeId: randomUUID(),
      logicalNodeKey: logicalKeys[index]!,
      endpointClass,
      purpose: purposeByEndpoint[endpointClass],
      projectionHash: digest(`${label}:${logicalKeys[index]}:projection`),
      worstCaseInputTokens:
        endpointClass === "batches_create"
          ? batchBudget.worstCaseInputTokens
          : 0,
      worstCaseOutputTokens:
        endpointClass === "batches_create"
          ? batchBudget.worstCaseOutputTokens
          : 0,
      worstCaseNanoUsd:
        endpointClass === "batches_create" ? batchBudget.worstCaseNanoUsd : 1,
      predecessorNodeId: null as string | null,
      allowedPredecessorOutcome: null as "validated" | null,
      branchGroupKey: null,
    }));
    nodes[1]!.predecessorNodeId = nodes[0]!.nodeId;
    nodes[1]!.allowedPredecessorOutcome = "validated";
    for (const index of [2, 3, 4, 5, 6]) {
      nodes[index]!.predecessorNodeId =
        index === 2 ? nodes[1]!.nodeId : nodes[2]!.nodeId;
      nodes[index]!.allowedPredecessorOutcome = "validated";
    }
    const graph: ProviderOperationGraphRegistration = {
      graphId,
      operationId: randomUUID(),
      taskId: "AI-PRI-CONVERSE-001",
      inputProfileId: "private_conversation_v3",
      scopeKeyDigest: digest(`${label}:scope`),
      authorization: {
        state: "authorized",
        revision: 1,
        decisionDigest: digest(`${label}:authorization`),
      },
      budget: {
        reservationId: randomUUID(),
        revision: 1,
        reservedInputTokens: batchBudget.worstCaseInputTokens,
        reservedOutputTokens: batchBudget.worstCaseOutputTokens,
        reservedNanoUsd: batchBudget.worstCaseNanoUsd + 6,
      },
      nodes,
      branches: [],
      availabilityBindings: nodes.map((node) => ({
        nodeId: node.nodeId,
        gateId: gates.get(node.endpointClass)!.gateId,
        observedRevision: 1,
      })),
      fileBindings: nodes
        .filter((node) => node.endpointClass.startsWith("files_"))
        .map((node) => ({
          nodeId: node.nodeId,
          lifecycleProfileDigest: providerFilesLifecycleProfileDigest,
        })),
      batchBindings: nodes
        .filter((node) => node.endpointClass.startsWith("batches_"))
        .map((node) => ({
          nodeId: node.nodeId,
          reconciliationProfileDigest: providerBatchReconciliationProfileDigest,
        })),
    };
    await operation.registerGraph(graph);
    let budgetRevision = 1;

    async function dispatchAndValidate(logicalNodeKey: string) {
      const node = graph.nodes.find(
        (candidate) => candidate.logicalNodeKey === logicalNodeKey,
      )!;
      const fileNode = node.endpointClass.startsWith("files_");
      const batchNode = node.endpointClass.startsWith("batches_");
      const begun = await operation.beginDispatch({
        graphId,
        nodeId: node.nodeId,
        expectedAuthorizationRevision: 1,
        expectedBudgetRevision: budgetRevision,
        expectedAvailabilityRevision: 1,
        ...(fileNode
          ? {
              expectedProviderFilesLifecycleProfileDigest:
                providerFilesLifecycleProfileDigest,
            }
          : {}),
        ...(batchNode
          ? {
              expectedProviderBatchReconciliationProfileDigest:
                providerBatchReconciliationProfileDigest,
            }
          : {}),
      });
      budgetRevision += 1;
      await operation.recordProviderCompleted({
        attemptId: begun.receipt.attemptId,
        providerRequestId: `req_${logicalNodeKey}_${budgetRevision}`,
        usage: { inputTokens: 0, outputTokens: 0, nanoUsd: 0 },
      });
      budgetRevision += 1;
      await operation.recordValidation({
        attemptId: begun.receipt.attemptId,
        decision: "validated",
        outcomeCode: "validated",
      });
      return begun.receipt.attemptId;
    }

    const customIds = override?.manifest.customIds ?? [
      "fictional_001",
      "fictional_002",
      "fictional_003",
    ];
    const inputContent =
      override?.inputContent ??
      `${customIds
        .map((customId) => JSON.stringify({ custom_id: customId }))
        .join("\n")}\n`;
    const providerCreatedAt = new Date("2026-08-04T12:00:00.000Z");
    const createFileAttemptId = await dispatchAndValidate("input_file_create");
    const inputFile = await files.recordCreatedInputFile({
      attemptId: createFileAttemptId,
      artifactKey: "fictional_batch_input",
      artifactDigest: digest(inputContent),
      metadata: {
        providerFileId: `file-input-${digest(label).slice(0, 16)}`,
        purpose: "batch",
        filename: "fictional.batch.input.jsonl",
        bytes: Buffer.byteLength(inputContent, "utf8"),
        createdAt: providerCreatedAt,
        expiresAt: new Date(
          providerCreatedAt.getTime() +
            frozenProviderFilesLifecycleProfile.inputExpiry.seconds * 1_000,
        ),
      },
    });
    const inputContentAttemptId =
      await dispatchAndValidate("input_file_content");
    await files.recordContentIngested({
      attemptId: inputContentAttemptId,
      resourceId: inputFile.resourceId,
      contentDigest: digest(inputContent),
      contentBytes: Buffer.byteLength(inputContent, "utf8"),
      lineCount: customIds.length,
    });
    const manifest: ProviderBatchManifestInput =
      override?.manifest ??
      ({
        version: "provider_batch_manifest.v1",
        providerExecutionProfileDigest: digest(`${label}:execution-profile`),
        modelMappingDigest: digest(`${label}:model-map`),
        requestedModel: "gpt-fictional-2026-08-04",
        endpoint: "/v1/responses",
        completionWindow: "24h",
        outputExpiresAfter: { anchor: "created_at", seconds: 259_200 },
        inputArtifactDigest: digest(inputContent),
        candidateManifestDigest: digest(`${label}:candidate-manifest`),
        waveDigest: digest(`${label}:wave`),
        customIds,
        budget: batchBudget,
      } satisfies ProviderBatchManifestInput);
    const batchCreateAttemptId = await dispatchAndValidate("batch_create");
    const createdObservation: ProviderBatchObservation = {
      providerBatchId: `batch_${digest(label).slice(0, 24)}`,
      inputFileId: inputFile.providerFileId,
      endpoint: "/v1/responses",
      completionWindow: "24h",
      model: manifest.requestedModel,
      status: "validating",
      createdAt: providerCreatedAt,
      expiresAt: new Date(providerCreatedAt.getTime() + 86_400_000),
      outputFileId: null,
      errorFileId: null,
      requestCounts: { total: customIds.length, completed: 0, failed: 0 },
    };
    const batch = await batches.recordCreatedBatch({
      attemptId: batchCreateAttemptId,
      inputFileResourceId: inputFile.resourceId,
      manifest,
      observation: createdObservation,
    });
    return {
      namespace,
      operation,
      files,
      batches,
      graph,
      batch,
      manifest,
      createdObservation,
      customIds,
      dispatchAndValidate,
    };
  }

  async function recordDerivedContent(
    registered: Awaited<ReturnType<typeof registeredBatch>>,
    role: "output" | "error",
    content: string,
  ) {
    const [binding] = await connection.database
      .select({ resourceId: providerBatchFileBindings.resourceId })
      .from(providerBatchFileBindings)
      .where(
        and(
          eq(providerBatchFileBindings.fixtureNamespace, registered.namespace),
          eq(
            providerBatchFileBindings.batchResourceId,
            registered.batch.resourceId,
          ),
          eq(providerBatchFileBindings.role, role),
        ),
      )
      .limit(1);
    if (!binding) throw new Error("missing derived binding");
    const attemptId = await registered.dispatchAndValidate(
      role === "output" ? "output_file_content" : "error_file_content",
    );
    await registered.files.recordContentIngested({
      attemptId,
      resourceId: binding.resourceId,
      contentDigest: digest(content),
      contentBytes: Buffer.byteLength(content, "utf8"),
      lineCount: content.split("\n").filter(Boolean).length,
    });
  }

  it("[EMO-CTX-PROVIDER-099 through 105] composes the E5 exact-root assembly through E3 and E4 durable controls", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const e5 = e5Assembly();
    const registered = await registeredBatch("e5-composed", {
      inputContent: e5.assembly.batchInputContent,
      manifest: e5.assembly.batchManifest,
    });
    const outputContent = `${batchOutput(
      "private_cap48_root",
      "e5_cap48",
      semanticResponse("e5_cap48"),
    )}\n${batchOutput(
      "private_cap24_root",
      "e5_cap24",
      semanticResponse("e5_cap24"),
    )}\n`;
    const retrieveAttemptId =
      await registered.dispatchAndValidate("batch_retrieve");
    const terminal = {
      ...registered.createdObservation,
      status: "completed" as const,
      outputFileId: `file-output-${digest("e5-composed").slice(0, 16)}`,
      requestCounts: { total: 2, completed: 2, failed: 0 },
    };
    await registered.batches.recordObservation({
      attemptId: retrieveAttemptId,
      batchResourceId: registered.batch.resourceId,
      endpointClass: "batches_retrieve",
      observation: terminal,
      derivedFiles: [
        {
          role: "output",
          metadata: {
            providerFileId: terminal.outputFileId,
            purpose: "batch",
            filename: "fictional.e5.output.jsonl",
            bytes: Buffer.byteLength(outputContent, "utf8"),
            createdAt: terminal.createdAt,
            expiresAt: new Date(terminal.createdAt.getTime() + 259_200_000),
          },
        },
      ],
    });
    await recordDerivedContent(registered, "output", outputContent);
    const durable = await registered.batches.reconcileTerminalResult({
      batchResourceId: registered.batch.resourceId,
      outputContent,
    });
    const roots = reconcileProviderFictionalCandidateWaveRoots({
      assembly: e5.assembly,
      providerExecutionProfile:
        frozenProviderFictionalCandidateExecutionProfile.profile,
      status: "completed",
      completedCount: 2,
      failedCount: 0,
      outputContent,
      errorContent: "",
    });
    expect(registered.batch.manifestDigest).toBe(
      e5.assembly.batchManifestDigest,
    );
    expect(durable.receipt).toMatchObject({
      decision: "reconciled_exactly_once",
      outputCount: 2,
      errorCount: 0,
      blockedCount: 0,
    });
    expect(roots).toMatchObject({
      decision: "validated",
      outcomeCode: "fictional_wave_roots_validated",
      publication: "withheld",
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("[EMO-CTX-PROVIDER-092 through 094] binds a whole-wave Batch and reconciles an order-independent exact partition", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const registered = await registeredBatch("complete");
    const outputContent = `${batchOutput("fictional_003", "response-003")}\n${batchOutput("fictional_001", "response-001")}\n`;
    const errorContent = `${batchError("fictional_002", "fictional_rejected")}\n`;
    const retrieveAttemptId =
      await registered.dispatchAndValidate("batch_retrieve");
    const terminal = {
      ...registered.createdObservation,
      status: "completed" as const,
      outputFileId: `file-output-${digest("complete").slice(0, 16)}`,
      errorFileId: `file-error-${digest("complete").slice(0, 16)}`,
      requestCounts: { total: 3, completed: 2, failed: 1 },
    };
    await registered.batches.recordObservation({
      attemptId: retrieveAttemptId,
      batchResourceId: registered.batch.resourceId,
      endpointClass: "batches_retrieve",
      observation: terminal,
      derivedFiles: [
        {
          role: "output",
          metadata: {
            providerFileId: terminal.outputFileId,
            purpose: "batch",
            filename: "fictional.batch.output.jsonl",
            bytes: Buffer.byteLength(outputContent, "utf8"),
            createdAt: terminal.createdAt,
            expiresAt: new Date(terminal.createdAt.getTime() + 259_200_000),
          },
        },
        {
          role: "error",
          metadata: {
            providerFileId: terminal.errorFileId,
            purpose: "batch",
            filename: "fictional.batch.error.jsonl",
            bytes: Buffer.byteLength(errorContent, "utf8"),
            createdAt: terminal.createdAt,
            expiresAt: new Date(terminal.createdAt.getTime() + 259_200_000),
          },
        },
      ],
    });
    await recordDerivedContent(registered, "output", outputContent);
    await recordDerivedContent(registered, "error", errorContent);
    const reconciled = await registered.batches.reconcileTerminalResult({
      batchResourceId: registered.batch.resourceId,
      outputContent,
      errorContent,
    });
    expect(reconciled.receipt).toMatchObject({
      decision: "reconciled_exactly_once",
      outputCount: 2,
      errorCount: 1,
      blockedCount: 0,
    });
    expect(
      reconciled.resultItems.map(({ customId, category }) => ({
        customId,
        category,
      })),
    ).toEqual([
      { customId: "fictional_001", category: "output" },
      { customId: "fictional_002", category: "error" },
      { customId: "fictional_003", category: "output" },
    ]);
    const lateCancelAttemptId =
      await registered.dispatchAndValidate("batch_cancel");
    await expect(
      registered.batches.recordObservation({
        attemptId: lateCancelAttemptId,
        batchResourceId: registered.batch.resourceId,
        endpointClass: "batches_cancel",
        observation: {
          ...registered.createdObservation,
          status: "cancelled",
        },
      }),
    ).rejects.toThrow("provider_batch_already_reconciled");
    await expect(
      connection.database.execute(sql`
        insert into provider_batch_observations (
          observation_id, batch_resource_id, attempt_id, status, total_count,
          completed_count, failed_count, evidence_digest, observed_at,
          fixture_namespace
        ) values (
          ${randomUUID()}::uuid, ${registered.batch.resourceId}::uuid,
          ${lateCancelAttemptId}::uuid, 'cancelled', 3, 0, 0,
          ${digest("late-observation")}::text, now(), ${registered.namespace}
        )
      `),
    ).rejects.toThrow();
    const closedObservations = await connection.database
      .select()
      .from(providerBatchObservations)
      .where(
        and(
          eq(providerBatchObservations.fixtureNamespace, registered.namespace),
          eq(
            providerBatchObservations.batchResourceId,
            registered.batch.resourceId,
          ),
        ),
      );
    expect(closedObservations).toHaveLength(2);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("[EMO-CTX-PROVIDER-095] derives blocked items only from a terminal provider-level cancellation", async () => {
    const registered = await registeredBatch("cancelled");
    const outputContent = `${batchOutput("fictional_002", "partial-response")}\n`;
    const cancelAttemptId =
      await registered.dispatchAndValidate("batch_cancel");
    const terminal = {
      ...registered.createdObservation,
      status: "cancelled" as const,
      outputFileId: `file-output-${digest("cancelled").slice(0, 16)}`,
      requestCounts: { total: 3, completed: 1, failed: 0 },
    };
    await registered.batches.recordObservation({
      attemptId: cancelAttemptId,
      batchResourceId: registered.batch.resourceId,
      endpointClass: "batches_cancel",
      observation: terminal,
      derivedFiles: [
        {
          role: "output",
          metadata: {
            providerFileId: terminal.outputFileId,
            purpose: "batch",
            filename: "fictional.cancelled.output.jsonl",
            bytes: Buffer.byteLength(outputContent, "utf8"),
            createdAt: terminal.createdAt,
            expiresAt: new Date(terminal.createdAt.getTime() + 259_200_000),
          },
        },
      ],
    });
    await recordDerivedContent(registered, "output", outputContent);
    const reconciled = await registered.batches.reconcileTerminalResult({
      batchResourceId: registered.batch.resourceId,
      outputContent,
    });
    expect(reconciled.receipt.blockedCount).toBe(2);
    expect(
      reconciled.resultItems.filter((item) => item.category === "blocked"),
    ).toHaveLength(2);
  });

  it("[EMO-CTX-PROVIDER-096] serializes competing terminal observations for one Batch resource", async () => {
    const registered = await registeredBatch("terminal-race");
    const retrieveAttemptId =
      await registered.dispatchAndValidate("batch_retrieve");
    const cancelAttemptId =
      await registered.dispatchAndValidate("batch_cancel");
    const outcomes = await Promise.allSettled([
      registered.batches.recordObservation({
        attemptId: retrieveAttemptId,
        batchResourceId: registered.batch.resourceId,
        endpointClass: "batches_retrieve",
        observation: {
          ...registered.createdObservation,
          status: "failed",
        },
      }),
      registered.batches.recordObservation({
        attemptId: cancelAttemptId,
        batchResourceId: registered.batch.resourceId,
        endpointClass: "batches_cancel",
        observation: {
          ...registered.createdObservation,
          status: "cancelled",
        },
      }),
    ]);
    expect(
      outcomes.filter(({ status }) => status === "fulfilled"),
    ).toHaveLength(1);
    expect(outcomes.filter(({ status }) => status === "rejected")).toHaveLength(
      1,
    );
    const observations = await connection.database
      .select()
      .from(providerBatchObservations)
      .where(
        and(
          eq(providerBatchObservations.fixtureNamespace, registered.namespace),
          eq(
            providerBatchObservations.batchResourceId,
            registered.batch.resourceId,
          ),
        ),
      );
    expect(observations).toHaveLength(2);
    expect(
      observations.filter(({ status }) =>
        ["failed", "cancelled"].includes(status),
      ),
    ).toHaveLength(1);
  });

  it("[EMO-CTX-PROVIDER-097] rejects count drift, unknown identities, and non-exhaustive completion", async () => {
    const registered = await registeredBatch("invalid-result");
    const outputContent = `${batchOutput("fictional_unknown", "unknown")}\n`;
    const retrieveAttemptId =
      await registered.dispatchAndValidate("batch_retrieve");
    const terminal = {
      ...registered.createdObservation,
      status: "completed" as const,
      outputFileId: `file-output-${digest("invalid-result").slice(0, 16)}`,
      requestCounts: { total: 3, completed: 1, failed: 0 },
    };
    await registered.batches.recordObservation({
      attemptId: retrieveAttemptId,
      batchResourceId: registered.batch.resourceId,
      endpointClass: "batches_retrieve",
      observation: terminal,
      derivedFiles: [
        {
          role: "output",
          metadata: {
            providerFileId: terminal.outputFileId,
            purpose: "batch",
            filename: "fictional.invalid.output.jsonl",
            bytes: Buffer.byteLength(outputContent, "utf8"),
            createdAt: terminal.createdAt,
            expiresAt: new Date(terminal.createdAt.getTime() + 259_200_000),
          },
        },
      ],
    });
    await recordDerivedContent(registered, "output", outputContent);
    await expect(
      registered.batches.reconcileTerminalResult({
        batchResourceId: registered.batch.resourceId,
        outputContent,
      }),
    ).rejects.toThrow("provider_batch_result_identity_invalid");
  });

  it("[EMO-CTX-PROVIDER-098] makes unknown create terminal and denies unbound derived File mutation", async () => {
    const registered = await registeredBatch("unknown-create");
    const createGate = registered.graph.availabilityBindings!.find(
      (binding) =>
        registered.graph.nodes.find((node) => node.nodeId === binding.nodeId)
          ?.endpointClass === "batches_create",
    )!;
    const unknownNode = {
      nodeId: randomUUID(),
      logicalNodeKey: "batch_create_unknown",
      endpointClass: "batches_create" as const,
      purpose: "batch_create" as const,
      projectionHash: digest("unknown-create-projection"),
      worstCaseInputTokens: 100,
      worstCaseOutputTokens: 20,
      worstCaseNanoUsd: 1_000,
      predecessorNodeId: null,
      allowedPredecessorOutcome: null,
      branchGroupKey: null,
    };
    const unknownGraph: ProviderOperationGraphRegistration = {
      graphId: randomUUID(),
      operationId: randomUUID(),
      scopeKeyDigest: digest("unknown-second-scope"),
      taskId: "AI-PRI-CONVERSE-001",
      inputProfileId: "private_conversation_v3",
      authorization: {
        state: "authorized",
        revision: 1,
        decisionDigest: digest("unknown-create-authorization"),
      },
      budget: {
        reservationId: randomUUID(),
        revision: 1,
        reservedInputTokens: 100,
        reservedOutputTokens: 20,
        reservedNanoUsd: 1_000,
      },
      nodes: [unknownNode],
      branches: [],
      availabilityBindings: [
        {
          nodeId: unknownNode.nodeId,
          gateId: createGate.gateId,
          observedRevision: 1,
        },
      ],
      batchBindings: [
        {
          nodeId: unknownNode.nodeId,
          reconciliationProfileDigest: providerBatchReconciliationProfileDigest,
        },
      ],
    };
    await registered.operation.registerGraph(unknownGraph);
    const unknownDispatch = await registered.operation.beginDispatch({
      graphId: unknownGraph.graphId,
      nodeId: unknownNode.nodeId,
      expectedAuthorizationRevision: 1,
      expectedBudgetRevision: 1,
      expectedAvailabilityRevision: 1,
      expectedProviderBatchReconciliationProfileDigest:
        providerBatchReconciliationProfileDigest,
    });
    const terminalUnknown = await registered.operation.recoverDispatchedAttempt(
      {
        attemptId: unknownDispatch.receipt.attemptId,
        failureClass: "transport_outcome_unknown",
      },
    );
    expect(terminalUnknown.providerOutcome).toBe("delivery_unknown");
    const replay = await registered.operation.beginDispatch({
      graphId: unknownGraph.graphId,
      nodeId: unknownNode.nodeId,
      expectedAuthorizationRevision: 1,
      expectedBudgetRevision: 2,
      expectedAvailabilityRevision: 1,
      expectedProviderBatchReconciliationProfileDigest:
        providerBatchReconciliationProfileDigest,
    });
    expect(replay).toMatchObject({
      disposition: "replayed",
      receipt: {
        attemptId: unknownDispatch.receipt.attemptId,
        providerOutcome: "delivery_unknown",
      },
    });
    await expect(
      registered.batches.recordCreatedBatch({
        attemptId: unknownDispatch.receipt.attemptId,
        inputFileResourceId: registered.batch.inputFileResourceId,
        manifest: registered.manifest,
        observation: {
          ...registered.createdObservation,
          providerBatchId: `batch_${digest("unknown-unobserved").slice(0, 24)}`,
        },
      }),
    ).rejects.toThrow("provider_batch_create_attempt_not_validated");

    const [reservation] = await connection.database
      .select()
      .from(providerBudgetReservations)
      .where(
        and(
          eq(providerBudgetReservations.fixtureNamespace, registered.namespace),
          eq(providerBudgetReservations.graphId, registered.graph.graphId),
        ),
      )
      .limit(1);
    if (!reservation) throw new Error("missing reservation");
    expect(reservation.state).toBe("reserved");

    await expect(
      connection.database.execute(sql`
        insert into provider_file_resources (
          resource_id, graph_id, origin_attempt_id, provider_file_id, role,
          artifact_key, artifact_digest, filename, bytes, provider_created_at,
          provider_expires_at, lifecycle_profile_digest, fixture_namespace
        )
        select
          ${randomUUID()}::uuid, graph_id, origin_attempt_id,
          'file-unbound-derived', 'output', 'batch_output',
          ${digest("unbound")}::text, 'unbound.output.jsonl', 1,
          provider_created_at, provider_expires_at, lifecycle_profile_digest,
          fixture_namespace
        from provider_file_resources
        where fixture_namespace = ${registered.namespace}
          and role = 'input'
      `),
    ).rejects.toThrow();

    const receipts = await connection.database
      .select()
      .from(providerBatchReconciliationReceipts)
      .where(
        eq(
          providerBatchReconciliationReceipts.fixtureNamespace,
          registered.namespace,
        ),
      );
    const results = await connection.database
      .select()
      .from(providerBatchResultItems)
      .where(
        eq(providerBatchResultItems.fixtureNamespace, registered.namespace),
      );
    const derived = await connection.database
      .select()
      .from(providerFileResources)
      .where(
        and(
          eq(providerFileResources.fixtureNamespace, registered.namespace),
          eq(providerFileResources.role, "output"),
        ),
      );
    expect(receipts).toHaveLength(0);
    expect(results).toHaveLength(0);
    expect(derived).toHaveLength(0);
  });
});
