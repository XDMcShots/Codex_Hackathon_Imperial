import { createHash, randomUUID } from "node:crypto";

import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { parseDemoSessionEnvironment } from "@/server/config/demo-session-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import {
  providerBudgetReservations,
  providerExposureAttempts,
  providerNodeBudgetTruth,
  providerOperationAuthorizationFences,
  providerOperationAvailabilityBindings,
  providerOperationGraphs,
  providerOperationNodes,
  providerOperationSemanticBindings,
} from "@/server/data/schema/provider-operation";
import {
  providerRuntimeGraphBindings,
  providerRuntimeNodeBindings,
} from "@/server/data/schema/provider-runtime";
import { createDeterministicProviderFakeTransport } from "@/server/ai/provider-control/deterministic-provider-fake-transport";
import { buildConversationResponseRequest } from "@/server/ai/conversation-runtime/openai-wire";
import {
  createInitialConversationRequestPreview,
  type ProviderRequestPreview,
} from "@/server/ai/conversation-runtime/openai-conversation-replay";
import { buildOpenAISummaryResponseRequest } from "@/server/ai/conversation-runtime/openai-summary-wire";
import { sharedCaseBriefMaintenanceResponseFormatName } from "@/server/ai/conversation-runtime/contracts/context";
import { createSharedCaseBriefMaintenanceProposal } from "@/server/ai/conversation-runtime/shared-case-brief-maintenance-proposal";
import { buildSharedCaseBriefMaintenanceResponseRequest } from "@/server/ai/conversation-runtime/shared-case-brief-maintenance-wire";
import { freezeConversationRuntimeProviderProfile } from "@/server/ai/conversation-runtime/provider-request-binding";
import type { ConversationRuntimeOperationRegistrationInput } from "@/server/ai/conversation-runtime/contracts/operation-registration";
import { personalWireInput } from "../fixtures/conversation-runtime/wire";
import {
  createConversationRuntimeOperationService,
  loadConversationRuntimeNodeUsing,
} from "@/server/runtime/conversation-runtime-operation-service";
import {
  createProviderOperationService,
  type ProviderOperationGraphRegistration,
} from "@/server/runtime/provider-operation-service";
import {
  createHardenedOpenAIResponsesRawBoundary,
  hardenedOpenAISDKVersion,
} from "@/server/ai/openai/hardened-openai-responses-boundary";

const syntheticApiKey = "synthetic-runtime-registration-canary-key";

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function makeBoundary() {
  const fetch = vi.fn<typeof globalThis.fetch>();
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
  return { boundary, fetch };
}

function registrationInput(
  operationId: ConversationRuntimeOperationRegistrationInput["operationId"] = randomUUID(),
  options: Readonly<{
    purpose?: "reply" | "compaction" | "case_maintenance";
    runPolicyRevision?: string;
    humanMessageText?: string;
    maintenanceSourceText?: string;
  }> = {},
): Readonly<{
  input: ConversationRuntimeOperationRegistrationInput;
  fetch: ReturnType<typeof makeBoundary>["fetch"];
}> {
  const wire = personalWireInput();
  const { boundary, fetch } = makeBoundary();
  const purpose = options.purpose ?? "reply";
  const requestKind =
    purpose === "reply"
      ? "conversation"
      : purpose === "compaction"
        ? "summary"
        : "case_maintenance";
  const modelProfile =
    purpose === "case_maintenance"
      ? {
          ...wire.profile,
          responseFormat: sharedCaseBriefMaintenanceResponseFormatName,
        }
      : wire.profile;
  const requestInput =
    requestKind === "conversation" && options.humanMessageText !== undefined
      ? {
          ...wire,
          snapshot: {
            ...wire.snapshot,
            messages: wire.snapshot.messages.map((message) =>
              message.role === "user"
                ? { ...message, content: options.humanMessageText! }
                : message,
            ),
          },
        }
      : wire;
  let preview: ProviderRequestPreview;
  if (requestKind === "conversation") {
    preview = createInitialConversationRequestPreview(
      buildConversationResponseRequest(requestInput),
    );
  } else if (requestKind === "summary") {
    const request = buildOpenAISummaryResponseRequest(
      {
        systemPrompt: "Summarize this source without adding facts.",
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: "Synthetic source for registration." },
            ],
            timestamp: 1_794_199_200_000,
          },
        ],
      },
      wire.profile,
      13,
      "synthetic-registration-summary-safety-id",
    );
    preview = {
      schemaVersion: "provider_request_preview/1",
      serializedRequest: JSON.stringify(request),
      priorObservations: [],
    };
  } else {
    const threadId = `maintenance-thread-${operationId}`;
    const plan = createSharedCaseBriefMaintenanceProposal({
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
            text:
              options.maintenanceSourceText ??
              "The review is planned for the next scheduled check.",
          },
        ],
        caseBrief: null,
      },
      newIssueId: operationId,
    });
    if (plan.status !== "ready") {
      throw new Error(`expected a ready maintenance fixture: ${plan.status}`);
    }
    const request = buildSharedCaseBriefMaintenanceResponseRequest(
      plan,
      modelProfile,
      `synthetic-maintenance-safety-${operationId}`,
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
    boundaryVersion: boundary.version,
    modelProfile,
    allowedReturnedModels: [modelProfile.requestedModel],
    costPolicyRef: {
      revision: "synthetic-runtime-cost-policy-v1",
      digest: "c".repeat(64),
    },
  });
  const maxOutputTokens =
    requestKind === "summary" ? 13 : modelProfile.maxOutputTokens;

  return {
    fetch,
    input: {
      operationId,
      scopeKeyDigest: digest(`scope:${operationId}`),
      runtimeRevision: "runtime-registration-test-v1",
      authorization: {
        state: "authorized",
        revision: 1,
        decisionDigest: digest(`authorization:${operationId}`),
      },
      runPolicy: {
        schemaVersion: "ecr_runtime_run_policy/1",
        revision: options.runPolicyRevision ?? "run-policy-v1",
        maxProviderAttempts: purpose === "case_maintenance" ? 1 : 2,
        deadlineAt: "2027-01-01T00:00:00Z",
        approvedProfileDigests: [profile.digest],
      },
      reservation: {
        inputTokens: 5_000,
        outputTokens: 1_000,
        nanoUsd: 100_000,
      },
      firstNode: {
        logicalNodeKey: "first-response",
        snapshotId: `snapshot-${operationId}`,
        purpose,
        profile,
        requestKind,
        preview,
        boundary,
        worstCase: {
          inputTokens: 500,
          outputTokens: maxOutputTokens,
          nanoUsd: 50_000,
        },
      },
    } satisfies ConversationRuntimeOperationRegistrationInput,
  };
}

function legacyGraph(
  operationId: ProviderOperationGraphRegistration["operationId"] = randomUUID(),
): ProviderOperationGraphRegistration {
  const graphId = randomUUID();
  const nodeId = randomUUID();
  return {
    graphId,
    operationId,
    taskId: "AI-PRI-CONVERSE-001",
    inputProfileId: "private_conversation_v3",
    scopeKeyDigest: digest(`legacy-scope:${operationId}`),
    authorization: {
      state: "authorized",
      revision: 1,
      decisionDigest: digest(`legacy-authorization:${operationId}`),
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
        projectionHash: digest(`legacy-projection:${operationId}`),
        worstCaseInputTokens: 1_000,
        worstCaseOutputTokens: 500,
        worstCaseNanoUsd: 50_000,
        predecessorNodeId: null,
        allowedPredecessorOutcome: null,
        branchGroupKey: null,
      },
    ],
    branches: [],
  };
}

describe("conversation runtime operation registration", () => {
  let connection: DatabaseConnection;
  const environment = parseDemoSessionEnvironment(process.env);

  beforeAll(() => {
    connection = createDatabaseConnection(environment);
  });

  afterAll(async () => {
    await connection.close();
  });

  function namespace(label: string) {
    return `${environment.DEMO_FIXTURE_NAMESPACE}-runtime-registration-${label}-${randomUUID()}`;
  }

  function service(
    fixtureNamespace: string,
    database = connection.database,
    createId?: () => string,
  ) {
    return createConversationRuntimeOperationService({
      database,
      fixtureNamespace,
      ...(createId ? { createId } : {}),
    });
  }

  it("registers a Personal reply with one graph, reservation, node and immutable bindings", async () => {
    const fixtureNamespace = namespace("reply");
    const fixture = registrationInput();
    const result = await service(fixtureNamespace).register(fixture.input);
    expect(result.status).toBe("registered");
    if (result.status !== "registered") return;

    const read = await service(fixtureNamespace).read({
      operationId: fixture.input.operationId,
    });
    expect(read).toMatchObject({ status: "found", receipt: result.receipt });
    expect(fixture.fetch).not.toHaveBeenCalled();

    const [graph] = await connection.database
      .select()
      .from(providerOperationGraphs)
      .where(eq(providerOperationGraphs.graphId, result.receipt.graphId));
    const [reservation] = await connection.database
      .select()
      .from(providerBudgetReservations)
      .where(eq(providerBudgetReservations.graphId, result.receipt.graphId));
    const [node] = await connection.database
      .select()
      .from(providerOperationNodes)
      .where(eq(providerOperationNodes.graphId, result.receipt.graphId));
    const [graphBinding] = await connection.database
      .select()
      .from(providerRuntimeGraphBindings)
      .where(eq(providerRuntimeGraphBindings.graphId, result.receipt.graphId));
    const [nodeBinding] = await connection.database
      .select()
      .from(providerRuntimeNodeBindings)
      .where(eq(providerRuntimeNodeBindings.graphId, result.receipt.graphId));
    const attempts = await connection.database
      .select()
      .from(providerExposureAttempts)
      .where(eq(providerExposureAttempts.graphId, result.receipt.graphId));
    const availability = await connection.database
      .select()
      .from(providerOperationAvailabilityBindings)
      .where(
        eq(
          providerOperationAvailabilityBindings.graphId,
          result.receipt.graphId,
        ),
      );
    const semantics = await connection.database
      .select()
      .from(providerOperationSemanticBindings)
      .where(
        eq(providerOperationSemanticBindings.graphId, result.receipt.graphId),
      );
    const nodeBudgets = await connection.database
      .select()
      .from(providerNodeBudgetTruth)
      .where(eq(providerNodeBudgetTruth.graphId, result.receipt.graphId));

    expect(graph).toMatchObject({
      taskId: "AI-CHAT-RUNTIME-001",
      inputProfileId: "conversation_runtime_v1",
    });
    expect(reservation).toMatchObject({
      state: "reserved",
      revision: 1,
      committedInputTokens: 0,
      committedOutputTokens: 0,
      committedNanoUsd: 0,
    });
    expect(node).toMatchObject({
      endpointClass: "responses",
      purpose: "generation",
      projectionHash: result.receipt.firstNode.binding.requestDigest,
      predecessorNodeId: null,
      allowedPredecessorOutcome: null,
      branchGroupKey: null,
    });
    expect(graphBinding?.runPolicy).toMatchObject({
      schemaVersion: "ecr_runtime_run_policy/1",
    });
    expect(nodeBinding).toMatchObject({ ordinal: 1, purpose: "reply" });
    expect(attempts).toHaveLength(0);
    expect(availability).toHaveLength(0);
    expect(semantics).toHaveLength(0);
    expect(nodeBudgets).toHaveLength(0);
    expect(JSON.stringify(nodeBinding)).not.toContain(
      "I already tried the first suggestion.",
    );
    expect(JSON.stringify(nodeBinding)).not.toContain(
      "raw-thinking-canary-not-for-wire",
    );
    expect(JSON.stringify(nodeBinding)).not.toContain(syntheticApiKey);
  });

  it("maps compaction purpose and bounds its output ceiling by the profile", async () => {
    const fixtureNamespace = namespace("compaction");
    const fixture = registrationInput(randomUUID(), { purpose: "compaction" });
    const result = await service(fixtureNamespace).register(fixture.input);
    expect(result.status).toBe("registered");
    if (result.status !== "registered") return;

    const [node] = await connection.database
      .select()
      .from(providerOperationNodes)
      .where(eq(providerOperationNodes.graphId, result.receipt.graphId));
    const read = await service(fixtureNamespace).read({
      operationId: fixture.input.operationId,
    });
    expect(node?.purpose).toBe("compaction");
    expect(read).toMatchObject({ status: "found", receipt: result.receipt });
    expect(fixture.fetch).not.toHaveBeenCalled();
  });

  it("registers and replays one bounded Shared CaseBrief maintenance generation", async () => {
    const fixtureNamespace = namespace("case-maintenance");
    const operationId = randomUUID();
    const fixture = registrationInput(operationId, {
      purpose: "case_maintenance",
    });
    const created = await service(fixtureNamespace).register(fixture.input);
    expect(created.status).toBe("registered");
    if (created.status !== "registered") return;

    const independentConnection = createDatabaseConnection(environment);
    try {
      const read = await service(
        fixtureNamespace,
        independentConnection.database,
      ).read({ operationId });
      expect(read).toMatchObject({ status: "found", receipt: created.receipt });
      const nodeRead = await independentConnection.database.transaction(
        async (transaction) =>
          loadConversationRuntimeNodeUsing(
            transaction,
            fixtureNamespace,
            created.receipt,
            created.receipt.firstNode.nodeId,
          ),
      );
      expect(nodeRead).toMatchObject({
        status: "found",
        node: {
          ordinal: 1,
          purpose: "case_maintenance",
          binding: { requestKind: "case_maintenance" },
        },
      });
    } finally {
      await independentConnection.close();
    }

    const replay = await service(fixtureNamespace).register(fixture.input);
    expect(replay).toEqual({ status: "replayed", receipt: created.receipt });

    const changedSource = registrationInput(operationId, {
      purpose: "case_maintenance",
      maintenanceSourceText: "The review is planned after the next release.",
    });
    expect(
      await service(fixtureNamespace).register(changedSource.input),
    ).toEqual({ status: "conflict" });

    const [node] = await connection.database
      .select()
      .from(providerOperationNodes)
      .where(eq(providerOperationNodes.graphId, created.receipt.graphId));
    const [graphBinding] = await connection.database
      .select()
      .from(providerRuntimeGraphBindings)
      .where(eq(providerRuntimeGraphBindings.graphId, created.receipt.graphId));
    const [nodeBinding] = await connection.database
      .select()
      .from(providerRuntimeNodeBindings)
      .where(eq(providerRuntimeNodeBindings.graphId, created.receipt.graphId));
    const attempts = await connection.database
      .select()
      .from(providerExposureAttempts)
      .where(eq(providerExposureAttempts.graphId, created.receipt.graphId));

    expect(node).toMatchObject({
      endpointClass: "responses",
      purpose: "generation",
      predecessorNodeId: null,
      allowedPredecessorOutcome: null,
    });
    expect(graphBinding?.runPolicy).toMatchObject({ maxProviderAttempts: 1 });
    expect(nodeBinding).toMatchObject({
      ordinal: 1,
      purpose: "case_maintenance",
      requestBinding: {
        requestKind: "case_maintenance",
        maxOutputTokens:
          fixture.input.firstNode.profile.profile.modelProfile.maxOutputTokens,
      },
      profile: {
        profile: {
          modelProfile: {
            responseFormat: sharedCaseBriefMaintenanceResponseFormatName,
          },
        },
      },
    });
    expect(attempts).toHaveLength(0);
    expect(fixture.fetch).not.toHaveBeenCalled();
  });

  it("rejects maintenance kind or attempt-budget mismatch before writes and in the node trigger", async () => {
    const fixtureNamespace = namespace("case-maintenance-mismatch");
    const fixture = registrationInput(randomUUID(), {
      purpose: "case_maintenance",
    });
    const wrongKind: ConversationRuntimeOperationRegistrationInput = {
      ...fixture.input,
      firstNode: { ...fixture.input.firstNode, requestKind: "conversation" },
    };
    const wrongBudget: ConversationRuntimeOperationRegistrationInput = {
      ...fixture.input,
      runPolicy: { ...fixture.input.runPolicy, maxProviderAttempts: 2 },
    };

    expect(await service(fixtureNamespace).register(wrongKind)).toEqual({
      status: "invalid_input",
    });
    expect(await service(fixtureNamespace).register(wrongBudget)).toEqual({
      status: "invalid_input",
    });
    const beforeWrite = await connection.database
      .select()
      .from(providerOperationGraphs)
      .where(eq(providerOperationGraphs.fixtureNamespace, fixtureNamespace));
    expect(beforeWrite).toHaveLength(0);

    const created = await service(fixtureNamespace).register(fixture.input);
    expect(created.status).toBe("registered");
    if (created.status !== "registered") return;

    let triggerFailure: unknown;
    try {
      await connection.pool.query(
        `INSERT INTO provider_runtime_node_bindings (
          fixture_namespace, graph_id, node_id, ordinal, snapshot_id, purpose,
          profile, request_binding
        ) VALUES ($1, $2::uuid, $3::uuid, $4::bigint, $5, $6, $7::jsonb, $8::jsonb)`,
        [
          fixtureNamespace,
          created.receipt.graphId,
          created.receipt.firstNode.nodeId,
          1,
          created.receipt.firstNode.snapshotId,
          "reply",
          JSON.stringify(created.receipt.firstNode.profile),
          JSON.stringify(created.receipt.firstNode.binding),
        ],
      );
    } catch (error) {
      triggerFailure = error;
    }
    expect(triggerFailure).toMatchObject({
      code: "P0001",
      message: "provider_runtime_ecr_maintenance_binding_mismatch",
    });

    const nodes = await connection.database
      .select()
      .from(providerOperationNodes)
      .where(eq(providerOperationNodes.graphId, created.receipt.graphId));
    const bindings = await connection.database
      .select()
      .from(providerRuntimeNodeBindings)
      .where(eq(providerRuntimeNodeBindings.graphId, created.receipt.graphId));
    expect(nodes).toHaveLength(1);
    expect(bindings).toHaveLength(1);
    expect(fixture.fetch).not.toHaveBeenCalled();
  });

  it("replays exact registration after mutable fence and budget revisions change", async () => {
    const fixtureNamespace = namespace("mutable-replay");
    const fixture = registrationInput();
    const created = await service(fixtureNamespace).register(fixture.input);
    expect(created.status).toBe("registered");
    if (created.status !== "registered") return;

    await connection.database
      .update(providerOperationAuthorizationFences)
      .set({
        state: "revoked",
        revision: 2,
        decisionDigest: digest("current-revoked-fence"),
        updatedAt: new Date(),
      })
      .where(
        eq(
          providerOperationAuthorizationFences.graphId,
          created.receipt.graphId,
        ),
      );
    await connection.database
      .update(providerBudgetReservations)
      .set({ revision: 2, updatedAt: new Date() })
      .where(eq(providerBudgetReservations.graphId, created.receipt.graphId));

    const read = await service(fixtureNamespace).read({
      operationId: fixture.input.operationId,
    });
    const replay = await service(fixtureNamespace).register(fixture.input);
    expect(read).toMatchObject({ status: "found", receipt: created.receipt });
    expect(replay).toMatchObject({
      status: "replayed",
      receipt: created.receipt,
    });
  });

  it("conflicts on changed policy or reservation without adding rows", async () => {
    const fixtureNamespace = namespace("conflict");
    const fixture = registrationInput();
    const created = await service(fixtureNamespace).register(fixture.input);
    expect(created.status).toBe("registered");
    if (created.status !== "registered") return;

    const changedPolicy = {
      ...fixture.input,
      runPolicy: { ...fixture.input.runPolicy, revision: "run-policy-v2" },
    };
    const changedReservation = {
      ...fixture.input,
      reservation: { ...fixture.input.reservation, inputTokens: 5_100 },
    };
    const changedBody = registrationInput(fixture.input.operationId, {
      humanMessageText: "A different, still-valid user message.",
    });
    expect(
      await service(fixtureNamespace).register(changedBody.input),
    ).toMatchObject({ status: "conflict" });
    expect(
      await service(fixtureNamespace).register(changedPolicy),
    ).toMatchObject({ status: "conflict" });
    expect(
      await service(fixtureNamespace).register(changedReservation),
    ).toMatchObject({ status: "conflict" });

    const graphs = await connection.database
      .select()
      .from(providerOperationGraphs)
      .where(
        and(
          eq(providerOperationGraphs.fixtureNamespace, fixtureNamespace),
          eq(providerOperationGraphs.operationId, fixture.input.operationId),
        ),
      );
    const reservations = await connection.database
      .select()
      .from(providerBudgetReservations)
      .where(eq(providerBudgetReservations.graphId, created.receipt.graphId));
    const nodes = await connection.database
      .select()
      .from(providerOperationNodes)
      .where(eq(providerOperationNodes.graphId, created.receipt.graphId));
    expect(graphs).toHaveLength(1);
    expect(reservations).toHaveLength(1);
    expect(nodes).toHaveLength(1);
  });

  it("collapses two concurrent registrations into one stored identity", async () => {
    const fixtureNamespace = namespace("race");
    const fixture = registrationInput();
    const independentConnection = createDatabaseConnection(environment);
    try {
      const first = service(fixtureNamespace);
      const second = service(fixtureNamespace, independentConnection.database);
      const results = await Promise.all([
        first.register(fixture.input),
        second.register(registrationInput(fixture.input.operationId).input),
      ]);

      expect(results.map((result) => result.status).sort()).toEqual([
        "registered",
        "replayed",
      ]);
      if (results.some((result) => result.status === "unavailable")) return;
      const receipts = results.flatMap((result) =>
        result.status === "registered" || result.status === "replayed"
          ? [result.receipt]
          : [],
      );
      expect(receipts).toHaveLength(2);
      expect(new Set(receipts.map((receipt) => receipt.graphId)).size).toBe(1);
      const graphRows = await connection.database
        .select()
        .from(providerOperationGraphs)
        .where(
          and(
            eq(providerOperationGraphs.fixtureNamespace, fixtureNamespace),
            eq(providerOperationGraphs.operationId, fixture.input.operationId),
          ),
        );
      expect(graphRows).toHaveLength(1);
    } finally {
      await independentConnection.close();
    }
  });

  it("keeps registration reads isolated by fixture namespace", async () => {
    const fixtureNamespace = namespace("owner-a");
    const otherNamespace = namespace("owner-b");
    const fixture = registrationInput();
    const created = await service(fixtureNamespace).register(fixture.input);
    expect(created.status).toBe("registered");
    if (created.status !== "registered") return;

    expect(
      await service(otherNamespace).read({
        operationId: fixture.input.operationId,
      }),
    ).toEqual({ status: "not_found" });
    const other = await service(otherNamespace).register(
      registrationInput(fixture.input.operationId).input,
    );
    expect(other.status).toBe("registered");
    if (other.status !== "registered") return;
    expect(other.receipt.graphId).not.toBe(created.receipt.graphId);
  });

  it("rejects invalid purpose and over-reservation before writing", async () => {
    const fixtureNamespace = namespace("invalid");
    const fixture = registrationInput();
    const invalidPurpose = {
      ...fixture.input,
      firstNode: { ...fixture.input.firstNode, purpose: "tool_continuation" },
    } as unknown as ConversationRuntimeOperationRegistrationInput;
    const overReserved = {
      ...fixture.input,
      firstNode: {
        ...fixture.input.firstNode,
        worstCase: { ...fixture.input.firstNode.worstCase, inputTokens: 5_001 },
      },
    };
    expect(await service(fixtureNamespace).register(invalidPurpose)).toEqual({
      status: "invalid_input",
    });
    expect(await service(fixtureNamespace).register(overReserved)).toEqual({
      status: "invalid_input",
    });
    const graphs = await connection.database
      .select()
      .from(providerOperationGraphs)
      .where(eq(providerOperationGraphs.fixtureNamespace, fixtureNamespace));
    expect(graphs).toHaveLength(0);
  });

  it("rolls back the graph when a later reservation insert fails", async () => {
    const fixtureNamespace = namespace("rollback");
    const existing = await service(fixtureNamespace).register(
      registrationInput().input,
    );
    expect(existing.status).toBe("registered");
    if (existing.status !== "registered") return;

    const brokenInput = registrationInput();
    const generatedIds = [
      randomUUID(),
      existing.receipt.reservation.reservationId,
      randomUUID(),
    ];
    let nextId = 0;
    const broken = await service(
      fixtureNamespace,
      connection.database,
      () => generatedIds[nextId++]!,
    ).register(brokenInput.input);

    expect(broken).toEqual({ status: "unavailable" });
    const graphRows = await connection.database
      .select()
      .from(providerOperationGraphs)
      .where(
        and(
          eq(providerOperationGraphs.fixtureNamespace, fixtureNamespace),
          eq(
            providerOperationGraphs.operationId,
            brokenInput.input.operationId,
          ),
        ),
      );
    expect(graphRows).toHaveLength(0);
    expect(
      await service(fixtureNamespace).read({
        operationId: brokenInput.input.operationId,
      }),
    ).toEqual({ status: "not_found" });
  });

  it("rejects missing JSON schema versions and mutations of registration metadata", async () => {
    const fixtureNamespace = namespace("immutable");
    const fixture = registrationInput();
    const created = await service(fixtureNamespace).register(fixture.input);
    expect(created.status).toBe("registered");
    if (created.status !== "registered") return;

    await expect(
      connection.database.insert(providerRuntimeGraphBindings).values({
        fixtureNamespace,
        graphId: randomUUID(),
        registrationDigest: digest("invalid-run-policy-version"),
        runtimeRevision: "runtime-v1",
        runPolicy: {
          revision: "missing-version",
          maxProviderAttempts: 1,
          deadlineAt: "2027-01-01T00:00:00Z",
          approvedProfileDigests: [created.receipt.firstNode.profile.digest],
        },
      }),
    ).rejects.toMatchObject({ cause: { code: "23514" } });

    await expect(
      connection.database
        .update(providerRuntimeGraphBindings)
        .set({ runtimeRevision: "mutated-runtime" })
        .where(
          eq(providerRuntimeGraphBindings.graphId, created.receipt.graphId),
        ),
    ).rejects.toMatchObject({
      cause: {
        code: "P0001",
        message: "provider_operation_immutable_record",
      },
    });
    expect(
      await service(fixtureNamespace).read({
        operationId: fixture.input.operationId,
      }),
    ).toMatchObject({
      status: "found",
      receipt: created.receipt,
    });
  });

  it("rejects old-lane dispatch before attempts or fake handoff while preserving legacy dispatch", async () => {
    const runtimeNamespace = namespace("disabled-dispatch");
    const runtime = registrationInput();
    const created = await service(runtimeNamespace).register(runtime.input);
    expect(created.status).toBe("registered");
    if (created.status !== "registered") return;

    const oldService = createProviderOperationService({
      database: connection.database,
      fixtureNamespace: runtimeNamespace,
    });
    const dispatchInput = {
      graphId: created.receipt.graphId,
      nodeId: created.receipt.firstNode.nodeId,
      expectedAuthorizationRevision: created.receipt.authorization.revision,
      expectedBudgetRevision: 1,
    };
    await expect(oldService.beginDispatch(dispatchInput)).rejects.toMatchObject(
      {
        code: "runtime_dispatch_not_enabled",
      },
    );
    const transport = createDeterministicProviderFakeTransport({
      outcome: { kind: "failed", failureClass: "synthetic_failure" },
    });
    await expect(
      oldService.executeWithTransport(dispatchInput, transport),
    ).rejects.toMatchObject({
      code: "runtime_dispatch_not_enabled",
    });
    expect(transport.handoffCount()).toBe(0);

    const attempts = await connection.database
      .select()
      .from(providerExposureAttempts)
      .where(eq(providerExposureAttempts.graphId, created.receipt.graphId));
    expect(attempts).toHaveLength(0);

    const legacyNamespace = namespace("legacy-dispatch");
    const legacy = legacyGraph();
    const legacyService = createProviderOperationService({
      database: connection.database,
      fixtureNamespace: legacyNamespace,
    });
    await legacyService.registerGraph(legacy);
    const legacyResult = await legacyService.beginDispatch({
      graphId: legacy.graphId,
      nodeId: legacy.nodes[0]!.nodeId,
      expectedAuthorizationRevision: legacy.authorization.revision,
      expectedBudgetRevision: legacy.budget.revision,
    });
    expect(legacyResult.disposition).toBe("dispatched");
  });

  it("does not let a legacy operation own an identically keyed runtime registration", async () => {
    const fixtureNamespace = namespace("legacy-key-conflict");
    const runtime = registrationInput();
    const legacy = legacyGraph(runtime.input.operationId);
    const oldService = createProviderOperationService({
      database: connection.database,
      fixtureNamespace,
    });
    await oldService.registerGraph(legacy);

    expect(await service(fixtureNamespace).register(runtime.input)).toEqual({
      status: "conflict",
    });
    const graphs = await connection.database
      .select()
      .from(providerOperationGraphs)
      .where(
        and(
          eq(providerOperationGraphs.fixtureNamespace, fixtureNamespace),
          eq(providerOperationGraphs.operationId, runtime.input.operationId),
        ),
      );
    expect(graphs).toHaveLength(1);
    expect(graphs[0]?.taskId).toBe("AI-PRI-CONVERSE-001");
  });
});
