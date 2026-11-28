import { and, asc, eq } from "drizzle-orm";

import type { EmorapyDatabase } from "@/server/data/database";
import {
  privateContextSegments,
  privateMessages,
  privateModelRuns,
  privateThreadContextAuthorities,
  privateThreads,
} from "@/server/data/schema";
import { ApplicationError } from "@/shared/contracts/application-error";

import {
  effectivePrivateMessageFutureUse,
  privateContextAuthorityContractVersion,
  PrivateContextAuthorityReconciliationError,
  privateContextSegmentDigest,
  reconcilePrivateContextAuthority,
  type PrivateContextAuthorityReadModel,
  type PrivateContextAuthorityReconciliationResult,
} from "./private-context-authority";

export type PrivateContextAuthorityDatabase =
  | EmorapyDatabase
  | Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];

export type PrivateContextAuthorityReadInput = Readonly<{
  fixtureNamespace: string;
  ownerUserId: string;
  threadId: string;
}>;

function isoString(value: Date) {
  return value.toISOString();
}

export async function loadPrivateContextAuthorityUsing(
  database: PrivateContextAuthorityDatabase,
  input: PrivateContextAuthorityReadInput,
): Promise<PrivateContextAuthorityReadModel> {
  const [thread] = await database
    .select({
      id: privateThreads.id,
      ownerUserId: privateThreads.ownerUserId,
      status: privateThreads.status,
      version: privateThreads.version,
      fixtureNamespace: privateThreads.fixtureNamespace,
    })
    .from(privateThreads)
    .where(
      and(
        eq(privateThreads.id, input.threadId),
        eq(privateThreads.ownerUserId, input.ownerUserId),
        eq(privateThreads.fixtureNamespace, input.fixtureNamespace),
      ),
    )
    .limit(1);

  if (!thread) throw new ApplicationError("not_found");

  const authorityRows = await database
    .select({
      threadId: privateThreadContextAuthorities.threadId,
      ownerUserId: privateThreadContextAuthorities.ownerUserId,
      currentContextSegmentId:
        privateThreadContextAuthorities.currentContextSegmentId,
      continuityEpoch: privateThreadContextAuthorities.continuityEpoch,
      eligibilityEpoch: privateThreadContextAuthorities.eligibilityEpoch,
      lastTriggerOrdinal: privateThreadContextAuthorities.lastTriggerOrdinal,
      authorityVersion: privateThreadContextAuthorities.authorityVersion,
      lifecycleVersion: privateThreadContextAuthorities.lifecycleVersion,
      correctionVersion: privateThreadContextAuthorities.correctionVersion,
      safetyVersion: privateThreadContextAuthorities.safetyVersion,
      contextMode: privateThreadContextAuthorities.contextMode,
      contextModeVersion: privateThreadContextAuthorities.contextModeVersion,
      provenance: privateThreadContextAuthorities.provenance,
      createdAt: privateThreadContextAuthorities.createdAt,
      updatedAt: privateThreadContextAuthorities.updatedAt,
      fixtureNamespace: privateThreadContextAuthorities.fixtureNamespace,
    })
    .from(privateThreadContextAuthorities)
    .where(
      and(
        eq(privateThreadContextAuthorities.threadId, input.threadId),
        eq(privateThreadContextAuthorities.ownerUserId, input.ownerUserId),
        eq(
          privateThreadContextAuthorities.fixtureNamespace,
          input.fixtureNamespace,
        ),
      ),
    )
    .limit(1);
  const segmentRows = await database
    .select({
      id: privateContextSegments.id,
      threadId: privateContextSegments.threadId,
      ownerUserId: privateContextSegments.ownerUserId,
      segmentOrdinal: privateContextSegments.segmentOrdinal,
      provenance: privateContextSegments.provenance,
      createdAt: privateContextSegments.createdAt,
      fixtureNamespace: privateContextSegments.fixtureNamespace,
    })
    .from(privateContextSegments)
    .where(
      and(
        eq(privateContextSegments.threadId, input.threadId),
        eq(privateContextSegments.ownerUserId, input.ownerUserId),
        eq(privateContextSegments.fixtureNamespace, input.fixtureNamespace),
      ),
    )
    .orderBy(
      asc(privateContextSegments.segmentOrdinal),
      asc(privateContextSegments.id),
    );
  const messageRows = await database
    .select({
      id: privateMessages.id,
      threadId: privateMessages.threadId,
      ownerUserId: privateMessages.ownerUserId,
      authorType: privateMessages.authorType,
      status: privateMessages.status,
      version: privateMessages.version,
      threadSequence: privateMessages.threadSequence,
      modelRunId: privateMessages.modelRunId,
      contextSegmentId: privateMessages.contextSegmentId,
      continuityEpoch: privateMessages.continuityEpoch,
      triggerOrdinal: privateMessages.triggerOrdinal,
      replyToTriggerOrdinal: privateMessages.replyToTriggerOrdinal,
      futureModelUseState: privateMessages.futureModelUseState,
      futureModelUseVersion: privateMessages.futureModelUseVersion,
      contextAuthorityProvenance: privateMessages.contextAuthorityProvenance,
      contextAuthorityRecordedAt: privateMessages.contextAuthorityRecordedAt,
      fixtureNamespace: privateMessages.fixtureNamespace,
    })
    .from(privateMessages)
    .where(
      and(
        eq(privateMessages.threadId, input.threadId),
        eq(privateMessages.ownerUserId, input.ownerUserId),
        eq(privateMessages.fixtureNamespace, input.fixtureNamespace),
      ),
    )
    .orderBy(asc(privateMessages.threadSequence), asc(privateMessages.id));
  const modelRunRows = await database
    .select({
      runId: privateModelRuns.id,
      threadId: privateModelRuns.threadId,
      ownerUserId: privateModelRuns.ownerUserId,
      sourceMessageId: privateModelRuns.sourceMessageId,
      status: privateModelRuns.status,
      fixtureNamespace: privateModelRuns.fixtureNamespace,
    })
    .from(privateModelRuns)
    .where(
      and(
        eq(privateModelRuns.threadId, input.threadId),
        eq(privateModelRuns.ownerUserId, input.ownerUserId),
        eq(privateModelRuns.fixtureNamespace, input.fixtureNamespace),
      ),
    )
    .orderBy(asc(privateModelRuns.createdAt), asc(privateModelRuns.id));

  const [authorityRow] = authorityRows;
  if (!authorityRow) throw new ApplicationError("not_found");

  const authority = {
    ...authorityRow,
    createdAt: isoString(authorityRow.createdAt),
    updatedAt: isoString(authorityRow.updatedAt),
  };
  const segments = segmentRows.map((row) => {
    const segment = {
      ...row,
      createdAt: isoString(row.createdAt),
    };
    return {
      ...segment,
      contextSegmentDigest: privateContextSegmentDigest(segment),
    };
  });
  const currentSegment = segments.find(
    (segment) => segment.id === authority.currentContextSegmentId,
  );
  if (!currentSegment) {
    throw new PrivateContextAuthorityReconciliationError(
      "current_segment_missing",
    );
  }

  const messages = messageRows.map((row) => {
    const message = {
      ...row,
      contextAuthorityRecordedAt: isoString(row.contextAuthorityRecordedAt),
    };
    return {
      ...message,
      effectiveFutureUse: effectivePrivateMessageFutureUse(
        thread,
        authority,
        message,
      ),
    };
  });

  return {
    contractVersion: privateContextAuthorityContractVersion,
    thread,
    authority,
    currentSegment,
    segments,
    messages,
    modelRunSourceBindings: modelRunRows,
  };
}

export async function readPrivateContextAuthorityUsing(
  database: EmorapyDatabase,
  input: PrivateContextAuthorityReadInput,
): Promise<PrivateContextAuthorityReadModel> {
  return database.transaction(
    async (transaction) => {
      const model = await loadPrivateContextAuthorityUsing(transaction, input);
      reconcilePrivateContextAuthority(model);
      return model;
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}

export async function reconcilePersistedPrivateContextAuthorityUsing(
  database: EmorapyDatabase,
  input: PrivateContextAuthorityReadInput,
): Promise<PrivateContextAuthorityReconciliationResult> {
  return database.transaction(
    async (transaction) => {
      const model = await loadPrivateContextAuthorityUsing(transaction, input);
      return reconcilePrivateContextAuthority(model);
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}
