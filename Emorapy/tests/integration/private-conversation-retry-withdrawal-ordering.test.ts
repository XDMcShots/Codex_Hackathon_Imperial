import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { ModelAdapter } from "@/server/ai/adapter/model-adapter";
import { validOutputFor } from "@/server/ai/fake/valid-output-fixtures";
import { createRecordedModelAdapter } from "@/server/ai/runtime/model-execution-receipt";
import { parseDemoSessionEnvironment } from "@/server/config/demo-session-environment";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { seedFictionalPrincipals } from "@/server/data/fixtures/fictional-principals";
import {
  modelExecutionReceipts,
  operationReceipts,
  privateMessages,
  privateModelMessageDependencies,
  privateModelRuns,
} from "@/server/data/schema";
import { createPrivateConversationService } from "@/server/domain/private/private-conversation-service";
import { createDatabaseModelExecutionReceiptWriter } from "@/server/runtime/model-execution-repository";
import { privateFutureUseWithdrawalEffectPreviewVersion } from "@/shared/contracts/private-conversation";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";

const env = parseTestDatabaseEnvironment(process.env);
let connection: DatabaseConnection;
beforeAll(async () => {
  if (process.env.MODEL_PROVIDER !== "fake")
    throw new Error("Fictional fake profile required.");
  await attestTestDatabaseTarget(env.DATABASE_URL);
  connection = createDatabaseConnection(
    parseDemoSessionEnvironment(process.env),
  );
});
afterAll(async () => {
  if (connection) await connection.close();
});

describe("[ACTIVE-102] current-source Conversation retry and withdrawal order", () => {
  it.each([
    "withdrawal-first",
    "completion-first",
    "earlier-selected",
    "earlier-not-selected",
  ] as const)(
    "fictional %s",
    async (order) => {
      const fixtureNamespace = `${env.DEMO_FIXTURE_NAMESPACE}-${order}-${randomUUID()}`;
      const [owner, partner] = await seedFictionalPrincipals(
        connection.database,
        fixtureNamespace,
      );
      if (!owner || !partner) throw new Error("Two fictional actors required.");
      let release = () => {},
        entered = () => {};
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const started = new Promise<void>((resolve) => {
        entered = resolve;
      });
      let invocations = 0;
      const seen: string[][] = [];
      const fake: ModelAdapter = {
        invoke: async (request) => {
          invocations++;
          seen.push(
            request.sourceManifest
              .filter((item) => item.authority === "owner_private")
              .map((item) => item.sourceId),
          );
          if (invocations === 1)
            return { kind: "rate_limited", retryAfterMs: 1_000 };
          if (invocations !== 2)
            throw new Error("Unexpected fake adapter invocation.");
          entered();
          await gate;
          return {
            kind: "completed",
            output: validOutputFor(request),
            returnedModel: "fake/emorapy-v0",
            latencyMs: 1,
          };
        },
      };
      const service = createPrivateConversationService({
        database: connection.database,
        fixtureNamespace,
        privateLifecycleEnabled: true,
        cursorSecret: "active102-retry-withdrawal-cursor-secret-0000000000000",
        modelAdapterFactory: () =>
          createRecordedModelAdapter({
            adapter: fake,
            profile: {
              provider: "fake",
              requestedModelForTask: () => "fake/emorapy-v0",
              reasoningEffortForTask: () => "none",
              store: false,
            },
            fixtureNamespace,
            writer: createDatabaseModelExecutionReceiptWriter(
              connection.database,
            ),
          }),
      });
      const thread = await service.getOrCreateDailyThread(owner.id);
      let beforeVersion = thread.version;
      let earlier:
        Awaited<ReturnType<typeof service.appendHumanMessage>> | undefined;
      const olderCount =
        order === "earlier-not-selected"
          ? 25
          : order === "earlier-selected"
            ? 1
            : 0;
      for (let i = 0; i < olderCount; i++) {
        const appended = await service.appendHumanMessage(owner.id, thread.id, {
          text: `Fictional earlier source ${i}.`,
          clientMessageId: `active102-earlier-${randomUUID()}`,
          expectedThreadVersion: beforeVersion,
        });
        earlier ??= appended;
        beforeVersion = appended.thread.version;
      }
      const message = await service.appendHumanMessage(owner.id, thread.id, {
        text: "Fictional current source for retry withdrawal ordering.",
        clientMessageId: `active102-message-${randomUUID()}`,
        expectedThreadVersion: beforeVersion,
      });
      const targetId = earlier?.messageId ?? message.messageId;
      const source = (earlier ?? message).thread.messages.find(
        (item) => item.id === targetId,
      );
      if (!source) throw new Error("Missing current source.");
      const first = await service.runPrivateConversation(
        owner.id,
        thread.id,
        message.messageId,
        "success",
        `active102-first-${randomUUID()}`,
      );
      expect(first.latestRun).toMatchObject({
        status: "withheld",
        failureKind: "rate_limited",
        retryable: true,
      });
      const input = {
        effectPreviewVersion: privateFutureUseWithdrawalEffectPreviewVersion,
        expectedThreadId: thread.id,
        expectedMessageVersion: source.version,
        expectedFutureModelUseState: "eligible" as const,
        expectedFutureModelUseVersion: source.futureModelUseVersion,
        expectedEligibilityEpoch: message.thread.eligibilityEpoch,
      };
      await expect(
        service.getThread(partner.id, thread.id),
      ).rejects.toMatchObject({ code: "not_found" });
      await expect(
        service.withdrawMessageFutureUse(
          partner.id,
          targetId,
          input,
          `active102-partner-${randomUUID()}`,
        ),
      ).rejects.toMatchObject({ code: "not_found" });
      const key = `active102-retry-${randomUUID()}`;
      const withdrawKey = `active102-withdraw-${randomUUID()}`;
      let running:
        ReturnType<typeof service.runPrivateConversation> | undefined;
      try {
        running = service.runPrivateConversation(
          owner.id,
          thread.id,
          message.messageId,
          "success",
          key,
        );
        await Promise.race([
          started,
          running.then(() => {
            throw new Error("Retry ended before adapter barrier.");
          }),
        ]);
        expect(invocations).toBe(2);
        expect(seen[1]).toEqual(seen[0]);
        expect(seen[1]).toContain(`private_message:${message.messageId}:v1`);
        if (order === "earlier-not-selected")
          expect(seen[1]).not.toContain(`private_message:${targetId}:v1`);
        else expect(seen[1]).toContain(`private_message:${targetId}:v1`);
        let completed: Awaited<typeof running> | undefined;
        if (order === "completion-first") {
          release();
          completed = await running;
        }
        const withdrawal = await service.withdrawMessageFutureUse(
          owner.id,
          targetId,
          input,
          withdrawKey,
        );
        expect(withdrawal.receipt).toMatchObject({
          idempotencyStatus: "created",
        });
        if (order !== "completion-first") {
          release();
          completed = await running;
        }
        if (!completed) throw new Error("Missing final retry result.");
        if (order === "completion-first") {
          // This response is delayed by the caller after the run commits. It
          // remains a historical snapshot, not the later withdrawal state.
          expect(
            completed.messages.find((item) => item.id === targetId),
          ).toMatchObject({ futureModelUseState: "eligible" });
        }
        expect(completed.runId).not.toBe(first.runId);
        const [run] = await connection.database
          .select()
          .from(privateModelRuns)
          .where(eq(privateModelRuns.id, completed.runId));
        expect(run).toMatchObject(
          order !== "completion-first"
            ? { status: "withheld", failureKind: "authority_changed" }
            : { status: "validated", failureKind: null },
        );
        const dependencies = await connection.database
          .select()
          .from(privateModelMessageDependencies)
          .where(eq(privateModelMessageDependencies.runId, completed.runId));
        expect(dependencies.map((item) => item.messageId)).toEqual(
          order === "completion-first" ? [message.messageId] : [],
        );
        const recorded = await connection.database
          .select()
          .from(modelExecutionReceipts)
          .where(eq(modelExecutionReceipts.operationId, completed.runId));
        expect(recorded).toHaveLength(1);
        expect(recorded[0]).toMatchObject({
          fixtureNamespace,
          resultClass: "completed",
        });
        const receipt = await connection.database
          .select()
          .from(operationReceipts)
          .where(eq(operationReceipts.id, withdrawal.receipt.operationId));
        expect(receipt).toHaveLength(1);
        expect(receipt[0]).toMatchObject({
          fixtureNamespace,
          actorUserId: owner.id,
          idempotencyKey: withdrawKey,
          targetId,
        });
        const messages = await connection.database
          .select()
          .from(privateMessages)
          .where(eq(privateMessages.threadId, thread.id));
        expect(
          messages.filter((item) => item.authorType === "human"),
        ).toHaveLength(olderCount + 1);
        expect(
          messages.filter((item) => item.authorType === "private_ai"),
        ).toHaveLength(order === "completion-first" ? 1 : 0);
        if (order === "completion-first") {
          const savedAi = messages.find(
            (item) => item.authorType === "private_ai",
          );
          const currentPage = await service.getThreadPage(owner.id, thread.id);
          const visibleAi = currentPage.messages.find(
            (item) => item.id === savedAi?.id,
          );
          const beforeAi = completed.messages.find(
            (item) => item.id === savedAi?.id,
          );
          expect(withdrawal.dependencyClosure).toEqual({
            dependentRunCount: 2,
            dependentOutputCount: 1,
          });
          expect(savedAi).toMatchObject({
            status: "committed",
            futureModelUseState: "legacy_unknown",
          });
          expect(visibleAi).toMatchObject({
            futureModelUseState: "legacy_unknown",
          });
          expect(visibleAi?.content).toBe(beforeAi?.content);
        }
        expect(messages.find((item) => item.id === targetId)).toMatchObject({
          futureModelUseState: "withdrawn",
          futureModelUseVersion: source.futureModelUseVersion + 1,
        });
        expect(invocations).toBe(2);
      } finally {
        release();
        if (running) await Promise.allSettled([running]);
      }
    },
    30_000,
  );
});
