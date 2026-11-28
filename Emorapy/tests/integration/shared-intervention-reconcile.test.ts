import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { ModelAdapter } from "@/server/ai/adapter/model-adapter";
import { modelTaskRegistry } from "@/server/ai/contracts/task-registry";
import { createFakeModelAdapter } from "@/server/ai/fake/fake-model-adapter";
import { parseDemoSessionEnvironment } from "@/server/config/demo-session-environment";
import {
  sharedAiSourceTimeCompatibilityRevision,
  sharedAiSourceTimeSelectorRevision,
} from "@/server/config/shared-ai-source-time-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { aiInterventions } from "@/server/data/schema";
import { createClosureService } from "@/server/domain/closure/closure-service";
import { createRoomMessageFutureAiUseService } from "@/server/domain/room/room-message-future-ai-use-service";
import { createSharedInterventionService } from "@/server/domain/room/shared-intervention-service";
import { createActiveRoomHarness } from "./support/active-room-harness";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);
const initialTime = new Date("2026-07-31T09:00:00.000Z");
const sourceTimeRuntime = {
  mode: "enforced" as const,
  expectedCompatibilityRevision: sharedAiSourceTimeCompatibilityRevision,
  selectorRevision: sharedAiSourceTimeSelectorRevision,
  modelProvider: "fake" as const,
};

describe("[EMO-ACTIVE-067] non-dispatching fake claim reconciliation", () => {
  const environment = parseDemoSessionEnvironment(process.env);
  let connection: DatabaseConnection;
  beforeAll(async () => {
    connection = createDatabaseConnection(environment);
    await migrate(connection.database, { migrationsFolder });
  });
  afterAll(async () => connection.close());

  it.each(["maya", "daniel"] as const)(
    "converges only an expired owned fake claim for %s",
    async (speaker) => {
      const suffix = randomUUID();
      const namespace = `${environment.DEMO_FIXTURE_NAMESPACE}-reconcile-${suffix}`;
      const harness = await createActiveRoomHarness({
        connection,
        fixtureNamespace: namespace,
        now: initialTime,
        keyPrefix: `reconcile-${suffix}`,
      });
      const owner = harness[speaker];
      const partner = speaker === "maya" ? harness.daniel : harness.maya;
      const messageId = randomUUID();
      const sent = await harness.room.sendMessage(owner.id, harness.caseId, {
        text: "@Emorapy, a fictional point to discuss.",
        clientMessageId: messageId,
        expectedRoomVersion: harness.generated.result.roomVersion,
        facilitatorRequested: true,
        idempotencyKey: `reconcile-message-${suffix}`,
      });
      let clock = new Date(initialTime);
      let calls = 0;
      let release = () => {};
      let signal = () => {};
      const entered = new Promise<void>((resolve) => {
        signal = resolve;
      });
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const fake = createFakeModelAdapter({ fixture: "success" });
      const adapter: ModelAdapter = {
        invoke: async (request, abort, options) => {
          calls += 1;
          if (calls === 1) {
            signal();
            await gate;
          }
          return fake.invoke(request, abort, options);
        },
      };
      const service = createSharedInterventionService({
        database: connection.database,
        fixtureNamespace: namespace,
        now: () => clock,
        sourceTimeRuntime,
        modelAdapterFactory: () => adapter,
      });
      expect(
        await service.reconcileFakeClaim(owner.id, harness.caseId, messageId),
      ).toEqual({ sourceMessageId: messageId, state: "unavailable" });
      expect(calls).toBe(0);
      const otherConnection = createDatabaseConnection(environment);
      const otherService = createSharedInterventionService({
        database: otherConnection.database,
        fixtureNamespace: namespace,
        now: () => clock,
        sourceTimeRuntime: { ...sourceTimeRuntime, modelProvider: "openai" },
        modelAdapterFactory: () => {
          throw new Error("The reconciliation must not create an adapter.");
        },
      });
      const worker = service
        .request(owner.id, harness.caseId, {
          directMentionMessageId: messageId,
          expectedRoomVersion: sent.room.roomVersion,
          expectedCharterVersion: sent.room.charter.version,
          idempotencyKey: `reconcile-worker-${suffix}`,
        })
        .then(
          () => ({ ok: true as const }),
          (error: unknown) => ({ ok: false as const, error }),
        );
      try {
        await Promise.race([
          entered,
          worker.then(() => {
            throw new Error("Worker did not reach the fake adapter.");
          }),
        ]);
        const own = await harness.room.getRoom(owner.id, harness.caseId);
        const their = await harness.room.getRoom(partner.id, harness.caseId);
        expect(own.messages.find((m) => m.id === messageId)).toMatchObject({
          facilitatorRequestStatus: "pending",
          facilitatorRequestCheckAvailable: true,
        });
        expect(
          their.messages.find((m) => m.id === messageId),
        ).not.toHaveProperty("facilitatorRequestCheckAvailable");
        await expect(
          service.reconcileFakeClaim(partner.id, harness.caseId, messageId),
        ).rejects.toMatchObject({ code: "forbidden" });
        await expect(
          service.reconcileFakeClaim(owner.id, harness.caseId, randomUUID()),
        ).rejects.toMatchObject({ code: "invalid_transition" });
        await expect(
          service.reconcileFakeClaim(owner.id, randomUUID(), messageId),
        ).rejects.toMatchObject({ code: "not_found" });
        expect(
          await service.reconcileFakeClaim(owner.id, harness.caseId, messageId),
        ).toEqual({ sourceMessageId: messageId, state: "pending" });
        clock = new Date(
          initialTime.getTime() +
            modelTaskRegistry["AI-SHR-CONVERSE-001"].timeoutMs +
            1,
        );
        const results = await Promise.all([
          otherService.reconcileFakeClaim(owner.id, harness.caseId, messageId),
          service.reconcileFakeClaim(owner.id, harness.caseId, messageId),
        ]);
        expect(results).toEqual([
          { sourceMessageId: messageId, state: "delivery_unknown" },
          { sourceMessageId: messageId, state: "delivery_unknown" },
        ]);
        const [claim] = await connection.database
          .select()
          .from(aiInterventions)
          .where(eq(aiInterventions.directMentionMessageId, messageId));
        expect(claim).toMatchObject({
          status: "withheld",
          failureKind: "delivery_unknown",
          displayMessageId: null,
        });
        expect(calls).toBe(1);
        const nextId = randomUUID();
        const next = await harness.room.sendMessage(
          partner.id,
          harness.caseId,
          {
            text: "@Emorapy, please consider a later fictional point.",
            clientMessageId: nextId,
            expectedRoomVersion: sent.room.roomVersion,
            facilitatorRequested: true,
            idempotencyKey: `reconcile-next-message-${suffix}`,
          },
        );
        const nextResult = await service.request(partner.id, harness.caseId, {
          directMentionMessageId: nextId,
          expectedRoomVersion: next.room.roomVersion,
          expectedCharterVersion: next.room.charter.version,
          idempotencyKey: `reconcile-next-operation-${suffix}`,
        });
        expect(nextResult.receipt.operationId).not.toBe(claim!.id);
        expect(calls).toBe(2);
        release();
        expect(await worker).toMatchObject({
          ok: false,
          error: { code: "delivery_unknown" },
        });
        const after = await harness.room.getRoom(owner.id, harness.caseId);
        expect(after.messages.find((m) => m.id === messageId)).toMatchObject({
          facilitatorRequestStatus: "delivery_unknown",
          facilitatorRequestRecoverable: false,
        });
        expect(
          after.messages.filter((m) => m.authorType === "shared_facilitator"),
        ).toHaveLength(1);
      } finally {
        release();
        await worker;
        await otherConnection.close();
      }
    },
    15_000,
  );

  it.each(["p1", "p2"] as const)(
    "does not mutate or dispatch an unmarked started %s claim",
    async (profile) => {
      const suffix = randomUUID();
      const namespace = `${environment.DEMO_FIXTURE_NAMESPACE}-legacy-${suffix}`;
      const harness = await createActiveRoomHarness({
        connection,
        fixtureNamespace: namespace,
        now: initialTime,
        keyPrefix: `legacy-${suffix}`,
      });
      const messageId = randomUUID();
      await harness.room.sendMessage(harness.maya.id, harness.caseId, {
        text: "@Emorapy, a fictional question.",
        clientMessageId: messageId,
        expectedRoomVersion: harness.generated.result.roomVersion,
        facilitatorRequested: true,
        idempotencyKey: `legacy-message-${suffix}`,
      });
      await connection.database
        .update(aiInterventions)
        .set({
          startedAt: initialTime,
          directMentionClaimRuntime: null,
          promptVersion: profile,
        })
        .where(eq(aiInterventions.directMentionMessageId, messageId));
      const service = createSharedInterventionService({
        database: connection.database,
        fixtureNamespace: namespace,
        now: () => new Date(initialTime.getTime() + 60_000),
        sourceTimeRuntime,
        modelAdapterFactory: () => {
          throw new Error("Must not create an adapter.");
        },
      });
      expect(
        await service.reconcileFakeClaim(
          harness.maya.id,
          harness.caseId,
          messageId,
        ),
      ).toEqual({ sourceMessageId: messageId, state: "unavailable" });
      const [after] = await connection.database
        .select()
        .from(aiInterventions)
        .where(eq(aiInterventions.directMentionMessageId, messageId));
      expect(after).toMatchObject({
        status: "pending",
        failureKind: null,
        directMentionClaimRuntime: null,
        startedAt: initialTime,
      });
      const room = await harness.room.getRoom(harness.maya.id, harness.caseId);
      expect(room.messages.find((m) => m.id === messageId)).not.toHaveProperty(
        "facilitatorRequestCheckAvailable",
      );
    },
  );

  it("does not reconcile after the Room is closed", async () => {
    const suffix = randomUUID();
    const namespace = `${environment.DEMO_FIXTURE_NAMESPACE}-closed-${suffix}`;
    const harness = await createActiveRoomHarness({
      connection,
      fixtureNamespace: namespace,
      now: initialTime,
      keyPrefix: `closed-${suffix}`,
    });
    const messageId = randomUUID();
    const sent = await harness.room.sendMessage(
      harness.maya.id,
      harness.caseId,
      {
        text: "@Emorapy, a fictional question.",
        clientMessageId: messageId,
        expectedRoomVersion: harness.generated.result.roomVersion,
        facilitatorRequested: true,
        idempotencyKey: `closed-message-${suffix}`,
      },
    );
    await connection.database
      .update(aiInterventions)
      .set({
        startedAt: initialTime,
        directMentionClaimRuntime: "local_fake_p1_v1",
      })
      .where(eq(aiInterventions.directMentionMessageId, messageId));
    const closure = createClosureService({
      database: connection.database,
      fixtureNamespace: namespace,
      now: () => initialTime,
    });
    await closure.closeCase(harness.maya.id, harness.caseId, {
      expectedCaseVersion: sent.room.roomVersion,
      idempotencyKey: `closed-case-${suffix}`,
    });
    const service = createSharedInterventionService({
      database: connection.database,
      fixtureNamespace: namespace,
      now: () => new Date(initialTime.getTime() + 60_000),
      sourceTimeRuntime,
      modelAdapterFactory: () => {
        throw new Error("Must not create an adapter.");
      },
    });
    const [before] = await connection.database
      .select()
      .from(aiInterventions)
      .where(eq(aiInterventions.directMentionMessageId, messageId));
    await expect(
      service.reconcileFakeClaim(harness.maya.id, harness.caseId, messageId),
    ).rejects.toMatchObject({ code: "case_closed" });
    const [after] = await connection.database
      .select()
      .from(aiInterventions)
      .where(eq(aiInterventions.directMentionMessageId, messageId));
    expect(after).toEqual(before);
  });

  it("preserves a source withdrawal that already invalidated the pending claim", async () => {
    const suffix = randomUUID();
    const namespace = `${environment.DEMO_FIXTURE_NAMESPACE}-withdrawn-${suffix}`;
    const harness = await createActiveRoomHarness({
      connection,
      fixtureNamespace: namespace,
      now: initialTime,
      keyPrefix: `withdrawn-${suffix}`,
    });
    const messageId = randomUUID();
    await harness.room.sendMessage(harness.maya.id, harness.caseId, {
      text: "@Emorapy, a fictional question.",
      clientMessageId: messageId,
      expectedRoomVersion: harness.generated.result.roomVersion,
      facilitatorRequested: true,
      idempotencyKey: `withdrawn-message-${suffix}`,
    });
    await connection.database
      .update(aiInterventions)
      .set({
        startedAt: initialTime,
        directMentionClaimRuntime: "local_fake_p1_v1",
      })
      .where(eq(aiInterventions.directMentionMessageId, messageId));
    const futureUse = createRoomMessageFutureAiUseService({
      database: connection.database,
      fixtureNamespace: namespace,
      now: () => initialTime,
    });
    const withdrawal = await futureUse.withdrawFutureUse(
      harness.maya.id,
      harness.caseId,
      messageId,
      {
        expectedMessageVersion: 1,
        expectedFutureUseVersion: 1,
        expectedFutureUseState: "eligible",
        expectedCompatibilityRevision: sharedAiSourceTimeCompatibilityRevision,
        idempotencyKey: `withdrawn-source-${suffix}`,
      },
    );
    expect(withdrawal.withdrawal.invalidatedPendingOperationCount).toBe(1);
    const [before] = await connection.database
      .select()
      .from(aiInterventions)
      .where(eq(aiInterventions.directMentionMessageId, messageId));
    expect(before).toMatchObject({
      status: "withheld",
      failureKind: "context_revoked",
    });
    const service = createSharedInterventionService({
      database: connection.database,
      fixtureNamespace: namespace,
      now: () => new Date(initialTime.getTime() + 60_000),
      sourceTimeRuntime,
      modelAdapterFactory: () => {
        throw new Error("Must not create an adapter.");
      },
    });
    expect(
      await service.reconcileFakeClaim(
        harness.maya.id,
        harness.caseId,
        messageId,
      ),
    ).toEqual({ sourceMessageId: messageId, state: "unavailable" });
    const [after] = await connection.database
      .select()
      .from(aiInterventions)
      .where(eq(aiInterventions.directMentionMessageId, messageId));
    expect(after).toEqual(before);
  });
});
