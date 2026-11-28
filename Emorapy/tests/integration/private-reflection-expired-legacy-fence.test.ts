import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";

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
  privateReflectionClaims,
  privateReflectionKeyBindings,
} from "@/server/data/schema";
import { createPrivateConversationService } from "@/server/domain/private/private-conversation-service";
import { privateFutureUseWithdrawalEffectPreviewVersion } from "@/shared/contracts/private-conversation";

import { bindFictionalDatabaseScope } from "./support/fictional-database-scope";

bindFictionalDatabaseScope("active063");

const environment = parseTestDatabaseEnvironment(process.env);
const namespace = environment.DEMO_FIXTURE_NAMESPACE;
let connection: DatabaseConnection;
let actorId: string;
let otherActorId: string;

beforeAll(async () => {
  if (
    !/^active063-[a-z0-9-]+$/.test(namespace) ||
    namespace !== process.env.ACTIVE063_TEST_NAMESPACE ||
    process.env.MODEL_PROVIDER !== "fake" ||
    !/^\d+$/.test(process.env.ACTIVE063_TEST_JOURNAL_COUNT ?? "")
  )
    throw new Error("The dedicated fictional profile is required.");
  await attestTestDatabaseTarget(environment.DATABASE_URL);
  connection = createDatabaseConnection(environment);
  const identity = await connection.pool.query<{
    database_name: string;
    system_identifier: string;
    journal_count: string;
  }>(`select current_database() as database_name,
        system_identifier::text,
        (select count(*)::text from drizzle.__drizzle_migrations) as journal_count
      from pg_control_system()`);
  if (
    identity.rows[0]?.database_name !== "emorapy_test" ||
    identity.rows[0]?.system_identifier !==
      process.env.ACTIVE063_TEST_SYSTEM_ID ||
    identity.rows[0]?.journal_count !== process.env.ACTIVE063_TEST_JOURNAL_COUNT
  )
    throw new Error("The dedicated fictional database did not match.");
  const entries = (
    JSON.parse(readFileSync("drizzle/meta/_journal.json", "utf8")) as {
      entries: Array<{ tag: string; when: number }>;
    }
  ).entries;
  const journal = await connection.pool.query<{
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
    throw new Error("The dedicated fictional migration journal did not match.");
  const principals = await seedFictionalPrincipals(
    connection.database,
    namespace,
  );
  if (!principals[0] || !principals[1])
    throw new Error("Fictional owners unavailable.");
  actorId = principals[0].id;
  otherActorId = principals[1].id;
});

afterAll(async () => {
  await connection?.close();
});

async function expiredFixture(
  options?: Readonly<{
    memoryCompiler?: NonNullable<
      Parameters<
        typeof createPrivateConversationService
      >[0]["privateReflectionMemoryCompiler"]
    >;
  }>,
) {
  let calls = 0;
  const fake: ModelAdapter = {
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
  const service = createPrivateConversationService({
    database: connection.database,
    fixtureNamespace: namespace,
    privateLifecycleEnabled: true,
    cursorSecret: "active063-expiry-authority-fictional-000000000000",
    modelAdapterFactory: () => fake,
    ...(options?.memoryCompiler
      ? { privateReflectionMemoryCompiler: options.memoryCompiler }
      : {}),
  });
  const thread = await service.getOrCreateDailyThread(actorId);
  const human = await service.appendHumanMessage(actorId, thread.id, {
    text: "Fictional expired authority test source.",
    clientMessageId: `active063-expired-authority-${randomUUID()}`,
    expectedThreadVersion: thread.version,
  });
  const [message] = await connection.database
    .select()
    .from(privateMessages)
    .where(
      and(
        eq(privateMessages.id, human.messageId),
        eq(privateMessages.fixtureNamespace, namespace),
      ),
    )
    .limit(1);
  if (!message || message.triggerOrdinal === null)
    throw new Error("Fictional source unavailable.");
  const clock = await connection.pool.query<{ current_time: Date }>(
    "select clock_timestamp() as current_time",
  );
  const current = clock.rows[0]?.current_time;
  if (!(current instanceof Date))
    throw new Error("Database clock unavailable.");
  const claimId = randomUUID();
  await connection.database.insert(privateReflectionClaims).values({
    id: claimId,
    fixtureNamespace: namespace,
    ownerUserId: actorId,
    threadId: human.thread.id,
    sourceMessageId: human.messageId,
    taskId: "AI-PRI-REFLECT-001",
    sourceVersion: message.version,
    futureUseVersion: message.futureModelUseVersion,
    sourceTriggerOrdinal: message.triggerOrdinal,
    threadVersion: human.thread.version,
    contextSegmentId: message.contextSegmentId,
    continuityEpoch: message.continuityEpoch,
    contextMode: human.thread.contextMode,
    contextModeVersion: human.thread.contextModeVersion,
    startedAt: new Date(current.getTime() - 70_000),
    deadlineAt: new Date(current.getTime() - 10_000),
    status: "started",
  });
  const readClaim = async () =>
    (
      await connection.database
        .select({ status: privateReflectionClaims.status })
        .from(privateReflectionClaims)
        .where(eq(privateReflectionClaims.id, claimId))
        .limit(1)
    )[0]?.status;
  const invoke = (ownerId = actorId) =>
    service.runPrivateReflection(
      ownerId,
      human.thread.id,
      human.messageId,
      "success",
      `active063-expired-request-${randomUUID()}`,
    );
  return { service, human, message, invoke, readClaim, calls: () => calls };
}

it("converges an expired owned claim even when future use was withdrawn", async () => {
  const fixture = await expiredFixture();
  await fixture.service.withdrawMessageFutureUse(
    actorId,
    fixture.message.id,
    {
      effectPreviewVersion: privateFutureUseWithdrawalEffectPreviewVersion,
      expectedThreadId: fixture.human.thread.id,
      expectedMessageVersion: fixture.message.version,
      expectedFutureModelUseState: "eligible",
      expectedFutureModelUseVersion: fixture.message.futureModelUseVersion,
      expectedEligibilityEpoch: fixture.human.thread.eligibilityEpoch,
    },
    `active063-expired-withdraw-${randomUUID()}`,
  );
  await expect(fixture.invoke()).rejects.toMatchObject({ code: "not_found" });
  expect(fixture.calls()).toBe(0);
  expect(await fixture.readClaim()).toBe("delivery_unknown");
}, 20_000);

it("converges an expired owned claim when locked memory recheck fails", async () => {
  let reads = 0;
  const fixture = await expiredFixture({
    memoryCompiler: async () => {
      reads++;
      if (reads === 2) throw new Error("Fictional memory recheck failure.");
      return [];
    },
  });
  await expect(fixture.invoke()).rejects.toThrow(
    "Fictional memory recheck failure.",
  );
  expect(fixture.calls()).toBe(0);
  expect(await fixture.readClaim()).toBe("delivery_unknown");
}, 20_000);

it("does not change another owner's expired claim or expose its source", async () => {
  const fixture = await expiredFixture();
  await expect(fixture.invoke(otherActorId)).rejects.toMatchObject({
    code: "not_found",
  });
  expect(fixture.calls()).toBe(0);
  expect(await fixture.readClaim()).toBe("started");
}, 20_000);

it("commits an expired claim as unknown even when an unlinked legacy row is present", async () => {
  let calls = 0;
  const fake: ModelAdapter = {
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
  const service = createPrivateConversationService({
    database: connection.database,
    fixtureNamespace: namespace,
    privateLifecycleEnabled: true,
    cursorSecret: "active063-expiry-legacy-fictional-secret-000000000000",
    modelAdapterFactory: () => fake,
  });
  const thread = await service.getOrCreateDailyThread(actorId);
  const human = await service.appendHumanMessage(actorId, thread.id, {
    text: "Fictional expired claim with an unlinked historical run.",
    clientMessageId: `active063-legacy-source-${randomUUID()}`,
    expectedThreadVersion: thread.version,
  });
  const [message] = await connection.database
    .select()
    .from(privateMessages)
    .where(
      and(
        eq(privateMessages.id, human.messageId),
        eq(privateMessages.fixtureNamespace, namespace),
      ),
    )
    .limit(1);
  if (!message || message.triggerOrdinal === null)
    throw new Error("Fictional source metadata unavailable.");
  const clock = await connection.pool.query<{ current_time: Date }>(
    "select clock_timestamp() as current_time",
  );
  const current = clock.rows[0]?.current_time;
  if (!(current instanceof Date))
    throw new Error("Database clock unavailable.");
  const claimId = randomUUID();
  const initialKey = `active063-legacy-started-${randomUUID()}`;
  await connection.database.transaction(async (transaction) => {
    await transaction.insert(privateReflectionClaims).values({
      id: claimId,
      fixtureNamespace: namespace,
      ownerUserId: actorId,
      threadId: human.thread.id,
      sourceMessageId: human.messageId,
      taskId: "AI-PRI-REFLECT-001",
      sourceVersion: message.version,
      futureUseVersion: message.futureModelUseVersion,
      sourceTriggerOrdinal: message.triggerOrdinal!,
      threadVersion: human.thread.version,
      contextSegmentId: message.contextSegmentId,
      continuityEpoch: message.continuityEpoch,
      contextMode: human.thread.contextMode,
      contextModeVersion: human.thread.contextModeVersion,
      startedAt: new Date(current.getTime() - 70_000),
      deadlineAt: new Date(current.getTime() - 10_000),
      status: "started",
    });
    await transaction.insert(privateReflectionKeyBindings).values({
      fixtureNamespace: namespace,
      ownerUserId: actorId,
      threadId: human.thread.id,
      commandType: "private_reflection.run",
      originalKey: initialKey,
      sourceMessageId: human.messageId,
      taskId: "AI-PRI-REFLECT-001",
      claimId,
    });
    // Artificially model an unmarked legacy worker's committed result; this
    // does not assert that an old worker was present in this test database.
    await transaction.insert(privateModelRuns).values({
      id: randomUUID(),
      fixtureNamespace: namespace,
      ownerUserId: actorId,
      threadId: human.thread.id,
      sourceMessageId: human.messageId,
      taskId: "AI-PRI-REFLECT-001",
      taskVersion: "1.0.0",
      promptVersion: "p1",
      schemaVersion: "1",
      idempotencyKey: `active063-legacy-unmarked-${randomUUID()}`,
      inputManifestHash: "a".repeat(64),
      status: "withheld",
      failureKind: "rate_limited",
      completedAt: current,
    });
  });
  const result = await service
    .runPrivateReflection(
      actorId,
      human.thread.id,
      human.messageId,
      "success",
      `active063-after-legacy-${randomUUID()}`,
    )
    .then(
      () => "resolved",
      (error: unknown) =>
        error && typeof error === "object" && "code" in error
          ? error.code
          : "unexpected_error",
    );
  const [claim] = await connection.database
    .select({ status: privateReflectionClaims.status })
    .from(privateReflectionClaims)
    .where(eq(privateReflectionClaims.id, claimId))
    .limit(1);
  expect(calls).toBe(0);
  expect(claim?.status).toBe("delivery_unknown");
  expect(["delivery_unknown", "conflict"]).toContain(result);
}, 20_000);
