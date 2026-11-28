import { and, eq, inArray } from "drizzle-orm";

import { projectSharedExactLongHistoryCandidateToModelTaskRequest } from "@/server/ai/contracts/model-input-vnext-shared-long-history-runtime-projection";
import type { SharedExactLongHistorySelectorBackedCandidate } from "@/server/ai/contracts/model-input-vnext-shared-long-history-candidate";
import { sha256Utf8 } from "@/server/ai/contracts/model-input-vnext-primitives";
import type { EmorapyDatabase } from "@/server/data/database";
import { roomMessages } from "@/server/data/schema";
import { sharedAiSourceTimeSourceSetDigest } from "@/server/domain/room/shared-ai-source-time-authority";
import { ApplicationError } from "@/shared/contracts/application-error";

type SharedExactRuntimeTransaction = Parameters<
  Parameters<EmorapyDatabase["transaction"]>[0]
>[0];

export type SharedExactLongHistoryPreparationSelector = Readonly<{
  selectWithin: (
    transaction: SharedExactRuntimeTransaction,
    actorUserId: string,
    caseId: string,
    input: {
      operationId: string;
      currentMessageId: string;
      requiredMessageIds?: string[];
    },
    currentTime?: Date,
  ) => Promise<SharedExactLongHistorySelectorBackedCandidate>;
}>;

function messageIdFromSourceId(sourceId: string) {
  const match = /^message:([0-9a-f-]{36}):v([1-9][0-9]*)$/i.exec(sourceId);
  return match?.[1] ?? null;
}

export async function prepareSharedExactLongHistoryRuntimeUsing(
  transaction: SharedExactRuntimeTransaction,
  input: Readonly<{
    fixtureNamespace: string;
    actorUserId: string;
    caseId: string;
    roomId: string;
    operationId: string;
    currentMessageId: string;
    charterMode: "mention" | "guide";
    currentTime: Date;
    selector: SharedExactLongHistoryPreparationSelector;
  }>,
) {
  const candidate = await input.selector.selectWithin(
    transaction,
    input.actorUserId,
    input.caseId,
    {
      operationId: input.operationId,
      currentMessageId: input.currentMessageId,
      requiredMessageIds: [],
    },
    input.currentTime,
  );
  const projection = projectSharedExactLongHistoryCandidateToModelTaskRequest(
    candidate,
    {
      caseId: input.caseId,
      charterMode: input.charterMode,
    },
  );
  const materialized = await materializeSharedExactLongHistoryCandidateUsing(
    transaction,
    {
      fixtureNamespace: input.fixtureNamespace,
      caseId: input.caseId,
      roomId: input.roomId,
      candidate,
    },
  );
  return {
    compiled: {
      manifestHash: projection.projectionDigest,
      items: materialized.items,
      request: projection.request,
    },
    sourceTimeSourceSetDigest: materialized.sourceTimeSourceSetDigest,
    omittedSourceCount: candidate.selectionReceipt.omittedSourceCount,
    longHistoryCandidate: candidate,
  };
}

export async function materializeSharedExactLongHistoryCandidateUsing(
  transaction: SharedExactRuntimeTransaction,
  input: Readonly<{
    fixtureNamespace: string;
    caseId: string;
    roomId: string;
    candidate: SharedExactLongHistorySelectorBackedCandidate;
  }>,
) {
  const messageIds = input.candidate.sources.map((source) =>
    messageIdFromSourceId(source.sourceId),
  );
  if (messageIds.some((messageId) => messageId === null)) {
    throw new ApplicationError("consent_required", {
      currentState: "shared_exact_candidate_identity_invalid",
    });
  }
  const messages = await transaction
    .select({
      messageId: roomMessages.id,
      messageVersion: roomMessages.version,
      messageSequence: roomMessages.messageSequence,
      authorType: roomMessages.authorType,
      authorUserId: roomMessages.authorUserId,
      exactText: roomMessages.displayContent,
      sourceAuthorFutureUseVersion: roomMessages.sourceAuthorFutureUseVersion,
    })
    .from(roomMessages)
    .where(
      and(
        eq(roomMessages.fixtureNamespace, input.fixtureNamespace),
        eq(roomMessages.caseId, input.caseId),
        eq(roomMessages.roomId, input.roomId),
        inArray(roomMessages.id, messageIds as string[]),
      ),
    );
  const messagesById = new Map(
    messages.map((message) => [message.messageId, message]),
  );
  const ordered = input.candidate.sources.map((source, ordinal) => {
    const messageId = messageIdFromSourceId(source.sourceId)!;
    const message = messagesById.get(messageId);
    if (
      !message ||
      message.authorType !== "human" ||
      message.authorUserId === null ||
      message.messageSequence === null ||
      message.messageVersion !== source.sourceVersion ||
      message.messageSequence !== source.messageSequence ||
      message.exactText !== source.text ||
      sha256Utf8(message.exactText) !== source.contentHash
    ) {
      throw new ApplicationError("consent_required", {
        currentState: "shared_exact_candidate_source_drifted",
      });
    }
    return {
      manifestItem: {
        subjectType: "room_message" as const,
        ordinal,
        sourceId: source.sourceId,
        sourceVersion: source.sourceVersion,
        sourceUserId: message.authorUserId,
        roomMessageId: message.messageId,
        authority: "shared_human_message" as const,
        contentHash: source.contentHash,
      },
      digestMessage: {
        messageId: message.messageId,
        messageVersion: message.messageVersion,
        sourceAuthorFutureUseVersion: message.sourceAuthorFutureUseVersion,
      },
    };
  });
  return {
    items: ordered.map(({ manifestItem }) => manifestItem),
    sourceTimeSourceSetDigest: sharedAiSourceTimeSourceSetDigest(
      ordered.map(({ digestMessage }) => digestMessage),
    ),
  };
}
