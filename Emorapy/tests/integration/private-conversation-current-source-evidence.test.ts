import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { beforeAll, afterAll, describe, it, expect } from "vitest";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import { parseDemoSessionEnvironment } from "@/server/config/demo-session-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { seedFictionalPrincipals } from "@/server/data/fixtures/fictional-principals";
import {
  privateMessages,
  privateModelRuns,
  safetyHolds,
} from "@/server/data/schema";
import { createPrivateConversationService } from "@/server/domain/private/private-conversation-service";
import { validOutputFor } from "@/server/ai/fake/valid-output-fixtures";
import type { ModelAdapter } from "@/server/ai/adapter/model-adapter";

const env = parseTestDatabaseEnvironment(process.env);
let connection: DatabaseConnection;
beforeAll(async () => {
  if (process.env.MODEL_PROVIDER !== "fake") throw new Error("fake required");
  await attestTestDatabaseTarget(env.DATABASE_URL);
  connection = createDatabaseConnection(
    parseDemoSessionEnvironment(process.env),
  );
});
afterAll(async () => {
  if (connection) await connection.close();
});

describe("fictional current-source characterization", () => {
  it.each([
    "empty",
    "older",
    "current",
    "foreign",
    "current-and-older",
  ] as const)("conversation %s ordinary", async (mode) => {
    await exercise(mode, false);
  });
  it.each(["empty", "older", "current"] as const)(
    "conversation %s safety",
    async (mode) => {
      await exercise(mode, true);
    },
  );
});
async function exercise(
  mode: "empty" | "older" | "current" | "foreign" | "current-and-older",
  safety: boolean,
) {
  const namespace = `${env.DEMO_FIXTURE_NAMESPACE}-${randomUUID()}`;
  const [principal, other] = await seedFictionalPrincipals(
    connection.database,
    namespace,
  );
  if (!principal || !other) throw new Error("missing fictional principals");
  let currentId = "";
  let olderId = "";
  let foreignId = "";
  let called = 0;
  const adapter: ModelAdapter = {
    invoke: async (request) => {
      called++;
      const current = request.sourceManifest.find((x) =>
        x.sourceId.startsWith(`private_message:${currentId}:v`),
      );
      const older = request.sourceManifest.find((x) =>
        x.sourceId.startsWith(`private_message:${olderId}:v`),
      );
      expect(request.taskId).toBe("AI-PRI-CONVERSE-001");
      expect(current).toBeDefined();
      expect(older).toBeDefined();
      expect(request.privateTurnContext).toEqual({
        version: "private_current_turn_v1",
        currentSourceId: current!.sourceId,
        sourceVersion: current!.sourceVersion,
      });
      const original = validOutputFor(request);
      return {
        kind: "completed",
        returnedModel: "fictional/fake",
        latencyMs: 1,
        output: {
          ...original,
          sourceIds:
            mode === "empty"
              ? []
              : mode === "foreign"
                ? [`private_message:${foreignId}:v1`]
                : mode === "current-and-older"
                  ? [older!.sourceId, current!.sourceId]
                  : [mode === "older" ? older!.sourceId : current!.sourceId],
          safetyCheckRequested: safety,
        },
      };
    },
  };
  const service = createPrivateConversationService({
    database: connection.database,
    fixtureNamespace: namespace,
    modelAdapterFactory: () => adapter,
  });
  const foreignThread = await service.getOrCreateDailyThread(other.id);
  const foreign = await service.appendHumanMessage(other.id, foreignThread.id, {
    text: "Other fictional actor message.",
    clientMessageId: `foreign-${randomUUID()}`,
    expectedThreadVersion: foreignThread.version,
  });
  foreignId = foreign.messageId;
  const thread = await service.getOrCreateDailyThread(principal.id);
  const old = await service.appendHumanMessage(principal.id, thread.id, {
    text: "Fictional earlier conversation.",
    clientMessageId: `older-${randomUUID()}`,
    expectedThreadVersion: thread.version,
  });
  olderId = old.messageId;
  const next = await service.appendHumanMessage(principal.id, thread.id, {
    text: "Fictional current conversation.",
    clientMessageId: `current-${randomUUID()}`,
    expectedThreadVersion: old.thread.version,
  });
  currentId = next.messageId;
  const result = await service.runPrivateConversation(
    principal.id,
    thread.id,
    currentId,
  );
  const rows = await connection.database
    .select()
    .from(privateMessages)
    .where(eq(privateMessages.modelRunId, result.runId));
  const [run] = await connection.database
    .select()
    .from(privateModelRuns)
    .where(eq(privateModelRuns.id, result.runId));
  console.log(
    "CHARACTERIZATION",
    JSON.stringify({
      mode,
      safety,
      called,
      status: run?.status,
      failureKind: run?.failureKind,
      persistedReplies: rows.length,
      projectedStatus: result.latestRun?.status,
    }),
  );
  expect(called).toBe(1);
  if (safety) {
    expect(run).toMatchObject({
      status: "withheld",
      failureKind: "safety_signal",
    });
    expect(rows).toHaveLength(0);
    expect(
      await connection.database
        .select()
        .from(safetyHolds)
        .where(eq(safetyHolds.fixtureNamespace, namespace)),
    ).toHaveLength(0);
  } else if (mode === "current" || mode === "current-and-older") {
    expect(run?.status).toBe("validated");
    expect(rows).toHaveLength(1);
  } else {
    expect(run?.status).not.toBe("validated");
    expect(rows).toHaveLength(0);
  }
}
