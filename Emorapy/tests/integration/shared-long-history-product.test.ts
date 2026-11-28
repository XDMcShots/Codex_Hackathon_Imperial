import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { and, eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { parseDemoSessionEnvironment } from "@/server/config/demo-session-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import {
  roomMessageExactContextDependencies,
  operationReceipts,
  roomMessages,
} from "@/server/data/schema";
import { createRoomEventService } from "@/server/domain/room/room-event-service";
import { createSharedLongHistoryCharterService } from "@/server/domain/room/shared-long-history-charter-service";
import { createSharedLongHistoryProductService } from "@/server/domain/room/shared-long-history-product-service";
import { createSharedRuntimeRoomAdmissionContext } from "@/server/domain/room/shared-runtime-room-admission";
import { createActiveRoomHarness } from "./support/active-room-harness";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);
const baselineTime = new Date("2026-08-04T10:00:00.000Z");

describe("CTX-004B3 Shared long-history product integration", () => {
  let connection: DatabaseConnection;
  const environment = parseDemoSessionEnvironment(process.env);
  const runNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-ctx004b3-${randomUUID()}`;
  let harnessIndex = 0;

  beforeAll(async () => {
    connection = createDatabaseConnection(environment);
    await migrate(connection.database, { migrationsFolder });
  });

  afterAll(async () => connection.close());

  async function harness(label: string) {
    harnessIndex += 1;
    return createActiveRoomHarness({
      connection,
      fixtureNamespace: `${runNamespace}-${label}-${harnessIndex}`,
      now: baselineTime,
      keyPrefix: `ctx004b3-${label}-${harnessIndex}`,
    });
  }

  async function productFor(
    active: Awaited<ReturnType<typeof harness>>,
    sharedRuntimeRoomAdmissionContext?: ReturnType<
      typeof createSharedRuntimeRoomAdmissionContext
    >,
  ) {
    const room = await active.room.getRoom(active.maya.id, active.caseId);
    const charterService = createSharedLongHistoryCharterService({
      database: connection.database,
      fixtureNamespace: active.fixtureNamespace,
      now: () => baselineTime,
      ...(sharedRuntimeRoomAdmissionContext === undefined
        ? {}
        : {
            sharedRuntimeRoomAdmissionContext,
            sourceTimeEnvironment: {
              mode: "disabled" as const,
              expectedCompatibilityRevision: 1 as const,
              selectorRevision: "ctx004a.v1" as const,
            },
          }),
    });
    return {
      room,
      product: createSharedLongHistoryProductService({
        database: connection.database,
        fixtureNamespace: active.fixtureNamespace,
        charterService,
        now: () => baselineTime,
      }),
    };
  }

  it("[EMO-CTX-SHR-HISTORY-022][023][024] exposes symmetric scope and exact bilateral lifecycle", async () => {
    const active = await harness("authority");
    const { room, product } = await productFor(active);
    const empty = await Promise.all([
      product.getCurrentByRoomId(active.maya.id, room.roomId),
      product.getCurrentByRoomId(active.daniel.id, room.roomId),
    ]);
    expect(empty.map((view) => view.sourceBoundary)).toEqual([
      empty[0]?.sourceBoundary,
      empty[0]?.sourceBoundary,
    ]);
    expect(empty[0]).toMatchObject({
      currentCharter: null,
      availableActions: ["propose"],
    });

    const proposed = await product.proposeByRoomId(
      active.maya.id,
      room.roomId,
      {
        retrospectiveGrant: null,
        expiresAt: new Date(baselineTime.getTime() + 30 * 86_400_000),
        reviewAt: new Date(baselineTime.getTime() + 14 * 86_400_000),
        idempotencyKey: "ctx004b3-propose-authority",
      },
    );
    expect(proposed.receipt.commandType).toBe(
      "room.shared_long_history_charter.propose",
    );
    expect(proposed.data.currentCharter).toMatchObject({
      status: "pending",
      retrospectiveRange: null,
      prospectiveStartSequence: null,
    });

    const charter = proposed.data.currentCharter!;
    await product.decideByRoomId(
      active.daniel.id,
      room.roomId,
      charter.version,
      {
        proposalHash: charter.proposalHash,
        decision: "approve",
        idempotencyKey: "ctx004b3-daniel-approve",
      },
    );
    const effective = await product.decideByRoomId(
      active.maya.id,
      room.roomId,
      charter.version,
      {
        proposalHash: charter.proposalHash,
        decision: "approve",
        idempotencyKey: "ctx004b3-maya-approve",
      },
    );
    expect(effective.data).toMatchObject({
      availableActions: ["withdraw"],
      currentCharter: { status: "effective", authorityState: "current" },
    });

    const withdrawn = await product.withdrawByRoomId(
      active.daniel.id,
      room.roomId,
      charter.version,
      {
        proposalHash: charter.proposalHash,
        expectedCapabilityRevision:
          effective.data.currentCharter!.capabilityRevision,
        idempotencyKey: "ctx004b3-withdraw",
      },
    );
    expect(withdrawn.data).toMatchObject({
      availableActions: ["propose"],
      currentCharter: { status: "withdrawn" },
    });
  });

  it("[EMO-CTX-SHR-HISTORY-029] blocks new legacy proposals in the selected Room lane and preserves existing charter actions", async () => {
    const active = await harness("selected-lane");
    const room = await active.room.getRoom(active.maya.id, active.caseId);
    const admissionContext = createSharedRuntimeRoomAdmissionContext({
      configuration: {
        mode: "ecr_v1_recovery",
        roomScopes: [{ roomId: room.roomId, caseId: active.caseId }],
      },
      runtime: null,
    });
    const { product: legacyProduct } = await productFor(active);
    const { product: selectedProduct } = await productFor(
      active,
      admissionContext,
    );

    expect(
      (await selectedProduct.getCurrentByRoomId(active.maya.id, room.roomId))
        .availableActions,
    ).toEqual([]);
    expect(
      (await legacyProduct.getCurrentByRoomId(active.maya.id, room.roomId))
        .availableActions,
    ).toEqual(["propose"]);

    const outside = await harness("unselected-lane");
    const { room: outsideRoom, product: outsideProduct } = await productFor(
      outside,
      admissionContext,
    );
    expect(
      (
        await outsideProduct.getCurrentByRoomId(
          outside.maya.id,
          outsideRoom.roomId,
        )
      ).availableActions,
    ).toEqual(["propose"]);

    const proposal = {
      retrospectiveGrant: null,
      expiresAt: new Date(baselineTime.getTime() + 30 * 86_400_000),
      reviewAt: new Date(baselineTime.getTime() + 14 * 86_400_000),
      idempotencyKey: "ctx004b3-selected-proposal",
    } as const;
    const created = await legacyProduct.proposeByRoomId(
      active.maya.id,
      room.roomId,
      proposal,
    );
    const replayed = await selectedProduct.proposeByRoomId(
      active.maya.id,
      room.roomId,
      proposal,
    );
    expect(replayed.receipt.idempotencyStatus).toBe("replayed");
    expect(replayed.receipt.targetId).toBe(created.receipt.targetId);
    expect(replayed.data.availableActions).toEqual(["approve", "reject"]);

    const charter = replayed.data.currentCharter!;
    await selectedProduct.decideByRoomId(
      active.daniel.id,
      room.roomId,
      charter.version,
      {
        proposalHash: charter.proposalHash,
        decision: "approve",
        idempotencyKey: "ctx004b3-selected-daniel-approve",
      },
    );
    const effective = await selectedProduct.decideByRoomId(
      active.maya.id,
      room.roomId,
      charter.version,
      {
        proposalHash: charter.proposalHash,
        decision: "approve",
        idempotencyKey: "ctx004b3-selected-maya-approve",
      },
    );
    expect(effective.data.availableActions).toEqual(["withdraw"]);

    const withdrawn = await selectedProduct.withdrawByRoomId(
      active.daniel.id,
      room.roomId,
      charter.version,
      {
        proposalHash: charter.proposalHash,
        expectedCapabilityRevision:
          effective.data.currentCharter!.capabilityRevision,
        idempotencyKey: "ctx004b3-selected-withdraw",
      },
    );
    expect(withdrawn.data.currentCharter?.status).toBe("withdrawn");
    expect(withdrawn.data.availableActions).toEqual([]);

    const rejectedKey = "ctx004b3-selected-new-proposal";
    await expect(
      selectedProduct.proposeByRoomId(active.maya.id, room.roomId, {
        ...proposal,
        idempotencyKey: rejectedKey,
      }),
    ).rejects.toMatchObject({ code: "stale_version" });
    expect(
      (await selectedProduct.getCurrentByRoomId(active.maya.id, room.roomId))
        .currentCharter?.status,
    ).toBe("withdrawn");
    expect(
      await connection.database
        .select({ id: operationReceipts.id })
        .from(operationReceipts)
        .where(
          and(
            eq(operationReceipts.fixtureNamespace, active.fixtureNamespace),
            eq(operationReceipts.actorUserId, active.maya.id),
            eq(
              operationReceipts.commandType,
              "room.shared_long_history_charter.propose",
            ),
            eq(operationReceipts.idempotencyKey, rejectedKey),
          ),
        ),
    ).toHaveLength(0);
  });

  it("[EMO-CTX-SHR-HISTORY-025][026][027] atomically writes and reads an exact Human reply for both actors and events", async () => {
    const active = await harness("reply");
    const before = await active.room.getRoom(active.maya.id, active.caseId);
    const sourceId = randomUUID();
    await active.room.sendMessage(active.maya.id, active.caseId, {
      text: "This exact point needs an answer.",
      clientMessageId: sourceId,
      facilitatorRequested: false,
      replyTo: null,
      idempotencyKey: "ctx004b3-source-message",
    });
    const afterSource = await active.room.getRoom(
      active.maya.id,
      active.caseId,
    );
    const replyId = randomUUID();
    await active.room.sendMessage(active.daniel.id, active.caseId, {
      text: "I am answering that exact point.",
      clientMessageId: replyId,
      facilitatorRequested: false,
      replyTo: { messageId: sourceId, messageVersion: 1 },
      idempotencyKey: "ctx004b3-reply-message",
    });

    for (const actor of [active.maya, active.daniel]) {
      const view = await active.room.getRoom(actor.id, active.caseId);
      expect(
        view.messages.find((message) => message.id === replyId),
      ).toMatchObject({
        exactContextLinks: [
          {
            kind: "reply",
            messageId: sourceId,
            messageVersion: 1,
            availability: "available",
            text: "This exact point needs an answer.",
          },
        ],
      });
    }
    const eventService = createRoomEventService({
      database: connection.database,
      fixtureNamespace: active.fixtureNamespace,
      cursorSecret: active.cursorSecret,
      now: () => baselineTime,
    });
    const eventPage = await eventService.readEvents(
      active.maya.id,
      active.caseId,
      afterSource.eventCursor,
    );
    expect(eventPage).toMatchObject({
      kind: "events",
      events: [
        expect.objectContaining({
          payload: {
            message: expect.objectContaining({
              id: replyId,
              exactContextLinks: [
                expect.objectContaining({ messageId: sourceId }),
              ],
            }),
          },
        }),
      ],
    });
    expect(before.messages).toHaveLength(0);
  });

  it("[EMO-CTX-SHR-HISTORY-028] fails closed for stale and cross-Room dependencies without partial writes", async () => {
    const active = await harness("denial-a");
    const other = await harness("denial-b");
    const foreignId = randomUUID();
    await other.room.sendMessage(other.maya.id, other.caseId, {
      text: "This message belongs to another Room.",
      clientMessageId: foreignId,
      facilitatorRequested: false,
      idempotencyKey: "ctx004b3-foreign-source",
    });
    const attemptedId = randomUUID();
    await expect(
      active.room.sendMessage(active.maya.id, active.caseId, {
        text: "This must not commit.",
        clientMessageId: attemptedId,
        facilitatorRequested: false,
        replyTo: { messageId: foreignId, messageVersion: 1 },
        idempotencyKey: "ctx004b3-cross-room-denial",
      }),
    ).rejects.toMatchObject({ code: "stale_version" });
    expect(
      await connection.database
        .select()
        .from(roomMessages)
        .where(
          and(
            eq(roomMessages.id, attemptedId),
            eq(roomMessages.fixtureNamespace, active.fixtureNamespace),
          ),
        ),
    ).toHaveLength(0);
    expect(
      await connection.database
        .select()
        .from(roomMessageExactContextDependencies)
        .where(
          and(
            eq(
              roomMessageExactContextDependencies.dependentMessageId,
              attemptedId,
            ),
            eq(
              roomMessageExactContextDependencies.fixtureNamespace,
              active.fixtureNamespace,
            ),
          ),
        ),
    ).toHaveLength(0);
  });
});
