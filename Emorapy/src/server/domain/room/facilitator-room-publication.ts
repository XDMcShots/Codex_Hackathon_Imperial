import { and, eq } from "drizzle-orm";

import {
  aiInterventions,
  repairCases,
  roomDomainEvents,
  roomMessages,
} from "@/server/data/schema";
import type { EmorapyDatabase } from "@/server/data/database";
import type { deriveRoomMessageSourceTime } from "@/server/domain/room/shared-ai-source-time-authority";
import { ApplicationError } from "@/shared/contracts/application-error";

type SourceTimeWrite = ReturnType<typeof deriveRoomMessageSourceTime>;
type RoomPublicationTransaction = Parameters<
  Parameters<EmorapyDatabase["transaction"]>[0]
>[0];

type ExecutionResult =
  | Readonly<{
      executionKind: "single_model";
      returnedModel: string;
      latencyMs: number;
    }>
  | Readonly<{
      executionKind: "living_memory_two_stage";
      returnedModel: null;
      latencyMs: null;
    }>
  | Readonly<{
      executionKind: "conversation_runtime";
      returnedModel: null;
      latencyMs: null;
    }>;

export async function publishFacilitatorRoomMessageUsing(
  transaction: RoomPublicationTransaction,
  input: Readonly<{
    fixtureNamespace: string;
    caseId: string;
    roomId: string;
    operationId: string;
    expectedCaseVersion: number;
    displayMessageId: string;
    eventId: string;
    displayContent: string;
    output: Record<string, unknown>;
    sourceTime: SourceTimeWrite;
    producingModelCompatibilityDigest: string;
    changedAt: Date;
    execution: ExecutionResult;
  }>,
) {
  const nextRoomVersion = input.expectedCaseVersion + 1;
  const [message] = await transaction
    .insert(roomMessages)
    .values({
      id: input.displayMessageId,
      caseId: input.caseId,
      authorType: "shared_facilitator",
      authorUserId: null,
      messageType: "facilitator_intervention",
      displayContent: input.displayContent,
      clientMessageId: null,
      roomVersion: nextRoomVersion,
      status: "saved",
      version: 1,
      createdAt: input.changedAt,
      ...input.sourceTime,
      producingModelCompatibilityDigest:
        input.producingModelCompatibilityDigest,
      sourceTimeMigratedAt: input.changedAt,
      fixtureNamespace: input.fixtureNamespace,
    })
    .returning({
      roomId: roomMessages.roomId,
      messageSequence: roomMessages.messageSequence,
    });
  if (message?.roomId !== input.roomId || message.messageSequence === null) {
    throw new ApplicationError("internal_failure");
  }

  const [claimedOperation] = await transaction
    .update(aiInterventions)
    .set({
      output: input.output,
      status: "displayed",
      returnedModel: input.execution.returnedModel,
      latencyMs: input.execution.latencyMs,
      displayMessageId: input.displayMessageId,
      completedAt: input.changedAt,
    })
    .where(
      and(
        eq(aiInterventions.id, input.operationId),
        eq(aiInterventions.executionKind, input.execution.executionKind),
        eq(aiInterventions.status, "pending"),
        eq(aiInterventions.fixtureNamespace, input.fixtureNamespace),
      ),
    )
    .returning({ id: aiInterventions.id });
  if (!claimedOperation) throw new ApplicationError("retryable_failure");

  const [advancedCase] = await transaction
    .update(repairCases)
    .set({ version: nextRoomVersion, updatedAt: input.changedAt })
    .where(
      and(
        eq(repairCases.id, input.caseId),
        eq(repairCases.version, input.expectedCaseVersion),
        eq(repairCases.status, "room_active"),
        eq(repairCases.fixtureNamespace, input.fixtureNamespace),
      ),
    )
    .returning({ id: repairCases.id });
  if (!advancedCase) throw new ApplicationError("retryable_failure");

  await transaction.insert(roomDomainEvents).values({
    id: input.eventId,
    caseId: input.caseId,
    messageId: input.displayMessageId,
    eventType: "room_message.saved",
    roomVersion: nextRoomVersion,
    createdAt: input.changedAt,
    fixtureNamespace: input.fixtureNamespace,
  });

  return Object.freeze({
    roomVersion: nextRoomVersion,
    messageSequence: message.messageSequence,
  });
}
