import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { ModelAdapter } from "@/server/ai/adapter/model-adapter";
import { validOutputFor } from "@/server/ai/fake/valid-output-fixtures";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { seedFictionalPrincipals } from "@/server/data/fixtures/fictional-principals";
import { createPrivateConversationService } from "@/server/domain/private/private-conversation-service";
import { privateFutureUseWithdrawalEffectPreviewVersion } from "@/shared/contracts/private-conversation";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);
const cursorSecret =
  "active064-fictional-reflection-cursor-secret-000000000000";

function barrier() {
  let release = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

describe("[EMO-ACTIVE-064] Reflection source withdrawal authority", () => {
  let connection: DatabaseConnection;
  const environment = parseTestDatabaseEnvironment(process.env);

  beforeAll(async () => {
    connection = createDatabaseConnection(environment);
    await migrate(connection.database, { migrationsFolder });
  });

  afterAll(async () => {
    await connection.close();
  });

  async function fixture(
    label: string,
    modelAdapterFactory: () => ModelAdapter,
    privateReflectionMemoryCompiler?: NonNullable<
      Parameters<
        typeof createPrivateConversationService
      >[0]["privateReflectionMemoryCompiler"]
    >,
    role: "maya" | "daniel" = "maya",
  ) {
    const fixtureNamespace = `active064-${label}-${randomUUID()}`;
    const principals = await seedFictionalPrincipals(
      connection.database,
      fixtureNamespace,
    );
    const principal = principals[role === "maya" ? 0 : 1];
    if (!principal) throw new Error("Expected a fictional owner.");
    const service = createPrivateConversationService({
      database: connection.database,
      fixtureNamespace,
      privateLifecycleEnabled: true,
      cursorSecret,
      modelAdapterFactory,
      ...(privateReflectionMemoryCompiler
        ? { privateReflectionMemoryCompiler }
        : {}),
    });
    const thread = await service.getOrCreateDailyThread(principal.id);
    const human = await service.appendHumanMessage(principal.id, thread.id, {
      text: "A fictional message whose future AI use can be withdrawn.",
      clientMessageId: `active064-message-${randomUUID()}`,
      expectedThreadVersion: thread.version,
    });
    const source = human.thread.messages.find(
      (message) => message.id === human.messageId,
    );
    if (!source) throw new Error("Expected the fictional source message.");
    const otherConnection = createDatabaseConnection(environment);
    const other = createPrivateConversationService({
      database: otherConnection.database,
      fixtureNamespace,
      privateLifecycleEnabled: true,
      cursorSecret,
    });
    return {
      principal,
      service,
      thread,
      human,
      other,
      otherConnection,
      withdraw: () =>
        other.withdrawMessageFutureUse(
          principal.id,
          human.messageId,
          {
            effectPreviewVersion:
              privateFutureUseWithdrawalEffectPreviewVersion,
            expectedThreadId: thread.id,
            expectedMessageVersion: source.version,
            expectedFutureModelUseState: "eligible",
            expectedFutureModelUseVersion: source.futureModelUseVersion,
            expectedEligibilityEpoch: human.thread.eligibilityEpoch,
          },
          `active064-withdraw-${randomUUID()}`,
        ),
    };
  }

  it.each(["maya", "daniel"] as const)(
    "withholds %s's successful Reflection if its source is withdrawn during invocation",
    async (role) => {
      const started = barrier();
      const resume = barrier();
      let calls = 0;
      const adapter: ModelAdapter = {
        invoke: async (request) => {
          calls += 1;
          started.release();
          await resume.promise;
          return {
            kind: "completed",
            output: validOutputFor(request),
            returnedModel: "fake/model",
            latencyMs: 1,
          };
        },
      };
      const f = await fixture("during", () => adapter, undefined, role);
      let running:
        ReturnType<typeof f.service.runPrivateReflection> | undefined;
      try {
        running = f.service.runPrivateReflection(
          f.principal.id,
          f.thread.id,
          f.human.messageId,
          "success",
          "active064-during-key",
        );
        await Promise.race([
          started.promise,
          running.then(() => {
            throw new Error("Reflection completed before the barrier.");
          }),
        ]);
        await f.withdraw();
        resume.release();
        const result = await running;
        expect(calls).toBe(1);
        expect(result.operationOutcome).toMatchObject({
          status: "withheld",
          retryable: false,
        });
        expect(
          result.messages.filter(
            (message) => message.authorType === "private_ai",
          ),
        ).toHaveLength(0);
        expect(
          result.messages.find((message) => message.id === f.human.messageId),
        ).toMatchObject({
          futureModelUseState: "withdrawn",
          canStructure: false,
        });
      } finally {
        resume.release();
        if (running) await Promise.allSettled([running]);
        await f.otherConnection.close();
      }
    },
    20_000,
  );

  it.each(["maya", "daniel"] as const)(
    "makes no provider call if %s's selected source is withdrawn before invocation",
    async (role) => {
      const selected = barrier();
      const resume = barrier();
      let compilerCalls = 0;
      let providerCalls = 0;
      const adapter: ModelAdapter = {
        invoke: async (request) => {
          providerCalls += 1;
          return {
            kind: "completed",
            output: validOutputFor(request),
            returnedModel: "fake/model",
            latencyMs: 1,
          };
        },
      };
      const f = await fixture(
        "before",
        () => adapter,
        async () => {
          compilerCalls += 1;
          if (compilerCalls === 1) {
            selected.release();
            await resume.promise;
          }
          return [];
        },
        role,
      );
      let running:
        ReturnType<typeof f.service.runPrivateReflection> | undefined;
      try {
        running = f.service.runPrivateReflection(
          f.principal.id,
          f.thread.id,
          f.human.messageId,
          "success",
          "active064-before-key",
        );
        await Promise.race([
          selected.promise,
          running.then(() => {
            throw new Error(
              "Reflection completed before source selection barrier.",
            );
          }),
        ]);
        await f.withdraw();
        resume.release();
        await expect(running).rejects.toMatchObject({ code: "not_found" });
        expect(providerCalls).toBe(0);
        const result = await f.other.getThreadPage(f.principal.id, f.thread.id);
        expect(
          result.messages.filter(
            (message) => message.authorType === "private_ai",
          ),
        ).toHaveLength(0);
        expect(
          result.messages.find((message) => message.id === f.human.messageId),
        ).toMatchObject({
          futureModelUseState: "withdrawn",
          canStructure: false,
        });
      } finally {
        resume.release();
        if (running) await Promise.allSettled([running]);
        await f.otherConnection.close();
      }
    },
    20_000,
  );

  it("withholds when withdrawal wins after the adapter returns but before finalization takes its lock", async () => {
    const finalizationReached = barrier();
    const resume = barrier();
    let calls = 0;
    const adapter: ModelAdapter = {
      invoke: async (request) => {
        calls += 1;
        return {
          kind: "completed",
          output: validOutputFor(request),
          returnedModel: "fake/model",
          latencyMs: 1,
        };
      },
    };
    const f = await fixture("final-guard", () => adapter);
    const transaction = connection.database.transaction.bind(
      connection.database,
    );
    const finalizationSpy = vi
      .spyOn(connection.database, "transaction")
      .mockImplementation((async (callback, config) => {
        if (calls > 0) {
          finalizationReached.release();
          await resume.promise;
        }
        return transaction(callback, config);
      }) as typeof connection.database.transaction);
    let running: ReturnType<typeof f.service.runPrivateReflection> | undefined;
    try {
      running = f.service.runPrivateReflection(
        f.principal.id,
        f.thread.id,
        f.human.messageId,
        "success",
        "active064-final-guard-key",
      );
      let timer: ReturnType<typeof setTimeout> | undefined;
      const reached = await Promise.race([
        finalizationReached.promise.then(() => true),
        running.then(
          () => false,
          () => false,
        ),
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(false), 5_000);
        }),
      ]);
      if (timer) clearTimeout(timer);
      expect(reached).toBe(true);
      expect(calls).toBe(1);
      await f.withdraw();
      resume.release();
      const result = await running;
      const current = await f.other.getThreadPage(f.principal.id, f.thread.id);
      expect(
        current.messages.find((message) => message.id === f.human.messageId)
          ?.futureModelUseState,
      ).toBe("withdrawn");
      expect(
        current.messages.filter(
          (message) => message.authorType === "private_ai",
        ),
      ).toHaveLength(0);
      expect(result.operationOutcome.status).toBe("withheld");
      expect(calls).toBe(1);
    } finally {
      resume.release();
      if (running) await Promise.allSettled([running]);
      finalizationSpy.mockRestore();
      await f.otherConnection.close();
    }
  }, 20_000);

  it("preserves an authorized Reflection when a different human source is withdrawn", async () => {
    const started = barrier();
    const resume = barrier();
    let calls = 0;
    const adapter: ModelAdapter = {
      invoke: async (request) => {
        calls += 1;
        started.release();
        await resume.promise;
        return {
          kind: "completed",
          output: validOutputFor(request),
          returnedModel: "fake/model",
          latencyMs: 1,
        };
      },
    };
    const f = await fixture("unrelated", () => adapter);
    const otherHuman = await f.service.appendHumanMessage(
      f.principal.id,
      f.thread.id,
      {
        text: "A different fictional message that is not the Reflection source.",
        clientMessageId: `active064-other-${randomUUID()}`,
        expectedThreadVersion: f.human.thread.version,
      },
    );
    const unrelatedSource = otherHuman.thread.messages.find(
      (message) => message.id === otherHuman.messageId,
    );
    if (!unrelatedSource) throw new Error("Expected the unrelated source.");
    let running: ReturnType<typeof f.service.runPrivateReflection> | undefined;
    try {
      running = f.service.runPrivateReflection(
        f.principal.id,
        f.thread.id,
        f.human.messageId,
        "success",
        "active064-unrelated-key",
      );
      await Promise.race([
        started.promise,
        running.then(() => {
          throw new Error("Reflection completed before the barrier.");
        }),
      ]);
      await f.other.withdrawMessageFutureUse(
        f.principal.id,
        otherHuman.messageId,
        {
          effectPreviewVersion: privateFutureUseWithdrawalEffectPreviewVersion,
          expectedThreadId: f.thread.id,
          expectedMessageVersion: unrelatedSource.version,
          expectedFutureModelUseState: "eligible",
          expectedFutureModelUseVersion: unrelatedSource.futureModelUseVersion,
          expectedEligibilityEpoch: otherHuman.thread.eligibilityEpoch,
        },
        `active064-other-withdraw-${randomUUID()}`,
      );
      resume.release();
      const result = await running;
      expect(calls).toBe(1);
      expect(result.operationOutcome).toMatchObject({ status: "validated" });
      expect(
        result.messages.filter(
          (message) => message.authorType === "private_ai",
        ),
      ).toHaveLength(1);
      expect(
        result.messages.find((message) => message.id === f.human.messageId),
      ).toMatchObject({ futureModelUseState: "eligible" });
      expect(
        result.messages.find((message) => message.id === otherHuman.messageId),
      ).toMatchObject({ futureModelUseState: "withdrawn" });
    } finally {
      resume.release();
      if (running) await Promise.allSettled([running]);
      await f.otherConnection.close();
    }
  }, 20_000);
});
