import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { and, eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { ModelAdapter } from "@/server/ai/adapter/model-adapter";
import { parseDemoSessionEnvironment } from "@/server/config/demo-session-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { aiInterventions } from "@/server/data/schema";
import { createRoomService } from "@/server/domain/room/room-service";
import { createSharedInterventionService } from "@/server/domain/room/shared-intervention-service";
import { createActiveRoomHarness } from "./support/active-room-harness";

const environment = parseDemoSessionEnvironment(process.env);
const now = new Date("2026-10-02T12:00:00.000Z");

describe("direct Mention status readback", () => {
  let connection: DatabaseConnection;
  beforeAll(async () => {
    connection = createDatabaseConnection(environment);
    await migrate(connection.database, {
      migrationsFolder: fileURLToPath(
        new URL("../../drizzle", import.meta.url),
      ),
    });
  });
  afterAll(async () => connection.close());

  async function setup(
    speaker: "maya" | "daniel" = "maya",
    modelAdapterFactory?: () => ModelAdapter,
  ) {
    const fixtureNamespace = `mention-status-${randomUUID()}`;
    const harness = await createActiveRoomHarness({
      connection,
      fixtureNamespace,
      now,
      keyPrefix: "mention-status",
    });
    const human = await harness.room.sendMessage(
      harness.maya.id,
      harness.caseId,
      {
        text: "We can compare two options together.",
        clientMessageId: randomUUID(),
        expectedRoomVersion: harness.generated.result.roomVersion,
        idempotencyKey: "mention-status-human",
      },
    );
    expect(human.room.messages.at(-1)).not.toHaveProperty(
      "facilitatorRequestStatus",
    );
    const mentionId = randomUUID();
    const sent = await harness.room.sendMessage(
      harness[speaker].id,
      harness.caseId,
      {
        text: "@Emorapy, reflect on the options we just discussed.",
        clientMessageId: mentionId,
        facilitatorRequested: true,
        expectedRoomVersion: human.room.roomVersion,
        idempotencyKey: "mention-status-request",
      },
    );
    const service = createSharedInterventionService({
      database: connection.database,
      fixtureNamespace,
      now: () => now,
      ...(modelAdapterFactory ? { modelAdapterFactory } : {}),
    });
    const request = {
      directMentionMessageId: mentionId,
      expectedRoomVersion: sent.room.roomVersion,
      expectedCharterVersion: sent.room.charter.version,
      idempotencyKey: "mention-status-generation",
    };
    const condition = and(
      eq(aiInterventions.fixtureNamespace, fixtureNamespace),
      eq(aiInterventions.directMentionMessageId, mentionId),
    );
    function freshReader() {
      return createRoomService({
        database: connection.database,
        fixtureNamespace,
        cursorSecret: harness.cursorSecret,
        now: () => now,
      });
    }
    async function readBoth() {
      return Promise.all(
        [harness.maya.id, harness.daniel.id].map(async (actorId) => {
          const room = await freshReader().getRoomById(
            actorId,
            sent.room.roomId,
          );
          return room.messages.find((message) => message.id === mentionId)!;
        }),
      );
    }
    return {
      harness,
      speaker,
      mentionId,
      sent,
      service,
      request,
      condition,
      freshReader,
      readBoth,
    };
  }

  it.each(["maya", "daniel"] as const)(
    "preserves neutral failure status for both returning participants when %s requested the reply",
    async (speaker) => {
      const target = await setup(speaker);
      await expect(
        target.service.request(
          target.harness[speaker].id,
          target.harness.caseId,
          {
            ...target.request,
            fixture: "invalid_schema",
          },
        ),
      ).rejects.toMatchObject({ code: "invalid_model_output" });
      const before = await connection.database
        .select()
        .from(aiInterventions)
        .where(target.condition);
      for (const message of await target.readBoth()) {
        expect(message).toMatchObject({
          status: "saved",
          facilitatorRequestStatus: "withheld",
          facilitatorRequestRecoverable: false,
        });
        expect(message).not.toHaveProperty("failureKind");
        expect(message).not.toHaveProperty("returnedModel");
        expect(JSON.stringify(message)).not.toMatch(
          /PRIVATE_.*CANARY|invalid_output_schema|providerRequestId/,
        );
      }
      expect(
        await connection.database
          .select()
          .from(aiInterventions)
          .where(target.condition),
      ).toEqual(before);
      await expect(
        target.freshReader().getRoomById(randomUUID(), target.sent.room.roomId),
      ).rejects.toMatchObject({ code: "not_found" });
      const refreshed = await target
        .freshReader()
        .getRoom(target.harness.maya.id, target.harness.caseId);
      await expect(
        target.harness.room.sendMessage(
          target.harness.maya.id,
          target.harness.caseId,
          {
            text: "We can continue without an AI reply.",
            clientMessageId: randomUUID(),
            expectedRoomVersion: refreshed.roomVersion,
            idempotencyKey: "mention-status-continue",
          },
        ),
      ).resolves.toBeDefined();
    },
  );

  it("keeps unstarted, unresolved and unknown delivery distinct without changing receipts on read", async () => {
    const target = await setup();
    for (const message of await target.readBoth()) {
      expect(message).toMatchObject({
        facilitatorRequestStatus: "not_started",
      });
    }
    // A stale durable start is not proof that a process is still running.
    await connection.database
      .update(aiInterventions)
      .set({ startedAt: new Date(now.getTime() - 86_400_000) })
      .where(target.condition);
    for (const message of await target.readBoth()) {
      expect(message).toMatchObject({ facilitatorRequestStatus: "pending" });
    }
    // Reproduce the terminal record written by uncertain provider delivery.
    await connection.database
      .update(aiInterventions)
      .set({
        status: "withheld",
        failureKind: "delivery_unknown",
        completedAt: now,
      })
      .where(target.condition);
    const before = await connection.database
      .select()
      .from(aiInterventions)
      .where(target.condition);
    for (const message of await target.readBoth()) {
      expect(message).toMatchObject({
        facilitatorRequestStatus: "delivery_unknown",
        facilitatorRequestRecoverable: false,
        status: "saved",
      });
    }
    expect(
      await connection.database
        .select()
        .from(aiInterventions)
        .where(target.condition),
    ).toEqual(before);
  });

  it.each(["maya", "daniel"] as const)(
    "[EMO-ACTIVE-067] conservatively reads historical timeout and prevents redispatch when %s requested the reply",
    async (speaker) => {
      let calls = 0;
      const target = await setup(speaker, () => ({
        invoke: async () => {
          calls += 1;
          return { kind: "timeout" };
        },
      }));
      const actor = target.harness[speaker];
      const partner = target.harness[speaker === "maya" ? "daniel" : "maya"];
      const originalRequest = {
        ...target.request,
        fixture: "timeout" as const,
      };

      let firstCode: unknown;
      try {
        await target.service.request(
          actor.id,
          target.harness.caseId,
          originalRequest,
        );
      } catch (error) {
        firstCode = (error as { code?: unknown }).code;
      }
      expect(["retryable_failure", "delivery_unknown"]).toContain(firstCode);
      expect(calls).toBe(1);

      // Reproduce a pre-repair historical terminal row without changing it on read.
      await connection.database
        .update(aiInterventions)
        .set({ failureKind: "timeout" })
        .where(target.condition);
      const before = await connection.database
        .select()
        .from(aiInterventions)
        .where(target.condition);
      expect(before).toHaveLength(1);
      expect(before[0]).toMatchObject({
        status: "withheld",
        failureKind: "timeout",
      });
      for (const message of await target.readBoth()) {
        expect(message).toMatchObject({
          status: "saved",
          facilitatorRequestStatus: "delivery_unknown",
          facilitatorRequestRecoverable: false,
        });
        expect(message).not.toHaveProperty("failureKind");
      }
      expect(
        await connection.database
          .select()
          .from(aiInterventions)
          .where(target.condition),
      ).toEqual(before);

      await expect(
        target.service.request(
          actor.id,
          target.harness.caseId,
          originalRequest,
        ),
      ).rejects.toMatchObject({ code: "delivery_unknown" });
      const later = await target.harness.room.sendMessage(
        partner.id,
        target.harness.caseId,
        {
          text: "We can continue the human conversation.",
          clientMessageId: randomUUID(),
          expectedRoomVersion: target.sent.room.roomVersion,
          idempotencyKey: `mention-status-later-${speaker}`,
        },
      );
      const newKeyRequest = {
        ...originalRequest,
        expectedRoomVersion: later.room.roomVersion,
        idempotencyKey: `mention-status-new-key-${speaker}`,
      };
      await expect(
        target.service.request(
          partner.id,
          target.harness.caseId,
          newKeyRequest,
        ),
      ).rejects.toMatchObject({ code: "forbidden" });
      await expect(
        target.service.request(actor.id, target.harness.caseId, newKeyRequest),
      ).rejects.toMatchObject({ code: "delivery_unknown" });
      expect(calls).toBe(1);
      expect(
        await connection.database
          .select()
          .from(aiInterventions)
          .where(target.condition),
      ).toEqual(before);
    },
  );

  it("projects publication only after the validated reply is committed", async () => {
    const target = await setup();
    await target.service.request(
      target.harness.maya.id,
      target.harness.caseId,
      target.request,
    );
    for (const message of await target.readBoth()) {
      expect(message).toMatchObject({
        facilitatorRequestStatus: "published",
        facilitatorRequestRecoverable: false,
      });
    }
  });
});
