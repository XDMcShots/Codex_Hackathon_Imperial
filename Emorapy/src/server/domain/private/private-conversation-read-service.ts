import { and, asc, desc, eq, inArray, lt, lte, or, sql } from "drizzle-orm";

import type { EmorapyDatabase } from "@/server/data/database";
import { isRetryableModelTaskFailure } from "@/server/ai/contracts/model-task-failure";
import {
  privateMemoryItems,
  privateMemoryItemVersions,
  privateModelMemoryDependencies,
} from "@/server/data/schema/memory";
import {
  privateMessages,
  privateModelRuns,
  privateThreadContextAuthorities,
  privateThreads,
} from "@/server/data/schema/private";
import {
  decodePrivateRunHistoryCursor,
  decodePrivateThreadListCursor,
  decodePrivateTranscriptCursor,
  encodePrivateRunHistoryCursor,
  encodePrivateThreadListCursor,
  encodePrivateTranscriptCursor,
} from "@/server/domain/private/private-conversation-read-cursor";
import { privateConversationRunSafetyPrecedence } from "@/server/domain/private/private-conversation-run-order";
import { hasVisiblePrivateReply } from "@/server/domain/private/private-conversation-recovery-read";
import type { LocalInterviewAccess } from "@/server/domain/private/interview/personal-interview-policy";
import { isPersonalInterviewRequest } from "@/server/domain/private/interview/personal-interview-request";
import { readCurrentPersonalReplyUsing } from "@/server/domain/private/private-current-personal-reply";
import { readPersonalTodoActionUsing } from "@/server/domain/private/private-personal-chat-todo";
import { ApplicationError } from "@/shared/contracts/application-error";
import { isAmbiguousPrivateConversationFailure } from "@/shared/contracts/private-conversation";
import type {
  PrivateModelRunReadModel,
  PrivateRunHistoryReadModel,
  PrivateThreadListReadModel,
  PrivateThreadReadModel,
} from "@/shared/contracts/private-conversation";

const threadPageSize = 20;
const transcriptPageSize = 50;
const runPageSize = 20;
const conversationalPrivateTaskIds = [
  "AI-PRI-CONVERSE-001",
  "AI-PRI-REFLECT-001",
] as const;

type Options = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  cursorSecret: string;
  privateLifecycleEnabled: boolean;
  personalInterviewActionAccess?: LocalInterviewAccess | null;
}>;

type PrivateReadTransaction = Parameters<
  Parameters<EmorapyDatabase["transaction"]>[0]
>[0];

function retryableFailure(failureKind: string | null, startedAt: Date | null) {
  return (
    (failureKind === "pending_execution" && startedAt === null) ||
    isRetryableModelTaskFailure(failureKind)
  );
}

function assertValidDate(value: string) {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw new ApplicationError("invalid_request");
  }
  return parsed;
}

export function createPrivateConversationReadService(options: Options) {
  async function readThreadScope(
    database: PrivateReadTransaction,
    ownerUserId: string,
    threadId: string,
  ) {
    const [scope] = await database
      .select({
        id: privateThreads.id,
        purpose: privateThreads.purpose,
        status: privateThreads.status,
        version: privateThreads.version,
        continuityEpoch: privateThreadContextAuthorities.continuityEpoch,
        eligibilityEpoch: privateThreadContextAuthorities.eligibilityEpoch,
        lifecycleVersion: privateThreadContextAuthorities.lifecycleVersion,
        currentContextSegmentId:
          privateThreadContextAuthorities.currentContextSegmentId,
        contextMode: privateThreadContextAuthorities.contextMode,
        contextModeVersion: privateThreadContextAuthorities.contextModeVersion,
      })
      .from(privateThreads)
      .innerJoin(
        privateThreadContextAuthorities,
        and(
          eq(privateThreadContextAuthorities.threadId, privateThreads.id),
          eq(
            privateThreadContextAuthorities.ownerUserId,
            privateThreads.ownerUserId,
          ),
          eq(
            privateThreadContextAuthorities.fixtureNamespace,
            privateThreads.fixtureNamespace,
          ),
        ),
      )
      .where(
        and(
          eq(privateThreads.id, threadId),
          eq(privateThreads.ownerUserId, ownerUserId),
          eq(privateThreads.fixtureNamespace, options.fixtureNamespace),
        ),
      )
      .limit(1);

    if (!scope) throw new ApplicationError("not_found");
    return scope;
  }

  async function listThreads(
    ownerUserId: string,
    status: "active" | "archived" | "all",
    cursor?: string,
  ): Promise<PrivateThreadListReadModel> {
    return options.database.transaction(
      async (transaction) => {
        const position = cursor
          ? decodePrivateThreadListCursor(
              options.cursorSecret,
              ownerUserId,
              cursor,
            )
          : null;
        if (position && position.status !== status) {
          throw new ApplicationError("forbidden");
        }

        const [currentBoundary] = position
          ? []
          : await transaction
              .select({
                asOf: sql<
                  string | null
                >`max(${privateThreads.updatedAt})::text`,
              })
              .from(privateThreads)
              .where(
                and(
                  eq(privateThreads.fixtureNamespace, options.fixtureNamespace),
                  eq(privateThreads.ownerUserId, ownerUserId),
                  status === "all"
                    ? undefined
                    : eq(privateThreads.status, status),
                ),
              );
        const asOf = position
          ? assertValidDate(position.asOf)
          : currentBoundary?.asOf
            ? assertValidDate(currentBoundary.asOf)
            : null;
        if (!asOf) return { threads: [], olderCursor: null };
        const boundaryUpdatedAt = position
          ? assertValidDate(position.boundaryUpdatedAt)
          : null;
        if (position && boundaryUpdatedAt) {
          const [boundary] = await transaction
            .select({ id: privateThreads.id })
            .from(privateThreads)
            .where(
              and(
                eq(privateThreads.id, position.boundaryThreadId),
                eq(privateThreads.fixtureNamespace, options.fixtureNamespace),
                eq(privateThreads.ownerUserId, ownerUserId),
                eq(privateThreads.updatedAt, boundaryUpdatedAt),
                status === "all"
                  ? undefined
                  : eq(privateThreads.status, status),
              ),
            )
            .limit(1);
          if (!boundary) throw new ApplicationError("conflict");
        }
        const rows = await transaction
          .select({
            id: privateThreads.id,
            purpose: privateThreads.purpose,
            status: privateThreads.status,
            version: privateThreads.version,
            createdAt: privateThreads.createdAt,
            updatedAt: privateThreads.updatedAt,
          })
          .from(privateThreads)
          .where(
            and(
              eq(privateThreads.fixtureNamespace, options.fixtureNamespace),
              eq(privateThreads.ownerUserId, ownerUserId),
              status === "all" ? undefined : eq(privateThreads.status, status),
              lte(privateThreads.updatedAt, asOf),
              position && boundaryUpdatedAt
                ? or(
                    lt(privateThreads.updatedAt, boundaryUpdatedAt),
                    and(
                      eq(privateThreads.updatedAt, boundaryUpdatedAt),
                      lt(privateThreads.id, position.boundaryThreadId),
                    ),
                  )
                : undefined,
            ),
          )
          .orderBy(desc(privateThreads.updatedAt), desc(privateThreads.id))
          .limit(threadPageSize + 1);

        const visible = rows.slice(0, threadPageSize);
        const oldest = visible.at(-1);
        return {
          threads: visible.map((thread) => ({
            ...thread,
            createdAt: thread.createdAt.toISOString(),
            updatedAt: thread.updatedAt.toISOString(),
          })),
          olderCursor:
            rows.length > threadPageSize && oldest
              ? encodePrivateThreadListCursor(options.cursorSecret, {
                  ownerUserId,
                  status,
                  asOf: asOf.toISOString(),
                  boundaryUpdatedAt: oldest.updatedAt.toISOString(),
                  boundaryThreadId: oldest.id,
                })
              : null,
        };
      },
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );
  }

  async function readTranscriptPage(
    ownerUserId: string,
    threadId: string,
    cursor?: string,
  ): Promise<PrivateThreadReadModel> {
    return options.database.transaction(
      async (transaction) => {
        const thread = await readThreadScope(
          transaction,
          ownerUserId,
          threadId,
        );
        const position = cursor
          ? decodePrivateTranscriptCursor(
              options.cursorSecret,
              ownerUserId,
              threadId,
              cursor,
            )
          : null;
        if (
          position &&
          (position.threadStatus !== thread.status ||
            position.lifecycleVersion !== thread.lifecycleVersion ||
            position.eligibilityEpoch !== thread.eligibilityEpoch)
        ) {
          throw new ApplicationError("conflict");
        }

        if (position) {
          const [boundary] = await transaction
            .select({ id: privateMessages.id })
            .from(privateMessages)
            .where(
              and(
                eq(privateMessages.id, position.boundaryMessageId),
                eq(privateMessages.threadId, threadId),
                eq(privateMessages.ownerUserId, ownerUserId),
                eq(privateMessages.fixtureNamespace, options.fixtureNamespace),
                eq(
                  privateMessages.threadSequence,
                  position.boundaryMessageSequence,
                ),
                eq(privateMessages.status, "committed"),
              ),
            )
            .limit(1);
          if (!boundary) throw new ApplicationError("conflict");
        }

        const [latestMessage] = position
          ? []
          : await transaction
              .select({ sequence: privateMessages.threadSequence })
              .from(privateMessages)
              .where(
                and(
                  eq(privateMessages.threadId, threadId),
                  eq(privateMessages.ownerUserId, ownerUserId),
                  eq(
                    privateMessages.fixtureNamespace,
                    options.fixtureNamespace,
                  ),
                  eq(privateMessages.status, "committed"),
                ),
              )
              .orderBy(desc(privateMessages.threadSequence))
              .limit(1);
        const asOfMessageSequence =
          position?.asOfMessageSequence ?? latestMessage?.sequence ?? null;

        const rows = asOfMessageSequence
          ? await transaction
              .select({
                id: privateMessages.id,
                version: privateMessages.version,
                authorType: privateMessages.authorType,
                content: privateMessages.content,
                personalChatModule: privateMessages.personalChatModule,
                personalTodoAction: privateMessages.personalTodoAction,
                createdAt: privateMessages.createdAt,
                modelRunId: privateMessages.modelRunId,
                threadSequence: privateMessages.threadSequence,
                contextSegmentId: privateMessages.contextSegmentId,
                futureModelUseState: privateMessages.futureModelUseState,
                futureModelUseVersion: privateMessages.futureModelUseVersion,
              })
              .from(privateMessages)
              .where(
                and(
                  eq(privateMessages.threadId, threadId),
                  eq(privateMessages.ownerUserId, ownerUserId),
                  eq(
                    privateMessages.fixtureNamespace,
                    options.fixtureNamespace,
                  ),
                  eq(privateMessages.status, "committed"),
                  lte(privateMessages.threadSequence, asOfMessageSequence),
                  position
                    ? lt(
                        privateMessages.threadSequence,
                        position.boundaryMessageSequence,
                      )
                    : undefined,
                ),
              )
              .orderBy(
                desc(privateMessages.threadSequence),
                desc(privateMessages.id),
              )
              .limit(transcriptPageSize + 1)
          : [];
        const visibleDescending = rows.slice(0, transcriptPageSize);
        const visible = [...visibleDescending].reverse();
        const modelRunIds = visible.flatMap((message) =>
          message.modelRunId ? [message.modelRunId] : [],
        );
        const rememberedContext =
          modelRunIds.length === 0
            ? []
            : await transaction
                .select({
                  runId: privateModelMemoryDependencies.runId,
                  itemId: privateModelMemoryDependencies.itemId,
                  itemVersion: privateModelMemoryDependencies.itemVersion,
                  exactText: privateMemoryItemVersions.exactText,
                  claimType: privateMemoryItemVersions.claimType,
                })
                .from(privateModelMemoryDependencies)
                .innerJoin(
                  privateModelRuns,
                  and(
                    eq(
                      privateModelRuns.id,
                      privateModelMemoryDependencies.runId,
                    ),
                    eq(privateModelRuns.ownerUserId, ownerUserId),
                    eq(privateModelRuns.threadId, threadId),
                    eq(
                      privateModelRuns.fixtureNamespace,
                      options.fixtureNamespace,
                    ),
                  ),
                )
                .innerJoin(
                  privateMemoryItems,
                  and(
                    eq(
                      privateMemoryItems.id,
                      privateModelMemoryDependencies.itemId,
                    ),
                    eq(privateMemoryItems.ownerUserId, ownerUserId),
                    eq(
                      privateMemoryItems.fixtureNamespace,
                      options.fixtureNamespace,
                    ),
                  ),
                )
                .innerJoin(
                  privateMemoryItemVersions,
                  and(
                    eq(
                      privateMemoryItemVersions.itemId,
                      privateModelMemoryDependencies.itemId,
                    ),
                    eq(
                      privateMemoryItemVersions.version,
                      privateModelMemoryDependencies.itemVersion,
                    ),
                  ),
                )
                .where(
                  inArray(privateModelMemoryDependencies.runId, modelRunIds),
                )
                .orderBy(
                  asc(privateModelMemoryDependencies.runId),
                  desc(privateMemoryItems.updatedAt),
                  desc(privateMemoryItems.id),
                );
        const rememberedContextByRun = new Map<
          string,
          typeof rememberedContext
        >();
        for (const item of rememberedContext) {
          const current = rememberedContextByRun.get(item.runId) ?? [];
          current.push(item);
          rememberedContextByRun.set(item.runId, current);
        }

        const selectLatestRun = (conversationSourceId?: string) =>
          transaction
            .select({
              id: privateModelRuns.id,
              sourceMessageId: privateModelRuns.sourceMessageId,
              taskId: privateModelRuns.taskId,
              status: privateModelRuns.status,
              failureKind: privateModelRuns.failureKind,
              startedAt: privateModelRuns.startedAt,
              sourceAuthorType: privateMessages.authorType,
              sourceStatus: privateMessages.status,
              sourceContextSegmentId: privateMessages.contextSegmentId,
              sourceFutureModelUseState: privateMessages.futureModelUseState,
            })
            .from(privateModelRuns)
            .innerJoin(
              privateMessages,
              eq(privateMessages.id, privateModelRuns.sourceMessageId),
            )
            .where(
              and(
                eq(privateModelRuns.threadId, threadId),
                eq(privateModelRuns.ownerUserId, ownerUserId),
                eq(privateModelRuns.fixtureNamespace, options.fixtureNamespace),
                conversationSourceId
                  ? and(
                      eq(privateModelRuns.taskId, "AI-PRI-CONVERSE-001"),
                      eq(
                        privateModelRuns.sourceMessageId,
                        conversationSourceId,
                      ),
                    )
                  : inArray(
                      privateModelRuns.taskId,
                      conversationalPrivateTaskIds,
                    ),
              ),
            )
            .orderBy(
              desc(privateMessages.threadSequence),
              ...(conversationSourceId
                ? [asc(privateConversationRunSafetyPrecedence())]
                : []),
              desc(privateModelRuns.createdAt),
              desc(privateModelRuns.id),
            )
            .limit(1);
        const [[latestRun], [latestHuman]] = await Promise.all([
          selectLatestRun(),
          transaction
            .select({
              id: privateMessages.id,
              continuityEpoch: privateMessages.continuityEpoch,
              triggerOrdinal: privateMessages.triggerOrdinal,
            })
            .from(privateMessages)
            .where(
              and(
                eq(privateMessages.threadId, threadId),
                eq(privateMessages.ownerUserId, ownerUserId),
                eq(privateMessages.fixtureNamespace, options.fixtureNamespace),
                eq(privateMessages.authorType, "human"),
              ),
            )
            .orderBy(
              desc(privateMessages.threadSequence),
              desc(privateMessages.id),
            )
            .limit(1),
        ]);
        const [latestConversation] = latestHuman
          ? await selectLatestRun(latestHuman.id)
          : [];
        const retryHasReply = Boolean(
          latestHuman?.triggerOrdinal !== null &&
          latestHuman?.triggerOrdinal !== undefined &&
          latestConversation &&
          latestConversation.failureKind !== "pending_execution" &&
          isRetryableModelTaskFailure(latestConversation.failureKind) &&
          (await hasVisiblePrivateReply(transaction, {
            fixtureNamespace: options.fixtureNamespace,
            ownerUserId,
            threadId,
            continuityEpoch: latestHuman.continuityEpoch,
            triggerOrdinal: latestHuman.triggerOrdinal,
          })),
        );
        const projectRun = (value: typeof latestRun) =>
          value
            ? (({ startedAt, ...run }) => ({
                ...run,
                taskId: run.taskId as PrivateModelRunReadModel["taskId"],
                ...(run.failureKind === "pending_execution"
                  ? { pendingClaimed: startedAt !== null }
                  : {}),
                retryable:
                  retryableFailure(run.failureKind, startedAt) &&
                  !(
                    run.taskId === "AI-PRI-CONVERSE-001" &&
                    isAmbiguousPrivateConversationFailure(run.failureKind)
                  ) &&
                  (run.taskId !== "AI-PRI-CONVERSE-001" ||
                    run.id === latestConversation?.id) &&
                  !(retryHasReply && run.id === latestConversation?.id) &&
                  thread.status === "active" &&
                  run.sourceAuthorType === "human" &&
                  run.sourceStatus === "committed" &&
                  run.sourceContextSegmentId ===
                    thread.currentContextSegmentId &&
                  run.sourceFutureModelUseState === "eligible",
              }))(value)
            : null;

        const oldest = visible.at(0);
        const latest = position ? undefined : visible.at(-1);
        const todoAction = latest?.personalTodoAction
          ? await readPersonalTodoActionUsing(
              transaction,
              options.fixtureNamespace,
              {
                principalId: ownerUserId,
                threadId,
                threadVersion: thread.version,
                segmentId: thread.currentContextSegmentId,
                messageId: latest.id,
                messageVersion: latest.version,
              },
            )
          : undefined;
        const interviewAccess = options.personalInterviewActionAccess;
        const interviewReply =
          (interviewAccess?.mode === "synthetic" ||
            interviewAccess?.ownerId === ownerUserId) &&
          thread.status === "active" &&
          thread.contextMode === "ordinary" &&
          latest?.authorType === "private_ai" &&
          !latest.personalChatModule
            ? await readCurrentPersonalReplyUsing(
                transaction,
                options.fixtureNamespace,
                {
                  principalId: ownerUserId,
                  threadId,
                  threadVersion: thread.version,
                  segmentId: thread.currentContextSegmentId,
                  messageId: latest.id,
                  messageVersion: latest.version,
                },
                "interview",
              )
            : undefined;
        const interviewActionMessageId =
          interviewReply &&
          isPersonalInterviewRequest(interviewReply.sourceContent)
            ? interviewReply.id
            : undefined;
        const [competingActiveThread] =
          thread.status === "archived"
            ? await transaction
                .select({ id: privateThreads.id })
                .from(privateThreads)
                .where(
                  and(
                    eq(privateThreads.ownerUserId, ownerUserId),
                    eq(
                      privateThreads.fixtureNamespace,
                      options.fixtureNamespace,
                    ),
                    eq(privateThreads.purpose, thread.purpose),
                    eq(privateThreads.status, "active"),
                  ),
                )
                .limit(1)
            : [];
        return {
          id: thread.id,
          purpose: thread.purpose,
          status: thread.status,
          version: thread.version,
          continuityEpoch: thread.continuityEpoch,
          eligibilityEpoch: thread.eligibilityEpoch,
          currentContextSegmentId: thread.currentContextSegmentId,
          contextMode: thread.contextMode,
          contextModeVersion: thread.contextModeVersion,
          lifecycleCapabilities: {
            canStartNewConversation:
              options.privateLifecycleEnabled && thread.status === "active",
            canArchive:
              options.privateLifecycleEnabled && thread.status === "active",
            canReopen:
              options.privateLifecycleEnabled &&
              thread.status === "archived" &&
              !competingActiveThread,
            canResetContinuity:
              options.privateLifecycleEnabled && thread.status === "active",
            canEnterCurrentSegmentOnly:
              options.privateLifecycleEnabled &&
              thread.status === "active" &&
              thread.contextMode === "ordinary",
          },
          messages: visible.map((message) => ({
            id: message.id,
            version: message.version,
            authorType: message.authorType,
            content: message.content,
            ...(message.personalChatModule
              ? { personalChatModule: message.personalChatModule }
              : {}),
            ...(message.id === latest?.id && todoAction
              ? { personalTodoAction: todoAction }
              : {}),
            ...(message.id === interviewActionMessageId
              ? { personalInterviewAction: "open_adaptive_interview" as const }
              : {}),
            createdAt: message.createdAt.toISOString(),
            rememberedContext: message.modelRunId
              ? (rememberedContextByRun.get(message.modelRunId) ?? []).map(
                  ({ itemId, itemVersion, exactText, claimType }) => ({
                    itemId,
                    itemVersion,
                    exactText,
                    claimType,
                  }),
                )
              : [],
            canStructure:
              thread.status === "active" &&
              message.authorType === "human" &&
              message.contextSegmentId === thread.currentContextSegmentId &&
              message.futureModelUseState === "eligible",
            futureModelUseState: message.futureModelUseState,
            futureModelUseVersion: message.futureModelUseVersion,
            canWithdrawFutureUse:
              options.privateLifecycleEnabled &&
              message.futureModelUseState === "eligible",
          })),
          transcriptAsOfMessageSequence: asOfMessageSequence,
          olderMessagesCursor:
            rows.length > transcriptPageSize && oldest && asOfMessageSequence
              ? encodePrivateTranscriptCursor(options.cursorSecret, {
                  ownerUserId,
                  threadId,
                  threadStatus: thread.status,
                  lifecycleVersion: thread.lifecycleVersion,
                  eligibilityEpoch: thread.eligibilityEpoch,
                  asOfMessageSequence,
                  boundaryMessageSequence: oldest.threadSequence,
                  boundaryMessageId: oldest.id,
                })
              : null,
          latestRun: projectRun(latestRun),
          conversationStatusRun:
            latestConversation?.sourceStatus === "committed"
              ? projectRun(latestConversation)
              : null,
        };
      },
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );
  }

  async function readRunHistoryPage(
    ownerUserId: string,
    threadId: string,
    cursor?: string,
  ): Promise<PrivateRunHistoryReadModel> {
    return options.database.transaction(
      async (transaction) => {
        const thread = await readThreadScope(
          transaction,
          ownerUserId,
          threadId,
        );
        const position = cursor
          ? decodePrivateRunHistoryCursor(
              options.cursorSecret,
              ownerUserId,
              threadId,
              cursor,
            )
          : null;
        if (
          position &&
          (position.threadStatus !== thread.status ||
            position.lifecycleVersion !== thread.lifecycleVersion ||
            position.eligibilityEpoch !== thread.eligibilityEpoch)
        ) {
          throw new ApplicationError("conflict");
        }
        const [currentBoundary] = position
          ? []
          : await transaction
              .select({
                asOf: sql<
                  string | null
                >`max(${privateModelRuns.createdAt})::text`,
              })
              .from(privateModelRuns)
              .where(
                and(
                  eq(privateModelRuns.threadId, threadId),
                  eq(privateModelRuns.ownerUserId, ownerUserId),
                  eq(
                    privateModelRuns.fixtureNamespace,
                    options.fixtureNamespace,
                  ),
                  inArray(
                    privateModelRuns.taskId,
                    conversationalPrivateTaskIds,
                  ),
                ),
              );
        const asOf = position
          ? assertValidDate(position.asOf)
          : currentBoundary?.asOf
            ? assertValidDate(currentBoundary.asOf)
            : null;
        if (!asOf) return { runs: [], olderCursor: null };
        const boundaryCreatedAt = position
          ? assertValidDate(position.boundaryCreatedAt)
          : null;

        if (position && boundaryCreatedAt) {
          const [boundary] = await transaction
            .select({ id: privateModelRuns.id })
            .from(privateModelRuns)
            .innerJoin(
              privateMessages,
              eq(privateMessages.id, privateModelRuns.sourceMessageId),
            )
            .where(
              and(
                eq(privateModelRuns.id, position.boundaryRunId),
                eq(privateModelRuns.threadId, threadId),
                eq(privateModelRuns.ownerUserId, ownerUserId),
                eq(privateModelRuns.fixtureNamespace, options.fixtureNamespace),
                inArray(privateModelRuns.taskId, conversationalPrivateTaskIds),
                eq(
                  privateMessages.threadSequence,
                  position.boundarySourceSequence,
                ),
                eq(privateModelRuns.createdAt, boundaryCreatedAt),
              ),
            )
            .limit(1);
          if (!boundary) throw new ApplicationError("conflict");
        }

        const rows = await transaction
          .select({
            id: privateModelRuns.id,
            sourceMessageId: privateModelRuns.sourceMessageId,
            sourceSequence: privateMessages.threadSequence,
            taskId: privateModelRuns.taskId,
            status: privateModelRuns.status,
            failureKind: privateModelRuns.failureKind,
            startedAt: privateModelRuns.startedAt,
            createdAt: privateModelRuns.createdAt,
            completedAt: privateModelRuns.completedAt,
            anchorBarrier: sql<boolean>`exists (
              select 1 from private_model_runs anchor_failure
              where anchor_failure.fixture_namespace = ${privateModelRuns.fixtureNamespace}
                and anchor_failure.owner_user_id = ${privateModelRuns.ownerUserId}
                and anchor_failure.thread_id = ${privateModelRuns.threadId}
                and anchor_failure.source_message_id = ${privateModelRuns.sourceMessageId}
                and anchor_failure.task_id = 'AI-PRI-CONVERSE-001'
                and anchor_failure.failure_kind = 'private_source_anchor_invalid'
            )`,
          })
          .from(privateModelRuns)
          .innerJoin(
            privateMessages,
            and(
              eq(privateMessages.id, privateModelRuns.sourceMessageId),
              eq(privateMessages.threadId, threadId),
              eq(privateMessages.ownerUserId, ownerUserId),
              eq(privateMessages.fixtureNamespace, options.fixtureNamespace),
            ),
          )
          .where(
            and(
              eq(privateModelRuns.threadId, threadId),
              eq(privateModelRuns.ownerUserId, ownerUserId),
              eq(privateModelRuns.fixtureNamespace, options.fixtureNamespace),
              inArray(privateModelRuns.taskId, conversationalPrivateTaskIds),
              lte(privateModelRuns.createdAt, asOf),
              position && boundaryCreatedAt
                ? or(
                    lt(
                      privateMessages.threadSequence,
                      position.boundarySourceSequence,
                    ),
                    and(
                      eq(
                        privateMessages.threadSequence,
                        position.boundarySourceSequence,
                      ),
                      lt(privateModelRuns.createdAt, boundaryCreatedAt),
                    ),
                    and(
                      eq(
                        privateMessages.threadSequence,
                        position.boundarySourceSequence,
                      ),
                      eq(privateModelRuns.createdAt, boundaryCreatedAt),
                      lt(privateModelRuns.id, position.boundaryRunId),
                    ),
                  )
                : undefined,
            ),
          )
          .orderBy(
            desc(privateMessages.threadSequence),
            desc(privateModelRuns.createdAt),
            desc(privateModelRuns.id),
          )
          .limit(runPageSize + 1);

        const visible = rows.slice(0, runPageSize);
        const oldest = visible.at(-1);
        return {
          runs: visible.map((run) => ({
            id: run.id,
            sourceMessageId: run.sourceMessageId,
            taskId: run.taskId as PrivateModelRunReadModel["taskId"],
            status: run.status,
            failureKind: run.failureKind,
            retryable:
              retryableFailure(run.failureKind, run.startedAt) &&
              !(run.taskId === "AI-PRI-CONVERSE-001" && run.anchorBarrier) &&
              !(
                run.taskId === "AI-PRI-CONVERSE-001" &&
                isAmbiguousPrivateConversationFailure(run.failureKind)
              ),
            ...(run.failureKind === "pending_execution"
              ? { pendingClaimed: run.startedAt !== null }
              : {}),
            createdAt: run.createdAt.toISOString(),
            completedAt: run.completedAt?.toISOString() ?? null,
          })),
          olderCursor:
            rows.length > runPageSize && oldest
              ? encodePrivateRunHistoryCursor(options.cursorSecret, {
                  ownerUserId,
                  threadId,
                  threadStatus: thread.status,
                  lifecycleVersion: thread.lifecycleVersion,
                  eligibilityEpoch: thread.eligibilityEpoch,
                  asOf: asOf.toISOString(),
                  boundarySourceSequence: oldest.sourceSequence,
                  boundaryCreatedAt: oldest.createdAt.toISOString(),
                  boundaryRunId: oldest.id,
                })
              : null,
        };
      },
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );
  }

  return { listThreads, readTranscriptPage, readRunHistoryPage };
}
