import { createHash, randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";

import { assembleConversationContext } from "@/server/ai/conversation-runtime/conversation-context-assembler";
import { planConversationCompaction } from "@/server/ai/conversation-runtime/openclaw-compaction-planner";
import { executeOpenAISummary } from "@/server/ai/conversation-runtime/openai-provider";
import type { ConversationRuntimeAuthorizeIdentity } from "@/server/ai/conversation-runtime/contracts/attempt-admission";
import type { ConversationRuntimeTransaction } from "@/server/runtime/conversation-runtime-authority-port";
import {
  composeOpenClawCompactionSummary,
  runOpenClawCompaction,
  type OpenClawCompactionAttemptInput,
} from "@/server/ai/conversation-runtime/openclaw-compaction-bridge";
import { freezeConversationRuntimeProviderProfile } from "@/server/ai/conversation-runtime/provider-request-binding";
import {
  createHardenedOpenAIResponsesRawBoundary,
  hardenedOpenAISDKVersion,
} from "@/server/ai/openai/hardened-openai-responses-boundary";
import { parseDemoSessionEnvironment } from "@/server/config/demo-session-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { privateRuntimeCheckpoints } from "@/server/data/schema";
import { seedFictionalPrincipals } from "@/server/data/fixtures/fictional-principals";
import { readPrivateContextAuthorityUsing } from "@/server/domain/private/private-context-authority-read-model";
import { createPrivateConversationService } from "@/server/domain/private/private-conversation-service";
import { createPrivateRuntimeCheckpointStore } from "@/server/domain/private/private-runtime-checkpoint-store";
import { createPrivateRuntimeContextSourceLoader } from "@/server/domain/private/private-runtime-context-source-loader";
import { createPrivateRuntimeExecutionStore } from "@/server/domain/private/private-runtime-execution-store";
import { privateRuntimeCheckpointSummaryDigest } from "@/server/domain/private/private-runtime-compaction-contract";
import { privateFutureUseWithdrawalEffectPreviewVersion } from "@/shared/contracts/private-conversation";
import {
  authorizePrivateRuntimeCompactionDispatchUsing,
  privateRuntimeProviderScopeKeyDigest,
} from "@/server/domain/private/private-runtime-dispatch-authority";
import { createProviderOperationService } from "@/server/runtime/provider-operation-service";
import { createConversationRuntimeOperationService } from "@/server/runtime/conversation-runtime-operation-service";
import { createConversationRuntimeAttemptService } from "@/server/runtime/conversation-runtime-attempt-service";
import { createConversationRuntimeNodeService } from "@/server/runtime/conversation-runtime-node-service";
import { personalWireInput } from "../fixtures/conversation-runtime/wire";

const syntheticApiKey = "synthetic-ecr-compaction-key";

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function summaryOutput(text: string) {
  return [
    {
      id: `msg_${randomUUID().replaceAll("-", "")}`,
      type: "message",
      role: "assistant",
      status: "completed",
      content: [{ type: "output_text", text, annotations: [] }],
    },
  ];
}

async function withCheckpointSummaryReadCount<T>(
  connection: DatabaseConnection,
  action: () => Promise<T>,
): Promise<{ value: T; summaryReadCount: number }> {
  const originals = new Map<object, unknown>();
  let summaryReadCount = 0;
  const intercept = (target: object) => {
    if (originals.has(target)) return;
    const original = Reflect.get(target, "query");
    if (typeof original !== "function") return;
    originals.set(target, original);
    Reflect.set(target, "query", function (...args: unknown[]) {
      const queryText =
        typeof args[0] === "string"
          ? args[0]
          : ((args[0] as { text?: string } | undefined)?.text ?? "");
      const normalized = queryText.toLowerCase().replace(/\s+/g, " ");
      const selection = normalized.match(/select[\s\S]*?from/);
      if (
        normalized.includes('"private_runtime_checkpoints"') &&
        selection?.[0].includes('"summary"')
      ) {
        summaryReadCount += 1;
      }
      return Reflect.apply(original, target, args);
    });
  };
  const onConnect = (client: object) => intercept(client);
  const onAcquire = (client: object) => intercept(client);
  intercept(connection.pool);
  connection.pool.on("connect", onConnect);
  connection.pool.on("acquire", onAcquire);
  try {
    return { value: await action(), summaryReadCount };
  } finally {
    connection.pool.off("connect", onConnect);
    connection.pool.off("acquire", onAcquire);
    for (const [target, original] of originals) {
      Reflect.set(target, "query", original);
    }
  }
}

describe("private runtime generated compaction", () => {
  let connection: DatabaseConnection | undefined;
  const environment = parseDemoSessionEnvironment(process.env);

  beforeAll(() => {
    connection = createDatabaseConnection(environment);
  });

  afterAll(async () => {
    await connection?.close();
  });

  it.each(["normal", "recovered_unknown"] as const)(
    "runs a native summary attempt and handles %s terminal state",
    async (terminalScenario) => {
      if (!connection)
        throw new Error("Database connection is not initialized.");
      const databaseConnection = connection;
      const database = databaseConnection.database;

      const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-compaction-${randomUUID()}`;
      const [owner] = await seedFictionalPrincipals(
        connection.database,
        fixtureNamespace,
      );
      if (!owner) throw new Error("Expected a fictional principal.");

      const conversation = createPrivateConversationService({
        database: connection.database,
        fixtureNamespace,
        privateLifecycleEnabled: true,
      });
      let thread = await conversation.getOrCreateDailyThread(owner.id);
      for (let index = 0; index < 4; index += 1) {
        thread = await conversation.getOrCreateDailyThread(owner.id);
        const text = `Historical source ${index + 1} ${randomUUID()} ${"context detail ".repeat(45)}`;
        await conversation.appendHumanMessage(owner.id, thread.id, {
          text,
          clientMessageId: `compaction_${randomUUID()}`,
          expectedThreadVersion: thread.version,
        });
      }
      thread = await conversation.getOrCreateDailyThread(owner.id);
      const triggerText = `Current compaction trigger ${randomUUID()}`;
      const trigger = await conversation.appendHumanMessage(
        owner.id,
        thread.id,
        {
          text: triggerText,
          clientMessageId: `compaction_${randomUUID()}`,
          expectedThreadVersion: thread.version,
        },
      );

      const authority = await readPrivateContextAuthorityUsing(
        connection.database,
        { fixtureNamespace, ownerUserId: owner.id, threadId: thread.id },
      );
      const pendingRun = authority.modelRunSourceBindings.find(
        (binding) =>
          binding.sourceMessageId === trigger.messageId &&
          binding.status === "withheld",
      );
      if (!pendingRun) throw new Error("Expected a pending trigger run.");
      const historyRows = authority.messages.filter(
        (message) => message.id !== trigger.messageId,
      );
      const lastHistory = historyRows.at(-1);
      if (!lastHistory) throw new Error("Expected a history source prefix.");

      const execution = createPrivateRuntimeExecutionStore({
        database: connection.database,
        fixtureNamespace,
        leaseDurationMs: 60_000,
      });
      const admitted = await execution.admit({
        principalId: owner.id,
        threadId: thread.id,
        operationId: pendingRun.runId,
        operationKey: `compaction_${randomUUID()}`,
        requestDigest: digest(`compaction:${randomUUID()}`),
        runtimeRevision: "runtime-v1",
        policyRevision: "policy-v1",
        expectedEpoch: authority.authority.continuityEpoch,
      });
      expect(admitted.status).toBe("admitted");
      if (admitted.status !== "admitted") {
        throw new Error("Expected a native private runtime admission.");
      }
      const workerId = `compaction-worker-${randomUUID()}`;
      const claimed = await execution.acquire({
        principalId: owner.id,
        threadId: thread.id,
        operationId: pendingRun.runId,
        workerId,
      });
      expect(claimed.status).toBe("acquired");
      if (claimed.status !== "acquired") {
        throw new Error("Expected an active private source claim.");
      }

      const checkpointStore = createPrivateRuntimeCheckpointStore({
        database: connection.database,
        fixtureNamespace,
        supportedPublicationRuntimeRevisions: ["runtime-v1"],
      });
      const legacySummary = `Unverified source-only summary ${randomUUID()}`;
      const legacyPreparation = await checkpointStore.prepare({
        principalId: owner.id,
        turn: claimed.turn,
        throughSeq: String(lastHistory.threadSequence),
      });
      expect(legacyPreparation.status).toBe("prepared");
      if (legacyPreparation.status !== "prepared") {
        throw new Error("Expected a source-only prefix checkpoint proposal.");
      }
      const legacyCommit = await checkpointStore.commit({
        principalId: owner.id,
        proposal: legacyPreparation.proposal,
        candidate: {
          summary: legacySummary,
          quality: "complete",
          gaps: [],
        },
      });
      expect(legacyCommit.status).toBe("committed");
      if (legacyCommit.status !== "committed") {
        throw new Error("Expected the unverified checkpoint to be stored.");
      }

      const sourceSnapshotId = `summary-snapshot-${claimed.turn.operationId}`;
      const modelProfile = personalWireInput().profile;
      const policy = {
        revision: claimed.turn.policyRevision,
        mode: "support-v1",
        instructionsRef: "synthetic-compaction-instructions-v1",
        instructions:
          "Answer the current request using the supplied private conversation context.",
      };
      const budgetProfile = {
        revision: "synthetic-compaction-budget-v1",
        modelProfileRevision: modelProfile.revision,
        window: 16_384,
        maxInputTokens: 12_000,
        outputReserve: modelProfile.maxOutputTokens,
        safetyMargin: 512,
        compactionTriggerTokens: 1_000,
      };
      const loader = createPrivateRuntimeContextSourceLoader({
        database: connection.database,
        fixtureNamespace,
        supportedPublicationRuntimeRevisions: ["runtime-v1"],
        sourceContentReadBatchSize: 10,
        checkpointMode: "generated",
      });
      const loaded = await loader.load({
        principalId: owner.id,
        turn: claimed.turn,
        scopeId: `compaction-scope-${claimed.turn.operationId}`,
      });
      expect(loaded.status).toBe("allowed");
      if (loaded.status !== "allowed") {
        throw new Error("Expected the current private source view.");
      }
      expect(loaded.checkpoint).toBeNull();
      expect(loaded.checkpointGeneration).toBeNull();
      expect(loaded.checkpointRecovery).toMatchObject({
        reason: "generation_unverified",
        expectedRevision: legacyCommit.checkpoint.revision,
      });

      const countMeasurements: Array<
        Readonly<{ bytes: number; estimate: number }>
      > = [];
      const assembled = await assembleConversationContext(
        {
          turn: claimed.turn,
          scope: loaded.scope,
          checkpoint: loaded.checkpoint,
          messages: loaded.messages,
          readStamp: loaded.readStamp,
          policy,
          profile: modelProfile,
          safetyIdentifier: `synthetic-compaction-${claimed.turn.operationId}`,
          snapshotId: sourceSnapshotId,
          assembledAt: "2026-11-09T12:00:00.000Z",
          budgetProfile,
        },
        {
          countInput: async (projection) => {
            const bytes = Buffer.byteLength(
              JSON.stringify(projection.request),
              "utf8",
            );
            const estimate = bytes + 512;
            countMeasurements.push({ bytes, estimate });
            return {
              status: "counted",
              requestDigest: projection.requestDigest,
              projectionDigest: projection.projectionDigest,
              inputTokens: estimate,
              method: "conservative_estimate",
            };
          },
        },
      );
      if (assembled.status === "blocked") {
        throw new Error(`Assembler blocked: ${assembled.reason}`);
      }
      expect(assembled.status).toBe("needs_compaction");
      if (assembled.status !== "needs_compaction") {
        throw new Error("Expected real conversation pressure.");
      }
      expect(assembled.pressure.exceedsSoftThreshold).toBe(true);
      expect(countMeasurements[0]?.estimate).toBeGreaterThan(1_000);

      const retention = {
        revision: "synthetic-compaction-retention-v1",
        reserveTokens: 128,
        keepRecentTokens: 96,
      } as const;
      const plan = await planConversationCompaction(assembled, retention);
      expect(plan.status).toBe("planned");
      if (plan.status !== "planned") {
        throw new Error(
          "Expected the real compaction planner to produce a plan.",
        );
      }
      const plannedPhases: Array<"history" | "turn_prefix"> = [];
      if (
        plan.messagesToSummarize.length > 0 ||
        !(plan.isSplitTurn && plan.turnPrefixMessages.length > 0)
      ) {
        plannedPhases.push("history");
      }
      if (plan.isSplitTurn && plan.turnPrefixMessages.length > 0) {
        plannedPhases.push("turn_prefix");
      }
      expect(plannedPhases.length).toBeGreaterThan(0);

      const preparation = await checkpointStore.prepareGenerated({
        principalId: owner.id,
        turn: claimed.turn,
        throughSeq: plan.candidate.throughSeq,
      });
      expect(preparation.status).toBe("prepared");
      if (preparation.status !== "prepared") {
        throw new Error("Expected a generated checkpoint proposal.");
      }
      expect(preparation.proposal).toMatchObject({
        throughSeq: plan.candidate.throughSeq,
        sourceRefs: plan.candidate.sourceRefs,
        turn: claimed.turn,
      });
      const source = {
        turn: claimed.turn,
        scope: loaded.scope,
        readStamp: loaded.readStamp,
        sourceSnapshotId,
        proposal: preparation.proposal,
        previousCheckpoint: null,
        promptFormatRevision: "synthetic-compaction-prompt-v1",
        plannedPhases,
      } as const;
      const promptFormat = {
        revision: source.promptFormatRevision,
        historyInstructions:
          "Summarize the complete earlier history without inventing facts.",
        turnPrefixInstructions:
          "Preserve the current turn prefix and its intent accurately.",
      };

      const fetchCalls: Array<
        Readonly<{ body: string; requestId: string | null }>
      > = [];
      const summaryText = `A faithful summary of the synthetic private history for ${claimed.turn.operationId}.`;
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
          body,
          requestId: headers.get("x-client-request-id"),
        });
        const parsedBody = JSON.parse(body) as {
          tools?: unknown;
          tool_choice?: unknown;
          text?: { format?: { type?: unknown } };
          input?: Array<{ content?: Array<{ text?: unknown }> }>;
        };
        expect(parsedBody).toMatchObject({
          tools: [],
          tool_choice: "none",
          text: { format: { type: "text" } },
        });
        expect(parsedBody.input?.[0]?.content?.[0]?.text).toEqual(
          expect.any(String),
        );
        expect(JSON.stringify(parsedBody.input)).not.toContain(legacySummary);
        expect(JSON.stringify(parsedBody.input)).not.toContain(triggerText);
        return new Response(
          JSON.stringify({
            id: `resp_${randomUUID().replaceAll("-", "")}`,
            object: "response",
            status: "completed",
            model: modelProfile.requestedModel,
            output: summaryOutput(summaryText),
            usage: {
              input_tokens: 42,
              input_tokens_details: { cached_tokens: 0 },
              output_tokens: 12,
              output_tokens_details: { reasoning_tokens: 0 },
              total_tokens: 54,
            },
          }),
          {
            status: 200,
            headers: {
              "content-type": "application/json",
              "x-request-id": `req_${randomUUID().replaceAll("-", "")}`,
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
      const frozenProfile = freezeConversationRuntimeProviderProfile({
        schemaVersion: "ecr_provider_profile/1",
        credentialProfileKey: boundary.credentialProfileKey,
        projectKeyDigest: boundary.projectKeyDigest,
        sdkVersion: hardenedOpenAISDKVersion,
        boundaryVersion: boundary.version,
        modelProfile,
        allowedReturnedModels: [modelProfile.requestedModel],
        costPolicyRef: {
          revision: "synthetic-compaction-cost-policy-v1",
          digest: digest(`compaction-cost:${claimed.turn.operationId}`),
        },
      });
      const providerOperations = createProviderOperationService({
        database: connection.database,
        fixtureNamespace,
      });
      const availability = await providerOperations.registerAvailabilityGate({
        gateId: randomUUID(),
        credentialProfileKey: frozenProfile.profile.credentialProfileKey,
        projectKeyDigest: frozenProfile.profile.projectKeyDigest,
        endpointClass: "responses",
        state: "available",
        revision: 1,
        notBefore: null,
        reasonCode: "synthetic_compaction_gate_approval",
        decisionDigest: digest(
          `compaction-availability:${claimed.turn.operationId}`,
        ),
      });
      const attemptService = createConversationRuntimeAttemptService({
        database: connection.database,
        fixtureNamespace,
      });
      const semantic = await attemptService.registerProfileGate({
        profile: frozenProfile,
        decision: {
          reasonCode: "synthetic_compaction_profile_approval",
          decisionDigest: digest(
            `compaction-profile:${claimed.turn.operationId}`,
          ),
        },
      });
      expect(semantic.status).toBe("registered");
      if (semantic.status !== "registered") {
        throw new Error("Expected an explicit synthetic profile gate.");
      }

      const operationService = createConversationRuntimeOperationService({
        database: connection.database,
        fixtureNamespace,
      });
      const nodeService = createConversationRuntimeNodeService({
        database: connection.database,
        fixtureNamespace,
      });
      const phaseResults: Array<{
        phase: "history" | "turn_prefix";
        nodeId: string;
        outcome: Awaited<ReturnType<typeof executeOpenAISummary>>;
      }> = [];
      let registration: Awaited<
        ReturnType<typeof operationService.register>
      > | null = null;
      let attemptFailure: string | null = null;

      const bridge = await runOpenClawCompaction({
        plan,
        summaryProfile: modelProfile,
        contextWindow: budgetProfile.window,
        promptFormat,
        observedAt: () => "2026-11-09T12:00:00.000Z",
        executeAttempt: async (
          attemptInput: OpenClawCompactionAttemptInput,
        ) => {
          try {
            const requestBytes = Buffer.byteLength(
              attemptInput.actualPreview.serializedRequest,
              "utf8",
            );
            const inputTokens = requestBytes + 512;
            const worstCase = {
              inputTokens,
              outputTokens: attemptInput.maxOutputTokens,
              nanoUsd: 20_000,
            };
            let nodeId: string;
            let ordinal: number;
            if (registration === null) {
              registration = await operationService.register({
                operationId: claimed.turn.operationId,
                scopeKeyDigest: privateRuntimeProviderScopeKeyDigest({
                  fixtureNamespace,
                  principalId: owner.id,
                  threadId: claimed.turn.threadId,
                  epoch: claimed.turn.epoch,
                }),
                runtimeRevision: claimed.turn.runtimeRevision,
                authorization: {
                  state: "authorized",
                  revision: 1,
                  decisionDigest: digest(
                    `compaction-auth:${claimed.turn.operationId}`,
                  ),
                },
                runPolicy: {
                  schemaVersion: "ecr_runtime_run_policy/1",
                  revision: "synthetic-compaction-run-policy-v1",
                  maxProviderAttempts: plannedPhases.length,
                  deadlineAt: new Date(Date.now() + 5 * 60_000).toISOString(),
                  approvedProfileDigests: [frozenProfile.digest],
                },
                reservation: {
                  inputTokens: Math.max(
                    100_000,
                    inputTokens * plannedPhases.length,
                  ),
                  outputTokens:
                    modelProfile.maxOutputTokens * plannedPhases.length,
                  nanoUsd: 1_000_000,
                },
                firstNode: {
                  logicalNodeKey: "initial-compaction-summary",
                  snapshotId: attemptInput.source.snapshotId,
                  purpose: "compaction",
                  profile: frozenProfile,
                  requestKind: "summary",
                  preview: attemptInput.actualPreview,
                  boundary,
                  worstCase,
                },
              });
              expect(registration.status).toBe("registered");
              if (registration.status !== "registered") {
                throw new Error("Expected the first native summary node.");
              }
              nodeId = registration.receipt.firstNode.nodeId;
              ordinal = 1;
            } else {
              const predecessorResult = phaseResults.at(-1);
              if (
                !predecessorResult ||
                predecessorResult.outcome.kind !== "summary"
              ) {
                throw new Error("Expected a durable summary predecessor.");
              }
              const predecessorAttempt = await attemptService.read({
                operationId: claimed.turn.operationId,
                nodeId: predecessorResult.nodeId,
              });
              expect(predecessorAttempt.status).toBe("found");
              if (predecessorAttempt.status !== "found") {
                throw new Error(
                  "Expected the previous summary attempt receipt.",
                );
              }
              const appended = await nodeService.append({
                operationId: claimed.turn.operationId,
                predecessor: {
                  nodeId: predecessorResult.nodeId,
                  attemptId: predecessorAttempt.receipt.admission.attemptId,
                  resultEventDigest:
                    predecessorAttempt.receipt.firstTerminal?.eventDigest ??
                    digest("missing"),
                },
                node: {
                  logicalNodeKey: `compaction-${attemptInput.phase}`,
                  snapshotId: attemptInput.source.snapshotId,
                  purpose: "compaction",
                  profile: frozenProfile,
                  requestKind: "summary",
                  preview: attemptInput.actualPreview,
                  boundary,
                  worstCase,
                },
              });
              expect(appended.status).toBe("appended");
              if (appended.status !== "appended") {
                throw new Error("Expected the next native summary node.");
              }
              nodeId = appended.node.nodeId;
              ordinal = appended.node.ordinal;
            }

            const makeBeginInput = (authorizationSource: unknown) => ({
              operationId: claimed.turn.operationId,
              nodeId,
              snapshotId: attemptInput.source.snapshotId,
              profile: frozenProfile,
              requestKind: "summary" as const,
              preview: attemptInput.actualPreview,
              expectedAuthorizationRevision: 1,
              expectedBudgetRevision: ordinal,
              availability: {
                gateId: availability.gateId,
                revision: availability.revision,
              },
              semantic: {
                breakerId: semantic.breakerId,
                revision: semantic.revision,
              },
              costEvidence: {
                countEvidence: {
                  requestDigest: attemptInput.countProjection.requestDigest,
                  projectionDigest:
                    attemptInput.countProjection.projectionDigest,
                  inputTokens,
                  method: "conservative_estimate" as const,
                },
                costPolicyRef: frozenProfile.profile.costPolicyRef,
                worstCase,
              },
              boundary,
              authorizeWithin: (
                transaction: ConversationRuntimeTransaction,
                identity: ConversationRuntimeAuthorizeIdentity,
              ) =>
                authorizePrivateRuntimeCompactionDispatchUsing(
                  transaction,
                  {
                    fixtureNamespace,
                    principalId: owner.id,
                    workerId,
                    supportedPublicationRuntimeRevisions: ["runtime-v1"],
                    source: authorizationSource,
                    phase: attemptInput.phase,
                  },
                  identity,
                ),
            });
            if (ordinal === 1) {
              const untrustedPreviousCheckpointSource = {
                ...source,
                previousCheckpoint: {
                  id: legacyCommit.checkpoint.id,
                  revision: legacyCommit.checkpoint.revision,
                  summaryDigest:
                    privateRuntimeCheckpointSummaryDigest(legacySummary),
                },
              };
              const rejectedPreviousSummary =
                await withCheckpointSummaryReadCount(databaseConnection, () =>
                  attemptService.beginDispatch(
                    makeBeginInput(untrustedPreviousCheckpointSource),
                  ),
                );
              expect(rejectedPreviousSummary.value.status).toBe("denied");
              expect(rejectedPreviousSummary.summaryReadCount).toBe(0);
            }
            const dispatch = await withCheckpointSummaryReadCount(
              databaseConnection,
              () => attemptService.beginDispatch(makeBeginInput(source)),
            );
            const issued = dispatch.value;
            expect(dispatch.summaryReadCount).toBe(0);
            expect(issued.status).toBe("issued");
            if (issued.status !== "issued") {
              throw new Error("Native B1 did not issue the summary attempt.");
            }
            const outcome = await executeOpenAISummary({
              context: attemptInput.summaryContext,
              source: attemptInput.source,
              attempt: {
                attemptId: issued.receipt.attemptId,
                ordinal: issued.receipt.admission.ordinal,
                purpose: "compaction",
                modelProfileRevision: modelProfile.revision,
              },
              profile: modelProfile,
              maxOutputTokens: attemptInput.maxOutputTokens,
              safetyIdentifier: attemptInput.safetyIdentifier,
              allowedReturnedModels:
                frozenProfile.profile.allowedReturnedModels,
              boundary: issued.boundary,
              observedAt: attemptInput.observedAt,
            });
            expect(outcome.kind).toBe("summary");
            if (outcome.kind !== "summary") {
              throw new Error(
                "Expected a parsed summary before the native finish.",
              );
            }
            const pendingOutputs: Partial<
              Record<"history" | "turn_prefix", string>
            > = {};
            const pendingCommitPhases = plannedPhases.map((phase) => {
              const alreadyFinished = phaseResults.find(
                (item) => item.phase === phase,
              );
              if (alreadyFinished) {
                if (alreadyFinished.outcome.kind !== "summary") {
                  throw new Error("Expected a persisted prior summary phase.");
                }
                pendingOutputs[phase] = alreadyFinished.outcome.text;
                return alreadyFinished;
              }
              if (phase === attemptInput.phase) {
                pendingOutputs[phase] = outcome.text;
                return { phase, nodeId, outcome };
              }
              pendingOutputs[phase] = "A later summary phase has not run.";
              return {
                phase,
                nodeId: randomUUID(),
                outcome: {
                  kind: "summary" as const,
                  text: "A later summary phase has not run.",
                },
              };
            });
            const beforeFinish = await checkpointStore.commitGenerated({
              principalId: owner.id,
              workerId,
              source,
              candidate: {
                summary: composeOpenClawCompactionSummary(
                  plan.previousSummary,
                  pendingOutputs,
                ),
                quality: "complete",
                gaps: [],
              },
              previousSummary: plan.previousSummary,
              phases: pendingCommitPhases,
            });
            expect(beforeFinish.status).toBe("denied");
            expect(
              await checkpointStore.loadGenerated({
                principalId: owner.id,
                turn: claimed.turn,
              }),
            ).toMatchObject({
              status: "rebuild_required",
              reason: "generation_unverified",
              expectedRevision: legacyCommit.checkpoint.revision,
            });

            const isLateUnknown =
              terminalScenario === "recovered_unknown" &&
              attemptInput.phase === plannedPhases.at(-1);
            if (isLateUnknown) {
              const recoveredUnknown = await attemptService.recover({
                operationId: claimed.turn.operationId,
                nodeId,
                attemptId: issued.receipt.attemptId,
                admissionEventDigest: issued.receipt.eventDigest,
              });
              expect(recoveredUnknown).toMatchObject({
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
                    publicationOutcome: "withheld",
                  },
                },
              });
            }
            const finished = await issued.finish(outcome);
            if (!isLateUnknown) {
              expect(finished).toMatchObject({
                status: "recorded",
                disposition: "first_terminal",
                event: {
                  sequence: 1,
                  kind: "result",
                  payload: { outcomeKind: "summary" },
                },
              });
              if (
                finished.status !== "recorded" ||
                finished.disposition !== "first_terminal"
              ) {
                throw new Error(
                  "Native B2 did not persist a validated summary.",
                );
              }
            } else {
              expect(finished).toMatchObject({
                status: "recorded",
                disposition: "late_observation",
                event: {
                  sequence: 2,
                  kind: "observation",
                  payload: { source: "provider", outcomeKind: "summary" },
                },
                receipt: {
                  nativeState: {
                    providerOutcome: "delivery_unknown",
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
                },
              });
              if (
                finished.status !== "recorded" ||
                finished.disposition !== "late_observation"
              ) {
                throw new Error("Expected the real late summary observation.");
              }
              const recoveredAttempt = await attemptService.read({
                operationId: claimed.turn.operationId,
                nodeId,
              });
              expect(recoveredAttempt).toMatchObject({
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
                    publicationOutcome: "withheld",
                  },
                },
              });
            }
            phaseResults.push({ phase: attemptInput.phase, nodeId, outcome });
            return outcome;
          } catch (error) {
            attemptFailure =
              error instanceof Error ? error.message : String(error);
            throw error;
          }
        },
      });

      if (bridge.status !== "generated") {
        throw new Error(
          `Compaction bridge stopped: ${bridge.reason}; attempt=${attemptFailure ?? "unknown"}`,
        );
      }
      expect(bridge.status).toBe("generated");
      expect(registration).not.toBeNull();
      expect(fetchCalls).toHaveLength(plannedPhases.length);
      expect(phaseResults.map(({ phase }) => phase)).toEqual(plannedPhases);
      const candidateSourceIds = new Set(
        plan.candidate.sourceRefs.map((ref) => ref.sourceId),
      );
      const candidateTexts = loaded.messages
        .filter((message) =>
          candidateSourceIds.has(message.sourceRef?.sourceId ?? ""),
        )
        .map((message) => message.content);
      const summarizedWireText = fetchCalls.map(({ body }) => body).join("\n");
      for (const text of candidateTexts) {
        expect(summarizedWireText).toContain(text);
      }
      expect(candidateTexts.length).toBeGreaterThan(0);

      const commitInput = {
        principalId: owner.id,
        workerId,
        source,
        candidate: {
          summary: bridge.summary,
          quality: "complete" as const,
          gaps: [] as never[],
        },
        previousSummary: plan.previousSummary,
        phases: phaseResults.map(({ phase, nodeId, outcome }) => ({
          phase,
          nodeId,
          outcome,
        })),
      };
      const checkpointWhere = and(
        eq(privateRuntimeCheckpoints.fixtureNamespace, fixtureNamespace),
        eq(privateRuntimeCheckpoints.ownerUserId, owner.id),
        eq(privateRuntimeCheckpoints.threadId, thread.id),
      );
      const selectCheckpointState = () =>
        database
          .select({
            id: privateRuntimeCheckpoints.id,
            revision: privateRuntimeCheckpoints.revision,
            throughSeq: privateRuntimeCheckpoints.throughSeq,
            prefixDigest: privateRuntimeCheckpoints.prefixDigest,
            sourceRefs: privateRuntimeCheckpoints.sourceRefs,
            summary: privateRuntimeCheckpoints.summary,
            generationProof: privateRuntimeCheckpoints.generationProof,
            lastCommitDigest: privateRuntimeCheckpoints.lastCommitDigest,
          })
          .from(privateRuntimeCheckpoints)
          .where(checkpointWhere);
      const checkpointBeforeAttemptedCommit = await selectCheckpointState();
      const wrongCandidate = await checkpointStore.commitGenerated({
        ...commitInput,
        candidate: {
          summary: `${bridge.summary} changed after the native result.`,
          quality: "complete",
          gaps: [],
        },
      });
      expect(wrongCandidate.status).toBe("denied");
      const wrongBinding = await checkpointStore.commitGenerated({
        ...commitInput,
        source: {
          ...source,
          sourceSnapshotId: `${source.sourceSnapshotId}-changed`,
        },
      });
      expect(wrongBinding.status).toBe("denied");
      const wrongPhase = await checkpointStore.commitGenerated({
        ...commitInput,
        phases: phaseResults.map((phase) => ({
          ...phase,
          phase: phase.phase === "history" ? "turn_prefix" : "history",
        })),
      });
      expect(wrongPhase.status).toBe("denied");
      expect(
        await checkpointStore.loadGenerated({
          principalId: owner.id,
          turn: claimed.turn,
        }),
      ).toMatchObject({
        status: "rebuild_required",
        reason: "generation_unverified",
        expectedRevision: legacyCommit.checkpoint.revision,
      });

      if (terminalScenario === "recovered_unknown") {
        const unknownCommit =
          await checkpointStore.commitGenerated(commitInput);
        expect(unknownCommit.status).toBe("denied");
        expect(await selectCheckpointState()).toEqual(
          checkpointBeforeAttemptedCommit,
        );
        expect(
          await checkpointStore.loadGenerated({
            principalId: owner.id,
            turn: claimed.turn,
          }),
        ).toMatchObject({
          status: "rebuild_required",
          reason: "generation_unverified",
          expectedRevision: legacyCommit.checkpoint.revision,
        });
        expect(fetch).toHaveBeenCalledTimes(plannedPhases.length);
        return;
      }

      const committed = await checkpointStore.commitGenerated(commitInput);
      expect(committed.status).toBe("committed");
      if (committed.status !== "committed") {
        throw new Error(
          "Expected native summary proof to commit the checkpoint.",
        );
      }
      expect(committed.checkpoint).toMatchObject({
        throughSeq: plan.candidate.throughSeq,
        sourceRefs: plan.candidate.sourceRefs,
        summary: bridge.summary,
        quality: "complete",
        gaps: [],
      });
      expect(committed.generationProof.phases).toHaveLength(
        plannedPhases.length,
      );

      const rebuiltStore = createPrivateRuntimeCheckpointStore({
        database: connection.database,
        fixtureNamespace,
        supportedPublicationRuntimeRevisions: ["runtime-v1"],
      });
      const rebuilt = await rebuiltStore.loadGenerated({
        principalId: owner.id,
        turn: claimed.turn,
      });
      expect(rebuilt).toMatchObject({
        status: "found",
        checkpoint: { summary: bridge.summary },
        generationProof: committed.generationProof,
      });
      const replay = await rebuiltStore.commitGenerated(commitInput);
      expect(replay.status).toBe("noop");
      expect(fetch).toHaveBeenCalledTimes(plannedPhases.length);

      const committedCheckpointState = await selectCheckpointState();
      expect(committedCheckpointState).toHaveLength(1);

      await connection.database
        .update(privateRuntimeCheckpoints)
        .set({
          generationProof: {
            schemaVersion: "ecr_private_checkpoint_generation/1",
          },
        })
        .where(checkpointWhere);
      const corruptProofLoad = await withCheckpointSummaryReadCount(
        databaseConnection,
        () =>
          rebuiltStore.loadGenerated({
            principalId: owner.id,
            turn: claimed.turn,
          }),
      );
      expect(corruptProofLoad.value).toEqual({ status: "unavailable" });
      expect(corruptProofLoad.summaryReadCount).toBe(0);
      await connection.database
        .update(privateRuntimeCheckpoints)
        .set({ generationProof: committed.generationProof })
        .where(checkpointWhere);
      expect(
        await rebuiltStore.loadGenerated({
          principalId: owner.id,
          turn: claimed.turn,
        }),
      ).toMatchObject({
        status: "found",
        generationProof: committed.generationProof,
      });

      const beforeWithdrawalModel = await readPrivateContextAuthorityUsing(
        connection.database,
        { fixtureNamespace, ownerUserId: owner.id, threadId: thread.id },
      );
      const withdrawalRef = plan.candidate.sourceRefs[0];
      const withdrawalRow = beforeWithdrawalModel.messages.find(
        (message) => message.id === withdrawalRef?.sourceId,
      );
      if (!withdrawalRef || !withdrawalRow) {
        throw new Error("Expected a committed checkpoint source to withdraw.");
      }
      await conversation.withdrawMessageFutureUse(
        owner.id,
        withdrawalRow.id,
        {
          effectPreviewVersion: privateFutureUseWithdrawalEffectPreviewVersion,
          expectedThreadId: thread.id,
          expectedMessageVersion: withdrawalRow.version,
          expectedFutureModelUseState: "eligible",
          expectedFutureModelUseVersion: withdrawalRow.futureModelUseVersion,
          expectedEligibilityEpoch:
            beforeWithdrawalModel.authority.eligibilityEpoch,
        },
        `compaction_withdraw_${randomUUID()}`,
      );
      const withdrawnReplay = await rebuiltStore.commitGenerated(commitInput);
      expect(withdrawnReplay.status).toBe("authority_changed");
      const afterWithdrawal = await rebuiltStore.loadGenerated({
        principalId: owner.id,
        turn: claimed.turn,
      });
      expect(afterWithdrawal).toEqual({ status: "authority_changed" });
      expect(await selectCheckpointState()).toEqual(committedCheckpointState);
    },
  );
});
