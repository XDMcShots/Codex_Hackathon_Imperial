import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { and, eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import type { ModelAdapter } from "@/server/ai/adapter/model-adapter";
import { validOutputFor } from "@/server/ai/fake/valid-output-fixtures";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { seedFictionalPrincipals } from "@/server/data/fixtures/fictional-principals";
import { privateReflectionKeyBindings } from "@/server/data/schema";
import { createPrivateConversationService } from "@/server/domain/private/private-conversation-service";

import { bindFictionalDatabaseScope } from "./support/fictional-database-scope";

bindFictionalDatabaseScope("active063");

const mocks = vi.hoisted(() => ({
  principal: vi.fn(),
  runtime: vi.fn(),
  analytics: vi.fn(),
  failure: vi.fn(),
}));
vi.mock("@/server/http/authenticated-route", async (original) => ({
  ...(await original<typeof import("@/server/http/authenticated-route")>()),
  authenticatedRoutePrincipal: mocks.principal,
}));
vi.mock("@/server/domain/private/private-conversation-runtime", () => ({
  getPrivateConversationRuntime: mocks.runtime,
}));
vi.mock("@/server/analytics/analytics-runtime", () => ({
  scheduleAccountAnalytics: mocks.analytics,
  scheduleProductAnalyticsFailure: mocks.failure,
}));
import { POST } from "@/app/api/private/threads/[threadId]/runs/route";

function barrier() {
  let release = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

describe("[EMO-ACTIVE-063] Reflection route over fictional two-pool service", () => {
  const environment = parseTestDatabaseEnvironment(process.env);
  const namespace = environment.DEMO_FIXTURE_NAMESPACE;
  let first: DatabaseConnection;
  let second: DatabaseConnection;
  let ownerId: string;
  let otherId: string;

  beforeAll(async () => {
    if (
      !/^active063-[a-z0-9-]+$/.test(namespace) ||
      namespace !== process.env.ACTIVE063_TEST_NAMESPACE ||
      !/^\d+$/.test(process.env.ACTIVE063_TEST_JOURNAL_COUNT ?? "") ||
      process.env.MODEL_PROVIDER !== "fake"
    )
      throw new Error("A dedicated fictional profile is required.");
    await attestTestDatabaseTarget(environment.DATABASE_URL);
    first = createDatabaseConnection(environment);
    second = createDatabaseConnection(environment);
    const identity = await first.pool.query<{
      database_name: string;
      system_identifier: string;
      journal_count: string;
    }>(
      `select current_database() as database_name, system_identifier::text,
        (select count(*)::text from drizzle.__drizzle_migrations) as journal_count from pg_control_system()`,
    );
    if (
      identity.rows[0]?.database_name !== "emorapy_test" ||
      identity.rows[0]?.system_identifier !==
        process.env.ACTIVE063_TEST_SYSTEM_ID ||
      identity.rows[0]?.journal_count !==
        process.env.ACTIVE063_TEST_JOURNAL_COUNT
    )
      throw new Error("The dedicated fictional database did not match.");
    const entries = (
      JSON.parse(readFileSync("drizzle/meta/_journal.json", "utf8")) as {
        entries: Array<{ tag: string; when: number }>;
      }
    ).entries;
    const journal = await first.pool.query<{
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
      journal.rows.length !== entries.length ||
      [...approved.keys()].some(
        (tag) => !entries.some((entry) => entry.tag === tag),
      ) ||
      entries.some((entry, index) => {
        const hash = createHash("sha256")
          .update(readFileSync(`drizzle/${entry.tag}.sql`))
          .digest("hex");
        return (
          (approved.has(entry.tag) && approved.get(entry.tag) !== hash) ||
          journal.rows[index]?.hash !== hash ||
          Number(journal.rows[index]?.created_at) !== entry.when
        );
      })
    )
      throw new Error(
        "The dedicated fictional migration journal did not match.",
      );
    const principals = await seedFictionalPrincipals(first.database, namespace);
    if (!principals[0] || !principals[1])
      throw new Error("Fictional principals unavailable.");
    ownerId = principals[0].id;
    otherId = principals[1].id;
  });
  afterAll(async () => {
    await Promise.all([first?.close(), second?.close()]);
  });
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.principal.mockResolvedValue({ id: ownerId });
  });

  function service(connection: DatabaseConnection, adapter: ModelAdapter) {
    return createPrivateConversationService({
      database: connection.database,
      fixtureNamespace: namespace,
      privateLifecycleEnabled: true,
      cursorSecret: "active063-route-claim-fictional-secret-000000000000",
      modelAdapterFactory: () => adapter,
    });
  }
  function route(
    serviceValue: ReturnType<typeof service>,
    threadId: string,
    sourceId: string,
    key: string,
    expected = ownerId,
  ) {
    mocks.runtime.mockReturnValue({
      environment: { APP_ENV: "test" },
      service: serviceValue,
    });
    return POST(
      new NextRequest(`http://localhost/api/private/threads/${threadId}/runs`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Idempotency-Key": key,
          "X-Emorapy-Expected-Principal": expected,
        },
        body: JSON.stringify({
          taskId: "AI-PRI-REFLECT-001",
          sourceMessageId: sourceId,
        }),
      }),
      { params: Promise.resolve({ threadId }) },
    );
  }
  async function append(
    serviceValue: ReturnType<typeof service>,
    text: string,
  ) {
    const thread = await serviceValue.getOrCreateDailyThread(ownerId);
    return serviceValue.appendHumanMessage(ownerId, thread.id, {
      text,
      clientMessageId: `active063-route-message-${randomUUID()}`,
      expectedThreadVersion: thread.version,
    });
  }
  async function failure(response: Response, status: number, code: string) {
    expect(response.status).toBe(status);
    const body = await response.json();
    expect(body.error.code).toBe(code);
    expect(body).not.toHaveProperty("receipt");
    expect(body).not.toHaveProperty("data");
  }

  it("returns no pending receipt, then binds a validated alias and rejects its reuse", async () => {
    const entered = barrier();
    const resume = barrier();
    let calls = 0;
    const held: ModelAdapter = {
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
    const noDuplicate: ModelAdapter = {
      invoke: async (request) => {
        calls++;
        return {
          kind: "completed",
          output: validOutputFor(request),
          returnedModel: "fake/model",
          latencyMs: 1,
        };
      },
    };
    const firstService = service(first, held);
    const secondService = service(second, noDuplicate);
    const sourceA = await append(
      firstService,
      "Fictional route pending source A.",
    );
    const sourceB = await append(
      firstService,
      "Fictional route alias source B.",
    );
    const original = `active063-route-original-${randomUUID()}`;
    const alias = `active063-route-alias-${randomUUID()}`;
    const firstResponse = route(
      firstService,
      sourceA.thread.id,
      sourceA.messageId,
      original,
    );
    try {
      await Promise.race([
        entered.promise,
        firstResponse.then(() => {
          throw Error("First route returned before the barrier.");
        }),
      ]);
      await failure(
        await route(secondService, sourceA.thread.id, sourceA.messageId, alias),
        409,
        "conflict",
      );
      expect(calls).toBe(1);
      resume.release();
      const completed = await firstResponse;
      expect(completed.status).toBe(200);
      const created = await completed.json();
      expect(created.receipt).toMatchObject({
        commandType: "private_reflection.run",
        targetId: sourceA.thread.id,
        idempotencyStatus: "created",
      });
      expect(created.data.operationOutcome).toMatchObject({
        id: created.receipt.operationId,
        sourceMessageId: sourceA.messageId,
        status: "validated",
      });
      const replayResponse = await route(
        secondService,
        sourceA.thread.id,
        sourceA.messageId,
        alias,
      );
      expect(replayResponse.status).toBe(200);
      const replay = await replayResponse.json();
      expect(replay.receipt).toMatchObject({
        commandType: "private_reflection.run",
        operationId: created.receipt.operationId,
        idempotencyStatus: "replayed",
      });
      await failure(
        await route(secondService, sourceB.thread.id, sourceB.messageId, alias),
        409,
        "duplicate_mismatch",
      );
      const persisted = await first.database
        .select({ claimId: privateReflectionKeyBindings.claimId })
        .from(privateReflectionKeyBindings)
        .where(
          and(
            eq(privateReflectionKeyBindings.fixtureNamespace, namespace),
            eq(privateReflectionKeyBindings.ownerUserId, ownerId),
            eq(privateReflectionKeyBindings.threadId, sourceA.thread.id),
            eq(privateReflectionKeyBindings.originalKey, alias),
          ),
        )
        .limit(1);
      expect(persisted[0]?.claimId).toBe(created.receipt.operationId);
      expect(calls).toBe(1);
    } finally {
      resume.release();
      await Promise.allSettled([firstResponse]);
    }
  }, 20_000);

  it("returns unknown without receipt and denies another actor without leaking the source", async () => {
    let calls = 0;
    const adapter: ModelAdapter = {
      invoke: async () => {
        calls++;
        return { kind: "timeout" };
      },
    };
    const firstService = service(first, adapter);
    const secondService = service(second, adapter);
    const source = await append(
      firstService,
      "Fictional route unknown owner source.",
    );
    const key = `active063-route-unknown-${randomUUID()}`;
    await failure(
      await route(firstService, source.thread.id, source.messageId, key),
      503,
      "delivery_unknown",
    );
    await failure(
      await route(
        secondService,
        source.thread.id,
        source.messageId,
        `active063-route-unknown-again-${randomUUID()}`,
      ),
      503,
      "delivery_unknown",
    );
    mocks.principal.mockResolvedValue({ id: otherId });
    await failure(
      await route(
        secondService,
        source.thread.id,
        source.messageId,
        key,
        otherId,
      ),
      404,
      "not_found",
    );
    expect(calls).toBe(1);
  }, 20_000);

  it("keeps a known failure's exact replay and permits only a new explicit retry", async () => {
    let calls = 0;
    const adapter: ModelAdapter = {
      invoke: async (request) => {
        calls++;
        return calls === 1
          ? { kind: "rate_limited", retryAfterMs: 1000 }
          : {
              kind: "completed",
              output: validOutputFor(request),
              returnedModel: "fake/model",
              latencyMs: 1,
            };
      },
    };
    const firstService = service(first, adapter);
    const secondService = service(second, adapter);
    const source = await append(
      firstService,
      "Fictional route confirmed failure source.",
    );
    const key = `active063-route-failure-${randomUUID()}`;
    const response = await route(
      firstService,
      source.thread.id,
      source.messageId,
      key,
    );
    expect(response.status).toBe(200);
    const created = await response.json();
    expect(created.data.operationOutcome).toMatchObject({
      status: "withheld",
      failureKind: "rate_limited",
      retryable: true,
    });
    expect(created.receipt.idempotencyStatus).toBe("created");
    const replayResponse = await route(
      secondService,
      source.thread.id,
      source.messageId,
      key,
    );
    expect(replayResponse.status).toBe(200);
    const replay = await replayResponse.json();
    expect(replay.receipt).toMatchObject({
      operationId: created.receipt.operationId,
      idempotencyStatus: "replayed",
    });
    expect(replay.data.operationOutcome).toMatchObject({
      id: created.receipt.operationId,
      failureKind: "rate_limited",
      retryable: true,
    });
    expect(calls).toBe(1);
    const nextResponse = await route(
      secondService,
      source.thread.id,
      source.messageId,
      `active063-route-new-attempt-${randomUUID()}`,
    );
    expect(nextResponse.status).toBe(200);
    const next = await nextResponse.json();
    expect(next.receipt.idempotencyStatus).toBe("created");
    expect(next.receipt.operationId).not.toBe(created.receipt.operationId);
    expect(next.data.operationOutcome).toMatchObject({
      status: "validated",
      sourceMessageId: source.messageId,
    });
    expect(calls).toBe(2);
  }, 20_000);
});
