import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { and, asc, eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { ModelAdapter } from "@/server/ai/adapter/model-adapter";
import type { ModelTaskRequest } from "@/server/ai/contracts/model-task-request";
import { createFakeModelAdapter } from "@/server/ai/fake/fake-model-adapter";
import { parseDemoSessionEnvironment } from "@/server/config/demo-session-environment";
import { parseSharedExactLongHistoryEnvironment } from "@/server/config/shared-exact-long-history-environment";
import {
  sharedAiSourceTimeCompatibilityRevision,
  sharedAiSourceTimeSelectorRevision,
} from "@/server/config/shared-ai-source-time-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import {
  aiInterventions,
  decisionCoreManifestItems,
  decisionCoreManifests,
  roomMessages,
} from "@/server/data/schema";
import { createSharedInterventionService } from "@/server/domain/room/shared-intervention-service";
import { createRoomService } from "@/server/domain/room/room-service";
import {
  createSharedLongHistoryCharterService,
  readCurrentSharedLongHistoryCharterUsing,
} from "@/server/domain/room/shared-long-history-charter-service";
import { createSharedLongHistoryExactSelector } from "@/server/domain/room/shared-long-history-exact-selector";
import { createActiveRoomHarness } from "./support/active-room-harness";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);
const currentTime = new Date("2026-08-04T16:30:00.000Z");
const enforcedFakeRuntime = {
  mode: "enforced" as const,
  expectedCompatibilityRevision: sharedAiSourceTimeCompatibilityRevision,
  selectorRevision: sharedAiSourceTimeSelectorRevision,
  modelProvider: "fake" as const,
};

function createCapturingAdapter(beforeReturn?: () => Promise<void>) {
  const requests: ModelTaskRequest[] = [];
  let invocationCount = 0;
  const fake = createFakeModelAdapter({ fixture: "success" });
  const adapter: ModelAdapter = {
    invoke: async (request, signal, options) => {
      invocationCount += 1;
      requests.push(request);
      await beforeReturn?.();
      return fake.invoke(request, signal, options);
    },
  };
  return { adapter, requests, invocationCount: () => invocationCount };
}

describe("CTX-004B4 Shared exact long-history runtime integration", () => {
  let connection: DatabaseConnection;
  const environment = parseDemoSessionEnvironment(process.env);
  const runNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-ctx004b4-${randomUUID()}`;
  let harnessIndex = 0;

  beforeAll(async () => {
    connection = createDatabaseConnection(environment);
    await migrate(connection.database, { migrationsFolder });
  });

  afterAll(async () => {
    await connection.close();
  });

  async function createHarness(label: string) {
    harnessIndex += 1;
    return createActiveRoomHarness({
      connection,
      fixtureNamespace: `${runNamespace}-${label}-${harnessIndex}`,
      now: currentTime,
      keyPrefix: `ctx004b4-${label}-${harnessIndex}`,
    });
  }

  function charterService(harness: Awaited<ReturnType<typeof createHarness>>) {
    return createSharedLongHistoryCharterService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => currentTime,
    });
  }

  async function activateLongHistory(
    harness: Awaited<ReturnType<typeof createHarness>>,
    label: string,
  ) {
    const charter = charterService(harness);
    const proposed = await charter.propose(harness.maya.id, harness.caseId, {
      retrospectiveGrant: null,
      expiresAt: new Date(currentTime.getTime() + 86_400_000),
      reviewAt: null,
      idempotencyKey: `ctx004b4-${label}-propose`,
    });
    await charter.decide(harness.maya.id, harness.caseId, proposed.charter.id, {
      charterVersion: proposed.charter.version,
      proposalHash: proposed.charter.proposalHash,
      decision: "approve",
      idempotencyKey: `ctx004b4-${label}-maya-approve`,
    });
    const effective = await charter.decide(
      harness.daniel.id,
      harness.caseId,
      proposed.charter.id,
      {
        charterVersion: proposed.charter.version,
        proposalHash: proposed.charter.proposalHash,
        decision: "approve",
        idempotencyKey: `ctx004b4-${label}-daniel-approve`,
      },
    );
    return { service: charter, charter: effective.charter };
  }

  async function send(
    harness: Awaited<ReturnType<typeof createHarness>>,
    actor: { id: string },
    text: string,
    facilitatorRequested = false,
    room = harness.room,
  ) {
    const id = randomUUID();
    const result = await room.sendMessage(actor.id, harness.caseId, {
      text,
      clientMessageId: id,
      facilitatorRequested,
      idempotencyKey: `ctx004b4-message-${id.slice(0, 8)}`,
    });
    return { id, result };
  }

  function createB4Runtime(
    harness: Awaited<ReturnType<typeof createHarness>>,
    modelProvider: "fake" | "openai" = "fake",
  ) {
    const exactEnvironment = parseSharedExactLongHistoryEnvironment({
      CTX_SHARED_EXACT_LONG_HISTORY_ENABLED: "true",
    });
    const selector = createSharedLongHistoryExactSelector({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => currentTime,
    });
    const room = createRoomService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      cursorSecret: harness.cursorSecret,
      now: () => currentTime,
      sourceTimeEnvironment: enforcedFakeRuntime,
      sharedExactLongHistoryEnvironment: exactEnvironment,
      sharedExactLongHistoryModelProvider: modelProvider,
      sharedLongHistoryExactSelector: selector,
      sharedLongHistoryCharterReader: readCurrentSharedLongHistoryCharterUsing,
    });
    return { exactEnvironment, room, selector };
  }

  it("[EMO-CTX-SHR-HISTORY-029][030] keeps the flag-off path bounded and performs zero long-history work", async () => {
    const harness = await createHarness("disabled");
    await activateLongHistory(harness, "disabled");
    await send(harness, harness.daniel, "Exact older Daniel source.");
    const mention = await send(
      harness,
      harness.maya,
      "@Emorapy, answer this bounded request.",
      true,
    );
    const selector = createSharedLongHistoryExactSelector({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => currentTime,
    });
    const selectionSpy = vi.spyOn(selector, "selectWithin");
    const capture = createCapturingAdapter();
    const service = createSharedInterventionService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => currentTime,
      modelAdapterFactory: () => capture.adapter,
      sourceTimeRuntime: enforcedFakeRuntime,
      sharedExactLongHistoryEnvironment: parseSharedExactLongHistoryEnvironment(
        {},
      ),
      sharedLongHistoryExactSelector: selector,
    });
    const created = await service.request(harness.maya.id, harness.caseId, {
      directMentionMessageId: mention.id,
      expectedRoomVersion: mention.result.room.roomVersion,
      expectedCharterVersion: mention.result.room.charter.version,
      idempotencyKey: "ctx004b4-disabled-request",
    });
    expect(selectionSpy).not.toHaveBeenCalled();
    expect(capture.invocationCount()).toBe(1);
    expect(capture.requests[0]?.content.at(-1)?.sourceId).toContain(mention.id);
    // UX-009C rewrote the boundary in plain words with the same limits.
    expect(created.result.message.intervention.contextBoundary).toContain(
      "only this request and the Room's recent messages",
    );
  });

  it("[EMO-CTX-SHR-HISTORY-031] falls back to repaired bounded exact when no effective B1 charter exists", async () => {
    const harness = await createHarness("fallback");
    const runtime = createB4Runtime(harness);
    const mention = await send(
      harness,
      harness.maya,
      "@Emorapy, use the disclosed bounded context.",
      true,
      runtime.room,
    );
    const selectionSpy = vi.spyOn(runtime.selector, "selectWithin");
    const capture = createCapturingAdapter();
    const service = createSharedInterventionService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => currentTime,
      modelAdapterFactory: () => capture.adapter,
      sourceTimeRuntime: enforcedFakeRuntime,
      sharedExactLongHistoryEnvironment: runtime.exactEnvironment,
      sharedLongHistoryExactSelector: runtime.selector,
    });
    await service.request(harness.maya.id, harness.caseId, {
      directMentionMessageId: mention.id,
      expectedRoomVersion: mention.result.room.roomVersion,
      expectedCharterVersion: mention.result.room.charter.version,
      idempotencyKey: "ctx004b4-fallback-request",
    });
    expect(selectionSpy).not.toHaveBeenCalled();
    expect(capture.invocationCount()).toBe(1);
  });

  it.each([
    ["maya", "daniel"],
    ["daniel", "maya"],
  ] as const)(
    "[EMO-CTX-SHR-HISTORY-032][033][037][039] selects role-symmetric older exact Human sources for %s",
    async (actorKey, otherKey) => {
      const harness = await createHarness(`role-${actorKey}`);
      await activateLongHistory(harness, `role-${actorKey}`);
      const runtime = createB4Runtime(harness);
      const actor = harness[actorKey];
      const other = harness[otherKey];
      const oldOtherText = `Exact old ${otherKey} source retained by equal allocation.`;
      await send(harness, other, oldOtherText);
      for (let index = 0; index < 18; index += 1) {
        await send(
          harness,
          actor,
          `Newer ${actorKey} source ${index.toString().padStart(2, "0")}.`,
        );
      }
      const mention = await send(
        harness,
        actor,
        "@Emorapy, integrate our exact authorized history.",
        true,
        runtime.room,
      );
      const capture = createCapturingAdapter();
      const service = createSharedInterventionService({
        database: connection.database,
        fixtureNamespace: harness.fixtureNamespace,
        now: () => currentTime,
        modelAdapterFactory: () => capture.adapter,
        sourceTimeRuntime: enforcedFakeRuntime,
        sharedExactLongHistoryEnvironment: runtime.exactEnvironment,
        sharedLongHistoryExactSelector: runtime.selector,
      });
      const created = await service.request(actor.id, harness.caseId, {
        directMentionMessageId: mention.id,
        expectedRoomVersion: mention.result.room.roomVersion,
        expectedCharterVersion: mention.result.room.charter.version,
        idempotencyKey: `ctx004b4-role-${actorKey}-request`,
      });
      const request = capture.requests[0]!;
      expect(request.content.map((item) => item.text)).toContain(oldOtherText);
      expect(request.content).toHaveLength(9);
      expect(
        request.sourceManifest.every(
          (source) => source.authority === "shared_human_message",
        ),
      ).toBe(true);
      expect(request.content.at(-1)?.sourceId).toContain(mention.id);
      // UX-009C rewrote the boundary in plain words with the same limits.
      expect(created.result.message.intervention.contextBoundary).toContain(
        "only the Room messages both of you allowed it to use for this reply",
      );
      expect(
        created.result.message.intervention.sources.some((source) =>
          source.label.startsWith("Selected exact message by"),
        ),
      ).toBe(true);

      const [operation] = await connection.database
        .select({ manifestId: aiInterventions.manifestId })
        .from(aiInterventions)
        .where(
          and(
            eq(aiInterventions.fixtureNamespace, harness.fixtureNamespace),
            eq(aiInterventions.directMentionMessageId, mention.id),
          ),
        );
      if (!operation || operation.manifestId === null) {
        throw new Error("Expected the legacy operation to retain its manifest");
      }
      const operationManifestId = operation.manifestId;
      const [manifest] = await connection.database
        .select({ manifestHash: decisionCoreManifests.manifestHash })
        .from(decisionCoreManifests)
        .where(eq(decisionCoreManifests.id, operationManifestId));
      const items = await connection.database
        .select({
          sourceId: decisionCoreManifestItems.sourceId,
          authority: decisionCoreManifestItems.authority,
        })
        .from(decisionCoreManifestItems)
        .where(eq(decisionCoreManifestItems.manifestId, operationManifestId))
        .orderBy(asc(decisionCoreManifestItems.ordinal));
      expect(manifest?.manifestHash).toMatch(/^[a-f0-9]{64}$/);
      expect(items.map((item) => item.sourceId)).toEqual(
        request.sourceManifest.map((item) => item.sourceId),
      );
      expect(
        items.every((item) => item.authority === "shared_human_message"),
      ).toBe(true);
    },
  );

  it("[EMO-CTX-SHR-HISTORY-034][035] withholds output when B1 capability is withdrawn during execution", async () => {
    const harness = await createHarness("withdrawal");
    const longHistory = await activateLongHistory(harness, "withdrawal");
    const runtime = createB4Runtime(harness);
    await send(harness, harness.daniel, "Exact dependency before withdrawal.");
    const mention = await send(
      harness,
      harness.maya,
      "@Emorapy, this output must be withheld after withdrawal.",
      true,
      runtime.room,
    );
    const capture = createCapturingAdapter(async () => {
      await longHistory.service.withdraw(
        harness.daniel.id,
        harness.caseId,
        longHistory.charter.id,
        {
          charterVersion: longHistory.charter.version,
          proposalHash: longHistory.charter.proposalHash,
          expectedCapabilityRevision: longHistory.charter.capabilityRevision,
          idempotencyKey: "ctx004b4-withdraw-during-execution",
        },
      );
    });
    const service = createSharedInterventionService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => currentTime,
      modelAdapterFactory: () => capture.adapter,
      sourceTimeRuntime: enforcedFakeRuntime,
      sharedExactLongHistoryEnvironment: runtime.exactEnvironment,
      sharedLongHistoryExactSelector: runtime.selector,
    });
    await expect(
      service.request(harness.maya.id, harness.caseId, {
        directMentionMessageId: mention.id,
        expectedRoomVersion: mention.result.room.roomVersion,
        expectedCharterVersion: mention.result.room.charter.version,
        idempotencyKey: "ctx004b4-withdrawal-request",
      }),
    ).rejects.toMatchObject({ code: "forbidden" });
    expect(capture.invocationCount()).toBe(1);
    const [operation] = await connection.database
      .select({
        status: aiInterventions.status,
        failureKind: aiInterventions.failureKind,
        displayMessageId: aiInterventions.displayMessageId,
      })
      .from(aiInterventions)
      .where(eq(aiInterventions.directMentionMessageId, mention.id));
    expect(operation).toEqual({
      status: "withheld",
      failureKind: "context_revoked",
      displayMessageId: null,
    });
  });

  it("[EMO-CTX-SHR-HISTORY-036][038][040] denies OpenAI before adapter creation and preserves zero-provider topology", async () => {
    const harness = await createHarness("openai-denial");
    await activateLongHistory(harness, "openai-denial");
    const runtime = createB4Runtime(harness, "openai");
    const exactText = "@Emorapy, do not reach an OpenAI adapter.";
    await expect(
      send(harness, harness.maya, exactText, true, runtime.room),
    ).rejects.toMatchObject({
      code: "model_unavailable",
      currentState: "shared_ai_not_available",
    });
    expect(
      await connection.database
        .select({ id: roomMessages.id })
        .from(roomMessages)
        .where(
          and(
            eq(roomMessages.fixtureNamespace, harness.fixtureNamespace),
            eq(roomMessages.displayContent, exactText),
          ),
        ),
    ).toHaveLength(0);
    expect(
      await connection.database
        .select({ id: aiInterventions.id })
        .from(aiInterventions)
        .where(eq(aiInterventions.fixtureNamespace, harness.fixtureNamespace)),
    ).toHaveLength(0);
  });
});
