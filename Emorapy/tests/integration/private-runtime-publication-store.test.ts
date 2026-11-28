import { createHash, randomUUID } from "node:crypto";

import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { assembleConversationContext } from "@/server/ai/conversation-runtime/conversation-context-assembler";
import { createCanonicalSourceReader } from "@/server/ai/conversation-runtime/canonical-source-reader";
import type { ConversationRuntimeBeginDispatchInput } from "@/server/runtime/conversation-runtime-authority-port";
import type { ConversationRuntimeOperationRegistrationInput } from "@/server/ai/conversation-runtime/contracts/operation-registration";
import type { ConversationProviderOutcome } from "@/server/ai/conversation-runtime/contracts/outcome";
import { runOpenClawConversationTurn } from "@/server/ai/conversation-runtime/openclaw-loop-bridge";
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
import { seedFictionalPrincipals } from "@/server/data/fixtures/fictional-principals";
import {
  privateMessages,
  privateModelMessageDependencies,
  privateModelMemoryDependencies,
  privateModelRuns,
  privateRuntimeOperations,
  privateRuntimePublications,
  privateThreads,
  providerBudgetReservations,
  providerExposureAttempts,
  providerRuntimeAttemptEvents,
  providerRuntimePublicationBindings,
} from "@/server/data/schema";
import {
  privateFutureUseWithdrawalEffectPreviewVersion,
  privateResetContinuityPreviewVersion,
} from "@/shared/contracts/private-conversation";
import { readPrivateContextAuthorityUsing } from "@/server/domain/private/private-context-authority-read-model";
import { createPrivateConversationService } from "@/server/domain/private/private-conversation-service";
import { createPrivateRuntimeContextSourceLoader } from "@/server/domain/private/private-runtime-context-source-loader";
import {
  createPrivateRuntimeExecutionStore,
  readPrivateRuntimeExecutionClaimUsing,
} from "@/server/domain/private/private-runtime-execution-store";
import { loadPrivateSourceViewUsing } from "@/server/domain/private/private-runtime-source-read-port";
import { createPrivateRuntimeSourceReadPort } from "@/server/domain/private/private-runtime-source-read-port";
import { provePrivateRuntimeCheckpointPrefix } from "@/server/domain/private/private-runtime-source-mapping";
import {
  authorizePrivateRuntimeDispatchUsing,
  privateRuntimeProviderScopeKeyDigest,
} from "@/server/domain/private/private-runtime-dispatch-authority";
import { createPrivateRuntimePublicationStore } from "@/server/domain/private/private-runtime-publication-store";
import { personalContextModelDependencies } from "@/server/data/schema/personal-context";
import { loadPrivateRuntimeEffectiveMemoryProjection } from "@/server/domain/private/private-runtime-memory-authority";
import {
  privateRuntimeMemoryFeatureRevision,
  privateRuntimePreferenceFeatureRevision,
} from "@/server/domain/private/private-runtime-capabilities";
import { createPersonalContextService } from "@/server/domain/personal-context/personal-context-service";
import { createConversationRuntimeAttemptService } from "@/server/runtime/conversation-runtime-attempt-service";
import { createConversationRuntimeOperationService } from "@/server/runtime/conversation-runtime-operation-service";
import { createProviderOperationService } from "@/server/runtime/provider-operation-service";
import { personalWireInput } from "../fixtures/conversation-runtime/wire";
import { createActive107MemoryFixture } from "./support/active107-private-memory-fixture";

const syntheticApiKey = "synthetic-ecr-publication-store-key";

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function postgresErrorDetails(
  error: unknown,
): Readonly<{ code: string; message: string }> | null {
  let current = error;
  for (let depth = 0; depth < 4; depth += 1) {
    if (current === null || typeof current !== "object") return null;
    const record = current as {
      cause?: unknown;
      code?: unknown;
      message?: unknown;
    };
    if (typeof record.code === "string") {
      return {
        code: record.code,
        message: typeof record.message === "string" ? record.message : "",
      };
    }
    current = record.cause;
  }
  return null;
}

function successfulResponse(model: string) {
  return {
    id: "resp_ecr_personal_publication",
    object: "response",
    status: "completed",
    model,
    output: [
      {
        id: "msg_ecr_personal_publication",
        type: "message",
        role: "assistant",
        status: "completed",
        content: [
          {
            type: "output_text",
            text: "A synthetic private reply.",
            annotations: [],
          },
        ],
      },
    ],
    usage: null,
  };
}

describe("private runtime publication store", () => {
  let connection: DatabaseConnection;
  const environment = parseDemoSessionEnvironment(process.env);

  beforeAll(() => {
    connection = createDatabaseConnection(environment);
  });

  afterAll(async () => {
    await connection.close();
  });

  async function createPersonalPublicationFixture(
    fixtureOptions: Readonly<{
      runtimeRevision?: string;
      includePreference?: boolean;
      includeMemory?: boolean;
    }> = {},
  ) {
    const runtimeRevision = fixtureOptions.runtimeRevision ?? "runtime-v1";
    const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-publication-store-${randomUUID()}`;
    const [owner, other] = await seedFictionalPrincipals(
      connection.database,
      fixtureNamespace,
    );
    if (!owner || !other) throw new Error("Expected fictional principals.");
    const memoryFixture = fixtureOptions.includeMemory
      ? await createActive107MemoryFixture(
          connection,
          connection,
          fixtureNamespace,
        )
      : null;
    if (memoryFixture && memoryFixture.harness.maya.id !== owner.id) {
      throw new Error("Expected approved Memory to belong to the run owner.");
    }

    const conversationService = createPrivateConversationService({
      database: connection.database,
      fixtureNamespace,
      privateLifecycleEnabled: true,
    });
    const thread = await conversationService.getOrCreateDailyThread(owner.id);
    const sourceText = `Synthetic private source ${randomUUID()}`;
    const human = await conversationService.appendHumanMessage(
      owner.id,
      thread.id,
      {
        text: sourceText,
        clientMessageId: `publication_${randomUUID()}`,
        expectedThreadVersion: thread.version,
      },
    );
    const personalPreference = fixtureOptions.includePreference
      ? await createPersonalContextService({
          database: connection.database,
          fixtureNamespace,
        }).create(owner.id, {
          kind: "response_length",
          value: "concise",
          idempotencyKey: `publication_preference_${randomUUID().replaceAll("-", "")}`,
        })
      : null;
    const model = await readPrivateContextAuthorityUsing(connection.database, {
      fixtureNamespace,
      ownerUserId: owner.id,
      threadId: thread.id,
    });
    const pendingRun = model.modelRunSourceBindings.find(
      (binding) =>
        binding.sourceMessageId === human.messageId &&
        binding.status === "withheld",
    );
    if (!pendingRun) throw new Error("Expected the pending conversation run.");
    const [intentRun] = await connection.database
      .select({
        taskId: privateModelRuns.taskId,
        taskVersion: privateModelRuns.taskVersion,
        idempotencyKey: privateModelRuns.idempotencyKey,
      })
      .from(privateModelRuns)
      .where(
        and(
          eq(privateModelRuns.fixtureNamespace, fixtureNamespace),
          eq(privateModelRuns.id, pendingRun.runId),
        ),
      );
    if (!intentRun) throw new Error("Expected the original human run intent.");
    const humanTrigger = model.messages.find(
      (message) => message.id === human.messageId,
    );
    if (!humanTrigger || humanTrigger.triggerOrdinal === null) {
      throw new Error("Expected the human source trigger ordinal.");
    }

    const workerId = `publication-worker-${randomUUID()}`;
    const executionStore = createPrivateRuntimeExecutionStore({
      database: connection.database,
      fixtureNamespace,
      leaseDurationMs: 60_000,
    });
    const admitted = await executionStore.admit({
      principalId: owner.id,
      threadId: thread.id,
      operationId: pendingRun.runId,
      operationKey: `publication_${randomUUID()}`,
      requestDigest: digest(`publication-request:${randomUUID()}`),
      runtimeRevision,
      policyRevision: "policy-v1",
      expectedEpoch: model.authority.continuityEpoch,
    });
    expect(admitted.status).toBe("admitted");
    if (admitted.status !== "admitted") {
      throw new Error("Expected private runtime admission.");
    }
    const acquired = await executionStore.acquire({
      principalId: owner.id,
      threadId: thread.id,
      operationId: pendingRun.runId,
      workerId,
    });
    expect(acquired.status).toBe("acquired");
    if (acquired.status !== "acquired") {
      throw new Error("Expected a preparing runtime claim.");
    }

    const wire = personalWireInput();
    const policy = { ...wire.policy, revision: acquired.turn.policyRevision };
    const loader = createPrivateRuntimeContextSourceLoader({
      database: connection.database,
      fixtureNamespace,
      supportedPublicationRuntimeRevisions: [runtimeRevision],
      sourceContentReadBatchSize: 10,
      checkpointMode: "source_validated",
      ...(runtimeRevision === privateRuntimeMemoryFeatureRevision
        ? { maxMemorySourceRows: 10 }
        : {}),
    });
    const loaded = await loader.load({
      principalId: owner.id,
      turn: acquired.turn,
      scopeId: `publication-scope-${randomUUID()}`,
    });
    expect(loaded.status).toBe("allowed");
    if (loaded.status !== "allowed") {
      throw new Error("Expected current private source context.");
    }

    if (runtimeRevision === privateRuntimeMemoryFeatureRevision) {
      expect(loaded.scope.memoryProjections).toHaveLength(
        memoryFixture ? 1 : 0,
      );
    }

    const assembled = await assembleConversationContext(
      {
        turn: acquired.turn,
        scope: loaded.scope,
        checkpoint: loaded.checkpoint,
        messages: loaded.messages,
        readStamp: loaded.readStamp,
        policy,
        profile: wire.profile,
        safetyIdentifier: `synthetic-safety-${randomUUID()}`,
        snapshotId: randomUUID(),
        assembledAt: "2026-11-09T12:00:00.000Z",
        budgetProfile: {
          revision: "synthetic-budget-v1",
          modelProfileRevision: wire.profile.revision,
          window: 8192,
          maxInputTokens: 7000,
          outputReserve: wire.profile.maxOutputTokens,
          safetyMargin: 256,
          compactionTriggerTokens: 7000,
        },
      },
      {
        countInput: async (projection) => ({
          status: "counted",
          requestDigest: projection.requestDigest,
          projectionDigest: projection.projectionDigest,
          inputTokens: 42,
          method: "conservative_estimate" as const,
        }),
      },
    );
    expect(assembled.status).toBe("ready");
    if (assembled.status !== "ready") {
      throw new Error(`Expected assembled context, got ${assembled.status}.`);
    }
    const countMethod = assembled.countEvidence.method;
    if (countMethod === "test_fixture") {
      throw new Error("The B1 admission must not use test_fixture counts.");
    }
    const admissionCountEvidence: ConversationRuntimeBeginDispatchInput["costEvidence"]["countEvidence"] =
      {
        requestDigest: assembled.countEvidence.requestDigest,
        projectionDigest: assembled.countEvidence.projectionDigest,
        inputTokens: assembled.countEvidence.inputTokens,
        method: countMethod,
      };

    const requests: Array<
      Readonly<{ body: string; clientRequestId: string | null }>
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
      requests.push({
        body,
        clientRequestId: headers.get("x-client-request-id"),
      });
      return new Response(
        JSON.stringify(successfulResponse(wire.profile.requestedModel)),
        {
          status: 200,
          headers: {
            "content-type": "application/json",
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
    const providerProfile = freezeConversationRuntimeProviderProfile({
      schemaVersion: "ecr_provider_profile/1",
      credentialProfileKey: boundary.credentialProfileKey,
      projectKeyDigest: boundary.projectKeyDigest,
      sdkVersion: hardenedOpenAISDKVersion,
      boundaryVersion: "hardened_openai_responses_raw_boundary.v1",
      modelProfile: wire.profile,
      allowedReturnedModels: [wire.profile.requestedModel],
      costPolicyRef: {
        revision: "synthetic-ecr-cost-policy-v1",
        digest: digest(`publication-cost-policy:${pendingRun.runId}`),
      },
    });
    const scopeKeyDigest = privateRuntimeProviderScopeKeyDigest({
      fixtureNamespace,
      principalId: owner.id,
      threadId: acquired.turn.threadId,
      epoch: acquired.turn.epoch,
    });
    const operationService = createConversationRuntimeOperationService({
      database: connection.database,
      fixtureNamespace,
    });
    const registration: ConversationRuntimeOperationRegistrationInput = {
      operationId: acquired.turn.operationId,
      scopeKeyDigest,
      runtimeRevision: acquired.turn.runtimeRevision,
      authorization: {
        state: "authorized",
        revision: 1,
        decisionDigest: digest(`publication-authorization:${pendingRun.runId}`),
      },
      runPolicy: {
        schemaVersion: "ecr_runtime_run_policy/1",
        revision: "synthetic-run-policy-v1",
        maxProviderAttempts: 1,
        deadlineAt: new Date(Date.now() + 5 * 60_000).toISOString(),
        approvedProfileDigests: [providerProfile.digest],
      },
      reservation: {
        inputTokens: 5_000,
        outputTokens: 1_000,
        nanoUsd: 100_000,
      },
      firstNode: {
        logicalNodeKey: "first-conversation-response",
        snapshotId: assembled.snapshot.snapshotId,
        purpose: "reply",
        profile: providerProfile,
        requestKind: "conversation",
        preview: assembled.actualPreview,
        boundary,
        worstCase: { inputTokens: 500, outputTokens: 32, nanoUsd: 50_000 },
      },
    };
    const registered = await operationService.register(registration);
    expect(registered.status).toBe("registered");
    if (registered.status !== "registered") {
      throw new Error("Expected D1 operation registration.");
    }

    const providerService = createProviderOperationService({
      database: connection.database,
      fixtureNamespace,
    });
    const availability = await providerService.registerAvailabilityGate({
      gateId: randomUUID(),
      credentialProfileKey: providerProfile.profile.credentialProfileKey,
      projectKeyDigest: providerProfile.profile.projectKeyDigest,
      endpointClass: "responses",
      state: "available",
      revision: 1,
      notBefore: null,
      reasonCode: "synthetic_gate_approval",
      decisionDigest: digest(`publication-availability:${pendingRun.runId}`),
    });
    const attemptService = createConversationRuntimeAttemptService({
      database: connection.database,
      fixtureNamespace,
    });
    const semantic = await attemptService.registerProfileGate({
      profile: providerProfile,
      decision: {
        reasonCode: "synthetic_profile_approval",
        decisionDigest: digest(`publication-semantic:${pendingRun.runId}`),
      },
    });
    expect(semantic.status).toBe("registered");
    if (semantic.status !== "registered") {
      throw new Error("Expected a synthetic profile gate.");
    }

    const authorityInput = {
      fixtureNamespace,
      principalId: owner.id,
      workerId,
      turn: acquired.turn,
      scope: assembled.conversation.scope,
      snapshot: assembled.snapshot,
      readStamp: loaded.readStamp,
      supportedPublicationRuntimeRevisions: [runtimeRevision],
    } as const;
    const authorizeWithin: ConversationRuntimeBeginDispatchInput["authorizeWithin"] =
      (transaction, identity) =>
        authorizePrivateRuntimeDispatchUsing(
          transaction,
          authorityInput,
          identity,
        );
    const beginInput: ConversationRuntimeBeginDispatchInput = {
      operationId: acquired.turn.operationId,
      nodeId: registered.receipt.firstNode.nodeId,
      snapshotId: assembled.snapshot.snapshotId,
      profile: providerProfile,
      requestKind: "conversation",
      preview: assembled.actualPreview,
      expectedAuthorizationRevision: 1,
      expectedBudgetRevision: 1,
      availability: {
        gateId: availability.gateId,
        revision: availability.revision,
      },
      semantic: { breakerId: semantic.breakerId, revision: semantic.revision },
      costEvidence: {
        countEvidence: admissionCountEvidence,
        costPolicyRef: providerProfile.profile.costPolicyRef,
        worstCase: registered.receipt.firstNode.worstCase,
      },
      boundary,
      authorizeWithin,
    };

    return {
      fixtureNamespace,
      ownerId: owner.id,
      otherId: other.id,
      principals: [owner, other],
      threadId: thread.id,
      operationId: acquired.turn.operationId,
      runId: pendingRun.runId,
      originalRunIdentity: intentRun,
      humanTriggerOrdinal: humanTrigger.triggerOrdinal,
      currentModel: model,
      workerId,
      turn: acquired.turn,
      scope: assembled.conversation.scope,
      snapshot: assembled.snapshot,
      readStamp: loaded.readStamp,
      loaded,
      sourceText,
      personalPreference,
      memoryFixture,
      assembled,
      beginInput,
      boundary,
      providerProfile,
      requests,
      fetch,
      attemptService,
      conversationService,
      executionStore,
      registered: registered.receipt,
    };
  }

  type PublicationFixture = Awaited<
    ReturnType<typeof createPersonalPublicationFixture>
  >;
  type ReplyOutcome = Extract<ConversationProviderOutcome, { kind: "reply" }>;

  function publicationStore(
    fixture: PublicationFixture,
    createId?: () => string,
  ) {
    return createPrivateRuntimePublicationStore({
      database: connection.database,
      fixtureNamespace: fixture.fixtureNamespace,
      supportedPublicationRuntimeRevisions: [fixture.turn.runtimeRevision],
      ...(createId ? { createId } : {}),
    });
  }

  function publicationInput(
    fixture: PublicationFixture,
    outcome: ConversationProviderOutcome,
    principalId = fixture.ownerId,
  ) {
    return {
      principalId,
      workerId: fixture.workerId,
      turn: fixture.turn,
      scope: fixture.scope,
      snapshot: fixture.snapshot,
      readStamp: fixture.readStamp,
      outcome,
    };
  }

  async function executeProviderReply(
    fixture: PublicationFixture,
    mode: "finish" | "without_finish" | "recovery_first" = "finish",
  ) {
    const issued = await fixture.attemptService.beginDispatch(
      fixture.beginInput,
    );
    if (issued.status !== "issued") {
      throw new Error("Expected a fresh issued Provider attempt.");
    }

    let capturedOutcome: ReplyOutcome | undefined;
    let firstTerminalDigest: string | null = null;
    let finishResult: Awaited<ReturnType<typeof issued.finish>> | undefined;
    const onProviderOutcome = async (outcome: ConversationProviderOutcome) => {
      if (outcome.kind !== "reply") return { status: "stopped" as const };
      capturedOutcome = outcome;
      if (mode === "recovery_first") {
        await fixture.attemptService.recover({
          operationId: fixture.operationId,
          nodeId: fixture.registered.firstNode.nodeId,
          attemptId: issued.receipt.admission.attemptId,
          admissionEventDigest: issued.receipt.eventDigest,
        });
      }
      const finish = await issued.finish(outcome);
      finishResult = finish;
      if (
        (finish.status !== "recorded" && finish.status !== "replayed") ||
        finish.disposition !== "first_terminal"
      ) {
        return { status: "stopped" as const };
      }
      const firstTerminal = finish.receipt.firstTerminal;
      if (
        firstTerminal === null ||
        finish.event.sequence !== 1 ||
        finish.event.kind !== "result" ||
        firstTerminal.sequence !== finish.event.sequence ||
        firstTerminal.eventDigest !== finish.event.eventDigest
      ) {
        return { status: "stopped" as const };
      }
      firstTerminalDigest = finish.event.eventDigest;
      return { status: "accepted" as const };
    };

    const loop = await runOpenClawConversationTurn({
      conversation: fixture.assembled.conversation,
      attempt: {
        attemptId: issued.receipt.admission.attemptId,
        ordinal: issued.receipt.admission.ordinal,
        purpose: "reply",
      },
      allowedReturnedModels:
        fixture.providerProfile.profile.allowedReturnedModels,
      boundary: issued.boundary,
      observedAt: () => "2026-11-09T12:00:00.000Z",
      now: () => 1_794_154_400_000,
      ...(mode === "without_finish" ? {} : { onProviderOutcome }),
    });
    const outcome =
      capturedOutcome ??
      (loop.providerOutcomeKind === "reply" &&
      loop.observation !== null &&
      loop.nativeReplyCandidate !== null
        ? {
            kind: "reply" as const,
            observation: loop.observation,
            reply: loop.nativeReplyCandidate,
          }
        : undefined);
    if (outcome === undefined) {
      throw new Error("Expected a real SDK reply outcome.");
    }
    return { issued, outcome, loop, firstTerminalDigest, finishResult };
  }

  async function withdrawOriginalTrigger(fixture: PublicationFixture) {
    const trigger = fixture.currentModel.messages.find(
      ({ id }) => id === fixture.turn.trigger.source.sourceId,
    );
    if (!trigger) throw new Error("Expected the original human trigger.");
    await fixture.conversationService.withdrawMessageFutureUse(
      fixture.ownerId,
      trigger.id,
      {
        effectPreviewVersion: privateFutureUseWithdrawalEffectPreviewVersion,
        expectedThreadId: fixture.threadId,
        expectedMessageVersion: trigger.version,
        expectedFutureModelUseState: "eligible",
        expectedFutureModelUseVersion: trigger.futureModelUseVersion,
        expectedEligibilityEpoch:
          fixture.currentModel.authority.eligibilityEpoch,
      },
      `publication_withdraw_${randomUUID()}`,
    );
  }

  async function resetFixtureContinuity(fixture: PublicationFixture) {
    await fixture.conversationService.resetContinuity(
      fixture.ownerId,
      fixture.threadId,
      {
        effectPreviewVersion: privateResetContinuityPreviewVersion,
        expectedThreadVersion: fixture.currentModel.thread.version,
        expectedContinuityEpoch: fixture.currentModel.authority.continuityEpoch,
        expectedEligibilityEpoch:
          fixture.currentModel.authority.eligibilityEpoch,
      },
      `publication_reset_${randomUUID()}`,
    );
  }

  async function addApprovedMemoryAfterCapture(
    fixture: PublicationFixture,
    label: string,
  ) {
    const memory = await createActive107MemoryFixture(
      connection,
      connection,
      fixture.fixtureNamespace,
      fixture.memoryFixture
        ? {
            keyPrefix: `${label}-${randomUUID().replaceAll("-", "")}`,
            principals: fixture.principals,
          }
        : undefined,
    );
    if (memory.harness.maya.id !== fixture.ownerId) {
      throw new Error(
        "Expected the added approved Memory to remain owner-only.",
      );
    }
    return memory;
  }

  async function readMemoryDependencies(fixture: PublicationFixture) {
    return connection.database
      .select()
      .from(privateModelMemoryDependencies)
      .where(eq(privateModelMemoryDependencies.runId, fixture.runId))
      .orderBy(asc(privateModelMemoryDependencies.itemId));
  }

  async function readReservation(fixture: PublicationFixture) {
    const [reservation] = await connection.database
      .select()
      .from(providerBudgetReservations)
      .where(
        eq(providerBudgetReservations.graphId, fixture.registered.graphId),
      );
    if (!reservation) throw new Error("Expected the Provider reservation.");
    return reservation;
  }

  async function appendAndAcquireSourceTurn(
    fixture: PublicationFixture,
    label: string,
    runtimeRevision: string = privateRuntimeMemoryFeatureRevision,
  ) {
    const currentThread =
      await fixture.conversationService.getOrCreateDailyThread(fixture.ownerId);
    const appended = await fixture.conversationService.appendHumanMessage(
      fixture.ownerId,
      fixture.threadId,
      {
        text: `A later Memory-backed source turn ${label} ${randomUUID()}`,
        clientMessageId: `memory_source_${randomUUID()}`,
        expectedThreadVersion: currentThread.version,
      },
    );
    const model = await readPrivateContextAuthorityUsing(connection.database, {
      fixtureNamespace: fixture.fixtureNamespace,
      ownerUserId: fixture.ownerId,
      threadId: fixture.threadId,
    });
    const pendingRun = model.modelRunSourceBindings.find(
      (binding) =>
        binding.sourceMessageId === appended.messageId &&
        binding.status === "withheld",
    );
    if (!pendingRun) throw new Error("Expected the later human run intent.");
    const admitted = await fixture.executionStore.admit({
      principalId: fixture.ownerId,
      threadId: fixture.threadId,
      operationId: pendingRun.runId,
      operationKey: `memory_source_${randomUUID()}`,
      requestDigest: digest(`memory-source:${randomUUID()}`),
      runtimeRevision,
      policyRevision: "policy-v1",
      expectedEpoch: model.authority.continuityEpoch,
    });
    expect(admitted.status).toBe("admitted");
    if (admitted.status !== "admitted") {
      throw new Error("Expected the later human operation to be admitted.");
    }
    const acquired = await fixture.executionStore.acquire({
      principalId: fixture.ownerId,
      threadId: fixture.threadId,
      operationId: pendingRun.runId,
      workerId: `memory-source-worker-${randomUUID()}`,
    });
    expect(acquired.status).toBe("acquired");
    if (acquired.status !== "acquired") {
      throw new Error("Expected the later human operation to be claimed.");
    }
    return { turn: acquired.turn, model, operationId: pendingRun.runId };
  }

  async function loadSourceViewForTurn(
    fixture: PublicationFixture,
    turn: PublicationFixture["turn"],
    supportedPublicationRuntimeRevisions: readonly string[] = [
      privateRuntimeMemoryFeatureRevision,
    ],
  ) {
    return connection.database.transaction((transaction) =>
      loadPrivateSourceViewUsing(transaction, {
        fixtureNamespace: fixture.fixtureNamespace,
        principalId: fixture.ownerId,
        turn,
        supportedPublicationRuntimeRevisions,
        revokedAsChanged: false,
      }),
    );
  }

  async function waitForBlockedMemoryWriter(blockerPid: number) {
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline) {
      const result = await connection.pool.query<{ pid: number }>(
        `select activity.pid
         from pg_stat_activity as activity
         where activity.datname = current_database()
           and activity.pid <> pg_backend_pid()
           and activity.wait_event_type = 'Lock'
           and $1 = any(pg_blocking_pids(activity.pid))
           and (
             position('private_memory_items' in lower(activity.query)) > 0
             or position('private_outcomes' in lower(activity.query)) > 0
           )
         limit 1`,
        [blockerPid],
      );
      const blockedPid = result.rows[0]?.pid;
      if (blockedPid !== undefined) return blockedPid;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    return null;
  }

  async function expectNoPublicationEffects(fixture: PublicationFixture) {
    const assistantRows = await connection.database
      .select()
      .from(privateMessages)
      .where(
        and(
          eq(privateMessages.fixtureNamespace, fixture.fixtureNamespace),
          eq(privateMessages.ownerUserId, fixture.ownerId),
          eq(privateMessages.threadId, fixture.threadId),
          eq(privateMessages.modelRunId, fixture.runId),
          eq(privateMessages.authorType, "private_ai"),
        ),
      );
    const receipts = await connection.database
      .select()
      .from(privateRuntimePublications)
      .where(
        and(
          eq(
            privateRuntimePublications.fixtureNamespace,
            fixture.fixtureNamespace,
          ),
          eq(privateRuntimePublications.runId, fixture.runId),
        ),
      );
    const bindings = await connection.database
      .select()
      .from(providerRuntimePublicationBindings)
      .where(
        eq(
          providerRuntimePublicationBindings.fixtureNamespace,
          fixture.fixtureNamespace,
        ),
      );
    expect(assistantRows).toHaveLength(0);
    expect(receipts).toHaveLength(0);
    expect(bindings).toHaveLength(0);
  }

  it("publishes and replays one durable Personal reply without another Provider call", async () => {
    const fixture = await createPersonalPublicationFixture();
    const providerRun = await executeProviderReply(fixture);
    const { issued, outcome, loop, firstTerminalDigest } = providerRun;
    expect(loop.core).toMatchObject({
      status: "completed",
      providerCallCount: 1,
      assistantText: "A synthetic private reply.",
    });
    expect(loop.nativeReplyCandidate).toMatchObject({
      operationId: fixture.operationId,
      attemptId: issued.receipt.admission.attemptId,
      snapshotId: fixture.snapshot.snapshotId,
      replyToTriggerId: fixture.turn.trigger.source.sourceId,
      text: "A synthetic private reply.",
      proposedCaseDelta: null,
    });
    expect(outcome.kind).toBe("reply");
    expect(firstTerminalDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(fixture.fetch).toHaveBeenCalledTimes(1);
    expect(fixture.requests).toEqual([
      {
        body: fixture.assembled.actualPreview.serializedRequest,
        clientRequestId: issued.receipt.admission.clientRequestId,
      },
    ]);

    const eventsBeforePublication = await connection.database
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
            issued.receipt.admission.attemptId,
          ),
        ),
      )
      .orderBy(asc(providerRuntimeAttemptEvents.sequence));
    expect(
      eventsBeforePublication.map((event) => [event.sequence, event.kind]),
    ).toEqual([
      [0, "admission"],
      [1, "result"],
    ]);
    expect(eventsBeforePublication[1]?.eventDigest).toBe(firstTerminalDigest);
    expect(eventsBeforePublication[1]?.payload).toMatchObject({
      outcomeKind: "reply",
      observation: {
        providerRequestId: null,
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
        },
      },
    });
    expect(eventsBeforePublication[1]?.payload).not.toHaveProperty("reply");
    expect(eventsBeforePublication[1]?.payload).not.toHaveProperty("text");
    const [reservationBeforePublication] = await connection.database
      .select()
      .from(providerBudgetReservations)
      .where(
        eq(providerBudgetReservations.graphId, fixture.registered.graphId),
      );
    if (!reservationBeforePublication) {
      throw new Error("Expected the existing Provider reservation.");
    }

    const publishInput = {
      principalId: fixture.ownerId,
      workerId: fixture.workerId,
      turn: fixture.turn,
      scope: fixture.scope,
      snapshot: fixture.snapshot,
      readStamp: fixture.readStamp,
      outcome,
    };
    const publicationStore = createPrivateRuntimePublicationStore({
      database: connection.database,
      fixtureNamespace: fixture.fixtureNamespace,
      supportedPublicationRuntimeRevisions: ["runtime-v1"],
    });
    const publication = await publicationStore.publish(publishInput);
    expect(publication.status).toBe("published");
    if (publication.status !== "published") return;
    expect(publication.outputMessageId).toMatch(/^[0-9a-f-]{36}$/i);

    const [canonicalReply] = await connection.database
      .select()
      .from(privateMessages)
      .where(
        and(
          eq(privateMessages.fixtureNamespace, fixture.fixtureNamespace),
          eq(privateMessages.ownerUserId, fixture.ownerId),
          eq(privateMessages.threadId, fixture.threadId),
          eq(privateMessages.id, publication.outputMessageId),
        ),
      );
    const [domainReceipt] = await connection.database
      .select()
      .from(privateRuntimePublications)
      .where(
        and(
          eq(
            privateRuntimePublications.fixtureNamespace,
            fixture.fixtureNamespace,
          ),
          eq(privateRuntimePublications.runId, fixture.runId),
        ),
      );
    const [validatedRun] = await connection.database
      .select()
      .from(privateModelRuns)
      .where(
        and(
          eq(privateModelRuns.fixtureNamespace, fixture.fixtureNamespace),
          eq(privateModelRuns.id, fixture.runId),
        ),
      );
    const dependencies = await connection.database
      .select()
      .from(privateModelMessageDependencies)
      .where(eq(privateModelMessageDependencies.runId, fixture.runId))
      .orderBy(asc(privateModelMessageDependencies.ordinal));
    const [binding] = await connection.database
      .select()
      .from(providerRuntimePublicationBindings)
      .where(
        and(
          eq(
            providerRuntimePublicationBindings.fixtureNamespace,
            fixture.fixtureNamespace,
          ),
          eq(
            providerRuntimePublicationBindings.attemptId,
            issued.receipt.admission.attemptId,
          ),
        ),
      );
    if (!domainReceipt) {
      throw new Error("Expected the canonical publication receipt.");
    }
    const expectedReceipt = {
      schemaVersion: "private_runtime_publication/1",
      receiptId: domainReceipt.receiptId,
      revision: domainReceipt.revision.toString(),
      fixtureNamespace: fixture.fixtureNamespace,
      threadId: fixture.threadId,
      ownerId: fixture.ownerId,
      contextSegmentId: domainReceipt.contextSegmentId,
      epoch: domainReceipt.epoch.toString(),
      output: {
        sourceId: publication.outputMessageId,
        revision: domainReceipt.outputRevision.toString(),
        seq: domainReceipt.outputSeq.toString(),
      },
      runId: fixture.runId,
      trigger: fixture.turn.trigger.source,
      runtimeRevision: fixture.turn.runtimeRevision,
      sourceManifestDigest: fixture.snapshot.manifestDigest,
      dependencies: fixture.snapshot.dependencies,
      state: "published",
    } as const;
    expect(canonicalReply).toMatchObject({
      id: publication.outputMessageId,
      ownerUserId: fixture.ownerId,
      threadId: fixture.threadId,
      modelRunId: fixture.runId,
      authorType: "private_ai",
      content: "A synthetic private reply.",
      status: "committed",
      replyToTriggerOrdinal: fixture.humanTriggerOrdinal,
    });
    expect(domainReceipt).toMatchObject({
      fixtureNamespace: fixture.fixtureNamespace,
      ownerUserId: fixture.ownerId,
      threadId: fixture.threadId,
      state: "published",
      outputMessageId: publication.outputMessageId,
      runId: fixture.runId,
      sourceManifestDigest: fixture.snapshot.manifestDigest,
    });
    expect(publication.receipt).toEqual(expectedReceipt);
    expect(canonicalReply?.threadSequence).toBe(
      Number(domainReceipt?.outputSeq),
    );
    expect(canonicalReply?.version).toBe(Number(domainReceipt?.outputRevision));
    expect(validatedRun).toMatchObject({
      id: fixture.runId,
      taskId: fixture.originalRunIdentity.taskId,
      taskVersion: fixture.originalRunIdentity.taskVersion,
      idempotencyKey: fixture.originalRunIdentity.idempotencyKey,
      promptVersion: fixture.turn.policyRevision,
      schemaVersion: "reply/1",
      status: "validated",
      failureKind: null,
      returnedModel:
        fixture.providerProfile.profile.modelProfile.requestedModel,
      inputManifestHash: fixture.snapshot.manifestDigest,
    });
    const dependencySourceRows = await connection.database
      .select({ id: privateMessages.id, content: privateMessages.content })
      .from(privateMessages)
      .where(
        and(
          eq(privateMessages.fixtureNamespace, fixture.fixtureNamespace),
          eq(privateMessages.ownerUserId, fixture.ownerId),
          eq(privateMessages.threadId, fixture.threadId),
          inArray(
            privateMessages.id,
            fixture.snapshot.dependencies.map(
              (reference) => reference.sourceId,
            ),
          ),
        ),
      );
    const dependencySourceById = new Map(
      dependencySourceRows.map((source) => [source.id, source]),
    );
    const expectedDependencies = fixture.snapshot.dependencies.map(
      (sourceRef, ordinal) => {
        const source = dependencySourceById.get(sourceRef.sourceId);
        if (!source) {
          throw new Error(
            "Expected every snapshot dependency in canonical rows.",
          );
        }
        return {
          fixtureNamespace: fixture.fixtureNamespace,
          runId: fixture.runId,
          messageId: sourceRef.sourceId,
          messageVersion: Number(sourceRef.revision),
          ordinal,
          contentHash: digest(source.content),
        };
      },
    );
    expect(dependencies).toEqual(expectedDependencies);
    expect(binding).toMatchObject({
      fixtureNamespace: fixture.fixtureNamespace,
      attemptId: issued.receipt.admission.attemptId,
      publicationKind: "personal_reply",
      publicationReceiptId: domainReceipt?.receiptId,
      resultEventDigest: firstTerminalDigest,
    });

    const [reservationAfterPublication] = await connection.database
      .select()
      .from(providerBudgetReservations)
      .where(
        eq(providerBudgetReservations.graphId, fixture.registered.graphId),
      );
    expect(reservationAfterPublication).toMatchObject({
      state: reservationBeforePublication.state,
      revision: reservationBeforePublication.revision,
      reservedInputTokens: reservationBeforePublication.reservedInputTokens,
      reservedOutputTokens: reservationBeforePublication.reservedOutputTokens,
      reservedNanoUsd: reservationBeforePublication.reservedNanoUsd,
      committedInputTokens: reservationBeforePublication.committedInputTokens,
      committedOutputTokens: reservationBeforePublication.committedOutputTokens,
      committedNanoUsd: reservationBeforePublication.committedNanoUsd,
    });

    const reconstructedStore = createPrivateRuntimePublicationStore({
      database: connection.database,
      fixtureNamespace: fixture.fixtureNamespace,
      supportedPublicationRuntimeRevisions: ["runtime-v1"],
    });
    const readback = await reconstructedStore.read({
      principalId: fixture.ownerId,
      threadId: fixture.threadId,
      operationId: fixture.operationId,
    });
    expect(readback.status).toBe("found");
    if (readback.status !== "found") return;
    expect(readback.receipt).toEqual(expectedReceipt);
    const reconstructedAttemptService = createConversationRuntimeAttemptService(
      {
        database: connection.database,
        fixtureNamespace: fixture.fixtureNamespace,
      },
    );
    const attemptReadback = await reconstructedAttemptService.read({
      operationId: fixture.operationId,
      nodeId: fixture.registered.firstNode.nodeId,
    });
    expect(attemptReadback).toMatchObject({
      status: "found",
      nativeState: {
        providerOutcome: "runtime_known",
        validationOutcome: "validated",
        publicationOutcome: "published",
      },
    });
    const publishedAttempt = await connection.database
      .select()
      .from(providerExposureAttempts)
      .where(
        eq(
          providerExposureAttempts.attemptId,
          issued.receipt.admission.attemptId,
        ),
      );
    expect(publishedAttempt).toHaveLength(1);
    expect(publishedAttempt[0]).toMatchObject({
      providerOutcome: "runtime_known",
      validationOutcome: "validated",
      publicationOutcome: "published",
      providerRequestId: null,
      actualInputTokens: null,
      actualOutputTokens: null,
      actualNanoUsd: null,
    });

    const replay = await reconstructedStore.publish(publishInput);
    expect(replay.status).toBe("replayed");
    if (replay.status !== "replayed") return;
    expect(replay.outputMessageId).toBe(publication.outputMessageId);
    expect(replay.receipt).toEqual(expectedReceipt);
    expect(fixture.fetch).toHaveBeenCalledTimes(1);
    const assistantRows = await connection.database
      .select()
      .from(privateMessages)
      .where(
        and(
          eq(privateMessages.fixtureNamespace, fixture.fixtureNamespace),
          eq(privateMessages.ownerUserId, fixture.ownerId),
          eq(privateMessages.threadId, fixture.threadId),
          eq(privateMessages.modelRunId, fixture.runId),
          eq(privateMessages.authorType, "private_ai"),
        ),
      );
    expect(assistantRows).toHaveLength(1);

    const changedCandidate = {
      ...publishInput,
      outcome: {
        ...outcome,
        reply: { ...outcome.reply, text: "A changed candidate." },
      },
    };
    const changedCandidateResult =
      await reconstructedStore.publish(changedCandidate);
    expect(changedCandidateResult).toEqual({ status: "conflict" });

    const changedManifest = {
      ...publishInput,
      snapshot: {
        ...fixture.snapshot,
        manifestDigest: digest("same snapshot id, different manifest"),
      },
    };
    const changedManifestResult =
      await reconstructedStore.publish(changedManifest);
    expect(changedManifestResult).toEqual({ status: "conflict" });

    expect(
      await reconstructedStore.read({
        principalId: fixture.otherId,
        threadId: fixture.threadId,
        operationId: fixture.operationId,
      }),
    ).toEqual({ status: "not_found" });
    expect(
      await reconstructedStore.read({
        principalId: fixture.ownerId,
        threadId: fixture.threadId,
        operationId: randomUUID(),
      }),
    ).toEqual({ status: "not_found" });
    expect(
      await reconstructedStore.read({
        principalId: fixture.ownerId,
        threadId: randomUUID(),
        operationId: fixture.operationId,
      }),
    ).toEqual({ status: "not_found" });

    await withdrawOriginalTrigger(fixture);
    expect(
      await reconstructedStore.read({
        principalId: fixture.ownerId,
        threadId: fixture.threadId,
        operationId: fixture.operationId,
      }),
    ).toMatchObject({ status: "found", receipt: expectedReceipt });
    const attemptAfterWithdrawal = await reconstructedAttemptService.read({
      operationId: fixture.operationId,
      nodeId: fixture.registered.firstNode.nodeId,
    });
    expect(attemptAfterWithdrawal).toMatchObject({
      status: "found",
      nativeState: {
        providerOutcome: "runtime_known",
        validationOutcome: "validated",
        publicationOutcome: "published",
      },
    });
  });

  it("publishes and replays one v3 reply with its captured Memory and preference", async () => {
    const fixture = await createPersonalPublicationFixture({
      runtimeRevision: privateRuntimeMemoryFeatureRevision,
      includePreference: true,
      includeMemory: true,
    });
    const providerRun = await executeProviderReply(fixture);
    expect(providerRun.loop.core).toMatchObject({
      status: "completed",
      providerCallCount: 1,
      assistantText: "A synthetic private reply.",
    });
    expect(fixture.scope.memoryProjections).toHaveLength(1);
    expect(fixture.snapshot.blocks.memories).toEqual(
      fixture.scope.memoryProjections,
    );
    expect(fixture.personalPreference).not.toBeNull();
    const capturedMemoryRows = await readMemoryDependencies(fixture);
    expect(capturedMemoryRows).toEqual([
      {
        runId: fixture.runId,
        itemId: fixture.memoryFixture?.memory.id,
        itemVersion: fixture.memoryFixture?.memory.version,
        fixtureNamespace: fixture.fixtureNamespace,
      },
    ]);
    const capturedPreferenceRows = await connection.database
      .select()
      .from(personalContextModelDependencies)
      .where(eq(personalContextModelDependencies.runId, fixture.runId));
    expect(capturedPreferenceRows).toHaveLength(1);
    expect(capturedPreferenceRows[0]).toMatchObject({
      ownerUserId: fixture.ownerId,
      itemId: fixture.personalPreference?.item.id,
      itemVersion: fixture.personalPreference?.item.version,
      purpose: "private_companion_response_presentation",
      ordinal: 0,
    });
    const reservationBefore = await readReservation(fixture);

    const store = publicationStore(fixture);
    const publication = await store.publish(
      publicationInput(fixture, providerRun.outcome),
    );
    expect(publication.status).toBe("published");
    if (publication.status !== "published") return;
    const readback = await store.read({
      principalId: fixture.ownerId,
      threadId: fixture.threadId,
      operationId: fixture.operationId,
    });
    expect(readback).toMatchObject({ status: "found" });
    if (readback.status !== "found") return;
    expect(readback.receipt).toEqual(publication.receipt);

    const replay = await store.publish(
      publicationInput(fixture, providerRun.outcome),
    );
    expect(replay).toEqual({ ...publication, status: "replayed" });
    expect(await readMemoryDependencies(fixture)).toEqual(capturedMemoryRows);
    expect(await readReservation(fixture)).toEqual(reservationBefore);
    expect(fixture.fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    { label: "explicit empty", includeMemory: false },
    { label: "nonempty", includeMemory: true },
  ])(
    "keeps the captured $label Memory set when another approved item is added after C6",
    async ({ label, includeMemory }) => {
      const fixture = await createPersonalPublicationFixture({
        runtimeRevision: privateRuntimeMemoryFeatureRevision,
        includeMemory,
      });
      expect(fixture.scope.memoryProjections).toHaveLength(
        includeMemory ? 1 : 0,
      );
      const providerRun = await executeProviderReply(fixture);
      const capturedMemoryRows = await readMemoryDependencies(fixture);
      expect(capturedMemoryRows).toHaveLength(includeMemory ? 1 : 0);

      const addedMemory = await addApprovedMemoryAfterCapture(fixture, label);
      const freshProjection = await loadPrivateRuntimeEffectiveMemoryProjection(
        connection.database,
        {
          fixtureNamespace: fixture.fixtureNamespace,
          ownerUserId: fixture.ownerId,
          threadId: fixture.threadId,
          expectedContinuityEpoch: fixture.turn.epoch,
          maxSourceRows: 10,
        },
      );
      expect(freshProjection.status).toBe("allowed");
      if (freshProjection.status !== "allowed") return;
      expect(freshProjection.memoryProjections).toContainEqual(
        expect.objectContaining({ id: addedMemory.memory.id }),
      );
      expect(freshProjection.memoryProjections).toHaveLength(
        includeMemory ? 2 : 1,
      );

      expect(
        await fixture.executionStore.reconcileOperation({
          principalId: fixture.ownerId,
          threadId: fixture.threadId,
          operationId: fixture.operationId,
        }),
      ).toEqual({ status: "not_ready" });
      const publication = await publicationStore(fixture).publish(
        publicationInput(fixture, providerRun.outcome),
      );
      expect(publication.status).toBe("published");
      expect(await readMemoryDependencies(fixture)).toEqual(capturedMemoryRows);
      expect(capturedMemoryRows).not.toContainEqual(
        expect.objectContaining({ itemId: addedMemory.memory.id }),
      );
      expect(fixture.fetch).toHaveBeenCalledTimes(1);
    },
  );

  it("rejects publication after a captured Memory is withdrawn after C6", async () => {
    const fixture = await createPersonalPublicationFixture({
      runtimeRevision: privateRuntimeMemoryFeatureRevision,
      includePreference: true,
      includeMemory: true,
    });
    const providerRun = await executeProviderReply(fixture);
    const memoryFixture = fixture.memoryFixture;
    if (!memoryFixture) throw new Error("Expected a real approved Memory.");
    const attemptBefore = await fixture.attemptService.read({
      operationId: fixture.operationId,
      nodeId: fixture.registered.firstNode.nodeId,
    });
    expect(attemptBefore).toMatchObject({
      status: "found",
      nativeState: {
        providerOutcome: "runtime_known",
        validationOutcome: "validated",
        publicationOutcome: "withheld",
      },
    });
    const reservationBefore = await readReservation(fixture);
    const [runBefore] = await connection.database
      .select({ inputManifestHash: privateModelRuns.inputManifestHash })
      .from(privateModelRuns)
      .where(
        and(
          eq(privateModelRuns.fixtureNamespace, fixture.fixtureNamespace),
          eq(privateModelRuns.id, fixture.runId),
        ),
      )
      .limit(1);
    expect(runBefore?.inputManifestHash).toBe(fixture.snapshot.manifestDigest);

    const withdrawal = await memoryFixture.learning.withdraw(
      fixture.ownerId,
      memoryFixture.harness.caseId,
      memoryFixture.memory.id,
      {
        expectedMemoryVersion: memoryFixture.memory.version,
        idempotencyKey: `publication_memory_withdraw_${randomUUID().replaceAll("-", "")}`,
      },
    );
    expect(withdrawal.learning.memory?.status).toBe("withdrawn");

    const publication = await publicationStore(fixture).publish(
      publicationInput(fixture, providerRun.outcome),
    );
    expect(publication).toEqual({ status: "authority_changed" });

    const reconciliation = await fixture.executionStore.reconcileOperation({
      principalId: fixture.ownerId,
      threadId: fixture.threadId,
      operationId: fixture.operationId,
    });
    expect(reconciliation).toEqual({
      status: "finalized",
      operationId: fixture.operationId,
      failureKind: "context_revoked",
    });
    await expectNoPublicationEffects(fixture);
    const [operationAfter] = await connection.database
      .select()
      .from(privateRuntimeOperations)
      .where(
        and(
          eq(
            privateRuntimeOperations.fixtureNamespace,
            fixture.fixtureNamespace,
          ),
          eq(privateRuntimeOperations.operationId, fixture.operationId),
        ),
      );
    const [runAfter] = await connection.database
      .select()
      .from(privateModelRuns)
      .where(
        and(
          eq(privateModelRuns.fixtureNamespace, fixture.fixtureNamespace),
          eq(privateModelRuns.id, fixture.runId),
        ),
      );
    expect(operationAfter).toMatchObject({ state: "cancelled" });
    expect(runAfter).toMatchObject({
      status: "withheld",
      failureKind: "context_revoked",
      inputManifestHash: fixture.snapshot.manifestDigest,
    });
    expect(
      await fixture.attemptService.read({
        operationId: fixture.operationId,
        nodeId: fixture.registered.firstNode.nodeId,
      }),
    ).toEqual(attemptBefore);
    expect(await readReservation(fixture)).toEqual(reservationBefore);
    expect(fixture.fetch).toHaveBeenCalledTimes(1);
  });

  it("rejects publication and reconciles after a captured preference changes after C6", async () => {
    const fixture = await createPersonalPublicationFixture({
      runtimeRevision: privateRuntimeMemoryFeatureRevision,
      includePreference: true,
      includeMemory: true,
    });
    const providerRun = await executeProviderReply(fixture);
    const preference = fixture.personalPreference;
    if (!preference) throw new Error("Expected a real owner preference.");
    const attemptBefore = await fixture.attemptService.read({
      operationId: fixture.operationId,
      nodeId: fixture.registered.firstNode.nodeId,
    });
    const reservationBefore = await readReservation(fixture);
    const changed = await createPersonalContextService({
      database: connection.database,
      fixtureNamespace: fixture.fixtureNamespace,
    }).change(fixture.ownerId, preference.item.id, {
      action: "correct",
      expectedVersion: preference.item.version,
      value: "detailed",
      idempotencyKey: `publication_preference_change_${randomUUID().replaceAll("-", "")}`,
    });
    expect(changed.item.version).toBeGreaterThan(preference.item.version);

    const publication = await publicationStore(fixture).publish(
      publicationInput(fixture, providerRun.outcome),
    );
    expect(publication).toEqual({ status: "authority_changed" });
    expect(
      await fixture.executionStore.reconcileOperation({
        principalId: fixture.ownerId,
        threadId: fixture.threadId,
        operationId: fixture.operationId,
      }),
    ).toEqual({
      status: "finalized",
      operationId: fixture.operationId,
      failureKind: "context_revoked",
    });
    await expectNoPublicationEffects(fixture);
    expect(
      await fixture.attemptService.read({
        operationId: fixture.operationId,
        nodeId: fixture.registered.firstNode.nodeId,
      }),
    ).toEqual(attemptBefore);
    expect(await readReservation(fixture)).toEqual(reservationBefore);
    expect(fixture.fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    {
      label: "v3 current turn",
      currentRuntimeRevision: privateRuntimeMemoryFeatureRevision,
      supportedRuntimeRevisions: [privateRuntimeMemoryFeatureRevision],
    },
    {
      label: "v2 current turn with v3 history",
      currentRuntimeRevision: privateRuntimePreferenceFeatureRevision,
      supportedRuntimeRevisions: [
        privateRuntimePreferenceFeatureRevision,
        privateRuntimeMemoryFeatureRevision,
      ],
    },
  ] as const)(
    "excludes a withdrawn Memory-backed reply from a fresh source view and prefix ($label)",
    async ({ currentRuntimeRevision, supportedRuntimeRevisions }) => {
      const fixture = await createPersonalPublicationFixture({
        runtimeRevision: privateRuntimeMemoryFeatureRevision,
        includeMemory: true,
      });
      const memoryFixture = fixture.memoryFixture;
      if (!memoryFixture) throw new Error("Expected a real approved Memory.");
      const providerRun = await executeProviderReply(fixture);
      const published = await publicationStore(fixture).publish(
        publicationInput(fixture, providerRun.outcome),
      );
      expect(published.status).toBe("published");
      if (published.status !== "published") {
        throw new Error("Expected the Memory-backed reply to be published.");
      }

      const next = await appendAndAcquireSourceTurn(
        fixture,
        "withdrawal",
        currentRuntimeRevision,
      );
      expect(next.turn.runtimeRevision).toBe(currentRuntimeRevision);
      const currentClaim = await connection.database.transaction(
        (transaction) =>
          readPrivateRuntimeExecutionClaimUsing(transaction, {
            fixtureNamespace: fixture.fixtureNamespace,
            principalId: fixture.ownerId,
            turn: next.turn,
          }),
      );
      expect(currentClaim).toMatchObject({
        status: "observed",
        claim: { state: "active" },
      });
      const before = await loadSourceViewForTurn(
        fixture,
        next.turn,
        supportedRuntimeRevisions,
      );
      if (before.status !== "available") {
        throw new Error(
          `Expected a source view before Memory withdrawal, got ${before.status === "unavailable" ? before.reason : before.status}.`,
        );
      }
      const aiBefore = before.view.sources.find(
        ({ ref }) => ref.sourceId === published.outputMessageId,
      );
      expect(aiBefore).toMatchObject({
        publication: "assistant_published",
        provenance: "native",
        eligibility: "eligible",
      });
      if (!aiBefore) throw new Error("Expected the published AI source.");
      const prefixBefore = provePrivateRuntimeCheckpointPrefix(
        before.mappingInput,
        published.receipt.output.seq,
      );
      expect(prefixBefore.status).toBe("proven");
      if (prefixBefore.status !== "proven") {
        throw new Error("Expected a prefix proof before withdrawal.");
      }
      expect(prefixBefore.sourceRefs).toContainEqual(aiBefore.ref);

      const sourcePort = createPrivateRuntimeSourceReadPort({
        database: connection.database,
        fixtureNamespace: fixture.fixtureNamespace,
        supportedPublicationRuntimeRevisions: supportedRuntimeRevisions,
        sourceContentReadBatchSize: 10,
      });
      const canonicalBefore = await createCanonicalSourceReader(sourcePort)({
        principalId: fixture.ownerId,
        turn: next.turn,
        scopeId: `memory-source-${randomUUID()}`,
      });
      expect(canonicalBefore.status).toBe("allowed");
      if (canonicalBefore.status !== "allowed") {
        throw new Error("Expected the old source view to be readable.");
      }
      const oldAiMessage = canonicalBefore.messages.find(
        ({ sourceRef }) => sourceRef?.sourceId === published.outputMessageId,
      );
      expect(oldAiMessage?.content).toBeTruthy();
      if (!oldAiMessage?.sourceRef) {
        throw new Error("Expected the canonical AI source reference.");
      }

      const withdrawal = await memoryFixture.learning.withdraw(
        fixture.ownerId,
        memoryFixture.harness.caseId,
        memoryFixture.memory.id,
        {
          expectedMemoryVersion: memoryFixture.memory.version,
          idempotencyKey: `b41_memory_withdraw_${randomUUID().replaceAll("-", "")}`,
        },
      );
      expect(withdrawal.learning.memory?.status).toBe("withdrawn");

      const after = await loadSourceViewForTurn(
        fixture,
        next.turn,
        supportedRuntimeRevisions,
      );
      expect(after.status).toBe("available");
      if (after.status !== "available") {
        throw new Error("Expected a fresh source view after withdrawal.");
      }
      const aiAfter = after.view.sources.find(
        ({ ref }) => ref.sourceId === published.outputMessageId,
      );
      expect(aiAfter).toMatchObject({
        publication: "assistant_published",
        provenance: "native",
        eligibility: "excluded",
      });
      const prefixAfter = provePrivateRuntimeCheckpointPrefix(
        after.mappingInput,
        published.receipt.output.seq,
      );
      expect(prefixAfter.status).toBe("proven");
      if (prefixAfter.status !== "proven") {
        throw new Error("Expected a fresh prefix proof after withdrawal.");
      }
      expect(prefixAfter.sourceRefs).not.toContainEqual(aiBefore.ref);
      expect(prefixAfter.prefixDigest).not.toBe(prefixBefore.prefixDigest);
      expect(after.view.domainAuthorityDigest).not.toBe(
        before.view.domainAuthorityDigest,
      );

      await expect(
        sourcePort.readContents({
          principalId: fixture.ownerId,
          turn: next.turn,
          expectedViewDigest: canonicalBefore.readStamp.viewDigest,
          refs: [oldAiMessage.sourceRef],
        }),
      ).resolves.toEqual({ status: "changed" });

      const canonicalHistory = await readPrivateContextAuthorityUsing(
        connection.database,
        {
          fixtureNamespace: fixture.fixtureNamespace,
          ownerUserId: fixture.ownerId,
          threadId: fixture.threadId,
        },
      );
      expect(
        canonicalHistory.messages.some(
          ({ id }) => id === published.outputMessageId,
        ),
      ).toBe(true);
      const publicationRows = await connection.database
        .select({ receiptId: privateRuntimePublications.receiptId })
        .from(privateRuntimePublications)
        .where(
          and(
            eq(
              privateRuntimePublications.fixtureNamespace,
              fixture.fixtureNamespace,
            ),
            eq(privateRuntimePublications.runId, fixture.runId),
          ),
        );
      expect(publicationRows).toHaveLength(1);
      expect(fixture.fetch).toHaveBeenCalledTimes(1);
    },
  );

  it("keeps an empty-Memory v3 publication eligible after a later Memory approval", async () => {
    const fixture = await createPersonalPublicationFixture({
      runtimeRevision: privateRuntimeMemoryFeatureRevision,
    });
    expect(fixture.scope.memoryProjections).toEqual([]);
    const providerRun = await executeProviderReply(fixture);
    const published = await publicationStore(fixture).publish(
      publicationInput(fixture, providerRun.outcome),
    );
    expect(published.status).toBe("published");
    if (published.status !== "published") {
      throw new Error("Expected the explicit-empty Memory reply to publish.");
    }
    expect(await readMemoryDependencies(fixture)).toEqual([]);

    const addedMemory = await addApprovedMemoryAfterCapture(
      fixture,
      "empty-publication",
    );
    expect(addedMemory.memory.status).toBe("active");
    const next = await appendAndAcquireSourceTurn(fixture, "empty-memory");
    const loaded = await loadSourceViewForTurn(fixture, next.turn);
    expect(loaded.status).toBe("available");
    if (loaded.status !== "available") {
      throw new Error("Expected a source view after the new Memory approval.");
    }
    expect(
      loaded.view.sources.find(
        ({ ref }) => ref.sourceId === published.outputMessageId,
      ),
    ).toMatchObject({
      publication: "assistant_published",
      provenance: "native",
      eligibility: "eligible",
    });
    const publication = loaded.mappingInput.publications.find(
      ({ receiptId }) => receiptId === published.receipt.receiptId,
    );
    expect(publication).toBeDefined();
    if (!publication) throw new Error("Expected the old publication receipt.");
    expect(loaded.mappingInput.memorySourceEligibility).toEqual([
      { receiptId: publication.receiptId, status: "current" },
    ]);
    expect(await readMemoryDependencies(fixture)).toEqual([]);
    expect(fixture.fetch).toHaveBeenCalledTimes(1);
  });

  it("holds selected Memory locks while loading a published source view", async () => {
    const fixture = await createPersonalPublicationFixture({
      runtimeRevision: privateRuntimeMemoryFeatureRevision,
      includeMemory: true,
    });
    const memoryFixture = fixture.memoryFixture;
    if (!memoryFixture) throw new Error("Expected a real approved Memory.");
    const providerRun = await executeProviderReply(fixture);
    const published = await publicationStore(fixture).publish(
      publicationInput(fixture, providerRun.outcome),
    );
    expect(published.status).toBe("published");
    if (published.status !== "published") {
      throw new Error("Expected the Memory-backed reply to be published.");
    }
    const next = await appendAndAcquireSourceTurn(fixture, "source-lock");

    let resolveLockHeld!: (pid: number) => void;
    const lockHeld = new Promise<number>((resolve) => {
      resolveLockHeld = resolve;
    });
    let releaseLock!: () => void;
    const lockRelease = new Promise<void>((resolve) => {
      releaseLock = resolve;
    });
    const heldSourceView = connection.database.transaction(
      async (transaction) => {
        const loaded = await loadPrivateSourceViewUsing(transaction, {
          fixtureNamespace: fixture.fixtureNamespace,
          principalId: fixture.ownerId,
          turn: next.turn,
          supportedPublicationRuntimeRevisions: [
            privateRuntimeMemoryFeatureRevision,
          ],
          revokedAsChanged: false,
        });
        if (loaded.status !== "available") {
          throw new Error("Expected the selected Memory source view.");
        }
        const backend = await transaction.execute(
          sql`select pg_backend_pid() as pid`,
        );
        const backendPid = Number(
          (backend.rows[0] as { pid?: number } | undefined)?.pid,
        );
        if (!Number.isInteger(backendPid) || backendPid < 1) {
          throw new Error("Expected a source-view transaction backend PID.");
        }
        resolveLockHeld(backendPid);
        await lockRelease;
        return loaded;
      },
    );

    let withdrawalPromise:
      ReturnType<typeof memoryFixture.learning.withdraw> | undefined;
    let withdrawalSettled = false;
    let withdrawalWasBlocked = false;
    try {
      const blockerPid = await Promise.race([
        lockHeld,
        heldSourceView.then(() => {
          throw new Error("Source-view transaction ended before the barrier.");
        }),
      ]);
      withdrawalPromise = memoryFixture.learning
        .withdraw(
          fixture.ownerId,
          memoryFixture.harness.caseId,
          memoryFixture.memory.id,
          {
            expectedMemoryVersion: memoryFixture.memory.version,
            idempotencyKey: `b41_memory_lock_withdraw_${randomUUID().replaceAll("-", "")}`,
          },
        )
        .finally(() => {
          withdrawalSettled = true;
        });
      void withdrawalPromise.catch(() => undefined);
      const blockedPid = await waitForBlockedMemoryWriter(blockerPid);
      withdrawalWasBlocked = blockedPid !== null && !withdrawalSettled;
    } finally {
      releaseLock();
    }

    const loaded = await heldSourceView;
    if (!withdrawalPromise) {
      throw new Error("Expected the real Memory withdrawal request.");
    }
    const withdrawal = await withdrawalPromise;
    expect(loaded.status).toBe("available");
    expect(withdrawalWasBlocked).toBe(true);
    expect(withdrawal.learning.memory?.status).toBe("withdrawn");
    expect(fixture.fetch).toHaveBeenCalledTimes(1);
  }, 60_000);

  it("does not publish a Provider reply without a durable first terminal", async () => {
    const fixture = await createPersonalPublicationFixture();
    const { issued, outcome, loop } = await executeProviderReply(
      fixture,
      "without_finish",
    );
    expect(loop.core).toMatchObject({
      status: "completed",
      providerCallCount: 1,
    });
    expect(outcome.kind).toBe("reply");
    expect(fixture.fetch).toHaveBeenCalledTimes(1);

    const result = await publicationStore(fixture).publish(
      publicationInput(fixture, outcome),
    );
    expect(result).toEqual({ status: "conflict" });
    await expectNoPublicationEffects(fixture);
    const attempt = await fixture.attemptService.read({
      operationId: fixture.operationId,
      nodeId: fixture.registered.firstNode.nodeId,
    });
    expect(attempt).toMatchObject({
      status: "found",
      nativeState: {
        publicationOutcome: "withheld",
      },
      receipt: { firstTerminal: null },
    });
    expect(issued.receipt.admission.attemptId).toBeTruthy();
  });

  it("does not promote a reply recorded only as a late observation", async () => {
    const fixture = await createPersonalPublicationFixture();
    const { issued, outcome, loop, finishResult } = await executeProviderReply(
      fixture,
      "recovery_first",
    );
    expect(loop.core).toMatchObject({
      status: "stopped",
      stopReason: "outcome_not_accepted",
      providerCallCount: 1,
    });
    expect(finishResult).toMatchObject({
      status: "recorded",
      disposition: "late_observation",
      event: { sequence: 2, kind: "observation" },
    });
    expect(fixture.fetch).toHaveBeenCalledTimes(1);
    const events = await connection.database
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
            issued.receipt.admission.attemptId,
          ),
        ),
      )
      .orderBy(asc(providerRuntimeAttemptEvents.sequence));
    expect(events.map((event) => [event.sequence, event.kind])).toEqual([
      [0, "admission"],
      [1, "result"],
      [2, "observation"],
    ]);
    expect(events[1]?.payload).toMatchObject({ source: "recovery" });

    const result = await publicationStore(fixture).publish(
      publicationInput(fixture, outcome),
    );
    expect(result).toEqual({ status: "conflict" });
    await expectNoPublicationEffects(fixture);
    const attempt = await fixture.attemptService.read({
      operationId: fixture.operationId,
      nodeId: fixture.registered.firstNode.nodeId,
    });
    expect(attempt).toMatchObject({
      status: "found",
      nativeState: {
        providerOutcome: "delivery_unknown",
        validationOutcome: "rejected",
        publicationOutcome: "withheld",
      },
      receipt: {
        firstTerminal: { sequence: 1, payload: { source: "recovery" } },
      },
    });
  });

  it("rejects publication from another owner without writing canonical rows", async () => {
    const fixture = await createPersonalPublicationFixture();
    const { outcome } = await executeProviderReply(fixture);
    const result = await publicationStore(fixture).publish(
      publicationInput(fixture, outcome, fixture.otherId),
    );
    expect(result).toEqual({ status: "denied" });
    expect(fixture.fetch).toHaveBeenCalledTimes(1);
    await expectNoPublicationEffects(fixture);
  });

  it("rejects a reply after its operation lease expires", async () => {
    const fixture = await createPersonalPublicationFixture();
    const { outcome } = await executeProviderReply(fixture);
    await connection.database
      .update(privateRuntimeOperations)
      .set({ leaseExpiresAt: new Date("2000-01-01T00:00:00.000Z") })
      .where(
        and(
          eq(
            privateRuntimeOperations.fixtureNamespace,
            fixture.fixtureNamespace,
          ),
          eq(privateRuntimeOperations.operationId, fixture.operationId),
        ),
      );

    const result = await publicationStore(fixture).publish(
      publicationInput(fixture, outcome),
    );
    expect(result).toEqual({ status: "authority_changed" });
    expect(fixture.fetch).toHaveBeenCalledTimes(1);
    await expectNoPublicationEffects(fixture);
  });

  it.each(["withdrawal", "reset"] as const)(
    "rejects publication after %s without writing an AI reply",
    async (change) => {
      const fixture = await createPersonalPublicationFixture();
      const { outcome } = await executeProviderReply(fixture);
      if (change === "withdrawal") {
        await withdrawOriginalTrigger(fixture);
      } else {
        await resetFixtureContinuity(fixture);
      }

      const result = await publicationStore(fixture).publish(
        publicationInput(fixture, outcome),
      );
      expect(result).toEqual({ status: "authority_changed" });
      expect(fixture.fetch).toHaveBeenCalledTimes(1);
      await expectNoPublicationEffects(fixture);
    },
  );

  it("publishes the original reply after a normal later human append", async () => {
    const fixture = await createPersonalPublicationFixture();
    const { outcome } = await executeProviderReply(fixture);
    const currentThread =
      await fixture.conversationService.getOrCreateDailyThread(fixture.ownerId);
    const appended = await fixture.conversationService.appendHumanMessage(
      fixture.ownerId,
      fixture.threadId,
      {
        text: `A later human message ${randomUUID()}`,
        clientMessageId: `later_${randomUUID()}`,
        expectedThreadVersion: currentThread.version,
      },
    );
    const afterAppend = await readPrivateContextAuthorityUsing(
      connection.database,
      {
        fixtureNamespace: fixture.fixtureNamespace,
        ownerUserId: fixture.ownerId,
        threadId: fixture.threadId,
      },
    );
    const laterHuman = afterAppend.messages.find(
      ({ id }) => id === appended.messageId,
    );
    if (!laterHuman)
      throw new Error("Expected the later human canonical message.");
    const expectedReplySeq = BigInt(afterAppend.thread.version).toString();

    const result = await publicationStore(fixture).publish(
      publicationInput(fixture, outcome),
    );
    expect(result.status).toBe("published");
    if (result.status !== "published") return;
    expect(result.receipt.output.seq).toBe(expectedReplySeq);
    expect(BigInt(result.receipt.output.seq)).toBeGreaterThan(
      BigInt(laterHuman.threadSequence),
    );
    expect(fixture.fetch).toHaveBeenCalledTimes(1);
  });

  it("rolls back every publication write after a late DB failure and retries the same outcome", async () => {
    const fixture = await createPersonalPublicationFixture();
    const { issued, outcome, finishResult } =
      await executeProviderReply(fixture);
    const [beforeRun] = await connection.database
      .select()
      .from(privateModelRuns)
      .where(
        and(
          eq(privateModelRuns.fixtureNamespace, fixture.fixtureNamespace),
          eq(privateModelRuns.id, fixture.runId),
        ),
      );
    const [beforeThread] = await connection.database
      .select({ version: privateThreads.version })
      .from(privateThreads)
      .where(
        and(
          eq(privateThreads.fixtureNamespace, fixture.fixtureNamespace),
          eq(privateThreads.id, fixture.threadId),
        ),
      );
    const [reservationBefore] = await connection.database
      .select()
      .from(providerBudgetReservations)
      .where(
        eq(providerBudgetReservations.graphId, fixture.registered.graphId),
      );
    if (!beforeRun || !beforeThread || !reservationBefore) {
      throw new Error(
        "Expected durable operation state before fault injection.",
      );
    }

    let idCalls = 0;
    const failingStore = publicationStore(fixture, () => {
      idCalls += 1;
      return idCalls === 1
        ? randomUUID()
        : fixture.turn.trigger.source.sourceId;
    });
    const failed = await failingStore.publish(
      publicationInput(fixture, outcome),
    );
    expect(idCalls).toBe(2);
    expect(failed).toEqual({ status: "unavailable" });
    await expectNoPublicationEffects(fixture);
    const [runAfterFailure] = await connection.database
      .select()
      .from(privateModelRuns)
      .where(
        and(
          eq(privateModelRuns.fixtureNamespace, fixture.fixtureNamespace),
          eq(privateModelRuns.id, fixture.runId),
        ),
      );
    expect(runAfterFailure).toEqual(beforeRun);
    const [threadAfterFailure] = await connection.database
      .select({ version: privateThreads.version })
      .from(privateThreads)
      .where(
        and(
          eq(privateThreads.fixtureNamespace, fixture.fixtureNamespace),
          eq(privateThreads.id, fixture.threadId),
        ),
      );
    expect(threadAfterFailure?.version).toBe(beforeThread.version);
    const [operationAfterFailure] = await connection.database
      .select()
      .from(privateRuntimeOperations)
      .where(
        and(
          eq(
            privateRuntimeOperations.fixtureNamespace,
            fixture.fixtureNamespace,
          ),
          eq(privateRuntimeOperations.operationId, fixture.operationId),
        ),
      );
    expect(operationAfterFailure?.state).toBe("effect_pending");
    const [attemptAfterFailure] = await connection.database
      .select()
      .from(providerExposureAttempts)
      .where(
        eq(
          providerExposureAttempts.attemptId,
          issued.receipt.admission.attemptId,
        ),
      );
    expect(attemptAfterFailure).toMatchObject({
      providerOutcome: "runtime_known",
      validationOutcome: "validated",
      publicationOutcome: "withheld",
      publishedAt: null,
    });
    const [reservationAfterFailure] = await connection.database
      .select()
      .from(providerBudgetReservations)
      .where(
        eq(providerBudgetReservations.graphId, fixture.registered.graphId),
      );
    expect(reservationAfterFailure).toMatchObject({
      state: reservationBefore.state,
      revision: reservationBefore.revision,
      reservedInputTokens: reservationBefore.reservedInputTokens,
      reservedOutputTokens: reservationBefore.reservedOutputTokens,
      reservedNanoUsd: reservationBefore.reservedNanoUsd,
      committedInputTokens: reservationBefore.committedInputTokens,
      committedOutputTokens: reservationBefore.committedOutputTokens,
      committedNanoUsd: reservationBefore.committedNanoUsd,
    });
    const events = await connection.database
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
            issued.receipt.admission.attemptId,
          ),
        ),
      );
    expect(events).toHaveLength(2);
    if (!finishResult || finishResult.status !== "recorded") {
      throw new Error("Expected the original first-terminal finish receipt.");
    }
    const persistedTerminal = events.find((event) => event.sequence === 1);
    expect(persistedTerminal?.eventDigest).toBe(finishResult.event.eventDigest);
    expect(persistedTerminal?.payload).toMatchObject({
      source: "provider",
      outcomeKind: "reply",
    });
    expect(JSON.stringify(persistedTerminal?.payload)).not.toContain(
      "A synthetic private reply.",
    );
    expect(fixture.fetch).toHaveBeenCalledTimes(1);

    const retried = await publicationStore(fixture).publish(
      publicationInput(fixture, outcome),
    );
    expect(retried.status).toBe("published");
    expect(fixture.fetch).toHaveBeenCalledTimes(1);
  });

  it("rejects direct attempt publication without an immutable binding", async () => {
    const fixture = await createPersonalPublicationFixture();
    const { issued } = await executeProviderReply(fixture);
    let postgresError: ReturnType<typeof postgresErrorDetails> = null;
    try {
      await connection.database.transaction(async (transaction) => {
        await transaction
          .update(providerExposureAttempts)
          .set({
            publicationOutcome: "published",
            publishedAt: new Date(),
          })
          .where(
            eq(
              providerExposureAttempts.attemptId,
              issued.receipt.admission.attemptId,
            ),
          );
      });
    } catch (error) {
      postgresError = postgresErrorDetails(error);
    }
    expect(postgresError).toEqual({
      code: "P0001",
      message: "provider_runtime_attempt_result_required_or_mismatch",
    });
    await expectNoPublicationEffects(fixture);
    const [attempt] = await connection.database
      .select()
      .from(providerExposureAttempts)
      .where(
        eq(
          providerExposureAttempts.attemptId,
          issued.receipt.admission.attemptId,
        ),
      );
    expect(attempt).toMatchObject({
      publicationOutcome: "withheld",
      publishedAt: null,
    });
  });

  it("rejects direct published binding without canonical domain rows", async () => {
    const fixture = await createPersonalPublicationFixture();
    const { issued } = await executeProviderReply(fixture);
    const [resultEvent] = await connection.database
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
            issued.receipt.admission.attemptId,
          ),
          eq(providerRuntimeAttemptEvents.sequence, 1),
        ),
      );
    if (!resultEvent)
      throw new Error("Expected a durable first terminal event.");

    const createdAt = new Date();
    let postgresError: ReturnType<typeof postgresErrorDetails> = null;
    try {
      await connection.database.transaction(async (transaction) => {
        await transaction
          .update(providerExposureAttempts)
          .set({ publicationOutcome: "published", publishedAt: createdAt })
          .where(
            eq(
              providerExposureAttempts.attemptId,
              issued.receipt.admission.attemptId,
            ),
          );
        await transaction.insert(providerRuntimePublicationBindings).values({
          fixtureNamespace: fixture.fixtureNamespace,
          attemptId: issued.receipt.admission.attemptId,
          publicationKind: "personal_reply",
          publicationReceiptId: randomUUID(),
          resultEventDigest: resultEvent.eventDigest,
          createdAt,
        });
      });
    } catch (error) {
      postgresError = postgresErrorDetails(error);
    }
    expect(postgresError).toEqual({
      code: "P0001",
      message: "provider_runtime_publication_binding_fresh_mismatch",
    });
    await expectNoPublicationEffects(fixture);
    const [attempt] = await connection.database
      .select()
      .from(providerExposureAttempts)
      .where(
        eq(
          providerExposureAttempts.attemptId,
          issued.receipt.admission.attemptId,
        ),
      );
    expect(attempt).toMatchObject({
      publicationOutcome: "withheld",
      publishedAt: null,
    });
  });
});
