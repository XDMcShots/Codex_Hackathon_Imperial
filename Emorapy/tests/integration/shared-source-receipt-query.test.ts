import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { parseDemoSessionEnvironment } from "@/server/config/demo-session-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
  type EmorapyDatabase,
} from "@/server/data/database";
import {
  aiInterventions,
  operationReceipts,
  roomDomainEvents,
  roomMessages,
  sharedClaimTransitions,
  sharedClaimVersions,
  sharedFrames,
} from "@/server/data/schema";
import { createSharedSourceService } from "@/server/domain/room/shared-source-service";
import { createActiveRoomHarness } from "./support/active-room-harness";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);
const now = new Date("2026-07-21T12:00:00.000Z");

describe("Shared source receipt query", () => {
  const environment = parseDemoSessionEnvironment(process.env);
  const baseNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-source-receipt-${randomUUID()}`;
  let connection: DatabaseConnection;
  let index = 0;

  beforeAll(async () => {
    connection = createDatabaseConnection(environment);
    await migrate(connection.database, { migrationsFolder });
  });
  afterAll(async () => {
    await connection.close();
  });

  async function setup() {
    index += 1;
    const fixtureNamespace = `${baseNamespace}-${index}`;
    const harness = await createActiveRoomHarness({
      connection,
      fixtureNamespace,
      now,
      keyPrefix: `source-receipt-${index}-${randomUUID()}`,
    });
    const source = harness.generated.result.frame.sources.find(
      (candidate) => candidate.sourceUserId === harness.maya.id,
    );
    if (!source) throw new Error("Expected Maya's shared source.");
    const service = createSharedSourceService({
      database: connection.database,
      fixtureNamespace,
      now: () => now,
    });
    return { harness, source, service, fixtureNamespace };
  }

  it("matches the original correction without writing and rejects altered payload or another actor", async () => {
    const { harness, source, service, fixtureNamespace } = await setup();
    const input = {
      action: "correct" as const,
      exactText: "A fictional correction to the shared perspective.",
      claimType: "perspective" as const,
      expectedClaimVersion: source.sourceVersion,
      expectedSourceCapsuleVersion: source.sourceCapsuleVersion,
      expectedRoomVersion: harness.generated.result.roomVersion,
      idempotencyKey: `source-receipt-${randomUUID()}`,
    };
    const changed = await service.change(
      harness.maya.id,
      harness.caseId,
      source.claimId,
      input,
    );
    const counts = async () => {
      const [
        receipts,
        transitions,
        events,
        messages,
        claims,
        frames,
        interventions,
      ] = await Promise.all([
        connection.database
          .select({ id: operationReceipts.id })
          .from(operationReceipts)
          .where(eq(operationReceipts.fixtureNamespace, fixtureNamespace)),
        connection.database
          .select({ id: sharedClaimTransitions.operationId })
          .from(sharedClaimTransitions)
          .where(eq(sharedClaimTransitions.fixtureNamespace, fixtureNamespace)),
        connection.database
          .select({ id: roomDomainEvents.id })
          .from(roomDomainEvents)
          .where(eq(roomDomainEvents.fixtureNamespace, fixtureNamespace)),
        connection.database
          .select({ id: roomMessages.id })
          .from(roomMessages)
          .where(eq(roomMessages.fixtureNamespace, fixtureNamespace)),
        connection.database
          .select({ id: sharedClaimVersions.claimId })
          .from(sharedClaimVersions)
          .where(eq(sharedClaimVersions.fixtureNamespace, fixtureNamespace)),
        connection.database
          .select({ id: sharedFrames.id })
          .from(sharedFrames)
          .where(eq(sharedFrames.fixtureNamespace, fixtureNamespace)),
        connection.database
          .select({ id: aiInterventions.id })
          .from(aiInterventions)
          .where(eq(aiInterventions.fixtureNamespace, fixtureNamespace)),
      ]);
      return [
        receipts.length,
        transitions.length,
        events.length,
        messages.length,
        claims.length,
        frames.length,
        interventions.length,
      ];
    };
    const before = await counts();
    const result = await service.readChangeReceipt(
      harness.maya.id,
      harness.caseId,
      source.claimId,
      input,
    );
    expect(result).toEqual({
      state: "matched",
      change: changed.change,
      receipt: {
        operationId: changed.receipt.operationId,
        commandType: "shared_source.change",
        targetId: source.claimId,
        resultingVersion: changed.receipt.resultingVersion,
        committedAt: changed.receipt.committedAt,
      },
    });
    expect(JSON.stringify(result)).not.toContain(input.exactText);
    expect(JSON.stringify(result)).not.toContain(input.idempotencyKey);
    expect(await counts()).toEqual(before);
    await expect(
      service.readChangeReceipt(
        harness.maya.id,
        harness.caseId,
        source.claimId,
        { ...input, exactText: "A different correction." },
      ),
    ).rejects.toMatchObject({ code: "duplicate_mismatch" });
    await expect(
      service.readChangeReceipt(
        harness.maya.id,
        harness.caseId,
        source.claimId,
        { ...input, expectedRoomVersion: input.expectedRoomVersion + 1 },
      ),
    ).rejects.toMatchObject({ code: "duplicate_mismatch" });
    await expect(
      service.readChangeReceipt(
        harness.maya.id,
        harness.caseId,
        source.claimId,
        { ...input, idempotencyKey: `unknown-${randomUUID()}` },
      ),
    ).resolves.toEqual({ state: "not_observed" });
    await expect(
      service.readChangeReceipt(
        harness.daniel.id,
        harness.caseId,
        source.claimId,
        input,
      ),
    ).rejects.toMatchObject({ code: "not_found" });
    await expect(
      service.readChangeReceipt(
        harness.daniel.id,
        harness.caseId,
        source.claimId,
        { ...input, idempotencyKey: `unknown-${randomUUID()}` },
      ),
    ).rejects.toMatchObject({ code: "not_found" });
    await expect(
      service.readChangeReceipt(
        randomUUID(),
        harness.caseId,
        source.claimId,
        input,
      ),
    ).rejects.toMatchObject({ code: "not_found" });
    await expect(
      service.readChangeReceipt(
        harness.maya.id,
        randomUUID(),
        source.claimId,
        input,
      ),
    ).rejects.toMatchObject({ code: "not_found" });
    await expect(
      service.readChangeReceipt(
        harness.maya.id,
        harness.caseId,
        randomUUID(),
        input,
      ),
    ).rejects.toMatchObject({ code: "not_found" });
    const isolated = createSharedSourceService({
      database: connection.database,
      fixtureNamespace: `${fixtureNamespace}-other`,
    });
    await expect(
      isolated.readChangeReceipt(
        harness.maya.id,
        harness.caseId,
        source.claimId,
        input,
      ),
    ).rejects.toMatchObject({ code: "not_found" });
  });

  it("matches withdrawal and never treats an absent key as proof of non-commit", async () => {
    const { harness, source, service } = await setup();
    const input = {
      action: "withdraw" as const,
      expectedClaimVersion: source.sourceVersion,
      expectedSourceCapsuleVersion: source.sourceCapsuleVersion,
      expectedRoomVersion: harness.generated.result.roomVersion,
      idempotencyKey: `source-withdraw-${randomUUID()}`,
    };
    await expect(
      service.readChangeReceipt(
        harness.maya.id,
        harness.caseId,
        source.claimId,
        input,
      ),
    ).resolves.toEqual({ state: "not_observed" });
    const changed = await service.change(
      harness.maya.id,
      harness.caseId,
      source.claimId,
      input,
    );
    await expect(
      service.readChangeReceipt(
        harness.maya.id,
        harness.caseId,
        source.claimId,
        input,
      ),
    ).resolves.toMatchObject({
      state: "matched",
      change: {
        action: "withdrawn",
        roomVersion: changed.change.roomVersion,
        operationId: changed.change.operationId,
      },
      receipt: { targetId: source.claimId },
    });
  });

  it("does not observe an in-flight transaction until the source change commits", async () => {
    const { harness, source, service, fixtureNamespace } = await setup();
    const input = {
      action: "correct" as const,
      exactText: "A fictional correction held until transaction commit.",
      claimType: "perspective" as const,
      expectedClaimVersion: source.sourceVersion,
      expectedSourceCapsuleVersion: source.sourceCapsuleVersion,
      expectedRoomVersion: harness.generated.result.roomVersion,
      idempotencyKey: `source-held-${randomUUID()}`,
    };
    let releaseCommit = () => {};
    let signalWrite = () => {};
    const commitGate = new Promise<void>((resolve) => {
      releaseCommit = resolve;
    });
    const written = new Promise<void>((resolve) => {
      signalWrite = resolve;
    });
    const pending = connection.database.transaction(async (transaction) => {
      const writer = createSharedSourceService({
        database: transaction as unknown as EmorapyDatabase,
        fixtureNamespace,
        now: () => now,
      });
      const changed = await writer.change(
        harness.maya.id,
        harness.caseId,
        source.claimId,
        input,
      );
      signalWrite();
      await commitGate;
      return changed;
    });
    try {
      await Promise.race([
        written,
        pending.then(() => {
          throw new Error("The writer committed before the query.");
        }),
      ]);
      await expect(
        service.readChangeReceipt(
          harness.maya.id,
          harness.caseId,
          source.claimId,
          input,
        ),
      ).resolves.toEqual({ state: "not_observed" });
    } finally {
      releaseCommit();
    }
    const changed = await pending;
    await expect(
      service.readChangeReceipt(
        harness.maya.id,
        harness.caseId,
        source.claimId,
        input,
      ),
    ).resolves.toMatchObject({
      state: "matched",
      change: {
        operationId: changed.change.operationId,
        roomVersion: changed.change.roomVersion,
      },
    });
  });
});
