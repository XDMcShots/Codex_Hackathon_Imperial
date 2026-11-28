import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import type { ModelAdapter } from "@/server/ai/adapter/model-adapter";
import { validOutputFor } from "@/server/ai/fake/valid-output-fixtures";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { seedFictionalPrincipals } from "@/server/data/fixtures/fictional-principals";
import {
  privateMessages,
  privateModelRuns,
  runtimeModelBudgetDecisions,
} from "@/server/data/schema";
import { createPrivateConversationService } from "@/server/domain/private/private-conversation-service";
import {
  createBudgetedModelAdapter,
  ModelBudgetExhaustedError,
} from "@/server/runtime-budget/budgeted-model-adapter";
import { privateFutureUseWithdrawalEffectPreviewVersion } from "@/shared/contracts/private-conversation";

import { bindFictionalDatabaseScope } from "./support/fictional-database-scope";

bindFictionalDatabaseScope("active063");

function barrier() {
  let release = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

async function outcomeCode<T>(promise: Promise<T>) {
  return promise.then(
    () => "resolved",
    (error: unknown) =>
      error && typeof error === "object" && "code" in error
        ? error.code
        : "unexpected_error",
  );
}

describe("[EMO-ACTIVE-063] Reflection authority and budget controls", () => {
  const environment = parseTestDatabaseEnvironment(process.env);
  const namespace = environment.DEMO_FIXTURE_NAMESPACE;
  let firstConnection: DatabaseConnection;
  let secondConnection: DatabaseConnection;
  let actorId: string;

  beforeAll(async () => {
    if (
      !/^active063-[a-z0-9-]+$/.test(namespace) ||
      namespace !== process.env.ACTIVE063_TEST_NAMESPACE ||
      !/^\d+$/.test(process.env.ACTIVE063_TEST_JOURNAL_COUNT ?? "") ||
      process.env.MODEL_PROVIDER !== "fake"
    ) {
      throw new Error(
        "A dedicated ACTIVE-063 fictional namespace is required.",
      );
    }
    await attestTestDatabaseTarget(environment.DATABASE_URL);
    firstConnection = createDatabaseConnection(environment);
    secondConnection = createDatabaseConnection(environment);
    const identity = await firstConnection.pool.query<{
      database_name: string;
      system_identifier: string;
    }>(
      "SELECT current_database() AS database_name, system_identifier::text FROM pg_control_system()",
    );
    const journal = await firstConnection.pool.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM drizzle.__drizzle_migrations",
    );
    if (
      identity.rows[0]?.database_name !== "emorapy_test" ||
      identity.rows[0]?.system_identifier !==
        process.env.ACTIVE063_TEST_SYSTEM_ID ||
      journal.rows[0]?.count !== process.env.ACTIVE063_TEST_JOURNAL_COUNT
    ) {
      throw new Error("The dedicated ACTIVE-063 test database did not match.");
    }
    const entries = (
      JSON.parse(readFileSync("drizzle/meta/_journal.json", "utf8")) as {
        entries: Array<{ tag: string; when: number }>;
      }
    ).entries;
    const migrations = await firstConnection.pool.query<{
      hash: string;
      created_at: string;
    }>(
      "SELECT hash, created_at FROM drizzle.__drizzle_migrations ORDER BY created_at",
    );
    const approved = new Map([
      [
        "0132_active063_reflection_claim",
        "c1bc6568075b9ea053b639a3ec1016b6a8907a2d223fde8a33fe603a3188d934",
      ],
      [
        "0133_active063_budget_denial_proof",
        "dee860ce9550dbcddf1b5debf2477fe11674cfdbcdcfce1b03bb485d47fecf0e",
      ],
      [
        "0134_shared_public_qualification_successor",
        "26e5666b13fe71b899ad7accc4219d3078d171f2307250650e68668665d4ae07",
      ],
    ]);
    if (
      entries.length !== Number(process.env.ACTIVE063_TEST_JOURNAL_COUNT) ||
      migrations.rows.length !== entries.length ||
      [...approved.keys()].some(
        (tag) => !entries.some((entry) => entry.tag === tag),
      ) ||
      entries.some((entry, index) => {
        const hash = createHash("sha256")
          .update(readFileSync(`drizzle/${entry.tag}.sql`))
          .digest("hex");
        return (
          (approved.has(entry.tag) && approved.get(entry.tag) !== hash) ||
          migrations.rows[index]?.hash !== hash ||
          Number(migrations.rows[index]?.created_at) !== entry.when
        );
      })
    ) {
      throw new Error(
        "The dedicated fictional migration journal did not match.",
      );
    }
    const principals = await seedFictionalPrincipals(
      firstConnection.database,
      namespace,
    );
    if (!principals[0]) throw new Error("Missing fictional principal.");
    actorId = principals[0].id;
  });

  afterAll(async () => {
    await Promise.all([firstConnection?.close(), secondConnection?.close()]);
  });

  function service(connection: DatabaseConnection, adapter: ModelAdapter) {
    return createPrivateConversationService({
      database: connection.database,
      fixtureNamespace: namespace,
      privateLifecycleEnabled: true,
      cursorSecret:
        "active063-fictional-authority-budget-cursor-secret-0000000",
      modelAdapterFactory: () => adapter,
    });
  }

  async function append(
    privateService: ReturnType<typeof createPrivateConversationService>,
    text: string,
  ) {
    const thread = await privateService.getOrCreateDailyThread(actorId);
    return privateService.appendHumanMessage(actorId, thread.id, {
      text,
      clientMessageId: `active063-message-${randomUUID()}`,
      expectedThreadVersion: thread.version,
    });
  }

  it("withholds a Reflection when the exact source is withdrawn during fake adapter work", async () => {
    const entered = barrier();
    const resume = barrier();
    let calls = 0;
    const adapter: ModelAdapter = {
      invoke: async (request) => {
        calls++;
        entered.release();
        await resume.promise;
        return {
          kind: "completed",
          output: validOutputFor(request),
          returnedModel: "fake/model",
          latencyMs: 1,
        };
      },
    };
    const first = service(firstConnection, adapter);
    const second = service(secondConnection, adapter);
    const source = await append(
      first,
      "Fictional withdrawal during Reflection.",
    );
    const message = source.thread.messages.find(
      (item) => item.id === source.messageId,
    );
    if (!message) throw new Error("Missing fictional source.");
    let running: ReturnType<typeof first.runPrivateReflection> | undefined;
    try {
      running = first.runPrivateReflection(
        actorId,
        source.thread.id,
        source.messageId,
        "success",
        `active063-withdraw-${randomUUID()}`,
      );
      await entered.promise;
      await second.withdrawMessageFutureUse(
        actorId,
        source.messageId,
        {
          effectPreviewVersion: privateFutureUseWithdrawalEffectPreviewVersion,
          expectedThreadId: source.thread.id,
          expectedMessageVersion: message.version,
          expectedFutureModelUseState: "eligible",
          expectedFutureModelUseVersion: message.futureModelUseVersion,
          expectedEligibilityEpoch: source.thread.eligibilityEpoch,
        },
        `active063-withdraw-action-${randomUUID()}`,
      );
      resume.release();
      const result = await running;
      expect(result.operationOutcome).toMatchObject({
        status: "withheld",
        retryable: false,
      });
      expect(calls).toBe(1);
      const visible = await firstConnection.database
        .select({ id: privateMessages.id })
        .from(privateMessages)
        .innerJoin(
          privateModelRuns,
          eq(privateMessages.modelRunId, privateModelRuns.id),
        )
        .where(
          and(
            eq(privateMessages.fixtureNamespace, namespace),
            eq(privateMessages.authorType, "private_ai"),
            eq(privateModelRuns.sourceMessageId, source.messageId),
            eq(privateModelRuns.taskId, "AI-PRI-REFLECT-001"),
          ),
        );
      expect(visible).toHaveLength(0);
      const current = await second.getThreadPage(actorId, source.thread.id);
      expect(
        current.messages.find((item) => item.id === source.messageId)
          ?.futureModelUseState,
      ).toBe("withdrawn");
    } finally {
      resume.release();
      if (running) await Promise.allSettled([running]);
    }
  }, 20_000);

  it("permits a new explicit key after a confirmed fake rate limit", async () => {
    let calls = 0;
    const adapter: ModelAdapter = {
      invoke: async (request) => {
        calls++;
        return calls === 1
          ? { kind: "rate_limited", retryAfterMs: 1_000 }
          : {
              kind: "completed",
              output: validOutputFor(request),
              returnedModel: "fake/model",
              latencyMs: 1,
            };
      },
    };
    const privateService = service(firstConnection, adapter);
    const source = await append(
      privateService,
      "Fictional terminal rate-limit source.",
    );
    const first = await privateService.runPrivateReflection(
      actorId,
      source.thread.id,
      source.messageId,
      "success",
      `active063-rate-first-${randomUUID()}`,
    );
    expect(first.operationOutcome).toMatchObject({
      status: "withheld",
      failureKind: "rate_limited",
      retryable: true,
    });
    const retried = await privateService.runPrivateReflection(
      actorId,
      source.thread.id,
      source.messageId,
      "success",
      `active063-rate-second-${randomUUID()}`,
    );
    expect(retried.operationOutcome).toMatchObject({
      status: "validated",
      retryable: false,
    });
    expect(calls).toBe(2);
  }, 20_000);

  it("permits explicit retry after each verified pre-handoff budget denial", async () => {
    let innerHandoffs = 0;
    const budgetEnvironment = {
      profileId: "standalone_alpha_v1" as const,
      environmentName: `active063-budget-${randomUUID()}`,
      hashSecret: "fictional-active063-budget-test-secret-000000000000",
    };
    const adapter = createBudgetedModelAdapter({
      database: firstConnection.database,
      environment: budgetEnvironment,
      // Synthetic size exceeds the alpha budget; it is not a measured payload.
      serializedRequestBytes: () => 1_000_000,
      adapter: {
        invoke: async (request) => {
          innerHandoffs++;
          return {
            kind: "completed",
            output: validOutputFor(request),
            returnedModel: "fake/model",
            latencyMs: 1,
          };
        },
      },
    });
    const privateService = service(firstConnection, adapter);
    const source = await append(
      privateService,
      "Fictional budget-denial source.",
    );
    const first = await outcomeCode(
      privateService.runPrivateReflection(
        actorId,
        source.thread.id,
        source.messageId,
        "success",
        `active063-budget-first-${randomUUID()}`,
      ),
    );
    const next = await outcomeCode(
      privateService.runPrivateReflection(
        actorId,
        source.thread.id,
        source.messageId,
        "success",
        `active063-budget-second-${randomUUID()}`,
      ),
    );
    const decisions = await firstConnection.database
      .select({ state: runtimeModelBudgetDecisions.state })
      .from(runtimeModelBudgetDecisions)
      .where(
        eq(
          runtimeModelBudgetDecisions.environmentName,
          budgetEnvironment.environmentName,
        ),
      );
    expect(decisions).toHaveLength(2);
    expect(decisions.every((decision) => decision.state === "denied")).toBe(
      true,
    );
    expect(innerHandoffs).toBe(0);
    expect(first).toBe("resolved");
    expect(next).toBe("resolved");
  }, 20_000);

  it("does not infer non-delivery from the same budget exception thrown after a fake handoff", async () => {
    let handoffs = 0;
    const adapter: ModelAdapter = {
      invoke: async () => {
        handoffs++;
        throw new ModelBudgetExhaustedError();
      },
    };
    const privateService = service(firstConnection, adapter);
    const source = await append(
      privateService,
      "Fictional ambiguous budget exception source.",
    );
    const first = await outcomeCode(
      privateService.runPrivateReflection(
        actorId,
        source.thread.id,
        source.messageId,
        "success",
        `active063-arbitrary-first-${randomUUID()}`,
      ),
    );
    const next = await outcomeCode(
      privateService.runPrivateReflection(
        actorId,
        source.thread.id,
        source.messageId,
        "success",
        `active063-arbitrary-second-${randomUUID()}`,
      ),
    );
    expect(first).toBe("delivery_unknown");
    expect(next).toBe("delivery_unknown");
    expect(handoffs).toBe(1);
  }, 20_000);
});
