import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { and, eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { parseDemoSessionEnvironment } from "@/server/config/demo-session-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
  type EmorapyDatabase,
} from "@/server/data/database";
import {
  operationReceipts,
  roomDomainEvents,
  roomMessages,
} from "@/server/data/schema";
import { createRoomService } from "@/server/domain/room/room-service";
import { createActiveRoomHarness } from "./support/active-room-harness";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);
const initialTime = new Date("2026-07-21T12:00:00.000Z");

describe("Room message receipt lookup", () => {
  const environment = parseDemoSessionEnvironment(process.env);
  const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-message-receipt-${randomUUID()}`;
  let connection: DatabaseConnection;
  let harness: Awaited<ReturnType<typeof createActiveRoomHarness>>;

  beforeAll(async () => {
    connection = createDatabaseConnection(environment);
    await migrate(connection.database, { migrationsFolder });
    harness = await createActiveRoomHarness({
      connection,
      fixtureNamespace,
      now: initialTime,
      keyPrefix: `receipt-${randomUUID()}`,
    });
  });

  afterAll(async () => {
    await connection.close();
  });

  it("matches the exact actor, Room, message and complete body without an effect", async () => {
    const roomId = (await harness.room.getRoom(harness.maya.id, harness.caseId))
      .roomId;
    const input = {
      clientMessageId: randomUUID(),
      text: "A fictional message awaiting a receipt.",
      facilitatorRequested: false,
      requestKind: null,
      replyTo: null,
      idempotencyKey: `receipt-${randomUUID()}`,
    };
    const saved = await harness.room.sendMessageByRoomId(
      harness.maya.id,
      roomId,
      input,
    );
    const countRecords = async () => {
      const [messages, receipts, events] = await Promise.all([
        connection.database
          .select({ id: roomMessages.id })
          .from(roomMessages)
          .where(eq(roomMessages.fixtureNamespace, fixtureNamespace)),
        connection.database
          .select({ id: operationReceipts.id })
          .from(operationReceipts)
          .where(eq(operationReceipts.fixtureNamespace, fixtureNamespace)),
        connection.database
          .select({ id: roomDomainEvents.id })
          .from(roomDomainEvents)
          .where(eq(roomDomainEvents.fixtureNamespace, fixtureNamespace)),
      ]);
      return [messages.length, receipts.length, events.length];
    };
    const before = await countRecords();
    const result = await harness.room.readMessageReceiptByRoomId(
      harness.maya.id,
      roomId,
      input,
    );
    expect(result).toEqual({
      state: "matched",
      receipt: {
        operationId: saved.receipt.operationId,
        commandType: "room_message.send",
        targetId: input.clientMessageId,
        resultingVersion: saved.receipt.resultingVersion,
        committedAt: saved.receipt.committedAt,
      },
    });
    expect(JSON.stringify(result)).not.toContain(input.text);
    expect(JSON.stringify(result)).not.toContain(input.idempotencyKey);
    expect(await countRecords()).toEqual(before);
    await expect(
      harness.room.readMessageReceiptByRoomId(harness.maya.id, roomId, {
        ...input,
        text: "A different payload.",
      }),
    ).rejects.toMatchObject({ code: "duplicate_mismatch" });
    await expect(
      harness.room.readMessageReceiptByRoomId(harness.maya.id, roomId, {
        ...input,
        clientMessageId: randomUUID(),
      }),
    ).rejects.toMatchObject({ code: "duplicate_mismatch" });
    await expect(
      harness.room.readMessageReceiptByRoomId(harness.daniel.id, roomId, input),
    ).resolves.toEqual({ state: "not_observed" });
    await expect(
      harness.room.readMessageReceiptByRoomId(randomUUID(), roomId, input),
    ).rejects.toMatchObject({ code: "not_found" });
    await expect(
      harness.room.readMessageReceiptByRoomId(
        harness.maya.id,
        randomUUID(),
        input,
      ),
    ).rejects.toMatchObject({ code: "not_found" });
  });

  it("does not infer non-commit from an absent receipt and exact concurrent retries commit at most once", async () => {
    const roomId = (await harness.room.getRoom(harness.maya.id, harness.caseId))
      .roomId;
    const input = {
      clientMessageId: randomUUID(),
      text: "A fictional message arriving after its first check.",
      facilitatorRequested: false,
      requestKind: null,
      replyTo: null,
      idempotencyKey: `receipt-${randomUUID()}`,
    };
    await expect(
      harness.room.readMessageReceiptByRoomId(harness.maya.id, roomId, input),
    ).resolves.toEqual({ state: "not_observed" });
    const [first, replay] = await Promise.all([
      harness.room.sendMessageByRoomId(harness.maya.id, roomId, input),
      harness.room.sendMessageByRoomId(harness.maya.id, roomId, input),
    ]);
    expect(
      new Set([
        first.receipt.idempotencyStatus,
        replay.receipt.idempotencyStatus,
      ]),
    ).toEqual(new Set(["created", "replayed"]));
    expect(first.receipt.operationId).toBe(replay.receipt.operationId);
    const rows = await connection.database
      .select({ id: roomMessages.id })
      .from(roomMessages)
      .where(
        and(
          eq(roomMessages.fixtureNamespace, fixtureNamespace),
          eq(roomMessages.id, input.clientMessageId),
        ),
      );
    expect(rows).toHaveLength(1);
    const result = await harness.room.readMessageReceiptByRoomId(
      harness.maya.id,
      roomId,
      input,
    );
    expect(result).toMatchObject({
      state: "matched",
      receipt: { targetId: input.clientMessageId },
    });
    const isolatedService = createRoomService({
      database: connection.database,
      fixtureNamespace: `${fixtureNamespace}-other`,
      cursorSecret: harness.cursorSecret,
    });
    await expect(
      isolatedService.readMessageReceiptByRoomId(
        harness.maya.id,
        roomId,
        input,
      ),
    ).rejects.toMatchObject({ code: "not_found" });
  });

  it("treats an uncommitted exact send as not observed until its transaction commits", async () => {
    const roomId = (await harness.room.getRoom(harness.maya.id, harness.caseId))
      .roomId;
    const input = {
      clientMessageId: randomUUID(),
      text: "A fictional message held before its transaction commits.",
      facilitatorRequested: false,
      requestKind: null,
      replyTo: null,
      idempotencyKey: `receipt-${randomUUID()}`,
    };
    let releaseCommit!: () => void;
    let signalWrite!: () => void;
    const commitGate = new Promise<void>((resolve) => {
      releaseCommit = resolve;
    });
    const writeComplete = new Promise<void>((resolve) => {
      signalWrite = resolve;
    });
    const pending = connection.database.transaction(async (transaction) => {
      // The inner service uses a savepoint; the outer transaction keeps the
      // actual message and receipt invisible to the independent query.
      const writer = createRoomService({
        database: transaction as unknown as EmorapyDatabase,
        fixtureNamespace,
        cursorSecret: harness.cursorSecret,
        now: () => initialTime,
      });
      const result = await writer.sendMessageByRoomId(
        harness.maya.id,
        roomId,
        input,
      );
      signalWrite();
      await commitGate;
      return result;
    });

    try {
      await Promise.race([
        writeComplete,
        pending.then(() => {
          throw new Error("The writer committed before the receipt check.");
        }),
      ]);
      await expect(
        harness.room.readMessageReceiptByRoomId(harness.maya.id, roomId, input),
      ).resolves.toEqual({ state: "not_observed" });
    } finally {
      releaseCommit();
    }
    const saved = await pending;
    await expect(
      harness.room.readMessageReceiptByRoomId(harness.maya.id, roomId, input),
    ).resolves.toMatchObject({
      state: "matched",
      receipt: { operationId: saved.receipt.operationId },
    });
  });
});
