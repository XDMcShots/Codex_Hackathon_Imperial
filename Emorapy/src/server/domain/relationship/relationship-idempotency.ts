import { and, eq } from "drizzle-orm";

import { operationReceipts } from "@/server/data/schema";
import type {
  RelationshipCommandResult,
  RelationshipDatabase,
  RelationshipServiceRuntime,
} from "@/server/domain/relationship/relationship-contracts";
import { readProposalUsing } from "@/server/domain/relationship/relationship-read-model";
import { ApplicationError } from "@/shared/contracts/application-error";

export const createRelationshipProposalCommandType =
  "relationship.proposal.create";
export const editRelationshipProposalCommandType = "relationship.proposal.edit";

export async function replayRelationshipReceipt(
  runtime: RelationshipServiceRuntime,
  database: RelationshipDatabase,
  actorUserId: string,
  commandType: string,
  idempotencyKey: string,
  fingerprint: string,
): Promise<RelationshipCommandResult | null> {
  const [receipt] = await database
    .select()
    .from(operationReceipts)
    .where(
      and(
        eq(operationReceipts.fixtureNamespace, runtime.fixtureNamespace),
        eq(operationReceipts.actorUserId, actorUserId),
        eq(operationReceipts.commandType, commandType),
        eq(operationReceipts.idempotencyKey, idempotencyKey),
      ),
    )
    .limit(1);

  if (!receipt) {
    return null;
  }

  if (receipt.requestFingerprint !== fingerprint) {
    throw new ApplicationError("duplicate_mismatch");
  }

  return {
    proposal: await readProposalUsing(
      runtime,
      database,
      actorUserId,
      receipt.targetId,
    ),
    receipt: {
      operationId: receipt.id,
      commandType: receipt.commandType,
      targetId: receipt.targetId,
      resultingVersion: receipt.resultingVersion,
      idempotencyStatus: "replayed",
      committedAt: receipt.committedAt.toISOString(),
    },
  };
}
