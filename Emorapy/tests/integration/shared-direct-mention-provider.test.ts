import { createSharedSemanticQualificationService } from "@/server/runtime/shared-semantic-qualification-service";
import { readSharedScopedRolloutScopeUsing } from "@/server/domain/room/shared-scoped-rollout-scope";
import { sharedRolloutScopeDigest } from "@/server/ai/provider-control/shared-scoped-rollout-contract";
import { createSharedScopedRolloutService } from "@/server/runtime/shared-scoped-rollout-service";
import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { and, eq, sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { modelTaskRegistry } from "@/server/ai/contracts/task-registry";
import { parseDemoSessionEnvironment } from "@/server/config/demo-session-environment";
import { parseOpenAIEnvironment } from "@/server/config/openai-environment";
import {
  sharedAiSourceTimeCompatibilityRevision,
  sharedAiSourceTimeSelectorRevision,
} from "@/server/config/shared-ai-source-time-environment";
import { parseRuntimeBudgetEnvironment } from "@/server/config/runtime-budget-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import {
  aiInterventions,
  caseParticipants,
  providerBudgetReservations,
  providerNodeBudgetTruth,
  providerOperationGraphs,
  providerOperationNodes,
  providerScopedRolloutAuthorities,
  modelExecutionReceipts,
  providerExposureAttempts,
  providerSemanticBreakers,
  providerSemanticQualificationEpochs,
  runtimeModelBudgetDecisions,
  roomMessages,
} from "@/server/data/schema";
import { createSharedModelExecutionReadinessResolver } from "@/server/runtime/shared-model-execution-readiness";
import { createRoomService } from "@/server/domain/room/room-service";
import { createSharedInterventionService } from "@/server/domain/room/shared-intervention-service";
import { createRoomMessageFutureAiUseService } from "@/server/domain/room/room-message-future-ai-use-service";
import { createProviderOperationService } from "@/server/runtime/provider-operation-service";
import { createSharedDirectMentionProvider } from "@/server/runtime/shared-direct-mention-provider";
import { createActiveRoomHarness } from "./support/active-room-harness";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);
const currentTime = new Date("2026-09-25T12:00:00.000Z");
const demoEnvironment = parseDemoSessionEnvironment(process.env);
const runNamespace = `${demoEnvironment.DEMO_FIXTURE_NAMESPACE.slice(0, 16)}-ctx004a-${randomUUID()}`;

const configuration = parseOpenAIEnvironment({
  OPENAI_API_KEY: "synthetic-openai-test-key",
  OPENAI_CREDENTIAL_PROFILE_KEY: "openai_primary_v1",
  OPENAI_ATTESTED_ORGANIZATION: "org_synthetic",
  OPENAI_ATTESTED_PROJECT: "proj_synthetic",
  OPENAI_SAFETY_IDENTIFIER_SECRET:
    "synthetic-safety-identifier-secret-32-characters",
  OPENAI_MODEL_PRIVATE: "gpt-5.6-luna",
  OPENAI_MODEL_SHARED: "gpt-5.6-sol",
  OPENAI_REASONING_EFFORT: "medium",
  OPENAI_REASONING_EFFORT_SHARED_CONVERSATION: "high",
  OPENAI_STORE: "false",
  MODEL_TIMEOUT_MS: "30000",
});

const parsedBudgetEnvironment = parseRuntimeBudgetEnvironment({
  RUNTIME_BUDGET_PROFILE: "standalone_alpha_v1",
  RUNTIME_BUDGET_ENVIRONMENT: `ctx004a-${randomUUID()}`,
  RUNTIME_BUDGET_HASH_SECRET:
    "synthetic-runtime-budget-hash-secret-32-characters",
});
if (parsedBudgetEnvironment.profileId === "disabled") {
  throw new Error(
    "The direct-Mention provider test requires an active budget.",
  );
}
const budgetEnvironment = parsedBudgetEnvironment;

const sourceTimeRuntime = {
  mode: "enforced" as const,
  expectedCompatibilityRevision: sharedAiSourceTimeCompatibilityRevision,
  selectorRevision: sharedAiSourceTimeSelectorRevision,
  modelProvider: "openai" as const,
};

type CapturedRequest = {
  input: string;
  max_output_tokens: number;
  reasoning: unknown;
  text: unknown;
  prompt_cache_options: unknown;
};

function directMentionOutput(mentionId: string, userVisibleText: string) {
  const replySourceId = `message:${mentionId}:v1`;
  return {
    schemaVersion: "1",
    outputType: "shared_conversation",
    userVisibleText,
    sourceIds: [replySourceId],
    uncertainties: [],
    safetyCheckRequested: false,
    proposedActions: null,
    replyToSourceId: replySourceId,
    responseKind: "reflection",
  };
}

function digest(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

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

describe.each(["legacy", "epoch", "public"] as const)(
  "CTX-004A shared direct-Mention provider (%s)",
  (qualificationMode) => {
    let connection: DatabaseConnection;
    let harnessIndex = 0;

    beforeAll(async () => {
      connection = createDatabaseConnection(
        parseDemoSessionEnvironment(process.env),
      );
      await migrate(connection.database, { migrationsFolder });
    });

    afterAll(async () => {
      await connection.close();
    });

    async function createHarness(label: string) {
      harnessIndex += 1;
      return createActiveRoomHarness({
        connection,
        fixtureNamespace: `${runNamespace}-${qualificationMode}-${label}-${harnessIndex}`,
        now: currentTime,
        keyPrefix: `ctx004a-direct-${qualificationMode}-${label}-${harnessIndex}`,
      });
    }

    async function sendSourceAndMention(
      harness: Awaited<ReturnType<typeof createHarness>>,
      label: string,
      speaker: "maya" | "daniel" = "maya",
    ) {
      const sourceId = randomUUID();
      const sourceText = `For ${label}, we agreed to compare two calm options before choosing.`;
      const currentRoom = await harness.room.getRoom(
        harness.maya.id,
        harness.caseId,
      );
      const source = await harness.room.sendMessage(
        harness.maya.id,
        harness.caseId,
        {
          text: sourceText,
          clientMessageId: sourceId,
          expectedRoomVersion: currentRoom.roomVersion,
          idempotencyKey: `ctx004a-${label}-source`,
        },
      );
      const mentionId = randomUUID();
      const mentionAuthor = speaker === "maya" ? harness.maya : harness.daniel;
      const mention = await harness.room.sendMessage(
        mentionAuthor.id,
        harness.caseId,
        {
          text: `@Emorapy, reflect only on the ${label} options we just discussed.`,
          clientMessageId: mentionId,
          expectedRoomVersion: source.room.roomVersion,
          facilitatorRequested: true,
          idempotencyKey: `ctx004a-${label}-mention`,
        },
      );
      return {
        source,
        sourceId,
        sourceText,
        actorUserId: mentionAuthor.id,
        mention,
        mentionId,
        mentionText: `@Emorapy, reflect only on the ${label} options we just discussed.`,
      };
    }

    async function createProvider(
      harness: Awaited<ReturnType<typeof createHarness>>,
      fetch: typeof globalThis.fetch,
    ) {
      const fixtureNamespace = harness.fixtureNamespace;
      const nativeRoom = await harness.room.getRoom(
        harness.maya.id,
        harness.caseId,
      );
      const reference = { roomId: nativeRoom.roomId, caseId: harness.caseId };
      const scope = await readSharedScopedRolloutScopeUsing(
        connection.database,
        fixtureNamespace,
        reference,
      );
      if (!scope) throw new Error("Expected canonical rollout scope");
      const providerOptions = {
        readRolloutScopeUsing: (
          database: Parameters<typeof readSharedScopedRolloutScopeUsing>[0],
          ref: Parameters<typeof readSharedScopedRolloutScopeUsing>[2],
        ) => readSharedScopedRolloutScopeUsing(database, fixtureNamespace, ref),
        database: connection.database,
        fixtureNamespace,
        configuration,
        environment: { CTX_SHARED_AI_ROLLOUT_MODE: "scoped" },
        budgetEnvironment,
        fetch,
        now: () => currentTime,
      };
      const initial = createSharedDirectMentionProvider(providerOptions);
      const provider =
        qualificationMode === "public"
          ? createSharedDirectMentionProvider({
              ...providerOptions,
              environment: {
                CTX_SHARED_AI_ROLLOUT_MODE: "public",
                CTX_SHARED_AI_PUBLIC_PROFILE_DIGEST: initial.profile.digest,
                CTX_SHARED_AI_PUBLIC_QUALIFICATION_DIGEST: digest(
                  `${fixtureNamespace}:breaker`,
                ),
              },
            })
          : initial;
      const kernel = createProviderOperationService({
        database: connection.database,
        fixtureNamespace,
        now: () => currentTime,
      });
      await kernel.registerAvailabilityGate({
        gateId: randomUUID(),
        credentialProfileKey: provider.profile.profile.credentialProfileKey,
        projectKeyDigest: provider.profile.profile.projectKeyDigest,
        endpointClass: "responses",
        state: "available",
        revision: 1,
        notBefore: null,
        reasonCode: "synthetic_test_available",
        decisionDigest: digest(`${fixtureNamespace}:availability`),
      });
      const predecessorId = randomUUID();
      await kernel.registerSemanticBreaker({
        breakerId: predecessorId,
        providerExecutionProfile: provider.profile.profile,
        revision: 1,
        reasonCode: "synthetic_test_closed",
        decisionDigest: digest(`${fixtureNamespace}:breaker`),
      });
      if (qualificationMode === "public") {
        await expect(provider.readiness(reference)).resolves.toEqual({
          ready: true,
        });
        return provider;
      }
      const epochId = qualificationMode === "epoch" ? randomUUID() : null;
      if (epochId) {
        await connection.database
          .update(providerSemanticBreakers)
          .set({
            state: "open",
            revision: 2,
            reasonCode: "synthetic_prior_probe_stopped",
            updatedAt: currentTime,
          })
          .where(eq(providerSemanticBreakers.breakerId, predecessorId));
        await createSharedSemanticQualificationService({
          database: connection.database,
          fixtureNamespace,
          now: () => currentTime,
        }).register(
          {
            epochId,
            breakerId: randomUUID(),
            predecessorBreakerId: predecessorId,
            expectedPredecessorRevision: 2,
            room: reference,
            expectedScopeDigest: sharedRolloutScopeDigest(
              fixtureNamespace,
              scope,
            ),
            decisionDigest: digest(`${fixtureNamespace}:epoch-decision`),
            notBefore: currentTime,
            expiresAt: new Date(currentTime.getTime() + 60000),
            ceilingNanoUsd: 250000000,
          },
          provider.profile.profile,
        );
      }
      const rolloutId = randomUUID();
      const rollout = createSharedScopedRolloutService({
        database: connection.database,
        fixtureNamespace,
        profileDigest: provider.profile.digest,
        mode: "scoped",
        now: () => currentTime,
      });
      await rollout.register({
        rolloutId,
        qualificationEpochId: epochId,
        scopeDigest: sharedRolloutScopeDigest(fixtureNamespace, scope),
        providerExecutionProfileDigest: provider.profile.digest,
        revision: 1,
        state: epochId ? "disabled" : "active",
        notBefore: currentTime,
        expiresAt: new Date(currentTime.getTime() + 60000),
        ceilingNanoUsd: 250000000,
      });
      if (epochId) {
        await expect(provider.readiness(reference)).resolves.toMatchObject({
          ready: false,
        });
        await rollout.activate(rolloutId, 1);
      }
      await expect(provider.readiness(reference)).resolves.toEqual({
        ready: true,
      });
      return provider;
    }

    async function sharedFacilitatorMessages(
      harness: Awaited<ReturnType<typeof createHarness>>,
    ) {
      return connection.database
        .select({ id: roomMessages.id, text: roomMessages.displayContent })
        .from(roomMessages)
        .where(
          and(
            eq(roomMessages.fixtureNamespace, harness.fixtureNamespace),
            eq(roomMessages.caseId, harness.caseId),
            eq(roomMessages.authorType, "shared_facilitator"),
          ),
        );
    }

    it.each(["maya", "daniel"] as const)(
      "[EMO-CTX-007] reserves the actual Shared UTF-8 request for %s",
      async (speaker) => {
        const harness = await createHarness(`wire-budget-${speaker}`);
        const author = harness[speaker];
        const partner = speaker === "maya" ? harness.daniel : harness.maya;
        const sourceId = randomUUID();
        const mentionId = randomUUID();
        const sourceText =
          'A fictional caf\u00e9 discussion \u{1F642}: "listen", then compare.';
        const mentionText =
          "@Emorapy, reflect on the r\u00e9sum\u00e9 and the \u{1F642} context.";
        const room = await harness.room.getRoom(author.id, harness.caseId);
        const source = await harness.room.sendMessage(
          partner.id,
          harness.caseId,
          {
            text: sourceText,
            clientMessageId: sourceId,
            expectedRoomVersion: room.roomVersion,
            idempotencyKey: `ctx007-wire-${speaker}-source`,
          },
        );
        const mention = await harness.room.sendMessage(
          author.id,
          harness.caseId,
          {
            text: mentionText,
            clientMessageId: mentionId,
            expectedRoomVersion: source.room.roomVersion,
            facilitatorRequested: true,
            idempotencyKey: `ctx007-wire-${speaker}-mention`,
          },
        );
        const captured: Array<{
          byteLength: number;
          codeUnits: number;
          outputLimit: number;
          reasoning: unknown;
          hasSource: boolean;
          hasMention: boolean;
        }> = [];
        const fetch: typeof globalThis.fetch = async (input, init) => {
          const serialized = await new Request(input, init).text();
          const body = JSON.parse(serialized) as CapturedRequest;
          const modelInput = JSON.parse(body.input) as {
            sources: Array<{ sourceId: string; text: string }>;
          };
          captured.push({
            byteLength: Buffer.byteLength(serialized, "utf8"),
            codeUnits: serialized.length,
            outputLimit: body.max_output_tokens,
            reasoning: body.reasoning,
            hasSource: modelInput.sources.some(
              (source) =>
                source.sourceId === `message:${sourceId}:v1` &&
                source.text === sourceText,
            ),
            hasMention: modelInput.sources.some(
              (source) =>
                source.sourceId === `message:${mentionId}:v1` &&
                source.text === mentionText,
            ),
          });
          return responseFor(
            body,
            directMentionOutput(
              mentionId,
              "You can compare the two options together.",
            ),
          );
        };
        const provider = await createProvider(harness, fetch);
        const service = createSharedInterventionService({
          database: connection.database,
          fixtureNamespace: harness.fixtureNamespace,
          now: () => currentTime,
          sourceTimeRuntime,
          directMentionProvider: provider,
        });
        const request = {
          directMentionMessageId: mentionId,
          expectedRoomVersion: mention.room.roomVersion,
          expectedCharterVersion: mention.room.charter.version,
          idempotencyKey: `ctx007-wire-${speaker}-request`,
        };
        const first = await service.request(author.id, harness.caseId, request);
        const replay = await service.request(
          author.id,
          harness.caseId,
          request,
        );
        expect(replay.receipt).toMatchObject({
          operationId: first.receipt.operationId,
          idempotencyStatus: "replayed",
        });
        expect(captured).toHaveLength(1);
        const wire = captured[0]!;
        expect(wire.byteLength).toBeGreaterThan(wire.codeUnits);
        expect(wire.hasSource).toBe(true);
        expect(wire.hasMention).toBe(true);
        expect(wire.outputLimit).toBe(800);
        expect(wire.reasoning).toMatchObject({
          context: "current_turn",
          mode: "standard",
          effort: "high",
          summary: null,
        });
        expect(wire.outputLimit).toBe(
          modelTaskRegistry["AI-SHR-CONVERSE-001"].maxOutputTokens,
        );
        // Fixed synthetic test-profile rates, not real-world provider pricing.
        const expectedReservation = wire.byteLength * 6_250 + 800 * 30_000;
        const graphId = first.receipt.operationId;
        const [node] = await connection.database
          .select({
            input: providerOperationNodes.worstCaseInputTokens,
            output: providerOperationNodes.worstCaseOutputTokens,
            amount: providerOperationNodes.worstCaseNanoUsd,
          })
          .from(providerOperationNodes)
          .where(
            and(
              eq(
                providerOperationNodes.fixtureNamespace,
                harness.fixtureNamespace,
              ),
              eq(providerOperationNodes.graphId, graphId),
            ),
          );
        const [graphBudget] = await connection.database
          .select({
            input: providerBudgetReservations.reservedInputTokens,
            output: providerBudgetReservations.reservedOutputTokens,
            amount: providerBudgetReservations.reservedNanoUsd,
          })
          .from(providerBudgetReservations)
          .where(
            and(
              eq(
                providerBudgetReservations.fixtureNamespace,
                harness.fixtureNamespace,
              ),
              eq(providerBudgetReservations.graphId, graphId),
            ),
          );
        const [nodeBudget] = await connection.database
          .select({
            input: providerNodeBudgetTruth.reservedInputTokens,
            output: providerNodeBudgetTruth.reservedOutputTokens,
            amount: providerNodeBudgetTruth.reservedNanoUsd,
          })
          .from(providerNodeBudgetTruth)
          .where(
            and(
              eq(
                providerNodeBudgetTruth.fixtureNamespace,
                harness.fixtureNamespace,
              ),
              eq(providerNodeBudgetTruth.graphId, graphId),
            ),
          );
        const [runtimeBudget] = await connection.database
          .select({ amount: runtimeModelBudgetDecisions.reservedNanoUsd })
          .from(runtimeModelBudgetDecisions)
          .where(
            and(
              eq(
                runtimeModelBudgetDecisions.environmentName,
                budgetEnvironment.environmentName,
              ),
              eq(runtimeModelBudgetDecisions.operationId, graphId),
              eq(runtimeModelBudgetDecisions.attemptNumber, 1),
            ),
          );
        const expected = {
          input: wire.byteLength,
          output: 800,
          amount: expectedReservation,
        };
        expect(node).toEqual(expected);
        expect(graphBudget).toEqual(expected);
        // Node budget truth belongs to count-admission graphs, not this
        // single-node Direct Mention path.
        expect(nodeBudget).toBeUndefined();
        expect(runtimeBudget).toEqual({ amount: expectedReservation });
        const [modelReceipt] = await connection.database
          .select()
          .from(modelExecutionReceipts)
          .where(eq(modelExecutionReceipts.operationId, graphId))
          .limit(1);
        expect(modelReceipt).toMatchObject({
          requestedModel: configuration.OPENAI_MODEL_SHARED,
          reasoningEffort: "high",
        });
        expect(await sharedFacilitatorMessages(harness)).toHaveLength(1);
      },
    );

    it.each(["maya", "daniel"] as const)(
      "lets %s publish the exact selected sources once and replay without another handoff",
      async (speaker) => {
        const harness = await createHarness(`success-${speaker}`);
        const {
          sourceId,
          sourceText,
          mention,
          mentionId,
          mentionText,
          actorUserId,
        } = await sendSourceAndMention(
          harness,
          `quiet-garden-${speaker}`,
          speaker,
        );
        const captured: CapturedRequest[] = [];
        const fetch: typeof globalThis.fetch = async (input, init) => {
          const request = new Request(input, init);
          const body = (await request.json()) as CapturedRequest;
          captured.push(body);
          return responseFor(
            body,
            directMentionOutput(
              mentionId,
              "You have two possible options; comparing what matters most may help.",
            ),
          );
        };
        const provider = await createProvider(harness, fetch);
        const service = createSharedInterventionService({
          database: connection.database,
          fixtureNamespace: harness.fixtureNamespace,
          now: () => currentTime,
          sourceTimeRuntime,
          directMentionProvider: provider,
        });
        const request = {
          directMentionMessageId: mentionId,
          expectedRoomVersion: mention.room.roomVersion,
          expectedCharterVersion: mention.room.charter.version,
          idempotencyKey: "ctx004a-success-request",
        };

        const first = await service.request(
          actorUserId,
          harness.caseId,
          request,
        );
        const replay = await service.request(
          actorUserId,
          harness.caseId,
          request,
        );

        expect(first.receipt.idempotencyStatus).toBe("created");
        expect(replay.receipt).toMatchObject({
          operationId: first.receipt.operationId,
          idempotencyStatus: "replayed",
        });
        expect(first.result.message.authorType).toBe("shared_facilitator");
        expect(first.result.message.text).toContain(
          "comparing what matters most",
        );
        expect(captured).toHaveLength(1);
        const modelInput = JSON.parse(captured[0]!.input) as {
          sources: Array<{ sourceId: string; authority: string; text: string }>;
        };
        expect(
          modelInput.sources.map((sourceItem) => sourceItem.sourceId),
        ).toEqual([`message:${sourceId}:v1`, `message:${mentionId}:v1`]);
        expect(
          modelInput.sources.map((sourceItem) => sourceItem.authority),
        ).toEqual(["shared_human_message", "shared_human_message"]);
        expect(modelInput.sources.map((sourceItem) => sourceItem.text)).toEqual(
          [sourceText, mentionText],
        );
        await expect(
          connection.database
            .select({
              providerOutcome: providerExposureAttempts.providerOutcome,
              validationOutcome: providerExposureAttempts.validationOutcome,
              publicationOutcome: providerExposureAttempts.publicationOutcome,
            })
            .from(providerExposureAttempts)
            .where(
              and(
                eq(
                  providerExposureAttempts.fixtureNamespace,
                  harness.fixtureNamespace,
                ),
                eq(providerExposureAttempts.graphId, first.receipt.operationId),
              ),
            ),
        ).resolves.toEqual([
          {
            providerOutcome: "completed",
            validationOutcome: "validated",
            publicationOutcome: "published",
          },
        ]);
        expect(await sharedFacilitatorMessages(harness)).toHaveLength(1);
        if (qualificationMode === "epoch") {
          const [epoch] = await connection.database
            .select()
            .from(providerSemanticQualificationEpochs)
            .where(
              eq(
                providerSemanticQualificationEpochs.fixtureNamespace,
                harness.fixtureNamespace,
              ),
            );
          const [old] = await connection.database
            .select()
            .from(providerSemanticBreakers)
            .where(
              eq(
                providerSemanticBreakers.breakerId,
                epoch!.predecessorBreakerId,
              ),
            );
          expect(old).toMatchObject({
            state: "open",
            revision: 2,
            qualificationEpochId: null,
            reasonCode: "synthetic_prior_probe_stopped",
          });
          const [attempt] = await connection.database
            .select()
            .from(providerExposureAttempts)
            .where(
              eq(
                providerExposureAttempts.fixtureNamespace,
                harness.fixtureNamespace,
              ),
            );
          const [authority] = await connection.database
            .select()
            .from(providerScopedRolloutAuthorities)
            .where(
              eq(
                providerScopedRolloutAuthorities.fixtureNamespace,
                harness.fixtureNamespace,
              ),
            );
          expect(attempt!.qualificationEpochId).toBe(epoch!.epochId);
          expect(authority).toMatchObject({
            qualificationEpochId: epoch!.epochId,
            state: "consumed",
            revision: 2,
            claimedOperationId: first.receipt.operationId,
          });
          expect(authority!.claimedProjectionHash).toMatch(/^[a-f0-9]{64}$/);
        }
      },
    );

    it("retains ambiguous delivery and never redispatches it", async () => {
      const harness = await createHarness("unknown");
      const { mention, mentionId } = await sendSourceAndMention(
        harness,
        "harbor-walk",
      );
      let handoffs = 0;
      const fetch: typeof globalThis.fetch = async () => {
        handoffs += 1;
        throw new TypeError("synthetic connection lost after request handoff");
      };
      const provider = await createProvider(harness, fetch);
      const service = createSharedInterventionService({
        database: connection.database,
        fixtureNamespace: harness.fixtureNamespace,
        now: () => currentTime,
        sourceTimeRuntime,
        directMentionProvider: provider,
      });
      const request = {
        directMentionMessageId: mentionId,
        expectedRoomVersion: mention.room.roomVersion,
        expectedCharterVersion: mention.room.charter.version,
        idempotencyKey: "ctx004a-unknown-request",
      };

      await expect(
        service.request(harness.maya.id, harness.caseId, request),
      ).rejects.toMatchObject({ code: "delivery_unknown" });
      await expect(
        service.request(harness.maya.id, harness.caseId, request),
      ).rejects.toMatchObject({ code: "delivery_unknown" });
      await expect(
        service.request(harness.maya.id, harness.caseId, {
          ...request,
          idempotencyKey: "ctx004a-unknown-new-key",
        }),
      ).rejects.toMatchObject({ code: "delivery_unknown" });

      expect(handoffs).toBe(1);
      await expect(sharedFacilitatorMessages(harness)).resolves.toHaveLength(0);
      const [intervention] = await connection.database
        .select({ id: aiInterventions.id, status: aiInterventions.status })
        .from(aiInterventions)
        .where(eq(aiInterventions.directMentionMessageId, mentionId));
      expect(intervention?.status).toBe("withheld");
      const [modelReceipt] = await connection.database
        .select()
        .from(modelExecutionReceipts)
        .where(eq(modelExecutionReceipts.operationId, intervention!.id))
        .limit(1);
      expect(modelReceipt).toMatchObject({
        resultClass: "provider_error",
        failureKind: "provider_delivery_unknown",
        returnedModel: null,
        providerRequestId: null,
        inputTokens: null,
        totalTokens: null,
      });
      await expect(
        connection.database
          .select({
            providerOutcome: providerExposureAttempts.providerOutcome,
            validationOutcome: providerExposureAttempts.validationOutcome,
            publicationOutcome: providerExposureAttempts.publicationOutcome,
          })
          .from(providerExposureAttempts)
          .where(
            and(
              eq(
                providerExposureAttempts.fixtureNamespace,
                harness.fixtureNamespace,
              ),
              eq(providerExposureAttempts.graphId, intervention!.id),
            ),
          ),
      ).resolves.toMatchObject([
        {
          providerOutcome: "delivery_unknown",
          publicationOutcome: "withheld",
        },
      ]);
      const refreshed = await harness.room.getRoom(
        harness.maya.id,
        harness.caseId,
      );
      expect(
        refreshed.messages.find((message) => message.id === mentionId),
      ).toMatchObject({ facilitatorRequestRecoverable: false });
      await expect(
        harness.room.sendMessage(harness.maya.id, harness.caseId, {
          text: "We can keep comparing our options together.",
          clientMessageId: randomUUID(),
          expectedRoomVersion: refreshed.roomVersion,
          idempotencyKey: "human-chat-after-ai-failure",
        }),
      ).resolves.toBeDefined();
      expect(handoffs).toBe(1);
    });

    async function scenario(
      label: string,
      responseOptions: {
        beforeResponse?: () => Promise<void>;
        cachedInputTokens?: number;
        invalidOutput?: boolean;
        topP?: number;
      } = {},
    ) {
      const harness = await createHarness(label);
      const sent = await sendSourceAndMention(harness, label);
      let handoffs = 0;
      const provider = await createProvider(harness, async (input, init) => {
        handoffs += 1;
        const body = (await new Request(input, init).json()) as CapturedRequest;
        await responseOptions.beforeResponse?.();
        return responseFor(
          body,
          responseOptions.invalidOutput
            ? { unsupported: true }
            : directMentionOutput(
                sent.mentionId,
                "Both options remain open to discuss.",
              ),
          responseOptions,
        );
      });
      const request = {
        directMentionMessageId: sent.mentionId,
        expectedRoomVersion: sent.mention.room.roomVersion,
        expectedCharterVersion: sent.mention.room.charter.version,
        idempotencyKey: `request-${label}`,
      };
      const service = (
        override: Partial<
          Parameters<typeof createSharedInterventionService>[0]
        > = {},
      ) =>
        createSharedInterventionService({
          database: connection.database,
          fixtureNamespace: harness.fixtureNamespace,
          now: () => currentTime,
          sourceTimeRuntime,
          directMentionProvider: provider,
          ...override,
        });
      const attempts = () =>
        connection.database
          .select()
          .from(providerExposureAttempts)
          .where(
            eq(
              providerExposureAttempts.fixtureNamespace,
              harness.fixtureNamespace,
            ),
          );
      const withdraw = () =>
        createRoomMessageFutureAiUseService({
          database: connection.database,
          fixtureNamespace: harness.fixtureNamespace,
          now: () => currentTime,
        }).withdrawFutureUse(harness.maya.id, harness.caseId, sent.sourceId, {
          expectedMessageVersion: 1,
          expectedFutureUseVersion: 1,
          expectedFutureUseState: "eligible",
          expectedCompatibilityRevision: 1,
          idempotencyKey: `withdraw-${label}`,
        });
      return {
        harness,
        sent,
        provider,
        request,
        service,
        attempts,
        withdraw,
        handoffs: () => handoffs,
      };
    }

    it("[EMO-ACTIVE-067] preserves a known withheld provider attempt without a new handoff", async () => {
      const target = await scenario("known-withheld", { invalidOutput: true });
      const service = target.service();
      await expect(
        service.request(
          target.harness.maya.id,
          target.harness.caseId,
          target.request,
        ),
      ).rejects.toMatchObject({ code: "model_unavailable" });
      expect(target.handoffs()).toBe(1);

      const [intervention] = await connection.database
        .select()
        .from(aiInterventions)
        .where(
          and(
            eq(
              aiInterventions.fixtureNamespace,
              target.harness.fixtureNamespace,
            ),
            eq(aiInterventions.directMentionMessageId, target.sent.mentionId),
          ),
        );
      expect(intervention).toMatchObject({
        status: "withheld",
        failureKind: "provider_attempt_terminal",
      });
      const originalAttempts = await target.attempts();
      expect(originalAttempts).toHaveLength(1);
      expect(originalAttempts[0]).toMatchObject({
        providerOutcome: "completed",
        publicationOutcome: "withheld",
      });

      await expect(
        service.request(
          target.harness.maya.id,
          target.harness.caseId,
          target.request,
        ),
      ).rejects.toMatchObject({ code: "model_unavailable" });
      await expect(
        service.request(target.harness.maya.id, target.harness.caseId, {
          ...target.request,
          idempotencyKey: "known-withheld-new-key",
        }),
      ).rejects.toMatchObject({ code: "model_unavailable" });
      expect(target.handoffs()).toBe(1);
      expect(await target.attempts()).toEqual(originalAttempts);
      expect(await sharedFacilitatorMessages(target.harness)).toHaveLength(0);
      const [unchanged] = await connection.database
        .select()
        .from(aiInterventions)
        .where(eq(aiInterventions.id, intervention!.id));
      expect(unchanged).toEqual(intervention);
      const room = await target.harness.room.getRoom(
        target.harness.maya.id,
        target.harness.caseId,
      );
      expect(
        room.messages.find((message) => message.id === target.sent.mentionId),
      ).toMatchObject({ facilitatorRequestRecoverable: false });
    });

    it.each(["before_handoff", "after_handoff"] as const)(
      "honors source withdrawal %s",
      async (phase) => {
        const target = await scenario(
          phase,
          phase === "after_handoff"
            ? {
                beforeResponse: async () => {
                  await withdraw();
                },
              }
            : {},
        );
        const withdraw: () => Promise<unknown> = target.withdraw;
        const service = target.service({
          directMentionProvider: {
            ...target.provider,
            createAdapter: (input) =>
              target.provider.createAdapter({
                ...input,
                authorizeWithin: async (transaction) => {
                  if (phase === "before_handoff") await target.withdraw();
                  await input.authorizeWithin(transaction);
                },
              }),
          },
        });
        await expect(
          service.request(
            target.harness.maya.id,
            target.harness.caseId,
            target.request,
          ),
        ).rejects.toBeDefined();
        expect(target.handoffs()).toBe(phase === "before_handoff" ? 0 : 1);
        expect(await sharedFacilitatorMessages(target.harness)).toHaveLength(0);
        expect(await target.attempts()).toHaveLength(
          phase === "before_handoff" ? 0 : 1,
        );
        if (phase === "after_handoff")
          expect(await target.attempts()).toMatchObject([
            { providerOutcome: "completed", publicationOutcome: "withheld" },
          ]);
      },
    );

    it("rolls back publication and recovers stale process-loss requests without redispatch", async () => {
      const target = await scenario("publication-loss");
      const broken = target.service({
        directMentionProvider: {
          ...target.provider,
          publishWithin: async (transaction, operationId) => {
            await target.provider.publishWithin(transaction, operationId);
            throw new Error("Synthetic product publication failure");
          },
        },
      });
      await expect(
        broken.request(
          target.harness.maya.id,
          target.harness.caseId,
          target.request,
        ),
      ).rejects.toMatchObject({ code: "model_unavailable" });
      const [attempt] = await target.attempts();
      expect(attempt).toMatchObject({
        providerOutcome: "completed",
        validationOutcome: "validated",
        publicationOutcome: "withheld",
      });
      expect(await sharedFacilitatorMessages(target.harness)).toHaveLength(0);
      const room = await target.harness.room.getRoom(
        target.harness.maya.id,
        target.harness.caseId,
      );
      expect(room.roomVersion).toBe(target.request.expectedRoomVersion);
      expect(
        room.messages.find((message) => message.id === target.sent.mentionId),
      ).toMatchObject({ facilitatorRequestRecoverable: false });
      // Simulate a process disappearing after provider completion but before
      // the post-transaction failure handler persisted its terminal status.
      for (const idempotencyKey of [
        target.request.idempotencyKey,
        "new-key-after-process-loss",
      ]) {
        await connection.database
          .update(aiInterventions)
          .set({ status: "pending", failureKind: null, completedAt: null })
          .where(eq(aiInterventions.id, attempt!.graphId));
        const resumed = target.service({
          now: () => new Date(currentTime.getTime() + 30_000),
        });
        await expect(
          resumed.request(target.harness.maya.id, target.harness.caseId, {
            ...target.request,
            idempotencyKey,
          }),
        ).rejects.toMatchObject({ code: "model_unavailable" });
      }
      expect(target.handoffs()).toBe(1);
      expect(await sharedFacilitatorMessages(target.harness)).toHaveLength(0);
    });

    it.each(["cache_drift", "invalid_output", "invalid_sampling"] as const)(
      "withholds %s while settling known usage",
      async (failure) => {
        const target = await scenario(failure, {
          cachedInputTokens: failure === "cache_drift" ? 10 : 0,
          invalidOutput: failure === "invalid_output",
          topP: failure === "invalid_sampling" ? 1.01 : 0.98,
        });
        await expect(
          target
            .service()
            .request(
              target.harness.maya.id,
              target.harness.caseId,
              target.request,
            ),
        ).rejects.toMatchObject({ code: "model_unavailable" });
        const [attempt] = await target.attempts();
        const cost = failure === "cache_drift" ? 1_755_000 : 1_800_000;
        expect(attempt).toMatchObject({
          providerOutcome: "completed",
          validationOutcome:
            failure === "invalid_output" ? "validated" : "rejected",
          publicationOutcome: "withheld",
          actualNanoUsd: cost,
        });
        const [modelReceipt] = await connection.database
          .select()
          .from(modelExecutionReceipts)
          .where(eq(modelExecutionReceipts.operationId, attempt!.graphId))
          .limit(1);
        expect(modelReceipt).toMatchObject({
          resultClass: "completed",
          failureKind: null,
          returnedModel: configuration.OPENAI_MODEL_SHARED,
          providerRequestId: "req_synthetic_direct_mention",
          inputTokens: 120,
          cachedInputTokens: failure === "cache_drift" ? 10 : 0,
          cacheWriteTokens: 0,
          outputTokens: 40,
          reasoningTokens: 4,
          totalTokens: 160,
        });
        expect(modelReceipt).not.toHaveProperty("output");
        expect(modelReceipt).not.toHaveProperty("content");
        const [budget] = await connection.database
          .select()
          .from(runtimeModelBudgetDecisions)
          .where(
            and(
              eq(
                runtimeModelBudgetDecisions.environmentName,
                budgetEnvironment.environmentName,
              ),
              eq(runtimeModelBudgetDecisions.operationId, attempt!.graphId),
            ),
          );
        expect(budget).toMatchObject({
          state: "settled",
          settledNanoUsd: cost,
        });
        expect(await sharedFacilitatorMessages(target.harness)).toHaveLength(0);
        const [breaker] = await connection.database
          .select()
          .from(providerSemanticBreakers)
          .where(
            eq(providerSemanticBreakers.breakerId, attempt!.semanticBreakerId!),
          );
        expect(breaker?.state).toBe(
          failure === "invalid_output" ? "closed" : "open",
        );
        expect(
          (
            await target.provider.readiness({
              roomId: (
                await target.harness.room.getRoom(
                  target.harness.maya.id,
                  target.harness.caseId,
                )
              ).roomId,
              caseId: target.harness.caseId,
            })
          ).ready,
        ).toBe(qualificationMode === "public" && failure === "invalid_output");
        await expect(
          target
            .service()
            .request(target.harness.maya.id, target.harness.caseId, {
              ...target.request,
              idempotencyKey: `retry-${failure}`,
            }),
        ).rejects.toBeDefined();
        expect(target.handoffs()).toBe(1);
      },
    );
    it.runIf(qualificationMode !== "public")(
      "B1 excludes an otherwise eligible second Room without graph, spend or operator-metadata disclosure",
      async () => {
        const target = await scenario("b1-excluded");
        const excluded = await createActiveRoomHarness({
          connection,
          fixtureNamespace: target.harness.fixtureNamespace,
          now: currentTime,
          keyPrefix: "b1-excluded-other",
          relationshipAlreadyLinked: true,
          principals: [target.harness.maya, target.harness.daniel],
        });
        const sent = await sendSourceAndMention(excluded, "b1-excluded-other");
        const service = createSharedInterventionService({
          database: connection.database,
          fixtureNamespace: excluded.fixtureNamespace,
          now: () => currentTime,
          sourceTimeRuntime,
          directMentionProvider: target.provider,
        });
        await expect(
          service.request(excluded.maya.id, excluded.caseId, {
            directMentionMessageId: sent.mentionId,
            expectedRoomVersion: sent.mention.room.roomVersion,
            expectedCharterVersion: sent.mention.room.charter.version,
            idempotencyKey: "b1-excluded-request",
          }),
        ).rejects.toMatchObject({ code: "model_unavailable" });
        expect(target.handoffs()).toBe(0);
        expect(
          await connection.database
            .select()
            .from(providerOperationGraphs)
            .where(
              eq(
                providerOperationGraphs.fixtureNamespace,
                excluded.fixtureNamespace,
              ),
            ),
        ).toHaveLength(0);
        const native = createRoomService({
          database: connection.database,
          fixtureNamespace: excluded.fixtureNamespace,
          cursorSecret: excluded.cursorSecret,
          now: () => currentTime,
          sourceTimeEnvironment: sourceTimeRuntime,
          sharedExactLongHistoryModelProvider: "openai",
          sharedModelExecutionReadiness:
            createSharedModelExecutionReadinessResolver({
              provider: "openai",
              sourceTimeEnvironment: sourceTimeRuntime,
              fixtureNamespace: excluded.fixtureNamespace,
              database: connection.database,
              directMentionProviderReadiness: target.provider.readiness,
            }),
        });
        const read = await native.getRoom(excluded.maya.id, excluded.caseId);
        expect(read.aiOperations.directConversation.state).toBe(
          "not_available",
        );
        const [authority] = await connection.database
          .select()
          .from(providerScopedRolloutAuthorities)
          .where(
            eq(
              providerScopedRolloutAuthorities.fixtureNamespace,
              excluded.fixtureNamespace,
            ),
          );
        expect(JSON.stringify(read)).not.toContain(authority!.rolloutId);
        expect(JSON.stringify(read)).not.toContain(authority!.scopeDigest);
        const continued = await native.sendMessage(
          excluded.daniel.id,
          excluded.caseId,
          {
            text: "We can keep talking ourselves.",
            clientMessageId: randomUUID(),
            expectedRoomVersion: read.roomVersion,
            idempotencyKey: "b1-excluded-human",
          },
        );
        expect(
          continued.room.messages.some(
            (m) => m.text === "We can keep talking ourselves.",
          ),
        ).toBe(true);
        expect(target.handoffs()).toBe(0);
      },
    );

    it("B1 denies a changed participant revision after Room/source admission and before provider write-ahead", async () => {
      const target = await scenario("b1-member-race");
      const service = createSharedInterventionService({
        database: connection.database,
        fixtureNamespace: target.harness.fixtureNamespace,
        now: () => currentTime,
        sourceTimeRuntime,
        directMentionProvider: {
          ...target.provider,
          createAdapter: (input) =>
            target.provider.createAdapter({
              ...input,
              authorizeWithin: async (transaction) => {
                await input.authorizeWithin(transaction);
                await transaction
                  .update(caseParticipants)
                  .set({ version: sql`${caseParticipants.version} + 1` })
                  .where(
                    and(
                      eq(
                        caseParticipants.fixtureNamespace,
                        target.harness.fixtureNamespace,
                      ),
                      eq(caseParticipants.caseId, target.harness.caseId),
                      eq(caseParticipants.userId, target.harness.daniel.id),
                    ),
                  );
              },
            }),
        },
      });
      await expect(
        service.request(
          target.harness.maya.id,
          target.harness.caseId,
          target.request,
        ),
      ).rejects.toMatchObject({ code: "model_unavailable" });
      expect(target.handoffs()).toBe(0);
      const [row] = await connection.database
        .select()
        .from(providerScopedRolloutAuthorities)
        .where(
          eq(
            providerScopedRolloutAuthorities.fixtureNamespace,
            target.harness.fixtureNamespace,
          ),
        );
      if (qualificationMode === "public") expect(row).toBeUndefined();
      else
        expect(row).toMatchObject({
          state: "active",
          claimedOperationId: null,
        });
      expect(
        await connection.database
          .select()
          .from(providerExposureAttempts)
          .where(
            eq(
              providerExposureAttempts.fixtureNamespace,
              target.harness.fixtureNamespace,
            ),
          ),
      ).toHaveLength(0);
    });

    it.runIf(qualificationMode !== "public")(
      "B1 consumes the one run slot and denies a new operation while keeping both saved readbacks and human continuation",
      async () => {
        const target = await scenario("b1-consumed");
        const first = await target
          .service()
          .request(
            target.harness.maya.id,
            target.harness.caseId,
            target.request,
          );
        expect(target.handoffs()).toBe(1);
        const [row] = await connection.database
          .select()
          .from(providerScopedRolloutAuthorities)
          .where(
            eq(
              providerScopedRolloutAuthorities.fixtureNamespace,
              target.harness.fixtureNamespace,
            ),
          );
        expect(row).toMatchObject({
          state: "consumed",
          claimedOperationId: first.receipt.operationId,
        });
        for (const actor of [target.harness.maya, target.harness.daniel]) {
          const read = await target.harness.room.getRoom(
            actor.id,
            target.harness.caseId,
          );
          expect(
            read.messages.some((m) => m.id === first.result.message.id),
          ).toBe(true);
        }
        const sent = await sendSourceAndMention(
          target.harness,
          "b1-second-operation",
        );
        await expect(
          target
            .service()
            .request(target.harness.maya.id, target.harness.caseId, {
              directMentionMessageId: sent.mentionId,
              expectedRoomVersion: sent.mention.room.roomVersion,
              expectedCharterVersion: sent.mention.room.charter.version,
              idempotencyKey: "b1-denied-second",
            }),
        ).rejects.toMatchObject({ code: "model_unavailable" });
        expect(target.handoffs()).toBe(1);
      },
    );

    if (qualificationMode === "epoch") {
      async function epochRows(target: Awaited<ReturnType<typeof scenario>>) {
        const [epoch] = await connection.database
          .select()
          .from(providerSemanticQualificationEpochs)
          .where(
            eq(
              providerSemanticQualificationEpochs.fixtureNamespace,
              target.harness.fixtureNamespace,
            ),
          );
        const [authority] = await connection.database
          .select()
          .from(providerScopedRolloutAuthorities)
          .where(
            eq(
              providerScopedRolloutAuthorities.qualificationEpochId,
              epoch!.epochId,
            ),
          );
        const [breaker] = await connection.database
          .select()
          .from(providerSemanticBreakers)
          .where(
            eq(providerSemanticBreakers.qualificationEpochId, epoch!.epochId),
          );
        return { epoch: epoch!, authority: authority!, breaker: breaker! };
      }
      async function canonical(target: Awaited<ReturnType<typeof scenario>>) {
        const read = await target.harness.room.getRoom(
          target.harness.maya.id,
          target.harness.caseId,
        );
        const scope = await readSharedScopedRolloutScopeUsing(
          connection.database,
          target.harness.fixtureNamespace,
          { roomId: read.roomId, caseId: target.harness.caseId },
        );
        if (!scope) throw new Error("Expected canonical scope");
        return scope;
      }
      function rolloutFor(
        target: Awaited<ReturnType<typeof scenario>>,
        time = currentTime,
        profileDigest = target.provider.profile.digest,
      ) {
        return createSharedScopedRolloutService({
          database: connection.database,
          fixtureNamespace: target.harness.fixtureNamespace,
          profileDigest,
          mode: "scoped",
          now: () => time,
        });
      }
      it("B4 rejects stale, foreign-scope/profile and reused grants without changing the predecessor", async () => {
        const target = await scenario("b4-grant-fences");
        const { epoch } = await epochRows(target);
        const before = await connection.database
          .select()
          .from(providerSemanticBreakers)
          .where(
            eq(providerSemanticBreakers.breakerId, epoch.predecessorBreakerId),
          );
        const service = createSharedSemanticQualificationService({
          database: connection.database,
          fixtureNamespace: target.harness.fixtureNamespace,
          now: () => currentTime,
        });
        const scope = await canonical(target);
        const grant = {
          epochId: randomUUID(),
          breakerId: randomUUID(),
          predecessorBreakerId: epoch.predecessorBreakerId,
          expectedPredecessorRevision: epoch.predecessorRevision,
          room: { roomId: scope.roomId, caseId: scope.caseId },
          expectedScopeDigest: epoch.scopeDigest,
          decisionDigest: digest("fresh-b4-decision"),
          notBefore: currentTime,
          expiresAt: epoch.expiresAt,
          ceilingNanoUsd: epoch.ceilingNanoUsd,
        };
        for (const change of [
          { expectedPredecessorRevision: 1 },
          { predecessorBreakerId: randomUUID() },
          { expectedScopeDigest: "f".repeat(64) },
          { room: { ...grant.room, roomId: randomUUID() } },
          {
            notBefore: new Date(currentTime.getTime() - 60000),
            expiresAt: currentTime,
          },
        ])
          await expect(
            service.register(
              { ...grant, ...change },
              target.provider.profile.profile,
            ),
          ).rejects.toMatchObject({ code: "model_unavailable" });
        await expect(
          service.register(grant, {
            ...target.provider.profile.profile,
            projectKeyDigest: "f".repeat(64),
          }),
        ).rejects.toMatchObject({ code: "model_unavailable" });
        await expect(
          service.register(
            { ...grant, decisionDigest: epoch.decisionDigest },
            target.provider.profile.profile,
          ),
        ).rejects.toThrow();
        expect(
          await connection.database
            .select()
            .from(providerSemanticQualificationEpochs)
            .where(
              eq(
                providerSemanticQualificationEpochs.fixtureNamespace,
                target.harness.fixtureNamespace,
              ),
            ),
        ).toHaveLength(1);
        expect(
          await connection.database
            .select()
            .from(providerSemanticBreakers)
            .where(
              eq(
                providerSemanticBreakers.breakerId,
                epoch.predecessorBreakerId,
              ),
            ),
        ).toEqual(before);
        await expect(
          connection.database
            .update(providerSemanticBreakers)
            .set({ state: "closed", revision: 3 })
            .where(
              eq(
                providerSemanticBreakers.breakerId,
                epoch.predecessorBreakerId,
              ),
            ),
        ).rejects.toMatchObject({
          cause: { message: "provider_semantic_breaker_transition_invalid" },
        });
        await expect(
          connection.database
            .update(providerSemanticQualificationEpochs)
            .set({ expiresAt: new Date(epoch.expiresAt.getTime() + 1) })
            .where(
              eq(providerSemanticQualificationEpochs.epochId, epoch.epochId),
            ),
        ).rejects.toThrow();
        await expect(
          connection.database
            .update(providerSemanticBreakers)
            .set({ qualificationEpochId: null, state: "open", revision: 2 })
            .where(
              eq(
                providerSemanticBreakers.breakerId,
                (await epochRows(target)).breaker.breakerId,
              ),
            ),
        ).rejects.toThrow();
        expect(target.handoffs()).toBe(0);
      });
      it("B4 rejects missing/forged proof, expiry and old-source claim writes; rollback preserves the unused slot", async () => {
        const target = await scenario("b4-proof");
        const { epoch, authority, breaker } = await epochRows(target);
        const scope = await canonical(target);
        const id = randomUUID();
        await connection.database.insert(providerOperationGraphs).values({
          graphId: id,
          operationId: id,
          taskId: "AI-SHR-CONVERSE-001",
          inputProfileId: "shared_direct_mention_v2",
          scopeKeyDigest: epoch.operationScopeKeyDigest,
          authorizationState: "authorized",
          authorizationRevision: 1,
          authorizationDecisionDigest: "c".repeat(64),
          fixtureNamespace: target.harness.fixtureNamespace,
        });
        const proof = {
          epochId: epoch.epochId,
          breakerId: breaker.breakerId,
          projectionHash: "c".repeat(64),
        };
        for (const invalid of [
          undefined,
          { ...proof, epochId: randomUUID() },
          { ...proof, breakerId: randomUUID() },
          { ...proof, projectionHash: "wrong" },
        ]) {
          await expect(
            connection.database.transaction((tx) =>
              rolloutFor(target).claimWithin(tx, scope, id, 100, invalid),
            ),
          ).rejects.toMatchObject({ code: "model_unavailable" });
        }
        for (const time of [
          new Date(epoch.notBefore.getTime() - 1),
          epoch.expiresAt,
        ]) {
          await expect(
            connection.database.transaction((tx) =>
              rolloutFor(target, time).claimWithin(tx, scope, id, 100, proof),
            ),
          ).rejects.toMatchObject({ code: "model_unavailable" });
        }
        await expect(
          connection.database.transaction((tx) =>
            rolloutFor(target, currentTime, "f".repeat(64)).claimWithin(
              tx,
              scope,
              id,
              100,
              proof,
            ),
          ),
        ).rejects.toMatchObject({ code: "model_unavailable" });
        await expect(
          connection.database
            .update(providerScopedRolloutAuthorities)
            .set({
              state: "consumed",
              claimedOperationId: id,
              reservedNanoUsd: 100,
              claimedAt: currentTime,
            })
            .where(
              eq(
                providerScopedRolloutAuthorities.rolloutId,
                authority.rolloutId,
              ),
            ),
        ).rejects.toThrow();
        await expect(
          connection.database.transaction(async (tx) => {
            await rolloutFor(target).claimWithin(tx, scope, id, 100, proof);
            throw new Error("synthetic_after_claim_failure");
          }),
        ).rejects.toThrow("synthetic_after_claim_failure");
        expect((await epochRows(target)).authority).toMatchObject({
          state: "active",
          claimedOperationId: null,
          claimedProjectionHash: null,
        });
        const outcomes = await Promise.allSettled(
          [1, 2].map(() =>
            connection.database.transaction((tx) =>
              rolloutFor(target).claimWithin(tx, scope, id, 100, proof),
            ),
          ),
        );
        expect(outcomes.filter((r) => r.status === "fulfilled")).toHaveLength(
          1,
        );
        expect((await epochRows(target)).authority).toMatchObject({
          state: "consumed",
          claimedOperationId: id,
          claimedProjectionHash: proof.projectionHash,
        });
        expect(target.handoffs()).toBe(0);
      });
      it("B4 cannot rearm, replace, widen or reuse a revoked epoch authority", async () => {
        const target = await scenario("b4-revocation");
        const { authority } = await epochRows(target);
        const service = rolloutFor(target);
        await expect(
          service.activate(authority.rolloutId, 1),
        ).rejects.toMatchObject({ code: "model_unavailable" });
        await expect(
          service.revoke(authority.rolloutId, 1),
        ).rejects.toMatchObject({ code: "model_unavailable" });
        await expect(
          connection.database
            .update(providerScopedRolloutAuthorities)
            .set({ ceilingNanoUsd: authority.ceilingNanoUsd + 1 })
            .where(
              eq(
                providerScopedRolloutAuthorities.rolloutId,
                authority.rolloutId,
              ),
            ),
        ).rejects.toThrow();
        await service.revoke(authority.rolloutId, 2);
        await expect(
          service.activate(authority.rolloutId, 3),
        ).rejects.toMatchObject({ code: "model_unavailable" });
        await expect(
          service.register({
            rolloutId: randomUUID(),
            qualificationEpochId: authority.qualificationEpochId,
            scopeDigest: authority.scopeDigest,
            providerExecutionProfileDigest:
              authority.providerExecutionProfileDigest,
            revision: 1,
            state: "disabled",
            notBefore: authority.notBefore,
            expiresAt: authority.expiresAt,
            ceilingNanoUsd: authority.ceilingNanoUsd,
          }),
        ).rejects.toThrow();
        expect((await epochRows(target)).authority).toMatchObject({
          state: "revoked",
          revision: 3,
          claimedOperationId: null,
        });
        await expect(
          target
            .service()
            .request(
              target.harness.maya.id,
              target.harness.caseId,
              target.request,
            ),
        ).rejects.toMatchObject({ code: "model_unavailable" });
        expect(target.handoffs()).toBe(0);
      });
      it("B4 concurrent product requests perform one handoff and cannot rewrite attempt epoch evidence", async () => {
        const target = await scenario("b4-concurrent");
        const results = await Promise.allSettled(
          ["b4-concurrent-one", "b4-concurrent-two"].map((key) =>
            target
              .service()
              .request(target.harness.maya.id, target.harness.caseId, {
                ...target.request,
                idempotencyKey: key,
              }),
          ),
        );
        expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
        expect(target.handoffs()).toBe(1);
        const [attempt] = await target.attempts();
        const { epoch, authority } = await epochRows(target);
        expect(attempt).toMatchObject({
          qualificationEpochId: epoch.epochId,
          publicationOutcome: "published",
        });
        await expect(
          connection.database
            .update(providerExposureAttempts)
            .set({ qualificationEpochId: null })
            .where(eq(providerExposureAttempts.attemptId, attempt!.attemptId)),
        ).rejects.toThrow();
        // Older source cannot omit the epoch marker even if its graph and profile match.
        await expect(
          connection.database.insert(providerExposureAttempts).values({
            ...attempt!,
            attemptId: randomUUID(),
            qualificationEpochId: null,
          }),
        ).rejects.toMatchObject({
          cause: { message: "qualification_attempt_not_authorized" },
        });
        await expect(
          connection.database.insert(providerExposureAttempts).values({
            ...attempt!,
            attemptId: randomUUID(),
            qualificationEpochId: randomUUID(),
          }),
        ).rejects.toMatchObject({
          cause: { message: "qualification_attempt_not_authorized" },
        });
        const service = rolloutFor(target);
        await service.revoke(authority.rolloutId, 2);
        expect((await epochRows(target)).authority).toMatchObject({
          state: "revoked",
          revision: 3,
          claimedOperationId: authority.claimedOperationId,
          claimedProjectionHash: authority.claimedProjectionHash,
        });
        expect(await sharedFacilitatorMessages(target.harness)).toHaveLength(1);
      });
    }
  },
);
