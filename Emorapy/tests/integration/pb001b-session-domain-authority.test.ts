import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { migrate } from "drizzle-orm/node-postgres/migrator";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const clerk = vi.hoisted(() => ({
  auth: vi.fn(),
  currentUser: vi.fn(),
}));
const runtime = vi.hoisted(() => ({
  authEnvironment: vi.fn(),
  databaseEnvironment: vi.fn(),
  databaseConnection: vi.fn(),
  namespace: "",
}));

vi.mock("@clerk/nextjs/server", () => clerk);
vi.mock("@/server/config/auth-environment", () => ({
  getAuthEnvironment: runtime.authEnvironment,
}));
vi.mock("@/server/config/database-environment", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/server/config/database-environment")
  >()),
  getDatabaseEnvironment: runtime.databaseEnvironment,
}));
vi.mock("@/server/data/database", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/data/database")>()),
  getDatabaseConnection: runtime.databaseConnection,
}));

import { validOutputFor } from "@/server/ai/fake/valid-output-fixtures";
import type {
  ModelAdapter,
  ModelProviderResult,
} from "@/server/ai/adapter/model-adapter";
import type { ModelTaskRequest } from "@/server/ai/contracts/model-task-request";
import { resolveCurrentSession } from "@/server/auth/current-principal";
import { parseDatabaseEnvironment } from "@/server/config/database-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { seedFictionalPrincipals } from "@/server/data/fixtures/fictional-principals";
import { createPrivateConversationService } from "@/server/domain/private/private-conversation-service";
import { createRelationshipLifecycleService } from "@/server/domain/relationship/relationship-lifecycle-service";
import { createSafetyService } from "@/server/domain/safety/safety-service";
import { createActiveRoomHarness } from "./support/active-room-harness";
import { privateFutureUseWithdrawalEffectPreviewVersion } from "@/shared/contracts/private-conversation";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);
const initialTime = new Date("2026-09-21T00:00:00.000Z");

function completed(request: ModelTaskRequest): ModelProviderResult {
  return {
    kind: "completed",
    output: validOutputFor(request),
    returnedModel: "fake/pb001b",
    latencyMs: 3,
  };
}

describe("PB-001B Clerk session replacement domain bridges", () => {
  let connection: DatabaseConnection;
  let namespaceIndex = 0;

  beforeAll(async () => {
    connection = createDatabaseConnection(
      parseDatabaseEnvironment(process.env),
    );
    await migrate(connection.database, { migrationsFolder });
    runtime.databaseConnection.mockReturnValue(connection);
  });

  afterAll(async () => {
    await connection.close();
  });

  beforeEach(() => {
    namespaceIndex += 1;
    runtime.namespace = `pb001b-bridge-${namespaceIndex}-${randomUUID()}`;
    runtime.authEnvironment.mockReturnValue({
      provider: "clerk",
      publishableKey: "pk_test_pb001b",
      secretKey: "sk_test_pb001b",
      mayaUserId: "user_maya",
      danielUserId: "user_daniel",
    });
    runtime.databaseEnvironment.mockReturnValue({
      DEMO_FIXTURE_NAMESPACE: runtime.namespace,
    });
    clerk.currentUser.mockResolvedValue({
      id: "user_synthetic",
      firstName: "Synthetic",
      lastName: "participant",
      username: null,
    });
  });

  async function session(subject: string, sessionId: string) {
    clerk.auth.mockResolvedValue({
      userId: subject,
      sessionId,
      sessionClaims: { exp: Math.floor(Date.now() / 1_000) + 3_600 },
    });
    clerk.currentUser.mockResolvedValue({
      id: subject,
      firstName: subject === "user_maya" ? "Maya" : "Synthetic",
      lastName: null,
      username: null,
    });
    const resolved = await resolveCurrentSession(undefined);
    if (!resolved) throw new Error("Expected the synthetic Clerk session.");
    return resolved;
  }

  async function activeRoom(label: string) {
    return createActiveRoomHarness({
      connection,
      fixtureNamespace: runtime.namespace,
      now: initialTime,
      keyPrefix: `pb001b-${label}-${namespaceIndex}`,
    });
  }

  it("keeps the same principal across a new session while unlink still ends Room authority", async () => {
    const harness = await activeRoom("unlink");
    const first = await session("user_maya", "sess_maya_before_unlink");
    const room = await harness.room.getRoom(first.principal.id, harness.caseId);
    const lifecycle = createRelationshipLifecycleService({
      database: connection.database,
      fixtureNamespace: runtime.namespace,
      now: () => initialTime,
    });

    await lifecycle.unlink(first.principal.id, room.relationshipId, {
      expectedVersion: 1,
      idempotencyKey: "pb001b-unlink-bridge",
    });
    const replacement = await session("user_maya", "sess_maya_after_unlink");

    expect(replacement.principal.id).toBe(first.principal.id);
    expect(replacement.sessionId).not.toBe(first.sessionId);
    await expect(
      harness.room.getRoom(replacement.principal.id, harness.caseId),
    ).rejects.toMatchObject({ code: "relationship_unlinked" });
  });

  it("keeps a private safety stop effective after session replacement", async () => {
    const harness = await activeRoom("safety");
    const first = await session("user_maya", "sess_maya_before_safety");
    const room = await harness.room.getRoom(first.principal.id, harness.caseId);
    const safety = createSafetyService({
      database: connection.database,
      fixtureNamespace: runtime.namespace,
      now: () => initialTime,
    });
    const opened = await safety.openCheck(first.principal.id, harness.caseId, {
      expectedCaseVersion: room.roomVersion,
      idempotencyKey: "pb001b-safety-open-bridge",
    });
    await safety.actOnCheck(
      first.principal.id,
      harness.caseId,
      opened.safety.check!.id,
      {
        expectedCheckVersion: opened.safety.check!.version,
        expectedCaseVersion: room.roomVersion,
        action: "activate_hold",
        idempotencyKey: "pb001b-safety-activate-bridge",
      },
    );
    const replacement = await session("user_maya", "sess_maya_after_safety");

    expect(replacement.principal.id).toBe(first.principal.id);
    await expect(
      safety.getSafety(replacement.principal.id, harness.caseId),
    ).resolves.toMatchObject({ state: "safety_hold" });
    await expect(
      harness.room.getRoom(replacement.principal.id, harness.caseId),
    ).rejects.toMatchObject({ code: "safety_hold" });
  });

  it("keeps future-use withdrawal bound to the same principal after session replacement", async () => {
    const [maya] = await seedFictionalPrincipals(
      connection.database,
      runtime.namespace,
    );
    if (!maya) throw new Error("Expected the fictional Maya principal.");
    const first = await session("user_maya", "sess_maya_before_withdrawal");
    expect(first.principal.id).toBe(maya.id);
    const adapter: ModelAdapter = {
      invoke: async (request) => completed(request),
    };
    const service = createPrivateConversationService({
      database: connection.database,
      fixtureNamespace: runtime.namespace,
      privateLifecycleEnabled: true,
      modelAdapterFactory: () => adapter,
    });
    const initial = await service.getOrCreateDailyThread(first.principal.id);
    const saved = await service.appendHumanMessage(
      first.principal.id,
      initial.id,
      {
        text: "A fictional source that must remain withdrawn.",
        clientMessageId: `pb001b-withdraw-${randomUUID()}`,
        expectedThreadVersion: initial.version,
      },
    );
    await service.runPrivateConversation(
      first.principal.id,
      saved.thread.id,
      saved.messageId,
    );
    const before = await service.getThread(first.principal.id, saved.thread.id);
    const source = before.messages.find(
      (message) => message.id === saved.messageId,
    );
    if (!source) throw new Error("Expected the saved source message.");
    const withdrawn = await service.withdrawMessageFutureUse(
      first.principal.id,
      source.id,
      {
        effectPreviewVersion: privateFutureUseWithdrawalEffectPreviewVersion,
        expectedThreadId: before.id,
        expectedMessageVersion: source.version,
        expectedFutureModelUseState: "eligible",
        expectedFutureModelUseVersion: source.futureModelUseVersion,
        expectedEligibilityEpoch: before.eligibilityEpoch,
      },
      `pb001b-withdraw-command-${randomUUID()}`,
    );
    const replacement = await session(
      "user_maya",
      "sess_maya_after_withdrawal",
    );
    const after = await service.getThread(
      replacement.principal.id,
      withdrawn.thread.id,
    );
    expect(
      after.messages.find((message) => message.id === source.id),
    ).toMatchObject({
      futureModelUseState: "withdrawn",
    });
  });

  it("does not let a different Clerk subject inherit the Room or private thread", async () => {
    const harness = await activeRoom("subject-isolation");
    const maya = await session("user_maya", "sess_maya_isolation");
    const intruder = await session("user_intruder", "sess_intruder_isolation");
    const privateService = createPrivateConversationService({
      database: connection.database,
      fixtureNamespace: runtime.namespace,
      privateLifecycleEnabled: true,
    });
    const privateThread = await privateService.getOrCreateDailyThread(
      maya.principal.id,
    );

    expect(intruder.principal.id).not.toBe(maya.principal.id);
    await expect(
      harness.room.getRoom(intruder.principal.id, harness.caseId),
    ).rejects.toMatchObject({ code: "not_found" });
    await expect(
      privateService.getThread(intruder.principal.id, privateThread.id),
    ).rejects.toMatchObject({ code: "not_found" });
  });
});
