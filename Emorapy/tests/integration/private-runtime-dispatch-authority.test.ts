import { createHash, randomUUID } from "node:crypto";

import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { assembleConversationContext } from "@/server/ai/conversation-runtime/conversation-context-assembler";
import type { ConversationRuntimeAuthorizeIdentity } from "@/server/ai/conversation-runtime/contracts/attempt-admission";
import type { ConversationRuntimeBeginDispatchInput } from "@/server/runtime/conversation-runtime-authority-port";
import type { ConversationRuntimeOperationRegistrationInput } from "@/server/ai/conversation-runtime/contracts/operation-registration";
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
  privateModelRuns,
  privateRuntimeOperations,
  privateRuntimeThreadHeads,
  providerBudgetReservations,
  providerRuntimeAttemptEvents,
} from "@/server/data/schema";
import { personalContextModelDependencies } from "@/server/data/schema/personal-context";
import { privateModelMemoryDependencies } from "@/server/data/schema/memory";
import {
  privateFutureUseWithdrawalEffectPreviewVersion,
  privateResetContinuityPreviewVersion,
} from "@/shared/contracts/private-conversation";
import { readPrivateContextAuthorityUsing } from "@/server/domain/private/private-context-authority-read-model";
import { createPrivateConversationService } from "@/server/domain/private/private-conversation-service";
import { createPersonalContextService } from "@/server/domain/personal-context/personal-context-service";
import { createPrivateRuntimeContextSourceLoader } from "@/server/domain/private/private-runtime-context-source-loader";
import { createPrivateRuntimeExecutionStore } from "@/server/domain/private/private-runtime-execution-store";
import { loadPrivateRuntimeEffectiveMemoryProjection } from "@/server/domain/private/private-runtime-memory-authority";
import { captureOrMatchPrivateRuntimeMemoryDependenciesUsing } from "@/server/domain/private/private-runtime-memory-dependencies";
import {
  privateRuntimeMemoryFeatureRevision,
  privateRuntimePreferenceFeatureRevision,
} from "@/server/domain/private/private-runtime-capabilities";
import {
  authorizePrivateRuntimeDispatchUsing,
  privateRuntimeProviderScopeKeyDigest,
} from "@/server/domain/private/private-runtime-dispatch-authority";
import { createConversationRuntimeAttemptService } from "@/server/runtime/conversation-runtime-attempt-service";
import { createConversationRuntimeOperationService } from "@/server/runtime/conversation-runtime-operation-service";
import { createProviderOperationService } from "@/server/runtime/provider-operation-service";
import { personalWireInput } from "../fixtures/conversation-runtime/wire";
import { createActive107MemoryFixture } from "./support/active107-private-memory-fixture";

const syntheticApiKey = "synthetic-ecr-dispatch-authority-key";
function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function successfulResponse(model: string) {
  return {
    id: "resp_ecr_personal_dispatch",
    object: "response",
    status: "completed",
    model,
    output: [
      {
        id: "msg_ecr_personal_dispatch",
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

describe("private runtime dispatch authority", () => {
  let connection: DatabaseConnection;
  const environment = parseDemoSessionEnvironment(process.env);

  beforeAll(() => {
    connection = createDatabaseConnection(environment);
  });

  afterAll(async () => {
    await connection.close();
  });

  async function createPersonalDispatchFixture(
    label: string,
    fixtureOptions: Readonly<{
      runtimeRevision?: string;
      includePreference?: boolean;
      includeMemory?: boolean;
    }> = {},
  ) {
    const runtimeRevision = fixtureOptions.runtimeRevision ?? "runtime-v1";
    const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-dispatch-authority-${label}-${randomUUID()}`;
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
      throw new Error(
        "Expected the approved Memory source to belong to owner.",
      );
    }

    const service = createPrivateConversationService({
      database: connection.database,
      fixtureNamespace,
      privateLifecycleEnabled: true,
    });
    const thread = await service.getOrCreateDailyThread(owner.id);
    const content = `Synthetic private source ${randomUUID()}`;
    const human = await service.appendHumanMessage(owner.id, thread.id, {
      text: content,
      clientMessageId: `dispatch_${randomUUID()}`,
      expectedThreadVersion: thread.version,
    });
    const personalPreference = fixtureOptions.includePreference
      ? await createPersonalContextService({
          database: connection.database,
          fixtureNamespace,
        }).create(owner.id, {
          kind: "response_length",
          value: "concise",
          idempotencyKey: `dispatch_preference_${randomUUID().replaceAll("-", "")}`,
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

    const workerId = `dispatch-worker-${randomUUID()}`;
    const executionStore = createPrivateRuntimeExecutionStore({
      database: connection.database,
      fixtureNamespace,
      leaseDurationMs: 60_000,
    });
    const admitted = await executionStore.admit({
      principalId: owner.id,
      threadId: thread.id,
      operationId: pendingRun.runId,
      operationKey: `dispatch_${randomUUID()}`,
      requestDigest: digest(`dispatch-request:${randomUUID()}`),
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
      scopeId: `dispatch-scope-${randomUUID()}`,
    });
    expect(loaded.status).toBe("allowed");
    if (loaded.status !== "allowed") {
      throw new Error("Expected current private source context.");
    }

    const scope = loaded.scope;
    if (runtimeRevision === privateRuntimeMemoryFeatureRevision) {
      expect(scope.memoryProjections).toHaveLength(memoryFixture ? 1 : 0);
    }

    const assembled = await assembleConversationContext(
      {
        turn: acquired.turn,
        scope,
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
            "x-request-id": "req_ecr_personal_dispatch",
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
        digest: digest(`dispatch-cost-policy:${pendingRun.runId}`),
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
        decisionDigest: digest(`dispatch-authorization:${pendingRun.runId}`),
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
      decisionDigest: digest(`dispatch-availability:${pendingRun.runId}`),
    });
    const attemptService = createConversationRuntimeAttemptService({
      database: connection.database,
      fixtureNamespace,
    });
    const semantic = await attemptService.registerProfileGate({
      profile: providerProfile,
      decision: {
        reasonCode: "synthetic_profile_approval",
        decisionDigest: digest(`dispatch-semantic:${pendingRun.runId}`),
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
    let authorizationIdentity: ConversationRuntimeAuthorizeIdentity | null =
      null;
    let authorizationCalls = 0;
    const authorizeWithin: ConversationRuntimeBeginDispatchInput["authorizeWithin"] =
      (transaction, identity) => {
        authorizationCalls += 1;
        authorizationIdentity = structuredClone(identity);
        return authorizePrivateRuntimeDispatchUsing(
          transaction,
          authorityInput,
          identity,
        );
      };
    const beginInput: ConversationRuntimeBeginDispatchInput = {
      operationId: acquired.turn.operationId,
      nodeId: registered.receipt.firstNode.nodeId,
      snapshotId: assembled.snapshot.snapshotId,
      profile: providerProfile,
      requestKind: "conversation",
      preview: assembled.actualPreview,
      expectedAuthorizationRevision: 1,
      expectedBudgetRevision: 1,
      availability: { gateId: availability.gateId, revision: 1 },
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
      otherOwnerId: other.id,
      threadId: thread.id,
      sourceId: human.messageId,
      sourceText: content,
      service,
      currentModel: model,
      workerId,
      personalPreference,
      memoryFixture,
      acquired,
      loaded,
      assembled,
      wire,
      fetch,
      requests,
      boundary,
      providerProfile,
      scopeKeyDigest,
      operationService,
      registered: registered.receipt,
      providerService,
      availability,
      attemptService,
      semantic,
      authorityInput,
      authorizationIdentity: () => authorizationIdentity,
      authorizationCalls: () => authorizationCalls,
      beginInput,
    };
  }

  function identityForFixture(
    fixture: Awaited<ReturnType<typeof createPersonalDispatchFixture>>,
  ): ConversationRuntimeAuthorizeIdentity {
    return {
      operationId: fixture.acquired.turn.operationId,
      graphId: fixture.registered.graphId,
      nodeId: fixture.registered.firstNode.nodeId,
      scopeKeyDigest: fixture.scopeKeyDigest,
      snapshotId: fixture.assembled.snapshot.snapshotId,
      requestDigest: fixture.registered.firstNode.binding.requestDigest,
      profileDigest: fixture.providerProfile.digest,
      expectedAuthorizationRevision: 1,
    };
  }

  async function readOperation(fixture: {
    fixtureNamespace: string;
    acquired: Awaited<
      ReturnType<typeof createPersonalDispatchFixture>
    >["acquired"];
  }) {
    const [operation] = await connection.database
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
            fixture.acquired.turn.operationId,
          ),
        ),
      );
    return operation;
  }

  async function readAttemptEvents(fixture: {
    fixtureNamespace: string;
    acquired: Awaited<
      ReturnType<typeof createPersonalDispatchFixture>
    >["acquired"];
  }) {
    return connection.database
      .select()
      .from(providerRuntimeAttemptEvents)
      .where(
        eq(
          providerRuntimeAttemptEvents.fixtureNamespace,
          fixture.fixtureNamespace,
        ),
      );
  }

  it("captures owner-approved Memory with preferences at the first v3 B1", async () => {
    const fixture = await createPersonalDispatchFixture("memory-first-b1", {
      runtimeRevision: privateRuntimeMemoryFeatureRevision,
      includePreference: true,
      includeMemory: true,
    });
    expect(fixture.memoryFixture).not.toBeNull();
    expect(fixture.personalPreference).not.toBeNull();
    expect(fixture.assembled.conversation.scope.memoryProjections).toHaveLength(
      1,
    );
    expect(fixture.assembled.snapshot.blocks.memories).toEqual(
      fixture.assembled.conversation.scope.memoryProjections,
    );
    expect(fixture.assembled.snapshot.blocks.memories[0]).toMatchObject({
      id: fixture.memoryFixture?.memory.id,
      version: fixture.memoryFixture?.memory.version,
      ownerId: fixture.ownerId,
      exactText: fixture.memoryFixture?.memory.exactText,
      status: "owner_approved",
    });

    const issued = await fixture.attemptService.beginDispatch(
      fixture.beginInput,
    );
    expect(fixture.authorizationCalls()).toBe(1);
    expect(issued.status).toBe("issued");
    if (issued.status !== "issued") return;

    const [runAfterIssue] = await connection.database
      .select({ inputManifestHash: privateModelRuns.inputManifestHash })
      .from(privateModelRuns)
      .where(
        and(
          eq(privateModelRuns.fixtureNamespace, fixture.fixtureNamespace),
          eq(privateModelRuns.id, fixture.acquired.turn.operationId),
        ),
      )
      .limit(1);
    expect(runAfterIssue?.inputManifestHash).toBe(
      fixture.assembled.snapshot.manifestDigest,
    );
    const preferenceRows = await connection.database
      .select()
      .from(personalContextModelDependencies)
      .where(
        eq(
          personalContextModelDependencies.runId,
          fixture.acquired.turn.operationId,
        ),
      );
    expect(preferenceRows).toMatchObject([
      {
        itemId: fixture.personalPreference?.item.id,
        itemVersion: fixture.personalPreference?.item.version,
        fixtureNamespace: fixture.fixtureNamespace,
        ownerUserId: fixture.ownerId,
      },
    ]);
    const memoryRows = await connection.database
      .select()
      .from(privateModelMemoryDependencies)
      .where(
        eq(
          privateModelMemoryDependencies.runId,
          fixture.acquired.turn.operationId,
        ),
      );
    expect(memoryRows).toEqual([
      {
        runId: fixture.acquired.turn.operationId,
        itemId: fixture.memoryFixture?.memory.id,
        itemVersion: fixture.memoryFixture?.memory.version,
        fixtureNamespace: fixture.fixtureNamespace,
      },
    ]);
    expect(await readOperation(fixture)).toMatchObject({
      state: "effect_pending",
    });
    expect(fixture.fetch).not.toHaveBeenCalled();
  });

  it("captures and matches an explicit empty v3 Memory set without retargeting", async () => {
    const fixture = await createPersonalDispatchFixture("memory-empty-match", {
      runtimeRevision: privateRuntimeMemoryFeatureRevision,
      includePreference: true,
    });
    expect(fixture.assembled.conversation.scope.memoryProjections).toEqual([]);
    expect(fixture.assembled.snapshot.blocks.memories).toEqual([]);

    const issued = await fixture.attemptService.beginDispatch(
      fixture.beginInput,
    );
    expect(issued.status).toBe("issued");
    if (issued.status !== "issued") return;
    const [runAfterIssue] = await connection.database
      .select({
        startedAt: privateModelRuns.startedAt,
        inputManifestHash: privateModelRuns.inputManifestHash,
      })
      .from(privateModelRuns)
      .where(
        and(
          eq(privateModelRuns.fixtureNamespace, fixture.fixtureNamespace),
          eq(privateModelRuns.id, fixture.acquired.turn.operationId),
        ),
      )
      .limit(1);
    expect(runAfterIssue?.inputManifestHash).toBe(
      fixture.assembled.snapshot.manifestDigest,
    );
    expect(runAfterIssue?.startedAt).toBeInstanceOf(Date);

    const initialRows = await connection.database
      .select()
      .from(privateModelMemoryDependencies)
      .where(
        eq(
          privateModelMemoryDependencies.runId,
          fixture.acquired.turn.operationId,
        ),
      );
    expect(initialRows).toEqual([]);
    const emptyMatch = await connection.database.transaction((transaction) =>
      captureOrMatchPrivateRuntimeMemoryDependenciesUsing(transaction, {
        fixtureNamespace: fixture.fixtureNamespace,
        ownerUserId: fixture.ownerId,
        threadId: fixture.threadId,
        operationId: fixture.acquired.turn.operationId,
        startedAt: runAfterIssue?.startedAt ?? null,
        capture: false,
        memoryProjections: [],
      }),
    );
    expect(emptyMatch).toEqual({ status: "matched" });

    const laterMemory = await createActive107MemoryFixture(
      connection,
      connection,
      fixture.fixtureNamespace,
    );
    expect(laterMemory.harness.maya.id).toBe(fixture.ownerId);
    const addedProjection = await loadPrivateRuntimeEffectiveMemoryProjection(
      connection.database,
      {
        fixtureNamespace: fixture.fixtureNamespace,
        ownerUserId: fixture.ownerId,
        threadId: fixture.threadId,
        expectedContinuityEpoch: fixture.acquired.turn.epoch,
        maxSourceRows: 10,
      },
    );
    expect(addedProjection.status).toBe("allowed");
    if (addedProjection.status !== "allowed") {
      throw new Error("Expected the later approved Memory projection.");
    }
    expect(addedProjection.memoryProjections).toHaveLength(1);
    const stillEmpty = await connection.database.transaction((transaction) =>
      captureOrMatchPrivateRuntimeMemoryDependenciesUsing(transaction, {
        fixtureNamespace: fixture.fixtureNamespace,
        ownerUserId: fixture.ownerId,
        threadId: fixture.threadId,
        operationId: fixture.acquired.turn.operationId,
        startedAt: runAfterIssue?.startedAt ?? null,
        capture: false,
        memoryProjections: [],
      }),
    );
    expect(stillEmpty).toEqual({ status: "matched" });
    const retargeted = await connection.database.transaction((transaction) =>
      captureOrMatchPrivateRuntimeMemoryDependenciesUsing(transaction, {
        fixtureNamespace: fixture.fixtureNamespace,
        ownerUserId: fixture.ownerId,
        threadId: fixture.threadId,
        operationId: fixture.acquired.turn.operationId,
        startedAt: runAfterIssue?.startedAt ?? null,
        capture: false,
        memoryProjections: addedProjection.memoryProjections,
      }),
    );
    expect(retargeted).toEqual({ status: "changed" });

    const replay = await fixture.attemptService.beginDispatch(
      fixture.beginInput,
    );
    expect(replay.status).toBe("replayed");
    expect(fixture.authorizationCalls()).toBe(1);
    expect(fixture.fetch).not.toHaveBeenCalled();
    expect(
      await connection.database
        .select()
        .from(privateModelMemoryDependencies)
        .where(
          eq(
            privateModelMemoryDependencies.runId,
            fixture.acquired.turn.operationId,
          ),
        ),
    ).toEqual(initialRows);
  });

  it("rejects a v3 Memory B1 after real withdrawal without persisting a run", async () => {
    const fixture = await createPersonalDispatchFixture(
      "memory-withdraw-before-b1",
      {
        runtimeRevision: privateRuntimeMemoryFeatureRevision,
        includeMemory: true,
      },
    );
    const memoryFixture = fixture.memoryFixture;
    if (!memoryFixture) throw new Error("Expected approved Memory fixture.");
    expect(fixture.assembled.snapshot.blocks.memories).toHaveLength(1);

    const withdrawal = await memoryFixture.learning.withdraw(
      fixture.ownerId,
      memoryFixture.harness.caseId,
      memoryFixture.memory.id,
      {
        expectedMemoryVersion: memoryFixture.memory.version,
        idempotencyKey: `dispatch_memory_withdraw_${randomUUID().replaceAll("-", "")}`,
      },
    );
    expect(withdrawal.learning.memory?.status).toBe("withdrawn");

    const denied = await fixture.attemptService.beginDispatch(
      fixture.beginInput,
    );
    expect(fixture.authorizationCalls()).toBe(1);
    expect(denied.status).toBe("denied");
    expect(await readOperation(fixture)).toMatchObject({ state: "preparing" });
    const [runAfter] = await connection.database
      .select({ inputManifestHash: privateModelRuns.inputManifestHash })
      .from(privateModelRuns)
      .where(
        and(
          eq(privateModelRuns.fixtureNamespace, fixture.fixtureNamespace),
          eq(privateModelRuns.id, fixture.acquired.turn.operationId),
        ),
      )
      .limit(1);
    expect(runAfter?.inputManifestHash).toBeNull();
    expect(
      await connection.database
        .select()
        .from(privateModelMemoryDependencies)
        .where(
          eq(
            privateModelMemoryDependencies.runId,
            fixture.acquired.turn.operationId,
          ),
        ),
    ).toEqual([]);
    expect(await readAttemptEvents(fixture)).toEqual([]);
    expect(fixture.fetch).not.toHaveBeenCalled();
  });

  it("atomically authorizes a real Personal source and sends one B1 attempt", async () => {
    const fixture = await createPersonalDispatchFixture("first-send");
    const issued = await fixture.attemptService.beginDispatch(
      fixture.beginInput,
    );
    expect(issued.status).toBe("issued");
    if (issued.status !== "issued") return;
    expect(fixture.authorizationCalls()).toBe(1);

    const [operationAfterIssue] = await connection.database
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
            fixture.acquired.turn.operationId,
          ),
        ),
      );
    const [runAfterIssue] = await connection.database
      .select({
        inputManifestHash: privateModelRuns.inputManifestHash,
      })
      .from(privateModelRuns)
      .where(
        and(
          eq(privateModelRuns.fixtureNamespace, fixture.fixtureNamespace),
          eq(privateModelRuns.id, fixture.acquired.turn.operationId),
        ),
      )
      .limit(1);
    const [head] = await connection.database
      .select()
      .from(privateRuntimeThreadHeads)
      .where(
        and(
          eq(
            privateRuntimeThreadHeads.fixtureNamespace,
            fixture.fixtureNamespace,
          ),
          eq(privateRuntimeThreadHeads.ownerUserId, fixture.ownerId),
          eq(privateRuntimeThreadHeads.threadId, fixture.threadId),
        ),
      );
    const [reservationAfterIssue] = await connection.database
      .select()
      .from(providerBudgetReservations)
      .where(
        eq(providerBudgetReservations.graphId, fixture.registered.graphId),
      );
    const [admissionEvent] = await connection.database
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
          eq(providerRuntimeAttemptEvents.sequence, 0),
        ),
      );

    expect(operationAfterIssue).toMatchObject({
      state: "effect_pending",
      workerId: fixture.workerId,
      fence: BigInt(fixture.acquired.turn.authority.fence),
    });
    expect(operationAfterIssue?.leaseExpiresAt).toBeInstanceOf(Date);
    expect(runAfterIssue?.inputManifestHash).toBe(
      fixture.assembled.snapshot.manifestDigest,
    );
    expect(runAfterIssue?.inputManifestHash).not.toBe(
      fixture.authorizationIdentity()?.requestDigest,
    );
    expect(head?.fence).toBe(operationAfterIssue?.fence);
    expect(admissionEvent).toMatchObject({
      sequence: 0,
      kind: "admission",
      payload: {
        operationId: fixture.acquired.turn.operationId,
        graphId: fixture.registered.graphId,
        nodeId: fixture.registered.firstNode.nodeId,
        snapshotId: fixture.assembled.snapshot.snapshotId,
        requestDigest: fixture.authorizationIdentity()?.requestDigest,
      },
    });
    expect(admissionEvent?.payload).toMatchObject({
      authorityProof: {
        operationId: fixture.acquired.turn.operationId,
        scopeKeyDigest: fixture.scopeKeyDigest,
        snapshotId: fixture.assembled.snapshot.snapshotId,
        executionFence: fixture.acquired.turn.authority.fence,
        leaseExpiresAt: operationAfterIssue?.leaseExpiresAt?.toISOString(),
      },
    });
    expect(admissionEvent?.payload.authorityProof).toMatchObject({
      authorityDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(fixture.assembled.snapshot.dependencies).toEqual(
      fixture.loaded.scope.dependencyRefs,
    );
    expect(fixture.assembled.snapshot.dependencies).toContainEqual(
      fixture.acquired.turn.trigger.source,
    );

    const duplicateCallback = await connection.database.transaction(
      (transaction) =>
        authorizePrivateRuntimeDispatchUsing(
          transaction,
          fixture.authorityInput,
          fixture.authorizationIdentity()!,
        ),
    );
    expect(duplicateCallback).toEqual({ status: "denied" });
    expect(fixture.authorizationCalls()).toBe(1);
    expect(await readOperation(fixture)).toMatchObject({
      state: "effect_pending",
    });
    const [runAfterDuplicateCallback] = await connection.database
      .select({ inputManifestHash: privateModelRuns.inputManifestHash })
      .from(privateModelRuns)
      .where(
        and(
          eq(privateModelRuns.fixtureNamespace, fixture.fixtureNamespace),
          eq(privateModelRuns.id, fixture.acquired.turn.operationId),
        ),
      )
      .limit(1);
    expect(runAfterDuplicateCallback?.inputManifestHash).toBe(
      fixture.assembled.snapshot.manifestDigest,
    );
    expect(
      (await readAttemptEvents(fixture)).map(({ sequence }) => sequence),
    ).toEqual([0]);

    let durableFinish: Awaited<ReturnType<typeof issued.finish>> | undefined;
    let terminalWasVisibleBeforeAccept = false;
    const loopResult = await runOpenClawConversationTurn({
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
      onProviderOutcome: async (providerOutcome) => {
        const finish = await issued.finish(providerOutcome);
        durableFinish = finish;
        if (finish.status !== "recorded" && finish.status !== "replayed") {
          return { status: "stopped" };
        }
        const terminal = finish.receipt.firstTerminal;
        const [persistedTerminal] = await connection.database
          .select({ eventDigest: providerRuntimeAttemptEvents.eventDigest })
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
        terminalWasVisibleBeforeAccept =
          finish.disposition === "first_terminal" &&
          finish.event.sequence === 1 &&
          finish.event.kind === "result" &&
          terminal?.sequence === finish.event.sequence &&
          terminal.eventDigest === finish.event.eventDigest &&
          persistedTerminal?.eventDigest === finish.event.eventDigest;
        return {
          status: terminalWasVisibleBeforeAccept ? "accepted" : "stopped",
        };
      },
    });
    expect(loopResult.providerOutcomeKind).toBe("reply");
    expect(loopResult.nativeReplyCandidate).toMatchObject({
      operationId: fixture.acquired.turn.operationId,
      snapshotId: fixture.assembled.snapshot.snapshotId,
      attemptId: issued.receipt.admission.attemptId,
      text: "A synthetic private reply.",
    });
    expect(loopResult.observations).toHaveLength(1);
    expect(loopResult.observations[0]).toMatchObject({
      operationId: fixture.acquired.turn.operationId,
      snapshotId: fixture.assembled.snapshot.snapshotId,
      attemptId: issued.receipt.admission.attemptId,
      usage: { inputTokens: null, outputTokens: null, final: false },
    });
    expect(loopResult.core).toMatchObject({
      status: "completed",
      providerCallCount: 1,
      assistantText: "A synthetic private reply.",
      stopReason: null,
    });
    expect(terminalWasVisibleBeforeAccept).toBe(true);
    expect(fixture.fetch).toHaveBeenCalledTimes(1);
    expect(fixture.requests).toEqual([
      {
        body: fixture.assembled.actualPreview.serializedRequest,
        clientRequestId: issued.receipt.admission.clientRequestId,
      },
    ]);

    expect(durableFinish).toMatchObject({
      status: "recorded",
      disposition: "first_terminal",
      event: { sequence: 1, kind: "result" },
      receipt: {
        nativeState: {
          providerOutcome: "runtime_known",
          validationOutcome: "validated",
          publicationOutcome: "withheld",
        },
      },
    });
    const events = (await readAttemptEvents(fixture)).filter(
      ({ attemptId }) => attemptId === issued.receipt.admission.attemptId,
    );
    expect(events.map((event) => event.sequence).sort()).toEqual([0, 1]);
    expect(
      JSON.stringify(events.find((event) => event.sequence === 1)?.payload),
    ).not.toContain(fixture.sourceText);
    expect(
      JSON.stringify(events.find((event) => event.sequence === 1)?.payload),
    ).not.toContain("A synthetic private reply.");
    const [reservationAfterFinish] = await connection.database
      .select()
      .from(providerBudgetReservations)
      .where(
        eq(providerBudgetReservations.graphId, fixture.registered.graphId),
      );
    expect(reservationAfterFinish).toMatchObject({
      revision: reservationAfterIssue?.revision,
      committedInputTokens: reservationAfterIssue?.committedInputTokens,
      committedOutputTokens: reservationAfterIssue?.committedOutputTokens,
      committedNanoUsd: reservationAfterIssue?.committedNanoUsd,
      reservedInputTokens: reservationAfterIssue?.reservedInputTokens,
      reservedOutputTokens: reservationAfterIssue?.reservedOutputTokens,
      reservedNanoUsd: reservationAfterIssue?.reservedNanoUsd,
    });
    expect(fixture.fetch).toHaveBeenCalledTimes(1);

    const replay = await fixture.attemptService.beginDispatch({
      ...fixture.beginInput,
      expectedBudgetRevision: 2,
    });
    expect(replay.status).toBe("replayed");
    expect(fixture.authorizationCalls()).toBe(1);
    expect(fixture.fetch).toHaveBeenCalledTimes(1);
  });

  it("denies mismatched owner, worker, fence, and snapshot dependencies without marking effect", async () => {
    const fixture = await createPersonalDispatchFixture("identity-denials");
    const identity = identityForFixture(fixture);

    const crossOwnerTurn = structuredClone(fixture.authorityInput.turn);
    crossOwnerTurn.actorId = fixture.otherOwnerId;
    crossOwnerTurn.participants = [fixture.otherOwnerId];
    crossOwnerTurn.trigger.source.author.actorId = fixture.otherOwnerId;
    const crossOwnerScope = structuredClone(fixture.authorityInput.scope);
    crossOwnerScope.audience = [fixture.otherOwnerId];
    const crossOwnerInput = {
      ...fixture.authorityInput,
      principalId: fixture.otherOwnerId,
      turn: crossOwnerTurn,
      scope: crossOwnerScope,
    };
    const crossOwnerIdentity = {
      ...identity,
      scopeKeyDigest: privateRuntimeProviderScopeKeyDigest({
        fixtureNamespace: fixture.fixtureNamespace,
        principalId: fixture.otherOwnerId,
        threadId: crossOwnerTurn.threadId,
        epoch: crossOwnerTurn.epoch,
      }),
    };
    const crossOwner = await connection.database.transaction((transaction) =>
      authorizePrivateRuntimeDispatchUsing(
        transaction,
        crossOwnerInput,
        crossOwnerIdentity,
      ),
    );

    const wrongWorker = await connection.database.transaction((transaction) =>
      authorizePrivateRuntimeDispatchUsing(
        transaction,
        { ...fixture.authorityInput, workerId: "another-worker" },
        identity,
      ),
    );

    const wrongGraph = await connection.database.transaction((transaction) =>
      authorizePrivateRuntimeDispatchUsing(
        transaction,
        fixture.authorityInput,
        { ...identity, graphId: randomUUID() },
      ),
    );

    const wrongFenceTurn = structuredClone(fixture.authorityInput.turn);
    wrongFenceTurn.authority.fence = "999999";
    const wrongFence = await connection.database.transaction((transaction) =>
      authorizePrivateRuntimeDispatchUsing(
        transaction,
        { ...fixture.authorityInput, turn: wrongFenceTurn },
        identity,
      ),
    );

    const wrongDependenciesSnapshot = structuredClone(
      fixture.authorityInput.snapshot,
    );
    wrongDependenciesSnapshot.dependencies = [];
    const wrongDependencies = await connection.database.transaction(
      (transaction) =>
        authorizePrivateRuntimeDispatchUsing(
          transaction,
          {
            ...fixture.authorityInput,
            snapshot: wrongDependenciesSnapshot,
          },
          identity,
        ),
    );

    expect(crossOwner).toEqual({ status: "denied" });
    expect(wrongWorker).toEqual({ status: "denied" });
    expect(wrongGraph).toEqual({ status: "denied" });
    expect(wrongFence).toEqual({ status: "denied" });
    expect(wrongDependencies).toEqual({ status: "denied" });
    expect(await readOperation(fixture)).toMatchObject({ state: "preparing" });
    expect(await readAttemptEvents(fixture)).toHaveLength(0);
  });

  it("denies dispatch after a human source withdrawal", async () => {
    const fixture = await createPersonalDispatchFixture("withdrawn-source");
    const message = fixture.currentModel.messages.find(
      ({ id }) => id === fixture.sourceId,
    );
    if (!message) throw new Error("Expected the current human trigger.");

    await fixture.service.withdrawMessageFutureUse(
      fixture.ownerId,
      message.id,
      {
        effectPreviewVersion: privateFutureUseWithdrawalEffectPreviewVersion,
        expectedThreadId: fixture.threadId,
        expectedMessageVersion: message.version,
        expectedFutureModelUseState: "eligible",
        expectedFutureModelUseVersion: message.futureModelUseVersion,
        expectedEligibilityEpoch:
          fixture.currentModel.authority.eligibilityEpoch,
      },
      `dispatch_withdraw_${randomUUID()}`,
    );

    const result = await connection.database.transaction((transaction) =>
      authorizePrivateRuntimeDispatchUsing(
        transaction,
        fixture.authorityInput,
        identityForFixture(fixture),
      ),
    );
    expect(result).toEqual({ status: "denied" });
    expect(await readOperation(fixture)).not.toMatchObject({
      state: "effect_pending",
    });
    expect(await readAttemptEvents(fixture)).toHaveLength(0);
  });

  it("denies dispatch after continuity reset", async () => {
    const fixture = await createPersonalDispatchFixture("reset-continuity");
    await fixture.service.resetContinuity(
      fixture.ownerId,
      fixture.threadId,
      {
        effectPreviewVersion: privateResetContinuityPreviewVersion,
        expectedThreadVersion: fixture.currentModel.thread.version,
        expectedContinuityEpoch: fixture.currentModel.authority.continuityEpoch,
        expectedEligibilityEpoch:
          fixture.currentModel.authority.eligibilityEpoch,
      },
      `dispatch_reset_${randomUUID()}`,
    );

    const result = await connection.database.transaction((transaction) =>
      authorizePrivateRuntimeDispatchUsing(
        transaction,
        fixture.authorityInput,
        identityForFixture(fixture),
      ),
    );
    expect(result).toEqual({ status: "denied" });
    expect(await readOperation(fixture)).not.toMatchObject({
      state: "effect_pending",
    });
    expect(await readAttemptEvents(fixture)).toHaveLength(0);
  });

  it("denies an expired preparing lease without creating an admission event", async () => {
    const fixture = await createPersonalDispatchFixture("expired-lease");
    await connection.database
      .update(privateRuntimeOperations)
      .set({ leaseExpiresAt: new Date("2000-01-01T00:00:00.000Z") })
      .where(
        and(
          eq(
            privateRuntimeOperations.fixtureNamespace,
            fixture.fixtureNamespace,
          ),
          eq(
            privateRuntimeOperations.operationId,
            fixture.acquired.turn.operationId,
          ),
        ),
      );

    const result = await connection.database.transaction((transaction) =>
      authorizePrivateRuntimeDispatchUsing(
        transaction,
        fixture.authorityInput,
        identityForFixture(fixture),
      ),
    );
    expect(result).toEqual({ status: "denied" });
    expect(await readOperation(fixture)).toMatchObject({ state: "preparing" });
    expect(await readAttemptEvents(fixture)).toHaveLength(0);
  });

  it.each([
    {
      runtimeRevision: privateRuntimePreferenceFeatureRevision,
      includeMemory: false,
    },
    {
      runtimeRevision: privateRuntimeMemoryFeatureRevision,
      includeMemory: true,
    },
  ])(
    "rolls back the effect marker when a later B1 gate rejects ($runtimeRevision)",
    async ({ runtimeRevision, includeMemory }) => {
      const fixture = await createPersonalDispatchFixture(
        `later-gate-denial-${runtimeRevision}`,
        {
          runtimeRevision,
          includePreference: true,
          includeMemory,
        },
      );
      expect(fixture.personalPreference).not.toBeNull();
      expect(fixture.memoryFixture !== null).toBe(includeMemory);
      const [runBefore] = await connection.database
        .select({ inputManifestHash: privateModelRuns.inputManifestHash })
        .from(privateModelRuns)
        .where(
          and(
            eq(privateModelRuns.fixtureNamespace, fixture.fixtureNamespace),
            eq(privateModelRuns.id, fixture.acquired.turn.operationId),
          ),
        )
        .limit(1);
      expect(runBefore?.inputManifestHash).toBeNull();
      const dependenciesBefore = await connection.database
        .select()
        .from(personalContextModelDependencies)
        .where(
          eq(
            personalContextModelDependencies.runId,
            fixture.acquired.turn.operationId,
          ),
        );
      expect(dependenciesBefore).toEqual([]);
      const memoryDependenciesBefore = await connection.database
        .select()
        .from(privateModelMemoryDependencies)
        .where(
          eq(
            privateModelMemoryDependencies.runId,
            fixture.acquired.turn.operationId,
          ),
        );
      expect(memoryDependenciesBefore).toEqual([]);
      await fixture.providerService.transitionAvailabilityGate({
        gateId: fixture.availability.gateId,
        expectedRevision: fixture.availability.revision,
        nextState: "blocked",
        notBefore: null,
        reasonCode: "synthetic_gate_blocked_after_registration",
        decisionDigest: digest(
          `dispatch-blocked-gate:${fixture.fixtureNamespace}`,
        ),
      });
      let authorizationStatus: "authorized" | "denied" | "unavailable" | null =
        null;
      let dependenciesDuringAuthorization: typeof dependenciesBefore = [];
      let memoryDependenciesDuringAuthorization: typeof memoryDependenciesBefore =
        [];
      const observeAuthorization: ConversationRuntimeBeginDispatchInput["authorizeWithin"] =
        async (transaction, identity) => {
          const authorization = await fixture.beginInput.authorizeWithin(
            transaction,
            identity,
          );
          authorizationStatus = authorization.status;
          if (authorization.status === "authorized") {
            dependenciesDuringAuthorization = await transaction
              .select()
              .from(personalContextModelDependencies)
              .where(
                eq(
                  personalContextModelDependencies.runId,
                  fixture.acquired.turn.operationId,
                ),
              );
            memoryDependenciesDuringAuthorization = await transaction
              .select()
              .from(privateModelMemoryDependencies)
              .where(
                eq(
                  privateModelMemoryDependencies.runId,
                  fixture.acquired.turn.operationId,
                ),
              );
          }
          return authorization;
        };
      const result = await fixture.attemptService.beginDispatch({
        ...fixture.beginInput,
        authorizeWithin: observeAuthorization,
      });
      expect(result.status).toBe("denied");
      expect(fixture.authorizationCalls()).toBe(1);
      expect(authorizationStatus).toBe("authorized");
      expect(dependenciesDuringAuthorization).toHaveLength(1);
      expect(dependenciesDuringAuthorization[0]).toMatchObject({
        fixtureNamespace: fixture.fixtureNamespace,
        ownerUserId: fixture.ownerId,
        itemId: fixture.personalPreference?.item.id,
        itemVersion: fixture.personalPreference?.item.version,
        purpose: "private_companion_response_presentation",
        policyVersion: "personal_context_delivery_v1",
        ordinal: 0,
      });
      expect(memoryDependenciesDuringAuthorization).toEqual(
        fixture.memoryFixture
          ? [
              {
                runId: fixture.acquired.turn.operationId,
                itemId: fixture.memoryFixture.memory.id,
                itemVersion: fixture.memoryFixture.memory.version,
                fixtureNamespace: fixture.fixtureNamespace,
              },
            ]
          : [],
      );
      expect(await readOperation(fixture)).toMatchObject({
        state: "preparing",
      });
      const [runAfter] = await connection.database
        .select({ inputManifestHash: privateModelRuns.inputManifestHash })
        .from(privateModelRuns)
        .where(
          and(
            eq(privateModelRuns.fixtureNamespace, fixture.fixtureNamespace),
            eq(privateModelRuns.id, fixture.acquired.turn.operationId),
          ),
        )
        .limit(1);
      expect(runAfter).toEqual(runBefore);
      expect(
        await connection.database
          .select()
          .from(personalContextModelDependencies)
          .where(
            eq(
              personalContextModelDependencies.runId,
              fixture.acquired.turn.operationId,
            ),
          ),
      ).toEqual(dependenciesBefore);
      expect(
        await connection.database
          .select()
          .from(privateModelMemoryDependencies)
          .where(
            eq(
              privateModelMemoryDependencies.runId,
              fixture.acquired.turn.operationId,
            ),
          ),
      ).toEqual(memoryDependenciesBefore);
      expect(await readAttemptEvents(fixture)).toHaveLength(0);
      expect(fixture.fetch).not.toHaveBeenCalled();
    },
  );
});
