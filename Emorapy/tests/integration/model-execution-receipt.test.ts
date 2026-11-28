import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createFakeModelAdapter } from "@/server/ai/fake/fake-model-adapter";
import { createRecordedModelAdapter } from "@/server/ai/runtime/model-execution-receipt";
import { createDatabaseModelExecutionReceiptWriter } from "@/server/runtime/model-execution-repository";
import { parseDemoSessionEnvironment } from "@/server/config/demo-session-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { modelExecutionReceipts } from "@/server/data/schema";
import { modelTaskRequestFixture } from "../fixtures/model-task-request";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);

describe("model execution receipt persistence", () => {
  let connection: DatabaseConnection;
  const environment = parseDemoSessionEnvironment(process.env);
  const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-model-receipt-${randomUUID()}`;

  beforeAll(async () => {
    connection = createDatabaseConnection(environment);
    await migrate(connection.database, { migrationsFolder });
  });

  afterAll(async () => {
    await connection.close();
  });

  function adapter(fixture: "success" | "rate_limited") {
    return createRecordedModelAdapter({
      adapter: createFakeModelAdapter({ fixture }),
      profile: {
        provider: "fake",
        requestedModelForTask: () => "fake/emorapy-v0",
        reasoningEffortForTask: () => "none",
        store: false,
      },
      fixtureNamespace,
      writer: createDatabaseModelExecutionReceiptWriter(connection.database),
    });
  }

  it("persists a content-safe completed receipt with exact zero usage", async () => {
    const operationId = randomUUID();
    const request = {
      ...modelTaskRequestFixture("AI-PRI-REFLECT-001"),
      operationId,
    };

    await adapter("success").invoke(request, new AbortController().signal);

    const [receipt] = await connection.database
      .select()
      .from(modelExecutionReceipts)
      .where(eq(modelExecutionReceipts.operationId, operationId))
      .limit(1);

    expect(receipt).toMatchObject({
      receiptId: expect.any(String),
      operationId,
      taskId: "AI-PRI-REFLECT-001",
      provider: "fake",
      requestedModel: "fake/emorapy-v0",
      returnedModel: "fake/emorapy-v0",
      reasoningEffort: "none",
      store: false,
      attemptNumber: 1,
      maxOutputTokens: 1_200,
      resultClass: "completed",
      failureKind: null,
      retryAfterMs: null,
      inputTokens: 0,
      cachedInputTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
      totalTokens: 0,
      fixtureNamespace,
    });
    expect(receipt).not.toHaveProperty("principalScope");
    expect(receipt).not.toHaveProperty("sourceId");
    expect(receipt).not.toHaveProperty("content");
    expect(receipt).not.toHaveProperty("output");
  });

  it("persists the registered Shared Conversation V3 receipt", async () => {
    const operationId = randomUUID();
    const request = {
      ...modelTaskRequestFixture("AI-SHR-CONVERSE-001"),
      operationId,
    };

    await adapter("success").invoke(request, new AbortController().signal);

    const [receipt] = await connection.database
      .select()
      .from(modelExecutionReceipts)
      .where(eq(modelExecutionReceipts.operationId, operationId))
      .limit(1);

    expect(receipt).toMatchObject({
      taskId: "AI-SHR-CONVERSE-001",
      taskVersion: "3.0.0",
      resultClass: "completed",
    });
  });

  it("[EMO-CTX-EVAL-069] persists the allowlisted provider request ID", async () => {
    const operationId = randomUUID();
    const request = {
      ...modelTaskRequestFixture("AI-PRI-REFLECT-001"),
      operationId,
    };
    const recorded = createRecordedModelAdapter({
      adapter: {
        invoke: async () => ({
          kind: "completed",
          output: {},
          returnedModel: "gpt-5.6-luna",
          providerRequestId: "req_ctx006b4b_synthetic",
          latencyMs: 1,
          usage: {
            inputTokens: 10,
            cachedInputTokens: 0,
            cacheWriteTokens: 0,
            outputTokens: 5,
            reasoningTokens: 2,
            totalTokens: 15,
          },
        }),
      },
      profile: {
        provider: "openai",
        requestedModelForTask: () => "gpt-5.6-luna",
        reasoningEffortForTask: () => "high",
        store: false,
      },
      fixtureNamespace,
      writer: createDatabaseModelExecutionReceiptWriter(connection.database),
    });

    await recorded.invoke(request, new AbortController().signal);

    const [receipt] = await connection.database
      .select()
      .from(modelExecutionReceipts)
      .where(eq(modelExecutionReceipts.operationId, operationId))
      .limit(1);

    expect(receipt).toMatchObject({
      provider: "openai",
      requestedModel: "gpt-5.6-luna",
      returnedModel: "gpt-5.6-luna",
      reasoningEffort: "high",
      providerRequestId: "req_ctx006b4b_synthetic",
      resultClass: "completed",
    });
  });

  it("persists a withheld provider class without content or token fields", async () => {
    const operationId = randomUUID();
    const request = {
      ...modelTaskRequestFixture("AI-SHR-FRAME-001"),
      operationId,
    };

    await adapter("rate_limited").invoke(request, new AbortController().signal);

    const [receipt] = await connection.database
      .select()
      .from(modelExecutionReceipts)
      .where(eq(modelExecutionReceipts.operationId, operationId))
      .limit(1);

    expect(receipt).toMatchObject({
      resultClass: "rate_limited",
      failureKind: "rate_limited",
      returnedModel: null,
      retryAfterMs: 1_000,
      inputTokens: null,
      totalTokens: null,
    });
  });

  it("records repeated attempts for one operation under distinct receipt IDs", async () => {
    const operationId = randomUUID();
    const request = {
      ...modelTaskRequestFixture("AI-SHR-AGREEMENT-001"),
      operationId,
    };

    await adapter("success").invoke(request, new AbortController().signal);
    await adapter("success").invoke(request, new AbortController().signal, {
      attemptNumber: 2,
      maxOutputTokens: 2_000,
    });

    const receipts = await connection.database
      .select({
        receiptId: modelExecutionReceipts.receiptId,
        attemptNumber: modelExecutionReceipts.attemptNumber,
        maxOutputTokens: modelExecutionReceipts.maxOutputTokens,
      })
      .from(modelExecutionReceipts)
      .where(eq(modelExecutionReceipts.operationId, operationId));
    expect(receipts).toHaveLength(2);
    expect(new Set(receipts.map((receipt) => receipt.receiptId)).size).toBe(2);
    expect(
      receipts.map(({ attemptNumber, maxOutputTokens }) => ({
        attemptNumber,
        maxOutputTokens,
      })),
    ).toEqual([
      { attemptNumber: 1, maxOutputTokens: 1_400 },
      { attemptNumber: 2, maxOutputTokens: 2_000 },
    ]);
  });

  it("rejects unregistered tasks and partial token groups at the database boundary", async () => {
    const base = {
      receiptId: randomUUID(),
      operationId: randomUUID(),
      taskId: "AI-PRI-REFLECT-001",
      taskVersion: "1.0.0",
      promptVersion: "p1",
      schemaVersion: "1",
      provider: "fake",
      requestedModel: "fake/emorapy-v0",
      returnedModel: "fake/emorapy-v0",
      reasoningEffort: "none",
      store: false,
      resultClass: "completed",
      failureKind: null,
      latencyMs: 1,
      retryAfterMs: null,
      inputTokens: 0,
      cachedInputTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
      totalTokens: 0,
      fixtureNamespace,
    };

    await expect(
      connection.database.insert(modelExecutionReceipts).values({
        ...base,
        taskId: "AI-UNREGISTERED-001",
      }),
    ).rejects.toThrow();
    await expect(
      connection.database.insert(modelExecutionReceipts).values({
        ...base,
        operationId: randomUUID(),
        inputTokens: 1,
        cachedInputTokens: null,
      }),
    ).rejects.toThrow();
  });
});
