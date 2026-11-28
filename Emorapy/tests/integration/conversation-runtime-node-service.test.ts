import { createHash, randomUUID } from "node:crypto";

import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { buildConversationResponseRequest } from "@/server/ai/conversation-runtime/openai-wire";
import {
  createInitialConversationRequestPreview,
  createOpenAIConversationReplay,
  type ProviderRequestPreview,
} from "@/server/ai/conversation-runtime/openai-conversation-replay";
import {
  buildConversationInputCountProjection,
  buildSummaryInputCountProjection,
} from "@/server/ai/conversation-runtime/conversation-request-preflight";
import {
  executeOpenAIConversation,
  executeOpenAISummary,
} from "@/server/ai/conversation-runtime/openai-provider";
import type { ConversationRuntimeOperationRegistrationInput } from "@/server/ai/conversation-runtime/contracts/operation-registration";
import { conversationRuntimeAttemptAdmissionPayloadSchema } from "@/server/ai/conversation-runtime/contracts/attempt-admission";
import type { ConversationRuntimeBeginDispatchInput } from "@/server/runtime/conversation-runtime-authority-port";
import { parseDemoSessionEnvironment } from "@/server/config/demo-session-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import {
  providerBudgetReservations,
  providerExposureAttempts,
  providerOperationNodes,
} from "@/server/data/schema/provider-operation";
import { providerRuntimeAttemptEvents } from "@/server/data/schema/provider-runtime";
import {
  createHardenedOpenAIResponsesRawBoundary,
  hardenedOpenAISDKVersion,
} from "@/server/ai/openai/hardened-openai-responses-boundary";
import { freezeConversationRuntimeProviderProfile } from "@/server/ai/conversation-runtime/provider-request-binding";
import { buildOpenAISummaryResponseRequest } from "@/server/ai/conversation-runtime/openai-summary-wire";
import { createProviderOperationService } from "@/server/runtime/provider-operation-service";
import { createConversationRuntimeOperationService } from "@/server/runtime/conversation-runtime-operation-service";
import { createConversationRuntimeAttemptService } from "@/server/runtime/conversation-runtime-attempt-service";
import { createConversationRuntimeNodeService } from "@/server/runtime/conversation-runtime-node-service";
import { personalWireInput } from "../fixtures/conversation-runtime/wire";

const syntheticApiKey = "synthetic-ecr-node-service-key";

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function makeWire(operationId: string, snapshotId: string) {
  const base = personalWireInput();
  return {
    ...base,
    turn: { ...base.turn, operationId },
    snapshot: {
      ...base.snapshot,
      operationId,
      snapshotId,
      messages: base.snapshot.messages.map((message) => ({
        ...message,
        toolCalls: message.toolCalls.map((call) => ({ ...call, operationId })),
      })),
    },
  };
}

function response(model: string, output: readonly unknown[]) {
  return {
    id: "resp_ecr_runtime_node",
    object: "response",
    status: "completed",
    model,
    output,
    usage: {
      input_tokens: 42,
      input_tokens_details: { cached_tokens: 3, cache_write_tokens: 0 },
      output_tokens: 8,
      output_tokens_details: { reasoning_tokens: 2 },
      total_tokens: 50,
    },
  };
}

function summaryOutput(text: string) {
  return [
    {
      id: "msg_ecr_native_summary",
      type: "message",
      role: "assistant",
      status: "completed",
      content: [{ type: "output_text", text, annotations: [] }],
    },
  ];
}

function replyOutput(text: string) {
  return [
    {
      id: "msg_ecr_native_reply",
      type: "message",
      role: "assistant",
      status: "completed",
      content: [{ type: "output_text", text, annotations: [] }],
    },
  ];
}

function summaryContext(text: string) {
  return {
    systemPrompt: "Summarize this source without adding facts.",
    messages: [
      {
        role: "user" as const,
        content: [{ type: "text" as const, text }],
        timestamp: 1_794_199_200_000,
      },
    ],
  };
}

function summaryPreview(
  text: string,
  profile: ReturnType<typeof makeWire>["profile"],
): ProviderRequestPreview {
  return {
    schemaVersion: "provider_request_preview/1",
    serializedRequest: JSON.stringify(
      buildOpenAISummaryResponseRequest(
        summaryContext(text),
        profile,
        13,
        "synthetic-runtime-node-summary-safety-id",
      ),
    ),
    priorObservations: [],
  };
}

type NativeNodeFixtureOptions = Readonly<{
  fixtureNamespace: string;
  firstPurpose: "reply" | "compaction";
  maxProviderAttempts: number;
  responseOutputs: readonly (readonly unknown[])[];
  responseStatus?: number;
  transportError?: Error;
}>;

async function createNativeNodeFixture(
  connection: DatabaseConnection,
  options: NativeNodeFixtureOptions,
) {
  const operationId = randomUUID();
  const firstSnapshotId = `snapshot-first-${operationId}`;
  const firstWire = makeWire(operationId, firstSnapshotId);
  const fetchCalls: Array<
    Readonly<{ clientRequestId: string | null; body: string }>
  > = [];
  let dispatchNumber = 0;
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
      clientRequestId: headers.get("x-client-request-id"),
      body,
    });
    dispatchNumber += 1;
    if (options.transportError) throw options.transportError;
    const output =
      options.responseOutputs[
        Math.min(dispatchNumber - 1, options.responseOutputs.length - 1)
      ] ?? [];
    return new Response(
      JSON.stringify(response(firstWire.profile.requestedModel, output)),
      {
        status: options.responseStatus ?? 200,
        headers: {
          "content-type": "application/json",
          "x-request-id": `req_ecr_native_${dispatchNumber}`,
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
  const firstRequestKind =
    options.firstPurpose === "compaction" ? "summary" : "conversation";
  const firstSummaryText = "Synthetic source for the initial summary.";
  const firstSummaryContext =
    options.firstPurpose === "compaction"
      ? summaryContext(firstSummaryText)
      : null;
  const firstPreview =
    firstRequestKind === "conversation"
      ? createInitialConversationRequestPreview(
          buildConversationResponseRequest(firstWire),
        )
      : summaryPreview(firstSummaryText, firstWire.profile);
  const profile = freezeConversationRuntimeProviderProfile({
    schemaVersion: "ecr_provider_profile/1",
    credentialProfileKey: boundary.credentialProfileKey,
    projectKeyDigest: boundary.projectKeyDigest,
    sdkVersion: hardenedOpenAISDKVersion,
    boundaryVersion: boundary.version,
    modelProfile: firstWire.profile,
    allowedReturnedModels: [firstWire.profile.requestedModel],
    costPolicyRef: {
      revision: "synthetic-ecr-cost-policy-v1",
      digest: digest(`cost-policy:${operationId}`),
    },
  });
  const firstWorstCase = {
    inputTokens: 4_000,
    outputTokens:
      firstRequestKind === "conversation"
        ? firstWire.profile.maxOutputTokens
        : 13,
    nanoUsd: 50_000,
  };
  const registrationInput: ConversationRuntimeOperationRegistrationInput = {
    operationId,
    scopeKeyDigest: digest(`scope:${operationId}`),
    runtimeRevision: "ecr-runtime-node-integration-v1",
    authorization: {
      state: "authorized",
      revision: 1,
      decisionDigest: digest(`authorization:${operationId}`),
    },
    runPolicy: {
      schemaVersion: "ecr_runtime_run_policy/1",
      revision: "synthetic-multi-node-policy-v1",
      maxProviderAttempts: options.maxProviderAttempts,
      deadlineAt: new Date(Date.now() + 5 * 60_000).toISOString(),
      approvedProfileDigests: [profile.digest],
    },
    reservation: {
      inputTokens: 4_000 * options.maxProviderAttempts,
      outputTokens:
        firstWire.profile.maxOutputTokens * options.maxProviderAttempts,
      nanoUsd: 50_000 * options.maxProviderAttempts,
    },
    firstNode: {
      logicalNodeKey: "initial-native-node",
      snapshotId: firstSnapshotId,
      purpose: options.firstPurpose,
      profile,
      requestKind: firstRequestKind,
      preview: firstPreview,
      boundary,
      worstCase: firstWorstCase,
    },
  };
  const operationService = createConversationRuntimeOperationService({
    database: connection.database,
    fixtureNamespace: options.fixtureNamespace,
  });
  const registered = await operationService.register(registrationInput);
  expect(registered.status).toBe("registered");
  if (registered.status !== "registered") {
    throw new Error("native_node_fixture_registration_failed");
  }
  const providerService = createProviderOperationService({
    database: connection.database,
    fixtureNamespace: options.fixtureNamespace,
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
    fixtureNamespace: options.fixtureNamespace,
  });
  const semantic = await attemptService.registerProfileGate({
    profile,
    decision: {
      reasonCode: "synthetic_profile_approval",
      decisionDigest: digest(`semantic:${operationId}`),
    },
  });
  expect(semantic.status).toBe("registered");
  if (semantic.status !== "registered") {
    throw new Error("native_node_fixture_profile_gate_failed");
  }
  const makeBeginInput = (
    nodeId: string,
    snapshotId: string,
    requestKind: "conversation" | "summary",
    preview: ProviderRequestPreview,
    ordinal: number,
    worstCase: Readonly<{
      inputTokens: number;
      outputTokens: number;
      nanoUsd: number;
    }>,
  ): ConversationRuntimeBeginDispatchInput => {
    const projection =
      requestKind === "conversation"
        ? buildConversationInputCountProjection(preview)
        : buildSummaryInputCountProjection(preview);
    return {
      operationId,
      nodeId,
      snapshotId,
      profile,
      requestKind,
      preview,
      expectedAuthorizationRevision: 1,
      expectedBudgetRevision: ordinal,
      availability: {
        gateId: availability.gateId,
        revision: availability.revision,
      },
      semantic: { breakerId: semantic.breakerId, revision: semantic.revision },
      costEvidence: {
        countEvidence: {
          requestDigest: projection.requestDigest,
          projectionDigest: projection.projectionDigest,
          inputTokens: Buffer.byteLength(preview.serializedRequest, "utf8"),
          method: "conservative_estimate",
        },
        costPolicyRef: profile.profile.costPolicyRef,
        worstCase,
      },
      boundary,
      authorizeWithin: async (_transaction, identity) => ({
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
      }),
    };
  };
  return {
    operationId,
    fixtureNamespace: options.fixtureNamespace,
    firstSnapshotId,
    firstWire,
    firstPreview,
    firstRequestKind,
    firstSummaryContext,
    firstWorstCase,
    fetch,
    fetchCalls,
    boundary,
    profile,
    operationService,
    attemptService,
    registered,
    availability,
    semantic,
    makeBeginInput,
  };
}

describe("conversation runtime native node service", () => {
  let connection: DatabaseConnection;
  const environment = parseDemoSessionEnvironment(process.env);

  beforeAll(() => {
    connection = createDatabaseConnection(environment);
  });

  afterAll(async () => {
    await connection.close();
  });

  it("chains a real SDK tool continuation into one separately admitted reply", async () => {
    const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-runtime-node-${randomUUID()}`;
    const fixture = await createNativeNodeFixture(connection, {
      fixtureNamespace,
      firstPurpose: "reply",
      maxProviderAttempts: 2,
      responseOutputs: [
        [
          {
            id: "fc_ecr_native_tool",
            type: "function_call",
            call_id: "call_ecr_native_tool",
            name: "read_source",
            arguments: JSON.stringify({
              sourceIds: ["synthetic-source-1"],
            }),
            status: "completed",
          },
        ],
        [
          {
            id: "msg_ecr_native_reply",
            type: "message",
            role: "assistant",
            status: "completed",
            content: [
              {
                type: "output_text",
                text: "A synthetic answer after the tool result.",
                annotations: [],
              },
            ],
          },
        ],
      ],
    });
    const {
      operationId,
      firstSnapshotId,
      firstWire,
      fetchCalls,
      fetch,
      boundary,
      profile,
      operationService,
      attemptService,
      registered,
      firstPreview,
      firstWorstCase,
      makeBeginInput,
    } = fixture;
    const secondSnapshotId = `snapshot-second-${operationId}`;
    const secondWire = makeWire(operationId, secondSnapshotId);
    const secondPreview = createInitialConversationRequestPreview(
      buildConversationResponseRequest(secondWire),
    );
    const firstIssued = await attemptService.beginDispatch(
      makeBeginInput(
        registered.receipt.firstNode.nodeId,
        firstSnapshotId,
        "conversation",
        firstPreview,
        1,
        firstWorstCase,
      ),
    );
    expect(firstIssued.status).toBe("issued");
    if (firstIssued.status !== "issued") return;
    expect(firstIssued.receipt.admission).toMatchObject({
      schemaVersion: "ecr_runtime_admission/1",
      ordinal: 1,
      countEvidence: {
        method: "conservative_estimate",
        inputTokens: Buffer.byteLength(firstPreview.serializedRequest, "utf8"),
      },
    });
    const firstOutcome = await executeOpenAIConversation({
      ...firstWire,
      attempt: {
        attemptId: firstIssued.receipt.attemptId,
        ordinal: firstIssued.receipt.admission.ordinal,
        purpose: "reply",
      },
      allowedReturnedModels: profile.profile.allowedReturnedModels,
      boundary: createOpenAIConversationReplay(firstIssued.boundary).boundary,
      observedAt: () => "2026-11-09T12:00:00.000Z",
    });
    expect(firstOutcome.kind).toBe("tool_continuation");
    if (firstOutcome.kind !== "tool_continuation") return;
    const firstFinished = await firstIssued.finish(firstOutcome);
    expect(firstFinished).toMatchObject({
      status: "recorded",
      disposition: "first_terminal",
      event: {
        sequence: 1,
        kind: "result",
        payload: { outcomeKind: "tool_continuation" },
      },
    });
    if (
      firstFinished.status !== "recorded" ||
      firstFinished.disposition !== "first_terminal"
    ) {
      return;
    }

    const nodeService = createConversationRuntimeNodeService({
      database: connection.database,
      fixtureNamespace,
    });
    const predecessor = {
      nodeId: registered.receipt.firstNode.nodeId,
      attemptId: firstIssued.receipt.attemptId,
      resultEventDigest: firstFinished.event.eventDigest,
    };
    const secondNode = {
      snapshotId: secondSnapshotId,
      purpose: "tool_continuation" as const,
      profile,
      requestKind: "conversation" as const,
      preview: secondPreview,
      worstCase: {
        inputTokens: 4_000,
        outputTokens: secondWire.profile.maxOutputTokens,
        nanoUsd: 50_000,
      },
      boundary,
    };
    const wrongPredecessor = await nodeService.append({
      operationId,
      predecessor: {
        ...predecessor,
        resultEventDigest: digest("wrong-result"),
      },
      node: { ...secondNode, logicalNodeKey: "wrong-predecessor" },
    });
    expect(wrongPredecessor.status).toBe("conflict");

    const concurrentAppends = await Promise.all(
      [
        "reply-after-tool-continuation-a",
        "reply-after-tool-continuation-b",
      ].map((logicalNodeKey) =>
        nodeService.append({
          operationId,
          predecessor,
          node: { ...secondNode, logicalNodeKey },
        }),
      ),
    );
    expect(
      concurrentAppends.filter((result) => result.status === "appended"),
    ).toHaveLength(1);
    expect(
      concurrentAppends.filter((result) => result.status === "conflict"),
    ).toHaveLength(1);
    const appendedResult = concurrentAppends.find(
      (result) => result.status === "appended",
    );
    if (!appendedResult || appendedResult.status !== "appended") return;
    const appended = appendedResult;
    expect(appended.node).toMatchObject({
      ordinal: 2,
      purpose: "tool_continuation",
      predecessorNodeId: registered.receipt.firstNode.nodeId,
      allowedPredecessorOutcome: "ecr_tool_continuation",
    });
    const exactReplay = await nodeService.append({
      operationId,
      predecessor,
      node: {
        ...secondNode,
        logicalNodeKey: appended.node.logicalNodeKey,
      },
    });
    expect(exactReplay).toMatchObject({
      status: "replayed",
      node: appended.node,
    });
    const changedReplay = await nodeService.append({
      operationId,
      predecessor,
      node: {
        ...secondNode,
        logicalNodeKey: appended.node.logicalNodeKey,
        snapshotId: `${secondSnapshotId}-changed`,
      },
    });
    expect(changedReplay.status).toBe("conflict");

    const secondBeginInput = makeBeginInput(
      appended.node.nodeId,
      secondSnapshotId,
      "conversation",
      secondPreview,
      2,
      appended.node.worstCase,
    );
    const secondIssued = await attemptService.beginDispatch(secondBeginInput);
    expect(secondIssued.status).toBe("issued");
    if (secondIssued.status !== "issued") return;
    const secondOutcome = await executeOpenAIConversation({
      ...secondWire,
      attempt: {
        attemptId: secondIssued.receipt.attemptId,
        ordinal: secondIssued.receipt.admission.ordinal,
        purpose: "tool_continuation",
      },
      allowedReturnedModels: profile.profile.allowedReturnedModels,
      boundary: createOpenAIConversationReplay(secondIssued.boundary).boundary,
      observedAt: () => "2026-11-09T12:00:01.000Z",
    });
    expect(secondOutcome.kind).toBe("reply");
    if (secondOutcome.kind !== "reply") return;
    const secondFinished = await secondIssued.finish(secondOutcome);
    expect(secondFinished).toMatchObject({
      status: "recorded",
      disposition: "first_terminal",
      event: {
        sequence: 1,
        kind: "result",
        payload: { outcomeKind: "reply" },
      },
    });
    const appendAfterFinalReply = await nodeService.append({
      operationId,
      predecessor: {
        nodeId: appended.node.nodeId,
        attemptId: secondIssued.receipt.attemptId,
        resultEventDigest:
          secondFinished.status === "recorded"
            ? secondFinished.event.eventDigest
            : digest("no-result"),
      },
      node: {
        ...secondNode,
        logicalNodeKey: "append-after-final-reply",
        snapshotId: "snapshot-after-final-reply",
        purpose: "reply",
      },
    });
    expect(appendAfterFinalReply.status).toBe("conflict");

    const originalRead = await operationService.read({ operationId });
    expect(originalRead.status).toBe("found");
    if (originalRead.status !== "found") return;
    expect(originalRead.receipt).toEqual(registered.receipt);
    const replay = await attemptService.beginDispatch(secondBeginInput);
    expect(replay).toMatchObject({
      status: "replayed",
      sendAuthorized: false,
      receipt: { admission: { nodeId: appended.node.nodeId } },
    });
    const rebuiltRead = await createConversationRuntimeAttemptService({
      database: connection.database,
      fixtureNamespace,
    }).read({ operationId, nodeId: appended.node.nodeId });
    expect(rebuiltRead).toMatchObject({
      status: "found",
      receipt: {
        admission: { ordinal: 2, purpose: "tool_continuation" },
        firstTerminal: {
          sequence: 1,
          kind: "result",
          payload: { outcomeKind: "reply" },
        },
      },
    });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetchCalls).toHaveLength(2);
    expect(fetchCalls[0]?.clientRequestId).not.toBe(
      fetchCalls[1]?.clientRequestId,
    );
    expect(fetchCalls[0]?.body).toBe(firstPreview.serializedRequest);
    expect(fetchCalls[1]?.body).toBe(secondPreview.serializedRequest);
    const [reservation] = await connection.database
      .select()
      .from(providerBudgetReservations)
      .where(
        eq(providerBudgetReservations.graphId, registered.receipt.graphId),
      );
    expect(reservation?.revision).toBe(3);
    const attempts = await connection.database
      .select()
      .from(providerExposureAttempts)
      .where(eq(providerExposureAttempts.graphId, registered.receipt.graphId));
    expect(attempts).toHaveLength(2);
    const nodes = await connection.database
      .select()
      .from(providerOperationNodes)
      .where(eq(providerOperationNodes.graphId, registered.receipt.graphId));
    expect(nodes).toHaveLength(2);
    const events = await connection.database
      .select()
      .from(providerRuntimeAttemptEvents)
      .where(
        and(
          eq(providerRuntimeAttemptEvents.fixtureNamespace, fixtureNamespace),
          eq(
            providerRuntimeAttemptEvents.attemptId,
            secondIssued.receipt.attemptId,
          ),
        ),
      );
    expect(
      events
        .map((event) => [event.sequence, event.kind] as const)
        .sort(([left], [right]) => left - right),
    ).toEqual([
      [0, "admission"],
      [1, "result"],
    ]);

    const admissionMatches = async (
      attemptId: string,
      payload: unknown,
    ): Promise<boolean | undefined> => {
      const [result] = await connection.database
        .select({
          matches: sql<boolean>`provider_runtime_attempt_admission_bindings_match_v1(
            ${fixtureNamespace}, ${attemptId}::uuid,
            ${JSON.stringify(payload) ?? ""}::jsonb
          )`,
        })
        .from(providerExposureAttempts)
        .where(eq(providerExposureAttempts.attemptId, attemptId));
      return result?.matches;
    };
    expect(
      await admissionMatches(
        firstIssued.receipt.attemptId,
        firstIssued.receipt.admission,
      ),
    ).toBe(true);
    expect(
      await admissionMatches(
        secondIssued.receipt.attemptId,
        secondIssued.receipt.admission,
      ),
    ).toBe(true);

    const admissionWithoutSchemaVersion = Object.fromEntries(
      Object.entries(firstIssued.receipt.admission).filter(
        ([key]) => key !== "schemaVersion",
      ),
    );
    expect(
      await admissionMatches(
        firstIssued.receipt.attemptId,
        admissionWithoutSchemaVersion,
      ),
    ).toBe(false);

    const v1OrdinalTwoAdmission = {
      ...firstIssued.receipt.admission,
      ordinal: 2,
    };
    expect(
      conversationRuntimeAttemptAdmissionPayloadSchema.safeParse(
        v1OrdinalTwoAdmission,
      ).success,
    ).toBe(false);
    expect(
      await admissionMatches(
        firstIssued.receipt.attemptId,
        v1OrdinalTwoAdmission,
      ),
    ).toBe(false);

    const orphanNodeId = randomUUID();
    await expect(
      connection.database.transaction(async (transaction) => {
        await transaction.insert(providerOperationNodes).values({
          nodeId: orphanNodeId,
          graphId: registered.receipt.graphId,
          logicalNodeKey: `orphan-${orphanNodeId}`,
          endpointClass: "responses",
          purpose: "generation",
          projectionHash: digest(`orphan:${orphanNodeId}`),
          worstCaseInputTokens: 100,
          worstCaseOutputTokens: 100,
          worstCaseNanoUsd: 100,
          predecessorNodeId: null,
          allowedPredecessorOutcome: null,
          branchGroupKey: null,
          fixtureNamespace,
        });
      }),
    ).rejects.toMatchObject({
      cause: {
        message: expect.stringContaining(
          "provider_runtime_ecr_node_binding_required",
        ),
      },
    });
  });

  it("chains two native summaries into a separately admitted reply", async () => {
    const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-runtime-node-summary-${randomUUID()}`;
    const fixture = await createNativeNodeFixture(connection, {
      fixtureNamespace,
      firstPurpose: "compaction",
      maxProviderAttempts: 3,
      responseOutputs: [
        summaryOutput("A first compact synthetic summary."),
        summaryOutput("A second compact synthetic summary."),
        replyOutput("A synthetic answer after two summaries."),
      ],
    });
    const {
      operationId,
      firstSnapshotId,
      firstWire,
      firstPreview,
      firstSummaryContext,
      firstWorstCase,
      fetch,
      fetchCalls,
      boundary,
      profile,
      operationService,
      attemptService,
      registered,
      makeBeginInput,
    } = fixture;
    if (!firstSummaryContext) return;
    const executeSummary = (
      context: ReturnType<typeof summaryContext>,
      attemptId: string,
      snapshotId: string,
      ordinal: number,
      issuedBoundary: typeof boundary,
      observedAt: string,
    ) =>
      executeOpenAISummary({
        context,
        source: { operationId, snapshotId },
        attempt: {
          attemptId,
          ordinal,
          purpose: "compaction",
          modelProfileRevision: firstWire.profile.revision,
        },
        profile: firstWire.profile,
        maxOutputTokens: 13,
        safetyIdentifier: "synthetic-runtime-node-summary-safety-id",
        allowedReturnedModels: profile.profile.allowedReturnedModels,
        boundary: issuedBoundary,
        observedAt: () => observedAt,
      });

    const firstIssued = await attemptService.beginDispatch(
      makeBeginInput(
        registered.receipt.firstNode.nodeId,
        firstSnapshotId,
        "summary",
        firstPreview,
        1,
        firstWorstCase,
      ),
    );
    expect(firstIssued.status).toBe("issued");
    if (firstIssued.status !== "issued") return;
    const firstOutcome = await executeSummary(
      firstSummaryContext,
      firstIssued.receipt.attemptId,
      firstSnapshotId,
      1,
      firstIssued.boundary,
      "2026-11-09T12:00:00.000Z",
    );
    expect(firstOutcome.kind).toBe("summary");
    if (firstOutcome.kind !== "summary") return;
    const firstFinished = await firstIssued.finish(firstOutcome);
    expect(firstFinished).toMatchObject({
      status: "recorded",
      disposition: "first_terminal",
      event: {
        sequence: 1,
        kind: "result",
        payload: { outcomeKind: "summary" },
      },
    });
    if (
      firstFinished.status !== "recorded" ||
      firstFinished.disposition !== "first_terminal"
    ) {
      return;
    }

    const nodeService = createConversationRuntimeNodeService({
      database: connection.database,
      fixtureNamespace,
    });
    const secondSnapshotId = `snapshot-summary-second-${operationId}`;
    const secondContext = summaryContext(firstOutcome.text);
    const secondPreview = summaryPreview(firstOutcome.text, firstWire.profile);
    const summaryWorstCase = {
      inputTokens: 4_000,
      outputTokens: 13,
      nanoUsd: 50_000,
    };
    const secondAppend = await nodeService.append({
      operationId,
      predecessor: {
        nodeId: registered.receipt.firstNode.nodeId,
        attemptId: firstIssued.receipt.attemptId,
        resultEventDigest: firstFinished.event.eventDigest,
      },
      node: {
        logicalNodeKey: "summary-after-summary",
        snapshotId: secondSnapshotId,
        purpose: "compaction",
        profile,
        requestKind: "summary",
        preview: secondPreview,
        worstCase: summaryWorstCase,
        boundary,
      },
    });
    expect(secondAppend.status).toBe("appended");
    if (secondAppend.status !== "appended") return;
    expect(secondAppend.node).toMatchObject({
      ordinal: 2,
      purpose: "compaction",
      predecessorNodeId: registered.receipt.firstNode.nodeId,
      allowedPredecessorOutcome: "ecr_summary",
    });
    const secondIssued = await attemptService.beginDispatch(
      makeBeginInput(
        secondAppend.node.nodeId,
        secondSnapshotId,
        "summary",
        secondPreview,
        2,
        secondAppend.node.worstCase,
      ),
    );
    expect(secondIssued.status).toBe("issued");
    if (secondIssued.status !== "issued") return;
    const secondOutcome = await executeSummary(
      secondContext,
      secondIssued.receipt.attemptId,
      secondSnapshotId,
      2,
      secondIssued.boundary,
      "2026-11-09T12:00:01.000Z",
    );
    expect(secondOutcome.kind).toBe("summary");
    if (secondOutcome.kind !== "summary") return;
    const secondFinished = await secondIssued.finish(secondOutcome);
    expect(secondFinished).toMatchObject({
      status: "recorded",
      disposition: "first_terminal",
      event: {
        sequence: 1,
        kind: "result",
        payload: { outcomeKind: "summary" },
      },
    });
    if (
      secondFinished.status !== "recorded" ||
      secondFinished.disposition !== "first_terminal"
    ) {
      return;
    }

    const thirdSnapshotId = `snapshot-reply-third-${operationId}`;
    const thirdWire = makeWire(operationId, thirdSnapshotId);
    const thirdPreview = createInitialConversationRequestPreview(
      buildConversationResponseRequest(thirdWire),
    );
    const thirdWorstCase = {
      inputTokens: 4_000,
      outputTokens: thirdWire.profile.maxOutputTokens,
      nanoUsd: 50_000,
    };
    const thirdAppend = await nodeService.append({
      operationId,
      predecessor: {
        nodeId: secondAppend.node.nodeId,
        attemptId: secondIssued.receipt.attemptId,
        resultEventDigest: secondFinished.event.eventDigest,
      },
      node: {
        logicalNodeKey: "reply-after-two-summaries",
        snapshotId: thirdSnapshotId,
        purpose: "reply",
        profile,
        requestKind: "conversation",
        preview: thirdPreview,
        worstCase: thirdWorstCase,
        boundary,
      },
    });
    expect(thirdAppend.status).toBe("appended");
    if (thirdAppend.status !== "appended") return;
    expect(thirdAppend.node).toMatchObject({
      ordinal: 3,
      purpose: "reply",
      predecessorNodeId: secondAppend.node.nodeId,
      allowedPredecessorOutcome: "ecr_summary",
    });
    const thirdBeginInput = makeBeginInput(
      thirdAppend.node.nodeId,
      thirdSnapshotId,
      "conversation",
      thirdPreview,
      3,
      thirdAppend.node.worstCase,
    );
    const thirdIssued = await attemptService.beginDispatch(thirdBeginInput);
    expect(thirdIssued.status).toBe("issued");
    if (thirdIssued.status !== "issued") return;
    const thirdOutcome = await executeOpenAIConversation({
      ...thirdWire,
      attempt: {
        attemptId: thirdIssued.receipt.attemptId,
        ordinal: 3,
        purpose: "reply",
      },
      allowedReturnedModels: profile.profile.allowedReturnedModels,
      boundary: createOpenAIConversationReplay(thirdIssued.boundary).boundary,
      observedAt: () => "2026-11-09T12:00:02.000Z",
    });
    expect(thirdOutcome.kind).toBe("reply");
    if (thirdOutcome.kind !== "reply") return;
    const thirdFinished = await thirdIssued.finish(thirdOutcome);
    expect(thirdFinished).toMatchObject({
      status: "recorded",
      disposition: "first_terminal",
      event: { sequence: 1, kind: "result", payload: { outcomeKind: "reply" } },
    });
    const originalRead = await operationService.read({ operationId });
    expect(originalRead.status).toBe("found");
    if (originalRead.status !== "found") return;
    expect(originalRead.receipt).toEqual(registered.receipt);
    expect(await attemptService.beginDispatch(thirdBeginInput)).toMatchObject({
      status: "replayed",
      sendAuthorized: false,
      receipt: { admission: { ordinal: 3, purpose: "reply" } },
    });
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(new Set(fetchCalls.map((call) => call.clientRequestId)).size).toBe(
      3,
    );
    expect(fetchCalls[0]?.body).toBe(firstPreview.serializedRequest);
    expect(fetchCalls[1]?.body).toBe(secondPreview.serializedRequest);
    expect(fetchCalls[2]?.body).toBe(thirdPreview.serializedRequest);
    const [reservation] = await connection.database
      .select()
      .from(providerBudgetReservations)
      .where(
        eq(providerBudgetReservations.graphId, registered.receipt.graphId),
      );
    expect(reservation?.revision).toBe(4);
  });

  it("chains a native tool terminal through compaction to a tool-continuation reply", async () => {
    const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-runtime-node-tool-compaction-${randomUUID()}`;
    const fixture = await createNativeNodeFixture(connection, {
      fixtureNamespace,
      firstPurpose: "reply",
      maxProviderAttempts: 3,
      responseOutputs: [
        [
          {
            id: "fc_ecr_native_search",
            type: "function_call",
            call_id: "call_ecr_native_search",
            name: "search_history",
            arguments: JSON.stringify({
              query: "synthetic needle",
              cursor: null,
            }),
            status: "completed",
          },
        ],
        summaryOutput("A compact summary after the tool call."),
        replyOutput("A reply after compaction and tool continuation."),
      ],
    });
    const {
      operationId,
      firstSnapshotId,
      firstWire,
      firstPreview,
      firstWorstCase,
      fetch,
      fetchCalls,
      boundary,
      profile,
      operationService,
      attemptService,
      registered,
      makeBeginInput,
    } = fixture;
    const firstBeginInput = makeBeginInput(
      registered.receipt.firstNode.nodeId,
      firstSnapshotId,
      "conversation",
      firstPreview,
      1,
      firstWorstCase,
    );
    const firstIssued = await attemptService.beginDispatch(firstBeginInput);
    expect(firstIssued.status).toBe("issued");
    if (firstIssued.status !== "issued") return;
    const firstOutcome = await executeOpenAIConversation({
      ...firstWire,
      attempt: {
        attemptId: firstIssued.receipt.attemptId,
        ordinal: 1,
        purpose: "reply",
      },
      allowedReturnedModels: profile.profile.allowedReturnedModels,
      boundary: createOpenAIConversationReplay(firstIssued.boundary).boundary,
      observedAt: () => "2026-11-10T21:00:00.000Z",
    });
    expect(firstOutcome.kind).toBe("tool_continuation");
    if (firstOutcome.kind !== "tool_continuation") return;
    expect(firstOutcome.calls).toHaveLength(1);
    expect(firstOutcome.calls[0]).toMatchObject({
      name: "search_history",
      arguments: { query: "synthetic needle", cursor: null },
    });
    const firstFinished = await firstIssued.finish(firstOutcome);
    expect(firstFinished).toMatchObject({
      status: "recorded",
      disposition: "first_terminal",
      event: {
        sequence: 1,
        kind: "result",
        payload: { outcomeKind: "tool_continuation" },
      },
    });
    if (
      firstFinished.status !== "recorded" ||
      firstFinished.disposition !== "first_terminal"
    ) {
      return;
    }

    const nodeService = createConversationRuntimeNodeService({
      database: connection.database,
      fixtureNamespace,
    });
    const secondSnapshotId = `snapshot-compaction-after-tool-${operationId}`;
    const compactedText = "A compact summary after the tool call.";
    const secondContext = summaryContext(compactedText);
    const secondPreview = summaryPreview(compactedText, firstWire.profile);
    const summaryWorstCase = {
      inputTokens: 4_000,
      outputTokens: 13,
      nanoUsd: 50_000,
    };
    const secondNodeInput = {
      logicalNodeKey: "compaction-after-tool-terminal",
      snapshotId: secondSnapshotId,
      purpose: "compaction" as const,
      profile,
      requestKind: "summary" as const,
      preview: secondPreview,
      worstCase: summaryWorstCase,
      boundary,
    };
    const secondPredecessor = {
      nodeId: registered.receipt.firstNode.nodeId,
      attemptId: firstIssued.receipt.attemptId,
      resultEventDigest: firstFinished.event.eventDigest,
    };
    const invalidReplySnapshotId = `snapshot-reply-directly-after-tool-${operationId}`;
    const invalidReplyWire = makeWire(operationId, invalidReplySnapshotId);
    const invalidReplyPreview = createInitialConversationRequestPreview(
      buildConversationResponseRequest(invalidReplyWire),
    );
    const invalidToolToReply = await nodeService.append({
      operationId,
      predecessor: secondPredecessor,
      node: {
        logicalNodeKey: "reply-directly-after-tool-terminal",
        snapshotId: invalidReplySnapshotId,
        purpose: "reply",
        profile,
        requestKind: "conversation",
        preview: invalidReplyPreview,
        worstCase: {
          inputTokens: 4_000,
          outputTokens: invalidReplyWire.profile.maxOutputTokens,
          nanoUsd: 50_000,
        },
        boundary,
      },
    });
    expect(invalidToolToReply.status).toBe("conflict");
    const secondAppend = await nodeService.append({
      operationId,
      predecessor: secondPredecessor,
      node: secondNodeInput,
    });
    expect(secondAppend.status).toBe("appended");
    if (secondAppend.status !== "appended") return;
    expect(secondAppend.node).toMatchObject({
      ordinal: 2,
      purpose: "compaction",
      predecessorNodeId: registered.receipt.firstNode.nodeId,
      allowedPredecessorOutcome: "ecr_tool_continuation",
    });
    expect(
      await nodeService.append({
        operationId,
        predecessor: secondPredecessor,
        node: secondNodeInput,
      }),
    ).toMatchObject({ status: "replayed", node: secondAppend.node });

    const secondBeginInput = makeBeginInput(
      secondAppend.node.nodeId,
      secondSnapshotId,
      "summary",
      secondPreview,
      2,
      secondAppend.node.worstCase,
    );
    const secondIssued = await attemptService.beginDispatch(secondBeginInput);
    expect(secondIssued.status).toBe("issued");
    if (secondIssued.status !== "issued") return;
    const secondOutcome = await executeOpenAISummary({
      context: secondContext,
      source: { operationId, snapshotId: secondSnapshotId },
      attempt: {
        attemptId: secondIssued.receipt.attemptId,
        ordinal: 2,
        purpose: "compaction",
        modelProfileRevision: firstWire.profile.revision,
      },
      profile: firstWire.profile,
      maxOutputTokens: 13,
      safetyIdentifier: "synthetic-runtime-node-summary-safety-id",
      allowedReturnedModels: profile.profile.allowedReturnedModels,
      boundary: secondIssued.boundary,
      observedAt: () => "2026-11-10T21:00:01.000Z",
    });
    expect(secondOutcome.kind).toBe("summary");
    if (secondOutcome.kind !== "summary") return;
    expect(secondOutcome.text).toBe(compactedText);
    const secondFinished = await secondIssued.finish(secondOutcome);
    expect(secondFinished).toMatchObject({
      status: "recorded",
      disposition: "first_terminal",
      event: {
        sequence: 1,
        kind: "result",
        payload: { outcomeKind: "summary" },
      },
    });
    if (
      secondFinished.status !== "recorded" ||
      secondFinished.disposition !== "first_terminal"
    ) {
      return;
    }

    const thirdSnapshotId = `snapshot-tool-continuation-after-summary-${operationId}`;
    const thirdWire = makeWire(operationId, thirdSnapshotId);
    const thirdPreview = createInitialConversationRequestPreview(
      buildConversationResponseRequest(thirdWire),
    );
    const thirdWorstCase = {
      inputTokens: 4_000,
      outputTokens: thirdWire.profile.maxOutputTokens,
      nanoUsd: 50_000,
    };
    const thirdNodeInput = {
      logicalNodeKey: "tool-continuation-after-summary",
      snapshotId: thirdSnapshotId,
      purpose: "tool_continuation" as const,
      profile,
      requestKind: "conversation" as const,
      preview: thirdPreview,
      worstCase: thirdWorstCase,
      boundary,
    };
    const thirdPredecessor = {
      nodeId: secondAppend.node.nodeId,
      attemptId: secondIssued.receipt.attemptId,
      resultEventDigest: secondFinished.event.eventDigest,
    };
    const thirdAppend = await nodeService.append({
      operationId,
      predecessor: thirdPredecessor,
      node: thirdNodeInput,
    });
    expect(thirdAppend.status).toBe("appended");
    if (thirdAppend.status !== "appended") return;
    expect(thirdAppend.node).toMatchObject({
      ordinal: 3,
      purpose: "tool_continuation",
      predecessorNodeId: secondAppend.node.nodeId,
      allowedPredecessorOutcome: "ecr_summary",
    });
    expect(
      await nodeService.append({
        operationId,
        predecessor: thirdPredecessor,
        node: thirdNodeInput,
      }),
    ).toMatchObject({ status: "replayed", node: thirdAppend.node });

    const thirdBeginInput = makeBeginInput(
      thirdAppend.node.nodeId,
      thirdSnapshotId,
      "conversation",
      thirdPreview,
      3,
      thirdAppend.node.worstCase,
    );
    const thirdIssued = await attemptService.beginDispatch(thirdBeginInput);
    expect(thirdIssued.status).toBe("issued");
    if (thirdIssued.status !== "issued") return;
    const thirdOutcome = await executeOpenAIConversation({
      ...thirdWire,
      attempt: {
        attemptId: thirdIssued.receipt.attemptId,
        ordinal: 3,
        purpose: "tool_continuation",
      },
      allowedReturnedModels: profile.profile.allowedReturnedModels,
      boundary: createOpenAIConversationReplay(thirdIssued.boundary).boundary,
      observedAt: () => "2026-11-10T21:00:02.000Z",
    });
    expect(thirdOutcome.kind).toBe("reply");
    if (thirdOutcome.kind !== "reply") return;
    const thirdFinished = await thirdIssued.finish(thirdOutcome);
    expect(thirdFinished).toMatchObject({
      status: "recorded",
      disposition: "first_terminal",
      event: {
        sequence: 1,
        kind: "result",
        payload: { outcomeKind: "reply" },
      },
    });
    if (
      thirdFinished.status !== "recorded" ||
      thirdFinished.disposition !== "first_terminal"
    ) {
      return;
    }

    const unchangedRegistration = await operationService.read({ operationId });
    expect(unchangedRegistration).toMatchObject({
      status: "found",
      receipt: registered.receipt,
    });
    for (const [node, ordinal, purpose, outcomeKind] of [
      [registered.receipt.firstNode, 1, "reply", "tool_continuation"],
      [secondAppend.node, 2, "compaction", "summary"],
      [thirdAppend.node, 3, "tool_continuation", "reply"],
    ] as const) {
      const replay = await attemptService.beginDispatch(
        makeBeginInput(
          node.nodeId,
          node.snapshotId,
          purpose === "compaction" ? "summary" : "conversation",
          ordinal === 1
            ? firstPreview
            : ordinal === 2
              ? secondPreview
              : thirdPreview,
          ordinal,
          ordinal === 1 ? firstWorstCase : node.worstCase,
        ),
      );
      expect(replay).toMatchObject({
        status: "replayed",
        sendAuthorized: false,
        receipt: {
          admission: { ordinal, purpose },
          firstTerminal: {
            sequence: 1,
            kind: "result",
            payload: { outcomeKind },
          },
        },
      });
    }
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(fetchCalls).toHaveLength(3);
    expect(
      new Set(fetchCalls.map((call) => call.clientRequestId).filter(Boolean))
        .size,
    ).toBe(3);
    expect(fetchCalls.map((call) => call.body)).toEqual([
      firstPreview.serializedRequest,
      secondPreview.serializedRequest,
      thirdPreview.serializedRequest,
    ]);
    const [reservation] = await connection.database
      .select()
      .from(providerBudgetReservations)
      .where(
        eq(providerBudgetReservations.graphId, registered.receipt.graphId),
      );
    expect(reservation?.revision).toBe(4);
  });

  it("does not append after a pending, failed, or unknown provider result", async () => {
    for (const scenario of [
      "pending",
      "failed_known",
      "outcome_unknown",
    ] as const) {
      const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-runtime-node-${scenario}-${randomUUID()}`;
      const fixture = await createNativeNodeFixture(connection, {
        fixtureNamespace,
        firstPurpose: "reply",
        maxProviderAttempts: 2,
        responseOutputs: [replyOutput("Synthetic boundary reply.")],
        ...(scenario === "failed_known" ? { responseStatus: 429 } : {}),
        ...(scenario === "outcome_unknown"
          ? { transportError: new Error("synthetic transport uncertainty") }
          : {}),
      });
      const issued = await fixture.attemptService.beginDispatch(
        fixture.makeBeginInput(
          fixture.registered.receipt.firstNode.nodeId,
          fixture.firstSnapshotId,
          "conversation",
          fixture.firstPreview,
          1,
          fixture.firstWorstCase,
        ),
      );
      expect(issued.status).toBe("issued");
      if (issued.status !== "issued") return;
      let resultEventDigest = digest(`no-terminal:${scenario}`);
      if (scenario === "failed_known") {
        const outcome = await executeOpenAIConversation({
          ...fixture.firstWire,
          attempt: {
            attemptId: issued.receipt.attemptId,
            ordinal: 1,
            purpose: "reply",
          },
          allowedReturnedModels: fixture.profile.profile.allowedReturnedModels,
          boundary: createOpenAIConversationReplay(issued.boundary).boundary,
          observedAt: () => "2026-11-09T12:00:00.000Z",
        });
        expect(outcome.kind).toBe("failed_known");
        if (outcome.kind !== "failed_known") return;
        const finished = await issued.finish(outcome);
        expect(finished).toMatchObject({
          status: "recorded",
          disposition: "first_terminal",
        });
        if (
          finished.status !== "recorded" ||
          finished.disposition !== "first_terminal"
        ) {
          return;
        }
        resultEventDigest = finished.event.eventDigest;
      } else if (scenario === "outcome_unknown") {
        const outcome = await executeOpenAIConversation({
          ...fixture.firstWire,
          attempt: {
            attemptId: issued.receipt.attemptId,
            ordinal: 1,
            purpose: "reply",
          },
          allowedReturnedModels: fixture.profile.profile.allowedReturnedModels,
          boundary: createOpenAIConversationReplay(issued.boundary).boundary,
          observedAt: () => "2026-11-09T12:00:00.000Z",
        });
        expect(outcome.kind).toBe("outcome_unknown");
        if (outcome.kind !== "outcome_unknown") return;
        const finished = await issued.finish(outcome);
        expect(finished).toMatchObject({
          status: "recorded",
          disposition: "first_terminal",
        });
        if (
          finished.status !== "recorded" ||
          finished.disposition !== "first_terminal"
        ) {
          return;
        }
        resultEventDigest = finished.event.eventDigest;
      }
      const nextSnapshotId = `snapshot-blocked-next-${fixture.operationId}`;
      const nextWire = makeWire(fixture.operationId, nextSnapshotId);
      const append = await createConversationRuntimeNodeService({
        database: connection.database,
        fixtureNamespace,
      }).append({
        operationId: fixture.operationId,
        predecessor: {
          nodeId: fixture.registered.receipt.firstNode.nodeId,
          attemptId: issued.receipt.attemptId,
          resultEventDigest,
        },
        node: {
          logicalNodeKey: `blocked-after-${scenario}`,
          snapshotId: nextSnapshotId,
          purpose: "tool_continuation",
          profile: fixture.profile,
          requestKind: "conversation",
          preview: createInitialConversationRequestPreview(
            buildConversationResponseRequest(nextWire),
          ),
          worstCase: {
            inputTokens: 4_000,
            outputTokens: nextWire.profile.maxOutputTokens,
            nanoUsd: 50_000,
          },
          boundary: fixture.boundary,
        },
      });
      expect(append.status).toBe("conflict");
      expect(fixture.fetch).toHaveBeenCalledTimes(
        scenario === "pending" ? 0 : 1,
      );
      const nodes = await connection.database
        .select()
        .from(providerOperationNodes)
        .where(
          eq(
            providerOperationNodes.graphId,
            fixture.registered.receipt.graphId,
          ),
        );
      expect(nodes).toHaveLength(1);
    }
  });
});
