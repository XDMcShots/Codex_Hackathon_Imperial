import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { count, eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type {
  ModelAdapter,
  ModelProviderResult,
} from "@/server/ai/adapter/model-adapter";
import type { ModelTaskRequest } from "@/server/ai/contracts/model-task-request";
import { validOutputFor } from "@/server/ai/fake/valid-output-fixtures";
import { parseDatabaseEnvironment } from "@/server/config/database-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { seedFictionalPrincipals } from "@/server/data/fixtures/fictional-principals";
import {
  personalContextModelDependencies,
  privateMessages,
  privateModelRuns,
} from "@/server/data/schema";
import { createPersonalContextService } from "@/server/domain/personal-context/personal-context-service";
import { createPrivateConversationService } from "@/server/domain/private/private-conversation-service";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);

function completed(request: ModelTaskRequest): ModelProviderResult {
  return {
    kind: "completed",
    output: validOutputFor(request),
    returnedModel: "fake/personal-context-integration",
    latencyMs: 3,
  };
}

describe("Personal Context C1 Private Conversation compilation", () => {
  let connection: DatabaseConnection;
  const environment = parseDatabaseEnvironment(process.env);

  beforeAll(async () => {
    connection = createDatabaseConnection(environment);
    await migrate(connection.database, { migrationsFolder });
  });

  afterAll(async () => {
    await connection.close();
  });

  async function harness(label: string) {
    const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-context-conversation-${label}-${randomUUID()}`;
    const [principal] = await seedFictionalPrincipals(
      connection.database,
      fixtureNamespace,
    );
    if (!principal) {
      throw new Error("Expected one fictional principal.");
    }
    const personalContext = createPersonalContextService({
      database: connection.database,
      fixtureNamespace,
    });
    return { fixtureNamespace, ownerUserId: principal.id, personalContext };
  }

  it("[EMO-CONTEXT-C1-007][011] sends a constant-shape policy and records only exact private dependencies", async () => {
    const { fixtureNamespace, ownerUserId, personalContext } =
      await harness("dependencies");
    const concise = await personalContext.create(ownerUserId, {
      kind: "response_length",
      value: "concise",
      idempotencyKey: "context_conversation_concise",
    });
    const direct = await personalContext.create(ownerUserId, {
      kind: "directness",
      value: "direct",
      idempotencyKey: "context_conversation_direct",
    });
    const requests: ModelTaskRequest[] = [];
    const adapter: ModelAdapter = {
      invoke: async (request) => {
        requests.push(request);
        return completed(request);
      },
    };
    const privateConversation = createPrivateConversationService({
      database: connection.database,
      fixtureNamespace,
      modelAdapterFactory: () => adapter,
    });
    const thread =
      await privateConversation.getOrCreateDailyThread(ownerUserId);
    const message = await privateConversation.appendHumanMessage(
      ownerUserId,
      thread.id,
      {
        text: "Help me think about what to say next.",
        clientMessageId: "context-conversation-message-001",
        expectedThreadVersion: thread.version,
      },
    );
    const result = await privateConversation.runPrivateConversation(
      ownerUserId,
      thread.id,
      message.messageId,
    );

    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      taskVersion: "3.0.0",
      deliveryPolicy: {
        policyVersion: "personal_context_delivery_v1",
        responseLength:
          "Keep the response concise while preserving material uncertainty and safety information.",
        directness:
          "Use direct, respectful phrasing without overstating certainty or assigning blame.",
      },
    });
    const providerVisibleRequest = JSON.stringify(requests[0]?.deliveryPolicy);
    expect(providerVisibleRequest).not.toContain(concise.item.id);
    expect(providerVisibleRequest).not.toContain(direct.item.id);
    expect(Object.keys(requests[0]?.deliveryPolicy ?? {}).sort()).toEqual([
      "directness",
      "pacing",
      "policyVersion",
      "questionStyle",
      "responseLength",
      "supportMode",
    ]);

    const dependencies = await connection.database
      .select()
      .from(personalContextModelDependencies)
      .where(eq(personalContextModelDependencies.runId, result.runId))
      .orderBy(personalContextModelDependencies.ordinal);
    expect(
      dependencies.map((dependency) => ({
        itemId: dependency.itemId,
        itemVersion: dependency.itemVersion,
        ordinal: dependency.ordinal,
      })),
    ).toEqual([
      { itemId: concise.item.id, itemVersion: 1, ordinal: 0 },
      { itemId: direct.item.id, itemVersion: 1, ordinal: 1 },
    ]);
    expect(
      dependencies.every(
        (dependency) =>
          dependency.ownerUserId === ownerUserId &&
          dependency.purpose === "private_companion_response_presentation" &&
          /^[a-f0-9]{64}$/.test(dependency.contentHash),
      ),
    ).toBe(true);
  });

  it("[EMO-CTX-PRI-025] keeps Personal Context independently eligible after New Conversation", async () => {
    const { fixtureNamespace, ownerUserId, personalContext } =
      await harness("new-conversation");
    await personalContext.create(ownerUserId, {
      kind: "response_length",
      value: "concise",
      idempotencyKey: "context_new_conversation_concise",
    });
    const requests: ModelTaskRequest[] = [];
    const privateConversation = createPrivateConversationService({
      database: connection.database,
      fixtureNamespace,
      privateLifecycleEnabled: true,
      modelAdapterFactory: () => ({
        invoke: async (request) => {
          requests.push(request);
          return completed(request);
        },
      }),
    });
    const original =
      await privateConversation.getOrCreateDailyThread(ownerUserId);
    const oldMessage = await privateConversation.appendHumanMessage(
      ownerUserId,
      original.id,
      {
        text: "This message must remain in the archived transcript only.",
        clientMessageId: "context-new-conversation-old-message",
        expectedThreadVersion: original.version,
      },
    );
    const successor = await privateConversation.startNewConversation(
      ownerUserId,
      {
        expectedActiveThreadId: original.id,
        expectedActiveThreadVersion: oldMessage.thread.version,
      },
      "context-new-conversation-command",
    );
    const current = await privateConversation.appendHumanMessage(
      ownerUserId,
      successor.thread.id,
      {
        text: "Use my current presentation preference here.",
        clientMessageId: "context-new-conversation-current",
        expectedThreadVersion: successor.thread.version,
      },
    );
    const completedRun = await privateConversation.runPrivateConversation(
      ownerUserId,
      successor.thread.id,
      current.messageId,
    );

    expect(completedRun.latestRun?.status).toBe("validated");
    expect(requests).toHaveLength(1);
    expect(requests[0]?.deliveryPolicy?.responseLength).toContain("concise");
    expect(
      requests[0]?.sourceManifest.some(
        (source) =>
          source.sourceId === `private_message:${oldMessage.messageId}:v1`,
      ),
    ).toBe(false);
    expect(
      await connection.database
        .select()
        .from(personalContextModelDependencies)
        .where(eq(personalContextModelDependencies.runId, completedRun.runId)),
    ).toHaveLength(1);
  });

  it("[EMO-CONTEXT-C1-009] uses the neutral constant shape when initial compilation fails", async () => {
    const { fixtureNamespace, ownerUserId } = await harness("fallback");
    const requests: ModelTaskRequest[] = [];
    const privateConversation = createPrivateConversationService({
      database: connection.database,
      fixtureNamespace,
      personalContextCompiler: async () => {
        throw new Error("Synthetic initial compiler failure.");
      },
      modelAdapterFactory: () => ({
        invoke: async (request) => {
          requests.push(request);
          return completed(request);
        },
      }),
    });
    const thread =
      await privateConversation.getOrCreateDailyThread(ownerUserId);
    const message = await privateConversation.appendHumanMessage(
      ownerUserId,
      thread.id,
      {
        text: "Continue without saved presentation settings.",
        clientMessageId: "context-conversation-fallback-001",
        expectedThreadVersion: thread.version,
      },
    );
    const result = await privateConversation.runPrivateConversation(
      ownerUserId,
      thread.id,
      message.messageId,
    );

    expect(result.latestRun?.status).toBe("validated");
    expect(requests[0]?.deliveryPolicy).toMatchObject({
      policyVersion: "personal_context_delivery_v1",
      responseLength:
        "Use balanced detail and include only information needed for the current turn.",
      directness:
        "Use clear, balanced phrasing without softening or intensifying the conclusion.",
    });
    expect(
      await connection.database
        .select()
        .from(personalContextModelDependencies)
        .where(eq(personalContextModelDependencies.runId, result.runId)),
    ).toHaveLength(0);
  });

  it("[EMO-LEARNING-E1-004] preserves Personal Context when the independent memory lane fails", async () => {
    const { fixtureNamespace, ownerUserId, personalContext } = await harness(
      "memory-lane-fallback",
    );
    await personalContext.create(ownerUserId, {
      kind: "response_length",
      value: "concise",
      idempotencyKey: "context_memory_fallback_concise",
    });
    const requests: ModelTaskRequest[] = [];
    const privateConversation = createPrivateConversationService({
      database: connection.database,
      fixtureNamespace,
      privateMemoryCompiler: async () => {
        throw new Error("Synthetic confirmed-memory compiler failure.");
      },
      modelAdapterFactory: () => ({
        invoke: async (request) => {
          requests.push(request);
          return completed(request);
        },
      }),
    });
    const thread =
      await privateConversation.getOrCreateDailyThread(ownerUserId);
    const message = await privateConversation.appendHumanMessage(
      ownerUserId,
      thread.id,
      {
        text: "Keep my selected response length when memory is unavailable.",
        clientMessageId: "context-memory-fallback-message",
        expectedThreadVersion: thread.version,
      },
    );
    const result = await privateConversation.runPrivateConversation(
      ownerUserId,
      thread.id,
      message.messageId,
    );

    expect(result.latestRun?.status).toBe("validated");
    expect(requests[0]?.deliveryPolicy?.responseLength).toContain("concise");
    expect(
      requests[0]?.sourceManifest.some(
        (source) => source.authority === "owner_private_memory",
      ),
    ).toBe(false);
    expect(
      await connection.database
        .select()
        .from(personalContextModelDependencies)
        .where(eq(personalContextModelDependencies.runId, result.runId)),
    ).toHaveLength(1);
  });

  it("[EMO-CONTEXT-C1-008][010] withholds after withdrawal and retries without carrying the old dependency", async () => {
    const { fixtureNamespace, ownerUserId, personalContext } =
      await harness("reauthorize");
    const created = await personalContext.create(ownerUserId, {
      kind: "pacing",
      value: "one_step_at_a_time",
      idempotencyKey: "context_conversation_pacing",
    });
    const requests: ModelTaskRequest[] = [];
    let invocationCount = 0;
    const privateConversation = createPrivateConversationService({
      database: connection.database,
      fixtureNamespace,
      modelAdapterFactory: () => ({
        invoke: async (request) => {
          requests.push(request);
          invocationCount += 1;
          if (invocationCount === 1) {
            await personalContext.change(ownerUserId, created.item.id, {
              action: "withdraw",
              expectedVersion: 1,
              idempotencyKey: "context_conversation_withdraw",
            });
          }
          return completed(request);
        },
      }),
    });
    const thread =
      await privateConversation.getOrCreateDailyThread(ownerUserId);
    const message = await privateConversation.appendHumanMessage(
      ownerUserId,
      thread.id,
      {
        text: "Use my current pacing preference if it is still active.",
        clientMessageId: "context-conversation-reauthorize-001",
        expectedThreadVersion: thread.version,
      },
    );
    const withheld = await privateConversation.runPrivateConversation(
      ownerUserId,
      thread.id,
      message.messageId,
      "success",
      "context-conversation-run-first",
    );

    expect(withheld.latestRun).toMatchObject({
      status: "withheld",
      failureKind: "authority_changed",
    });
    expect(
      await connection.database
        .select()
        .from(privateMessages)
        .where(eq(privateMessages.modelRunId, withheld.runId)),
    ).toHaveLength(0);

    const retried = await privateConversation.runPrivateConversation(
      ownerUserId,
      thread.id,
      message.messageId,
      "success",
      "context-conversation-run-retry",
    );
    expect(retried.latestRun?.status).toBe("validated");
    expect(retried.runId).not.toBe(withheld.runId);
    expect(requests).toHaveLength(2);
    expect(requests[0]?.deliveryPolicy?.pacing).toContain(
      "at most one next step",
    );
    expect(requests[1]?.deliveryPolicy?.pacing).toContain("standard pace");

    const [runCount] = await connection.database
      .select({ value: count() })
      .from(privateModelRuns)
      .where(eq(privateModelRuns.sourceMessageId, message.messageId));
    expect(Number(runCount?.value)).toBe(2);
    expect(
      await connection.database
        .select()
        .from(personalContextModelDependencies)
        .where(eq(personalContextModelDependencies.runId, withheld.runId)),
    ).toHaveLength(1);
    expect(
      await connection.database
        .select()
        .from(personalContextModelDependencies)
        .where(eq(personalContextModelDependencies.runId, retried.runId)),
    ).toHaveLength(0);
  });
});
