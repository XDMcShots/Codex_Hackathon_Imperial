import { randomUUID, createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmdirSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, afterAll, describe, it, expect } from "vitest";
import { eq, and } from "drizzle-orm";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { parseDemoSessionEnvironment } from "@/server/config/demo-session-environment";
import { parseOpenAIEnvironment } from "@/server/config/openai-environment";
import { parseRuntimeBudgetEnvironment } from "@/server/config/runtime-budget-environment";
import { createSharedDirectMentionProvider } from "@/server/runtime/shared-direct-mention-provider";
import { createProviderOperationService } from "@/server/runtime/provider-operation-service";
import { createSharedPublicQualificationService } from "@/server/runtime/shared-public-qualification-service";
import { freezeProviderExecutionProfile } from "@/server/ai/provider-control/provider-execution-profile";
import { createSharedScopedRolloutService } from "@/server/runtime/shared-scoped-rollout-service";
import { sharedRolloutScopeDigest } from "@/server/ai/provider-control/shared-scoped-rollout-contract";
import { readSharedScopedRolloutScopeUsing } from "@/server/domain/room/shared-scoped-rollout-scope";
import { createSharedInterventionService } from "@/server/domain/room/shared-intervention-service";
import {
  createEcr001Wp15HardenedLegacyCountBoundary,
  type Ecr001Wp15LegacyCountRequest,
  type Ecr001Wp15LegacyFetch,
  type Ecr001Wp15LegacyFetchRequest,
} from "../../scripts/evaluation/ecr001-wp15-legacy-fetch";
import { createEcr001Wp15BudgetGate } from "../../scripts/evaluation/ecr001-wp15-budget";
import { openEcr001Wp15BatchReceipt } from "../../scripts/evaluation/ecr001-wp15-batch-receipt";
import {
  createEcr001Wp15SharedPairLegacyFetch,
  executeEcr001Wp15SharedPairLegacyTurn,
  readEcr001Wp15SharedPairLegacyReadback,
  type Ecr001Wp15SharedPairLegacyUpstreamGuard,
} from "../../scripts/evaluation/ecr001-wp15-shared-pair";
import { projectEcr001Wp15GenerationRequest } from "../../scripts/evaluation/ecr001-wp15-wire";
import {
  sharedAiSourceTimeCompatibilityRevision,
  sharedAiSourceTimeSelectorRevision,
} from "@/server/config/shared-ai-source-time-environment";
import {
  providerScopedRolloutAuthorities,
  providerSemanticBreakers,
  roomMessages,
  providerExposureAttempts,
} from "@/server/data/schema";
import { createActiveRoomHarness } from "./support/active-room-harness";
const configuration = parseOpenAIEnvironment({
  OPENAI_API_KEY: "synthetic-public-test-key",
  OPENAI_CREDENTIAL_PROFILE_KEY: "openai_primary_v1",
  OPENAI_ATTESTED_ORGANIZATION: "org_synthetic",
  OPENAI_ATTESTED_PROJECT: "proj_synthetic",
  OPENAI_SAFETY_IDENTIFIER_SECRET:
    "synthetic-public-safety-secret-32-characters",
  OPENAI_MODEL_PRIVATE: "gpt-5.6-luna",
  OPENAI_MODEL_SHARED: "gpt-5.6-sol",
  OPENAI_REASONING_EFFORT: "high",
  OPENAI_STORE: "false",
  MODEL_TIMEOUT_MS: "30000",
});
type CapturedRequest = {
  input: string;
  max_output_tokens: number;
  reasoning: unknown;
  text: unknown;
  prompt_cache_options: unknown;
};
const digest = (s: string) => createHash("sha256").update(s).digest("hex");
function responseFor(
  request: CapturedRequest,
  output: unknown,
  options: Readonly<{ cachedInputTokens?: number; topP?: number }> = {},
) {
  const cachedInputTokens = options.cachedInputTokens ?? 0;
  const inputTokens = 120;
  const outputTokens = 40;
  const text = JSON.parse(JSON.stringify(request.text)) as {
    format: {
      schema: Record<string, unknown>;
      [key: string]: unknown;
    };
    [key: string]: unknown;
  };
  const schema = { ...text.format.schema };
  delete schema.$schema;
  text.format = { ...text.format, schema, description: null };
  const promptCacheOptions = request.prompt_cache_options as {
    mode: string;
  };
  const response = new Response(
    JSON.stringify({
      id: "resp_synthetic_direct_mention",
      object: "response",
      created_at: 1,
      status: "completed",
      error: null,
      incomplete_details: null,
      instructions: null,
      max_output_tokens: request.max_output_tokens,
      model: configuration.OPENAI_MODEL_SHARED,
      output: [
        {
          id: "msg_synthetic_direct_mention",
          type: "message",
          status: "completed",
          role: "assistant",
          content: [
            {
              type: "output_text",
              text: JSON.stringify(output),
              annotations: [],
            },
          ],
        },
      ],
      parallel_tool_calls: false,
      temperature: 1,
      previous_response_id: null,
      service_tier: "default",
      background: false,
      reasoning: request.reasoning,
      store: false,
      text,
      prompt_cache_options: { ...promptCacheOptions, ttl: "30m" },
      prompt_cache_retention: "24h",
      tool_choice: "none",
      tools: [],
      top_p: options.topP ?? 0.98,
      truncation: "disabled",
      usage: {
        input_tokens: inputTokens,
        input_tokens_details: {
          cached_tokens: cachedInputTokens,
          cache_write_tokens: 0,
        },
        output_tokens: outputTokens,
        output_tokens_details: { reasoning_tokens: 4 },
        total_tokens: inputTokens + outputTokens,
      },
      metadata: {},
    }),
    {
      status: 200,
      headers: {
        "content-type": "application/json",
        "x-request-id": "req_synthetic_direct_mention",
      },
    },
  );
  Object.defineProperty(response, "url", {
    configurable: true,
    value: "https://api.openai.com/v1/responses",
  });
  return response;
}

describe("Persistent qualified Shared public admission", () => {
  let connection: DatabaseConnection;
  beforeAll(() => {
    connection = createDatabaseConnection(
      parseDemoSessionEnvironment(process.env),
    );
  });
  afterAll(async () => {
    await connection.close();
  });
  async function fixture(
    successor = false,
    holdResponse = false,
    replyTexts?: readonly string[],
  ) {
    const namespace = `shared-public-${randomUUID()}`;
    let now = new Date("2026-11-06T12:00:00Z");
    const harness = await createActiveRoomHarness({
      connection,
      fixtureNamespace: namespace,
      now,
      keyPrefix: `public-${randomUUID()}`,
    });
    const budget = parseRuntimeBudgetEnvironment({
      RUNTIME_BUDGET_PROFILE: "standalone_alpha_v1",
      RUNTIME_BUDGET_ENVIRONMENT: `public-${randomUUID()}`,
      RUNTIME_BUDGET_HASH_SECRET:
        "synthetic-public-budget-secret-with-32-characters",
    });
    if (budget.profileId === "disabled") throw Error("test budget required");
    const requests: Record<string, unknown>[] = [];
    let activeLegacyFetch: Ecr001Wp15LegacyFetch | null = null;
    let responseStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      responseStarted = resolve;
    });
    let releaseResponse!: () => void;
    const responseGate = new Promise<void>((resolve) => {
      releaseResponse = resolve;
    });
    const qualificationDigest = digest(namespace + ":reviewed");
    const environment: Record<string, string> = {
      CTX_SHARED_AI_ROLLOUT_MODE: "public",
      CTX_SHARED_AI_PUBLIC_QUALIFICATION_DIGEST: qualificationDigest,
    };
    const options = {
      database: connection.database,
      fixtureNamespace: namespace,
      configuration,
      environment,
      budgetEnvironment: budget,
      now: () => now,
      readRolloutScopeUsing: (
        database: Parameters<typeof readSharedScopedRolloutScopeUsing>[0],
        ref: Parameters<typeof readSharedScopedRolloutScopeUsing>[2],
      ) => readSharedScopedRolloutScopeUsing(database, namespace, ref),
      fetch: async (
        input: Parameters<typeof fetch>[0],
        init?: Parameters<typeof fetch>[1],
      ) => {
        const generationRequest = new Request(input, init);
        const syntheticResponse = async () => {
          const body = JSON.parse(
            await generationRequest.clone().text(),
          ) as CapturedRequest;
          const payload = JSON.parse(body.input);
          requests.push(payload);
          responseStarted();
          if (holdResponse) await responseGate;
          const replyText =
            replyTexts?.[requests.length - 1] ?? "A fictional shared reply.";
          return responseFor(body, {
            schemaVersion: "1",
            outputType: "shared_conversation",
            userVisibleText: replyText,
            sourceIds: [payload.conversationContext.currentSourceId],
            uncertainties: [],
            safetyCheckRequested: false,
            proposedActions: null,
            replyToSourceId: payload.conversationContext.currentSourceId,
            responseKind: "reflection",
          });
        };
        if (!activeLegacyFetch) return syntheticResponse();

        const request: Ecr001Wp15LegacyFetchRequest = Object.freeze({
          url: generationRequest.url,
          method: generationRequest.method.toUpperCase(),
          serializedRequest: await generationRequest.clone().text(),
          clientRequestId: generationRequest.headers.get("x-client-request-id"),
          abortSignal: generationRequest.signal,
        });
        return activeLegacyFetch(request, syntheticResponse);
      },
    };
    const profile = createSharedDirectMentionProvider(options).profile;
    environment.CTX_SHARED_AI_PUBLIC_PROFILE_DIGEST = profile.digest;
    const provider = createSharedDirectMentionProvider(options);
    const kernel = createProviderOperationService({
      database: connection.database,
      fixtureNamespace: namespace,
      now: () => now,
    });
    const breakerId = randomUUID();
    await kernel.registerAvailabilityGate({
      gateId: randomUUID(),
      credentialProfileKey: profile.profile.credentialProfileKey,
      projectKeyDigest: profile.profile.projectKeyDigest,
      endpointClass: "responses",
      state: "available",
      revision: 1,
      notBefore: null,
      reasonCode: "synthetic_available",
      decisionDigest: digest(namespace + ":available"),
    });
    if (successor) {
      const oldProfile = freezeProviderExecutionProfile({
        ...profile.profile,
        configFamily: { ...profile.profile.configFamily, version: "v4" },
      });
      const old = await kernel.registerSemanticBreaker({
        breakerId: randomUUID(),
        providerExecutionProfile: oldProfile.profile,
        revision: 1,
        reasonCode: "synthetic_old",
        decisionDigest: digest(namespace + ":old"),
      });
      await connection.database
        .update(providerSemanticBreakers)
        .set({ state: "open", revision: 2 })
        .where(eq(providerSemanticBreakers.breakerId, old.breakerId));
      await createSharedPublicQualificationService({
        database: connection.database,
        fixtureNamespace: namespace,
      }).register(
        {
          qualificationId: randomUUID(),
          breakerId,
          predecessorBreakerId: old.breakerId,
          expectedPredecessorRevision: 2,
          expectedPredecessorProfileDigest: oldProfile.digest,
          reviewedProfileDigest: profile.digest,
          decisionDigest: qualificationDigest,
        },
        profile.profile,
      );
    } else
      await kernel.registerSemanticBreaker({
        breakerId,
        providerExecutionProfile: profile.profile,
        revision: 1,
        reasonCode: "synthetic_qualified",
        decisionDigest: qualificationDigest,
      });
    const service = createSharedInterventionService({
      database: connection.database,
      fixtureNamespace: namespace,
      now: () => now,
      sourceTimeRuntime: {
        mode: "enforced",
        expectedCompatibilityRevision: sharedAiSourceTimeCompatibilityRevision,
        selectorRevision: sharedAiSourceTimeSelectorRevision,
        modelProvider: "openai",
      },
      directMentionProvider: provider,
    });
    async function send(
      h = harness,
      actor = h.maya.id,
      text = "@Emorapy please continue the shared conversation.",
      legacyFetchForTurn?: Ecr001Wp15LegacyFetch,
    ) {
      const room = await h.room.getRoom(actor, h.caseId);
      const id = randomUUID();
      const sent = await h.room.sendMessage(actor, h.caseId, {
        text,
        clientMessageId: id,
        expectedRoomVersion: room.roomVersion,
        facilitatorRequested: true,
        idempotencyKey: `public-send-${id}`,
      });
      const command = {
        directMentionMessageId: id,
        expectedRoomVersion: sent.room.roomVersion,
        expectedCharterVersion: sent.room.charter.version,
        idempotencyKey: `public-run-${id}`,
      };
      const previousLegacyFetch = activeLegacyFetch;
      if (legacyFetchForTurn) activeLegacyFetch = legacyFetchForTurn;
      try {
        const legacyTurn = legacyFetchForTurn
          ? await executeEcr001Wp15SharedPairLegacyTurn({
              service,
              actorId: actor,
              caseId: h.caseId,
              command,
              triggerText: text,
            })
          : null;
        const result =
          legacyTurn?.result ??
          (await service.request(actor, h.caseId, command));
        return { result, command, actor, caseId: h.caseId, legacyTurn };
      } finally {
        activeLegacyFetch = previousLegacyFetch;
      }
    }
    const room = await harness.room.getRoom(harness.maya.id, harness.caseId);
    return {
      namespace,
      harness,
      provider,
      service,
      options,
      requests,
      send,
      breakerId,
      responseStarted: started,
      releaseResponse,
      reference: { roomId: room.roomId, caseId: harness.caseId },
      advance: () => {
        now = new Date(now.getTime() + 2 * 3600000);
      },
    };
  }

  it("counts two legacy Shared requests before publishing two replies", async () => {
    const budget = createEcr001Wp15BudgetGate();
    const receiptDirectory = mkdtempSync(
      join(tmpdir(), "ecr001-wp15-shared-legacy-fetch-"),
    );
    const receiptPath = join(receiptDirectory, "batch.jsonl");
    const batchId = `shared-legacy-${randomUUID().replaceAll("-", "")}`;
    const sourceDigest = digest(`${batchId}:shared-legacy`);
    const batchReceipt = openEcr001Wp15BatchReceipt({
      path: receiptPath,
      batchId,
      sourceDigest,
    });
    let receiptClosed = false;
    try {
      const countRequests: Ecr001Wp15LegacyCountRequest[] = [];
      const observedGenerationRequests: Ecr001Wp15LegacyFetchRequest[] = [];
      const slotIds = ["shared_legacy_1", "shared_legacy_2"] as const;
      const upstreamGuard: Ecr001Wp15SharedPairLegacyUpstreamGuard = async (
        request,
        transport,
      ) => {
        if (request.method !== "POST") {
          throw new Error("Unexpected Shared transport method.");
        }
        if (
          request.url === "https://api.openai.com/v1/responses/input_tokens"
        ) {
          countRequests.push(request);
          return transport();
        }
        if (request.url !== "https://api.openai.com/v1/responses") {
          throw new Error("Unexpected Shared transport endpoint.");
        }

        const turnIndex = observedGenerationRequests.length;
        const slotId = slotIds[turnIndex];
        if (!slotId) throw new Error("Unexpected Shared generation.");
        observedGenerationRequests.push(request);
        const projection = projectEcr001Wp15GenerationRequest({
          lane: "shared_legacy",
          serializedRequest: request.serializedRequest,
        });
        if (
          projection.status !== "projected" ||
          projection.kind !== "legacy_shared_reply"
        ) {
          throw new Error("Expected the original Shared legacy wire.");
        }
        const receiptRecords = readFileSync(receiptPath, "utf8")
          .trimEnd()
          .split("\n")
          .map((line) => JSON.parse(line) as Record<string, unknown>);
        expect(receiptRecords).toHaveLength(turnIndex * 2 + 2);
        expect(receiptRecords.at(-1)).toMatchObject({
          schemaVersion: "ecr001_wp15_batch_receipt/1",
          event: "generation_reserved",
          sequence: turnIndex + 1,
          slotId,
          requestDigest: projection.requestDigest,
          reservedNanoUsd: expect.any(Number),
        });
        return transport();
      };
      const countBoundary = createEcr001Wp15HardenedLegacyCountBoundary({
        environment: Object.freeze({}),
        profile: {
          credentialProfileKey: "ecr001_wp15_shared_legacy_synthetic",
          apiKey: "synthetic-ecr001-wp15-shared-count-key",
          organization: null,
          project: null,
          timeoutMs: 5_000,
        },
        fetch: async (input, init) => {
          const request = new Request(input, init);
          const outboundRequest: Ecr001Wp15LegacyCountRequest = Object.freeze({
            url: request.url,
            method: request.method.toUpperCase(),
            serializedRequest: await request.clone().text(),
            clientRequestId: request.headers.get("x-client-request-id"),
          });
          return upstreamGuard(
            outboundRequest,
            async () =>
              new Response(
                JSON.stringify({
                  object: "response.input_tokens",
                  input_tokens: 120,
                }),
                {
                  status: 200,
                  headers: {
                    "content-type": "application/json",
                    "x-request-id": `req_shared_legacy_count_${countRequests.length}`,
                  },
                },
              ),
          );
        },
      });

      const legacyFetchBySlot = {
        shared_legacy_1: createEcr001Wp15SharedPairLegacyFetch({
          slotId: "shared_legacy_1",
          budget,
          receipt: batchReceipt,
          countBoundary,
          upstreamGuard,
        }),
        shared_legacy_2: createEcr001Wp15SharedPairLegacyFetch({
          slotId: "shared_legacy_2",
          budget,
          receipt: batchReceipt,
          countBoundary,
          upstreamGuard,
        }),
      };
      const replyTexts = [
        "Maya's fictional reply for the shared plan.",
        "Daniel's fictional follow-up for the shared plan.",
      ] as const;
      const f = await fixture(false, false, replyTexts);
      expect(await f.provider.readiness(f.reference)).toEqual({ ready: true });

      const ordinaryTexts = [
        "我星期三晚上七點可以。我希望喺屋企傾。",
        "我星期六朝早十一點可以。我想喺公園傾。",
      ] as const;
      const ordinaryMessages: { id: string; actor: string; text: string }[] =
        [];
      for (const [index, actor] of [
        f.harness.maya.id,
        f.harness.daniel.id,
      ].entries()) {
        const room = await f.harness.room.getRoom(actor, f.harness.caseId);
        const id = randomUUID();
        await f.harness.room.sendMessage(actor, f.harness.caseId, {
          text: ordinaryTexts[index]!,
          clientMessageId: id,
          expectedRoomVersion: room.roomVersion,
          facilitatorRequested: false,
          idempotencyKey: `public-ordinary-${id}`,
        });
        ordinaryMessages.push({
          id,
          actor,
          text: ordinaryTexts[index]!,
        });
      }

      const mentionTurns = [
        {
          actor: f.harness.maya.id,
          text: "@Emorapy 請整理我哋各自嘅時間同地點，講清楚有咩未傾掂。",
        },
        {
          actor: f.harness.daniel.id,
          text: "@Emorapy 而家係我問。請分開我同對方嘅提議，講清楚地點係咪已經有共識。",
        },
      ] as const;
      const sentTurns: Awaited<ReturnType<typeof f.send>>[] = [];
      let visibleRooms:
        | readonly [
            Awaited<ReturnType<typeof f.harness.room.getRoom>>,
            Awaited<ReturnType<typeof f.harness.room.getRoom>>,
          ]
        | null = null;
      for (const [index, turn] of mentionTurns.entries()) {
        const slotId = slotIds[index];
        if (!slotId) throw new Error("Expected an explicit Shared slot.");
        const sent = await f.send(
          f.harness,
          turn.actor,
          turn.text,
          legacyFetchBySlot[slotId],
        );
        const legacyTurn = sent.legacyTurn;
        if (!legacyTurn)
          throw new Error("Expected verified Shared legacy turn.");
        const readback = await readEcr001Wp15SharedPairLegacyReadback({
          roomId: f.reference.roomId,
          caseId: f.harness.caseId,
          participantIds: [f.harness.maya.id, f.harness.daniel.id],
          turn: legacyTurn,
          readRoom: (actorId, caseId) =>
            f.harness.room.getRoom(actorId, caseId),
        });
        if (readback === null)
          throw new Error("Shared legacy readback failed.");
        visibleRooms = readback.rooms;
        expect(readback.replyText).toBe(replyTexts[index]);
        expect(sent.result.receipt).toMatchObject({
          idempotencyStatus: "created",
          operationId: expect.any(String),
        });
        expect(sent.result.result.message).toMatchObject({
          authorType: "shared_facilitator",
          text: replyTexts[index],
        });
        sentTurns.push(sent);
      }
      expect(
        new Set(sentTurns.map((sent) => sent.result.receipt.operationId)).size,
      ).toBe(2);
      expect(f.requests).toHaveLength(2);
      expect(observedGenerationRequests).toHaveLength(2);
      expect(countRequests).toHaveLength(2);

      const participantIds = [f.harness.maya.id, f.harness.daniel.id].sort();
      const speakerFor = (actorId: string) =>
        actorId === participantIds[0] ? "participant_a" : "participant_b";
      const projectedTurns = observedGenerationRequests.map(
        (generationRequest, index) => {
          const countRequest = countRequests[index];
          if (!generationRequest.clientRequestId || !countRequest) {
            throw new Error("Expected the exact Shared count and generation.");
          }
          const projection = projectEcr001Wp15GenerationRequest({
            lane: "shared_legacy",
            serializedRequest: generationRequest.serializedRequest,
          });
          if (
            projection.status !== "projected" ||
            projection.kind !== "legacy_shared_reply"
          ) {
            throw new Error("Expected the Shared legacy request projection.");
          }
          expect(digest(generationRequest.serializedRequest)).toBe(
            projection.requestDigest,
          );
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

          const wire = JSON.parse(generationRequest.serializedRequest) as {
            model?: unknown;
            max_output_tokens?: unknown;
            input?: unknown;
            reasoning?: unknown;
            service_tier?: unknown;
            truncation?: unknown;
            prompt_cache_options?: unknown;
            text?: unknown;
          };
          expect(wire).toMatchObject({
            model: configuration.OPENAI_MODEL_SHARED,
            max_output_tokens: 800,
            reasoning: {
              context: "current_turn",
              mode: "standard",
              effort: "medium",
              summary: null,
            },
            service_tier: "default",
            truncation: "disabled",
            prompt_cache_options: { mode: "explicit" },
          });
          expect(wire.text).toEqual(projection.countRequest.text);
          if (typeof wire.input !== "string") {
            throw new Error("Expected the original Shared model input string.");
          }
          const modelInput = JSON.parse(wire.input) as {
            taskId?: unknown;
            purpose?: unknown;
            sources?: readonly {
              sourceId: string;
              authority: string;
              text: string;
            }[];
            conversationContext?: {
              currentSourceId: string;
              currentSpeaker: string;
              sourceSpeakers: readonly {
                sourceId: string;
                speaker: string;
              }[];
            };
          };
          const sent = sentTurns[index]!;
          const triggerSourceId = `message:${sent.command.directMentionMessageId}:v1`;
          expect(modelInput).toMatchObject({
            taskId: "AI-SHR-CONVERSE-001",
            purpose: "shared_conversation",
            conversationContext: {
              currentSourceId: triggerSourceId,
              currentSpeaker: speakerFor(sent.actor),
            },
          });
          expect(modelInput.sources).toContainEqual({
            sourceId: triggerSourceId,
            authority: "shared_human_message",
            text: mentionTurns[index]!.text,
          });
          expect(modelInput.conversationContext?.sourceSpeakers).toContainEqual(
            {
              sourceId: triggerSourceId,
              speaker: speakerFor(sent.actor),
            },
          );
          for (const message of ordinaryMessages) {
            const sourceId = `message:${message.id}:v1`;
            expect(modelInput.sources).toContainEqual({
              sourceId,
              authority: "shared_human_message",
              text: message.text,
            });
            expect(
              modelInput.conversationContext?.sourceSpeakers,
            ).toContainEqual({
              sourceId,
              speaker: speakerFor(message.actor),
            });
          }
          return { generationRequest, projection, modelInput };
        },
      );
      const firstReply = sentTurns[0]!.result.result.message;
      const firstReplySourceId = `message:${firstReply.id}:v1`;
      const secondIncludesFirstReply =
        projectedTurns[1]!.modelInput.sources?.some(
          ({ sourceId, authority }) =>
            sourceId === firstReplySourceId &&
            authority === "shared_ai_message_context",
        );
      expect(secondIncludesFirstReply).toBe(true);

      if (!visibleRooms) throw new Error("Expected two-party Shared readback.");
      for (const room of visibleRooms) {
        for (const message of ordinaryMessages) {
          expect(
            room.messages.find(({ id }) => id === message.id),
          ).toMatchObject({
            authorType: "human",
            authorUserId: message.actor,
            text: message.text,
          });
        }
      }

      for (const sent of sentTurns) {
        const replay = await f.service.request(
          sent.actor,
          sent.caseId,
          sent.command,
        );
        expect(replay).toMatchObject({
          receipt: {
            operationId: sent.result.receipt.operationId,
            idempotencyStatus: "replayed",
          },
          result: { message: { id: sent.result.result.message.id } },
        });
      }
      expect(countRequests).toHaveLength(2);
      expect(observedGenerationRequests).toHaveLength(2);
      expect(f.requests).toHaveLength(2);
      expect(budget.snapshot()).toMatchObject({
        status: "ready",
        countCallsStarted: 2,
        countedInputs: projectedTurns.map(({ projection }, index) => ({
          lane: "shared_legacy",
          slotId: slotIds[index],
          model: "gpt-5.6-sol",
          requestDigest: projection.requestDigest,
          projectionDigest: projection.projectionDigest,
          inputTokens: 120,
        })),
        generatedSlots: slotIds,
      });

      batchReceipt.close();
      receiptClosed = true;
      const receiptRecords = readFileSync(receiptPath, "utf8")
        .trimEnd()
        .split("\n")
        .map((line) => JSON.parse(line) as Record<string, unknown>);
      expect(receiptRecords).toHaveLength(5);
      expect(receiptRecords[0]).toEqual({
        schemaVersion: "ecr001_wp15_batch_receipt/1",
        event: "batch_opened",
        batchId,
        sourceDigest,
      });
      const reservationRecords = receiptRecords.filter(
        (record) => record.event === "generation_reserved",
      );
      expect(reservationRecords).toHaveLength(2);
      expect(
        reservationRecords.map(({ sequence, slotId, requestDigest }) => ({
          sequence,
          slotId,
          requestDigest,
        })),
      ).toEqual(
        projectedTurns.map(({ projection }, index) => ({
          sequence: index + 1,
          slotId: slotIds[index],
          requestDigest: projection.requestDigest,
        })),
      );
      expect(
        reservationRecords.every(
          ({ reservedNanoUsd }) =>
            typeof reservedNanoUsd === "number" && reservedNanoUsd > 0,
        ),
      ).toBe(true);
      expect(
        receiptRecords
          .filter((record) => record.event === "generation_result")
          .map(({ sequence, slotId, requestDigest, outcome }) => ({
            sequence,
            slotId,
            requestDigest,
            outcome,
          })),
      ).toEqual(
        projectedTurns.map(({ projection }, index) => ({
          sequence: index + 1,
          slotId: slotIds[index],
          requestDigest: projection.requestDigest,
          outcome: "completed",
        })),
      );
    } finally {
      if (!receiptClosed) batchReceipt.close();
      unlinkSync(receiptPath);
      rmdirSync(receiptDirectory);
    }
  });

  it.each([false, true])(
    "publishes repeatedly, preserves AI context, survives one hour and admits another Room (successor=%s)",
    async (successor) => {
      const f = await fixture(successor);
      expect(await f.provider.readiness(f.reference)).toEqual({ ready: true });
      const first = await f.send();
      await f.service.request(first.actor, first.caseId, first.command);
      expect(f.requests).toHaveLength(1);
      f.advance();
      await f.send(f.harness, f.harness.daniel.id);
      expect(f.requests).toHaveLength(2);
      const sources = f.requests[1]!.sources as { authority: string }[];
      expect(
        sources.some((s) => s.authority === "shared_ai_message_context"),
      ).toBe(true);
      const second = await createActiveRoomHarness({
        connection,
        fixtureNamespace: f.namespace,
        now: new Date("2026-11-06T14:00:00Z"),
        keyPrefix: `second-${randomUUID()}`,
        principals: [f.harness.maya, f.harness.daniel],
        relationshipAlreadyLinked: true,
      });
      await f.send(second);
      expect(f.requests).toHaveLength(3);
      expect(
        await connection.database
          .select()
          .from(providerScopedRolloutAuthorities)
          .where(
            eq(providerScopedRolloutAuthorities.fixtureNamespace, f.namespace),
          ),
      ).toHaveLength(0);
      expect(
        await connection.database
          .select()
          .from(roomMessages)
          .where(
            and(
              eq(roomMessages.fixtureNamespace, f.namespace),
              eq(roomMessages.authorType, "shared_facilitator"),
            ),
          ),
      ).toHaveLength(3);
      expect(
        await connection.database
          .select()
          .from(providerExposureAttempts)
          .where(eq(providerExposureAttempts.fixtureNamespace, f.namespace)),
      ).toHaveLength(3);
    },
  );
  it.each([false, true])(
    "denies wrong profile/evidence, unknown Rooms and an opened breaker (successor=%s)",
    async (successor) => {
      const f = await fixture(successor);
      for (const field of [
        "CTX_SHARED_AI_PUBLIC_PROFILE_DIGEST",
        "CTX_SHARED_AI_PUBLIC_QUALIFICATION_DIGEST",
      ]) {
        const bad = createSharedDirectMentionProvider({
          ...f.options,
          environment: { ...f.options.environment, [field]: "f".repeat(64) },
        });
        expect(await bad.readiness(f.reference)).toMatchObject({
          ready: false,
        });
      }
      expect(
        await f.provider.readiness({ ...f.reference, roomId: randomUUID() }),
      ).toMatchObject({ ready: false });
      await connection.database
        .update(providerSemanticBreakers)
        .set({ state: "open", revision: 2 })
        .where(eq(providerSemanticBreakers.breakerId, f.breakerId));
      expect(await f.provider.readiness(f.reference)).toMatchObject({
        ready: false,
      });
      expect(f.requests).toHaveLength(0);
    },
  );
  it("withholds a late provider reply when the public successor opens after dispatch", async () => {
    const f = await fixture(true, true);
    const pending = f.send().then(
      (value) => ({ value }),
      (error) => ({ error }),
    );
    await f.responseStarted;
    await connection.database
      .update(providerSemanticBreakers)
      .set({ state: "open", revision: 2 })
      .where(eq(providerSemanticBreakers.breakerId, f.breakerId));
    f.releaseResponse();
    expect(await pending).toMatchObject({
      error: { code: "model_unavailable" },
    });
    expect(f.requests).toHaveLength(1);
    const attempts = await connection.database
      .select()
      .from(providerExposureAttempts)
      .where(eq(providerExposureAttempts.fixtureNamespace, f.namespace));
    expect(attempts).toHaveLength(1);
    expect(attempts[0]?.publicationOutcome).toBe("withheld");
    const messages = await connection.database
      .select()
      .from(roomMessages)
      .where(
        and(
          eq(roomMessages.fixtureNamespace, f.namespace),
          eq(roomMessages.authorType, "shared_facilitator"),
        ),
      );
    expect(messages).toHaveLength(0);
    expect(await f.provider.readiness(f.reference)).toEqual({
      ready: false,
      reason: "provider_handoff_disabled",
    });
  });
  it("does not let a scoped grant borrow a permanent public successor", async () => {
    const f = await fixture(true);
    const scope = await readSharedScopedRolloutScopeUsing(
      connection.database,
      f.namespace,
      f.reference,
    );
    if (!scope) throw Error("fixture scope missing");
    const now = f.options.now();
    const scoped = createSharedScopedRolloutService({
      database: connection.database,
      fixtureNamespace: f.namespace,
      profileDigest: f.provider.profile.digest,
      mode: "scoped",
      now: f.options.now,
    });
    await scoped.register({
      rolloutId: randomUUID(),
      scopeDigest: sharedRolloutScopeDigest(f.namespace, scope),
      providerExecutionProfileDigest: f.provider.profile.digest,
      revision: 1,
      state: "active",
      notBefore: now,
      expiresAt: new Date(now.getTime() + 3600000),
      ceilingNanoUsd: 100000000,
    });
    expect(await scoped.resolve(scope)).not.toBeNull();
    const provider = createSharedDirectMentionProvider({
      ...f.options,
      environment: { CTX_SHARED_AI_ROLLOUT_MODE: "scoped" },
    });
    expect(await provider.readiness(f.reference)).toMatchObject({
      ready: false,
    });
    expect(f.requests).toHaveLength(0);
    expect(await f.provider.readiness(f.reference)).toMatchObject({
      ready: true,
    });
  });
});
