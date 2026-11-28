import { createHash } from "node:crypto";

import { and, eq, sql } from "drizzle-orm";

import type { EmorapyDatabase } from "@/server/data/database";
import {
  operationReceipts,
  repairCases,
  roomDomainEvents,
} from "@/server/data/schema";
import { lockRelationshipAuthorityForCaseUsing } from "@/server/domain/relationship/relationship-authority-lock";
import { authorizeRoomUsing } from "@/server/domain/room/room-service";
import { ApplicationError } from "@/shared/contracts/application-error";

export type PerspectiveExchangeTransaction = Parameters<
  Parameters<EmorapyDatabase["transaction"]>[0]
>[0];
export type PerspectiveExchangeDatabase =
  EmorapyDatabase | PerspectiveExchangeTransaction;

export type CommandReceipt = Readonly<{
  operationId: string;
  commandType: string;
  targetId: string;
  resultingVersion: number;
  idempotencyStatus: "created" | "replayed";
  committedAt: string;
}>;

export function perspectiveExchangeFingerprint(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export async function replayPerspectiveExchangeReceiptUsing(
  database: PerspectiveExchangeDatabase,
  fixtureNamespace: string,
  actorUserId: string,
  caseId: string,
  commandType: string,
  idempotencyKey: string,
  requestFingerprint: string,
): Promise<CommandReceipt | null> {
  const [receipt] = await database
    .select()
    .from(operationReceipts)
    .where(
      and(
        eq(operationReceipts.fixtureNamespace, fixtureNamespace),
        eq(operationReceipts.actorUserId, actorUserId),
        eq(operationReceipts.commandType, commandType),
        eq(operationReceipts.idempotencyKey, idempotencyKey),
      ),
    )
    .limit(1);
  if (!receipt) return null;
  await authorizeRoomUsing(database, fixtureNamespace, actorUserId, caseId);
  if (receipt.requestFingerprint !== requestFingerprint) {
    throw new ApplicationError("duplicate_mismatch");
  }
  return {
    operationId: receipt.id,
    commandType: receipt.commandType,
    targetId: receipt.targetId,
    resultingVersion: receipt.resultingVersion,
    idempotencyStatus: "replayed",
    committedAt: receipt.committedAt.toISOString(),
  };
}

export async function lockPerspectiveExchangeCaseUsing(
  database: PerspectiveExchangeTransaction,
  fixtureNamespace: string,
  caseId: string,
) {
  await lockRelationshipAuthorityForCaseUsing(
    database,
    fixtureNamespace,
    caseId,
  );
  await database.execute(sql`
    select id
    from repair_cases
    where id = ${caseId}
      and fixture_namespace = ${fixtureNamespace}
    for update
  `);
}

export async function publishPerspectiveExchangeChangeUsing(
  database: PerspectiveExchangeTransaction,
  input: Readonly<{
    fixtureNamespace: string;
    caseId: string;
    expectedRoomVersion: number;
    protocolModuleId: string;
    eventId: string;
    changedAt: Date;
  }>,
) {
  const nextRoomVersion = input.expectedRoomVersion + 1;
  const changed = await database
    .update(repairCases)
    .set({ version: nextRoomVersion, updatedAt: input.changedAt })
    .where(
      and(
        eq(repairCases.id, input.caseId),
        eq(repairCases.version, input.expectedRoomVersion),
        eq(repairCases.status, "room_active"),
        eq(repairCases.fixtureNamespace, input.fixtureNamespace),
      ),
    )
    .returning({ id: repairCases.id });
  if (changed.length !== 1) {
    throw new ApplicationError("stale_version", {
      currentVersion: input.expectedRoomVersion,
      currentState: "room_authority",
    });
  }
  await database.insert(roomDomainEvents).values({
    id: input.eventId,
    caseId: input.caseId,
    protocolModuleId: input.protocolModuleId,
    eventType: "room_module.changed",
    roomVersion: nextRoomVersion,
    createdAt: input.changedAt,
    fixtureNamespace: input.fixtureNamespace,
  });
  return nextRoomVersion;
}
