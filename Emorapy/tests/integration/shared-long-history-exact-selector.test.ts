import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { and, eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { parseDemoSessionEnvironment } from "@/server/config/demo-session-environment";
import { sharedAiSourceTimeCompatibilityRevision } from "@/server/config/shared-ai-source-time-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import {
  roomMessageExactContextDependencies,
  roomMessages,
} from "@/server/data/schema";
import { createRoomMessageFutureAiUseService } from "@/server/domain/room/room-message-future-ai-use-service";
import { createSharedLongHistoryCharterService } from "@/server/domain/room/shared-long-history-charter-service";
import { createSharedLongHistoryExactSelector } from "@/server/domain/room/shared-long-history-exact-selector";
import { createActiveRoomHarness } from "./support/active-room-harness";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);
const baselineTime = new Date("2026-08-04T12:00:00.000Z");
type ExactMessageIdentity = Readonly<{
  id: string;
  version: number;
  sequence: number;
  roomId: string;
  roomVersion: number;
}>;

describe("CTX-004B2 Shared exact eligible-set selector", () => {
  let connection: DatabaseConnection;
  const environment = parseDemoSessionEnvironment(process.env);
  const runNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-ctx004b2-${randomUUID()}`;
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
    const harness = await createActiveRoomHarness({
      connection,
      fixtureNamespace: `${runNamespace}-${label}-${harnessIndex}`,
      now: baselineTime,
      keyPrefix: `ctx004b2-${label}-${harnessIndex}`,
    });
    const charter = createSharedLongHistoryCharterService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => baselineTime,
    });
    const proposed = await charter.propose(harness.maya.id, harness.caseId, {
      retrospectiveGrant: null,
      expiresAt: new Date(baselineTime.getTime() + 86_400_000),
      reviewAt: null,
      idempotencyKey: `ctx004b2-${label}-charter`,
    });
    await charter.decide(harness.maya.id, harness.caseId, proposed.charter.id, {
      charterVersion: proposed.charter.version,
      proposalHash: proposed.charter.proposalHash,
      decision: "approve",
      idempotencyKey: `ctx004b2-${label}-maya-approve`,
    });
    const effective = await charter.decide(
      harness.daniel.id,
      harness.caseId,
      proposed.charter.id,
      {
        charterVersion: proposed.charter.version,
        proposalHash: proposed.charter.proposalHash,
        decision: "approve",
        idempotencyKey: `ctx004b2-${label}-daniel-approve`,
      },
    );
    expect(effective.charter.authorityState).toBe("effective");
    return harness;
  }

  async function sendMessage(
    harness: Awaited<ReturnType<typeof createHarness>>,
    actor: { id: string },
    label: string,
    facilitatorRequested = false,
  ) {
    const messageId = randomUUID();
    await harness.room.sendMessage(actor.id, harness.caseId, {
      text: `${facilitatorRequested ? "@Emorapy, " : ""}Exact Shared history ${label}.`,
      clientMessageId: messageId,
      facilitatorRequested,
      idempotencyKey: `ctx004b2-${label}-${messageId.slice(0, 8)}`,
    });
    const [message] = await connection.database
      .select({
        id: roomMessages.id,
        version: roomMessages.version,
        sequence: roomMessages.messageSequence,
        roomId: roomMessages.roomId,
        roomVersion: roomMessages.roomVersion,
        charterVersionAtCreation: roomMessages.charterVersionAtCreation,
        creationSharedAiUseClass: roomMessages.creationSharedAiUseClass,
        sourceAuthorFutureUseVersion: roomMessages.sourceAuthorFutureUseVersion,
        sourceAuthorFutureUseState: roomMessages.sourceAuthorFutureUseState,
        retrospectiveGrantId: roomMessages.retrospectiveGrantId,
        retrospectiveGrantVersion: roomMessages.retrospectiveGrantVersion,
        futureSharedAiUseStatus: roomMessages.futureSharedAiUseStatus,
        sourceTimeCompatibilityRevision:
          roomMessages.sourceTimeCompatibilityRevision,
      })
      .from(roomMessages)
      .where(
        and(
          eq(roomMessages.fixtureNamespace, harness.fixtureNamespace),
          eq(roomMessages.id, messageId),
        ),
      );
    if (!message?.sequence || !message.roomId) {
      throw new Error("Expected an exact Shared room message identity.");
    }
    return {
      id: message.id,
      version: message.version,
      sequence: message.sequence,
      roomId: message.roomId,
      roomVersion: message.roomVersion,
      charterVersionAtCreation: message.charterVersionAtCreation,
      creationSharedAiUseClass: message.creationSharedAiUseClass,
      sourceAuthorFutureUseVersion: message.sourceAuthorFutureUseVersion,
      sourceAuthorFutureUseState: message.sourceAuthorFutureUseState,
      retrospectiveGrantId: message.retrospectiveGrantId,
      retrospectiveGrantVersion: message.retrospectiveGrantVersion,
      futureSharedAiUseStatus: message.futureSharedAiUseStatus,
      sourceTimeCompatibilityRevision: message.sourceTimeCompatibilityRevision,
    };
  }

  async function addDependency(
    harness: Awaited<ReturnType<typeof createHarness>>,
    dependent: ExactMessageIdentity,
    dependency: ExactMessageIdentity,
    kind: "correction" | "dispute" | "reply" | "quote" | "referent",
  ) {
    await connection.database
      .insert(roomMessageExactContextDependencies)
      .values({
        fixtureNamespace: harness.fixtureNamespace,
        caseId: harness.caseId,
        roomId: dependent.roomId,
        dependentMessageId: dependent.id,
        dependentMessageVersion: dependent.version,
        dependentMessageSequence: dependent.sequence,
        dependencyMessageId: dependency.id,
        dependencyMessageVersion: dependency.version,
        dependencyMessageSequence: dependency.sequence,
        dependencyKind: kind,
        createdAt: baselineTime,
      });
  }

  function selector(harness: Awaited<ReturnType<typeof createHarness>>) {
    return createSharedLongHistoryExactSelector({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => baselineTime,
    });
  }

  it("[EMO-CTX-SHR-HISTORY-011][012] closes current dependencies before budget and emits chronological Human-only sources", async () => {
    const harness = await createHarness("closure");
    const root = await sendMessage(harness, harness.maya, "root");
    const correction = await sendMessage(harness, harness.daniel, "correction");
    const current = await sendMessage(
      harness,
      harness.maya,
      "current-trigger",
      true,
    );
    await addDependency(harness, correction, root, "correction");
    await addDependency(harness, current, correction, "reply");

    const candidate = await selector(harness).select(
      harness.maya.id,
      harness.caseId,
      {
        operationId: "ctx004b2.closure.1",
        currentMessageId: current.id,
        requiredMessageIds: [],
      },
    );

    expect(candidate.runtimeReachability.selectorImplemented).toBe(true);
    expect(candidate.sources.map((source) => source.messageSequence)).toEqual([
      root.sequence,
      correction.sequence,
      current.sequence,
    ]);
    expect(candidate.sources.map((source) => source.requirement)).toEqual([
      "required_exact",
      "required_exact",
      "current_human",
    ]);
    expect(
      candidate.sources.every(
        (source) => source.authority === "shared_human_message",
      ),
    ).toBe(true);
    expect(
      candidate.sources[2]?.dependencyClosure.dependencies[0]?.sourceId,
    ).toBe(candidate.sources[1]?.sourceId);
    expect(candidate.selectionReceipt).toMatchObject({
      eligibleSourceCount: 3,
      selectedSourceCount: 3,
      omittedSourceCount: 0,
      requiredSourceCount: 3,
      participantVisibleDetail: "shared_aggregate_only",
    });
  });

  it("[EMO-CTX-SHR-HISTORY-013][014] applies equal non-transferable optional quotas with newest stable selection", async () => {
    const harness = await createHarness("quota");
    const histories: Awaited<ReturnType<typeof sendMessage>>[] = [];
    for (let index = 0; index < 20; index += 1) {
      histories.push(
        await sendMessage(
          harness,
          index % 2 === 0 ? harness.maya : harness.daniel,
          `history-${index.toString().padStart(2, "0")}`,
        ),
      );
    }
    const current = await sendMessage(
      harness,
      harness.maya,
      "quota-current",
      true,
    );
    const candidate = await selector(harness).select(
      harness.maya.id,
      harness.caseId,
      {
        operationId: "ctx004b2.quota.1",
        currentMessageId: current.id,
        requiredMessageIds: [],
      },
    );

    expect(candidate.sources).toHaveLength(15);
    expect(candidate.selectionReceipt.optionalItemQuotaPerSlot).toBe(7);
    expect(candidate.selectionReceipt.optionalSlotUsage).toEqual([
      expect.objectContaining({
        participantSlot: "participant_slot_1",
        selectedItems: 7,
      }),
      expect.objectContaining({
        participantSlot: "participant_slot_2",
        selectedItems: 7,
      }),
    ]);
    expect(candidate.selectionReceipt.omittedSourceCount).toBe(6);
    expect(candidate.sources.at(-1)?.sourceId).toContain(current.id);
    expect(
      candidate.sources.some((source) =>
        source.sourceId.includes(histories[0]!.id),
      ),
    ).toBe(false);
    expect(
      candidate.sources.some((source) =>
        source.sourceId.includes(histories.at(-1)!.id),
      ),
    ).toBe(true);
  });

  it("[EMO-CTX-SHR-HISTORY-015][016] fails required withdrawal closed and detects post-selection binding drift", async () => {
    const harness = await createHarness("revalidation");
    const historical = await sendMessage(
      harness,
      harness.daniel,
      "withdrawable",
    );
    const current = await sendMessage(
      harness,
      harness.maya,
      "revalidation-current",
      true,
    );
    const exactSelector = selector(harness);
    const candidate = await exactSelector.select(
      harness.maya.id,
      harness.caseId,
      {
        operationId: "ctx004b2.revalidation.1",
        currentMessageId: current.id,
        requiredMessageIds: [historical.id],
      },
    );
    const futureUse = createRoomMessageFutureAiUseService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => baselineTime,
    });
    await futureUse.withdrawFutureUse(
      harness.daniel.id,
      harness.caseId,
      historical.id,
      {
        expectedMessageVersion: historical.version,
        expectedFutureUseVersion: 1,
        expectedFutureUseState: "eligible",
        expectedCompatibilityRevision: sharedAiSourceTimeCompatibilityRevision,
        idempotencyKey: "ctx004b2-withdraw-history",
      },
    );

    await expect(
      exactSelector.revalidate(harness.maya.id, harness.caseId, candidate),
    ).rejects.toMatchObject({
      code: "consent_required",
      currentState: "shared_exact_required_source_ineligible",
    });
    await expect(
      exactSelector.select(harness.maya.id, harness.caseId, {
        operationId: "ctx004b2.withdrawn-required.1",
        currentMessageId: current.id,
        requiredMessageIds: [historical.id],
      }),
    ).rejects.toMatchObject({
      code: "consent_required",
      currentState: "shared_exact_required_source_ineligible",
    });
  });

  it("[EMO-CTX-SHR-HISTORY-017][018] rejects stale dependency authority and enforces append-only edge identity", async () => {
    const harness = await createHarness("edge-guard");
    const dependency = await sendMessage(
      harness,
      harness.daniel,
      "edge-dependency",
    );
    const current = await sendMessage(
      harness,
      harness.maya,
      "edge-current",
      true,
    );
    await addDependency(harness, current, dependency, "referent");

    await expect(
      addDependency(harness, current, dependency, "quote"),
    ).rejects.toMatchObject({ cause: { code: "23505" } });

    const facilitatorId = randomUUID();
    const [facilitator] = await connection.database
      .insert(roomMessages)
      .values({
        id: facilitatorId,
        caseId: harness.caseId,
        authorType: "shared_facilitator",
        authorUserId: null,
        messageType: "facilitator_intervention",
        displayContent: "Historical facilitator content must never enter B2.",
        clientMessageId: null,
        facilitatorRequested: false,
        roomVersion: current.roomVersion + 1,
        status: "saved",
        version: 1,
        charterVersionAtCreation: current.charterVersionAtCreation,
        creationSharedAiUseClass: current.creationSharedAiUseClass,
        sourceAuthorFutureUseVersion: current.sourceAuthorFutureUseVersion,
        sourceAuthorFutureUseState: current.sourceAuthorFutureUseState,
        retrospectiveGrantId: current.retrospectiveGrantId,
        retrospectiveGrantVersion: current.retrospectiveGrantVersion,
        futureSharedAiUseStatus: current.futureSharedAiUseStatus,
        sourceTimeCompatibilityRevision:
          current.sourceTimeCompatibilityRevision,
        producingModelCompatibilityDigest: "a".repeat(64),
        sourceTimeMigrationProvenance: "new_write",
        sourceTimeMigratedAt: baselineTime,
        fixtureNamespace: harness.fixtureNamespace,
      })
      .returning({
        id: roomMessages.id,
        version: roomMessages.version,
        sequence: roomMessages.messageSequence,
        roomId: roomMessages.roomId,
        roomVersion: roomMessages.roomVersion,
      });
    if (!facilitator?.sequence || !facilitator.roomId) {
      throw new Error("Expected an exact Shared facilitator message identity.");
    }
    const facilitatorIdentity: ExactMessageIdentity = {
      ...facilitator,
      sequence: facilitator.sequence,
      roomId: facilitator.roomId,
    };
    await expect(
      addDependency(harness, facilitatorIdentity, current, "reply"),
    ).rejects.toMatchObject({
      cause: {
        message: expect.stringContaining("mem001e2b2c_write_fence"),
      },
    });

    await expect(
      connection.database
        .update(roomMessageExactContextDependencies)
        .set({ dependencyKind: "quote" })
        .where(
          and(
            eq(
              roomMessageExactContextDependencies.fixtureNamespace,
              harness.fixtureNamespace,
            ),
            eq(
              roomMessageExactContextDependencies.dependentMessageId,
              current.id,
            ),
          ),
        ),
    ).rejects.toMatchObject({
      cause: {
        message: expect.stringMatching(/dependency edges are append-only/),
      },
    });

    const futureUse = createRoomMessageFutureAiUseService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => baselineTime,
    });
    await futureUse.withdrawFutureUse(
      harness.daniel.id,
      harness.caseId,
      dependency.id,
      {
        expectedMessageVersion: dependency.version,
        expectedFutureUseVersion: 1,
        expectedFutureUseState: "eligible",
        expectedCompatibilityRevision: sharedAiSourceTimeCompatibilityRevision,
        idempotencyKey: "ctx004b2-withdraw-dependency",
      },
    );
    await expect(
      selector(harness).select(harness.maya.id, harness.caseId, {
        operationId: "ctx004b2.stale-dependency.1",
        currentMessageId: current.id,
        requiredMessageIds: [],
      }),
    ).rejects.toMatchObject({
      code: "consent_required",
      currentState: "shared_exact_required_source_ineligible",
    });
  });
});
