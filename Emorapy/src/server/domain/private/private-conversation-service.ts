import { createHash, randomUUID } from "node:crypto";

import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";

import {
  createFakeModelAdapter,
  type FakeModelFixtureId,
} from "@/server/ai/fake/fake-model-adapter";
import type { ModelAdapter } from "@/server/ai/adapter/model-adapter";
import { privateConversationOperationAuthorityContract } from "@/server/ai/contracts/private-conversation-operation-authority";
import { isRetryableModelTaskFailure } from "@/server/ai/contracts/model-task-failure";
import {
  executeModelTask,
  type ModelTaskExecutionResult,
} from "@/server/ai/pipeline/execute-model-task";
import {
  disabledModelInputVNextExecutionAdmission,
  type ModelInputVNextExecutionAdmission,
} from "@/server/ai/pipeline/model-input-vnext-execution-admission";
import type { createPrivateConversationShadowComparisonObserver } from "@/server/ai/contracts/model-input-vnext-shadow-observer";
import type { PrivateLivingMemoryConsumerMode } from "@/server/config/private-living-memory-consumer-environment";
import type { EmorapyDatabase } from "@/server/data/database";
import {
  privateMessages,
  privateContinuityEligibilityDecisions,
  privateMemoryItems,
  privateMemoryItemVersions,
  privateModelMessageDependencies,
  privateModelMemoryDependencies,
  privateModelRuns,
  privateRuntimeOperations,
  privateReflectionClaims,
  privateThreadContextAuthorities,
  privateThreads,
  personalContextModelDependencies,
  users,
} from "@/server/data/schema";
import { compilePrivateMemoryUsing } from "@/server/domain/memory/private-memory-read-model";
import { consumeModelBudgetDenialEvidence } from "@/server/runtime-budget/budgeted-model-adapter";
import {
  compilePrivateConversationMemoryUsing,
  reauthorizePrivateConversationMemoryUsing,
  type PrivateConversationMemoryDependency,
} from "@/server/domain/memory/private-conversation-memory-compiler";
import {
  compilePrivatePersonalContextUsing,
  samePrivatePersonalContextDependencies,
  type PrivatePersonalContextCompilation,
} from "@/server/domain/personal-context/private-personal-context-compiler";
import { compilePrivateConversationDeliveryPolicy } from "@/server/domain/personal-context/personal-context-policy";
import { readPrivateConversationModelInputAuthorityUsing } from "@/server/domain/private/private-conversation-model-input-authority-read-model";
import {
  loadPrivateConversationExactSourceReauthorizationUsing,
  readPrivateConversationExactSourceSelectionUsing,
  reauthorizePrivateConversationExactSourcesUsing,
} from "@/server/domain/private/private-conversation-exact-source-authority";
import { createPrivateContinuityDecision } from "@/server/domain/private/private-continuity-decision";
import { createPrivateContextModeTransitionService } from "@/server/domain/private/private-context-mode-transition-service";
import { createPrivateConversationLifecycleService } from "@/server/domain/private/private-conversation-lifecycle-service";
import { createPrivateConversationLifecycleTransitionService } from "@/server/domain/private/private-conversation-lifecycle-transition-service";
import type { LocalInterviewAccess } from "@/server/domain/private/interview/personal-interview-policy";
import { createPrivateConversationReadService } from "@/server/domain/private/private-conversation-read-service";
import {
  convergeExpiredPrivateReflection,
  reservePrivateReflection,
} from "@/server/domain/private/private-reflection-claim-reservation";
import { lockPrivateReflectionMemorySources } from "@/server/domain/private/private-reflection-memory-lock";
import { privateConversationRunSafetyPrecedence } from "@/server/domain/private/private-conversation-run-order";
import { hasVisiblePrivateReply } from "@/server/domain/private/private-conversation-recovery-read";
import { createPrivateMessageFutureUseWithdrawalService } from "@/server/domain/private/private-message-future-use-withdrawal-service";
import {
  finalizePrivateConversationShadowComparison,
  preparePrivateConversationShadowIntegration,
  type PrivateConversationShadowIntegrationPlan,
} from "@/server/domain/private/private-conversation-model-input-shadow-integration";
import {
  compilePrivatePersonalProjectionUsing,
  lockPrivatePersonalProjectionSourcesUsing,
  reauthorizePrivatePersonalProjectionUsing,
  type PrivatePersonalProjectionCompilation,
} from "@/server/domain/private/private-personal-projection-compiler";
import {
  compilePrivatePersonalSupportVNextCandidate,
  projectPrivatePersonalSupportRequest,
} from "@/server/domain/private/private-personal-projection-candidate";
import {
  insertPrivateProjectionRunSelectionUsing,
  privateProjectionRunSelectionExistsUsing,
  privateProjectionRunSelectionMatchesUsing,
} from "@/server/domain/private/private-personal-projection-run-selection";
import {
  buildPrivatePersonalProjectionShadowEvent,
  type createPrivatePersonalProjectionShadowObserver,
  type PrivatePersonalProjectionShadowPlan,
} from "@/server/domain/private/private-personal-projection-shadow";
import { ApplicationError } from "@/shared/contracts/application-error";
import { isAmbiguousPrivateConversationFailure } from "@/shared/contracts/private-conversation";
import type { PrivateThreadReadModel } from "@/shared/contracts/private-conversation";
import type { PrivateRuntimeProductExecutor } from "./private-runtime-product-executor";

type Options = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  privateRuntimeProductExecutor?: Pick<
    PrivateRuntimeProductExecutor,
    "execute"
  >;
  now?: () => Date;
  createId?: () => string;
  modelAdapterFactory?: (fixture: FakeModelFixtureId) => ModelAdapter;
  modelInputVNextExecutionAdmission?: ModelInputVNextExecutionAdmission;
  privateConversationModelInputAuthorityReader?: typeof readPrivateConversationModelInputAuthorityUsing;
  privateConversationExactSourceReader?: typeof readPrivateConversationExactSourceSelectionUsing;
  privateConversationExactSourceReauthorizer?: typeof reauthorizePrivateConversationExactSourcesUsing;
  privateConversationShadowObserver?: Pick<
    ReturnType<typeof createPrivateConversationShadowComparisonObserver>,
    "observe"
  >;
  privateLivingMemoryConsumerMode?: PrivateLivingMemoryConsumerMode;
  privatePersonalProjectionCompiler?: typeof compilePrivatePersonalProjectionUsing;
  privatePersonalProjectionReauthorizer?: typeof reauthorizePrivatePersonalProjectionUsing;
  privatePersonalProjectionShadowObserver?: Pick<
    ReturnType<typeof createPrivatePersonalProjectionShadowObserver>,
    "observe"
  >;
  personalContextCompiler?: typeof compilePrivatePersonalContextUsing;
  privateMemoryCompiler?: typeof compilePrivateConversationMemoryUsing;
  privateMemoryReauthorizer?: typeof reauthorizePrivateConversationMemoryUsing;
  privateReflectionMemoryCompiler?: typeof compilePrivateMemoryUsing;
  forbiddenOutputCanaries?: readonly string[];
  privateContinuityDecisionWriterEnabled?: boolean;
  privateContinuityDecisionPolicyAvailable?: boolean;
  privateLifecycleEnabled?: boolean;
  personalInterviewActionAccess?: LocalInterviewAccess | null;
  cursorSecret?: string;
}>;

type PrivateConversationTransaction = Parameters<
  Parameters<EmorapyDatabase["transaction"]>[0]
>[0];
type PrivateConversationDatabase =
  EmorapyDatabase | PrivateConversationTransaction;

type AppendMessageInput = Readonly<{
  text: string;
  clientMessageId: string;
  expectedThreadVersion: number;
}>;

type MessageResult = Readonly<{
  thread: PrivateThreadReadModel;
  messageId: string;
  idempotencyStatus: "created" | "replayed";
}>;

function validateMessageInput(input: AppendMessageInput) {
  const text = input.text.trim();

  if (
    text.length < 1 ||
    text.length > 4_000 ||
    !/^[A-Za-z0-9_-]{8,128}$/.test(input.clientMessageId) ||
    !Number.isInteger(input.expectedThreadVersion) ||
    input.expectedThreadVersion < 1
  ) {
    throw new ApplicationError("invalid_request");
  }

  return text;
}

function manifestHash(
  sourceMessageId: string,
  sourceVersion: number,
  memories: readonly Readonly<{ id: string; version: number }>[] = [],
) {
  const manifest =
    memories.length === 0
      ? `${sourceMessageId}:${sourceVersion}`
      : JSON.stringify({
          sourceMessageId,
          sourceVersion,
          memories: memories.map(({ id, version }) => ({ id, version })),
        });
  return createHash("sha256").update(manifest, "utf8").digest("hex");
}

function retryableFailure(failureKind: string | null, startedAt: Date | null) {
  return (
    (failureKind === "pending_execution" && startedAt === null) ||
    isRetryableModelTaskFailure(failureKind)
  );
}

function reflectionOperationOutcome(
  sourceMessageId: string,
  run: Readonly<{
    id: string;
    status: "validated" | "withheld";
    failureKind: string | null;
  }>,
  sourceCurrentlyEligible: boolean,
) {
  return {
    id: run.id,
    sourceMessageId,
    taskId: "AI-PRI-REFLECT-001" as const,
    status: run.status,
    failureKind: run.failureKind,
    retryable:
      isRetryableModelTaskFailure(run.failureKind) && sourceCurrentlyEligible,
  };
}

function conversationManifestHash(
  dependencies: readonly Readonly<{
    messageId: string;
    messageVersion: number;
    contentHash: string;
  }>[],
  exactSourceAuthorityDigest: string,
  personalContext: PrivatePersonalContextCompilation,
  privateMemory: readonly PrivateConversationMemoryDependency[],
  personalProjection?: PrivatePersonalProjectionCompilation,
) {
  return createHash("sha256")
    .update(
      JSON.stringify({
        messages: dependencies,
        exactSourceAuthorityDigest,
        deliveryPolicy: personalContext.deliveryPolicy,
        personalContext: personalContext.dependencies,
        privateMemory,
        ...(personalProjection
          ? {
              personalProjection: {
                policyVersion: personalProjection.policyVersion,
                projectionId: personalProjection.projectionId,
                projectionVersion: personalProjection.projectionVersion,
                projectionContentHash: personalProjection.projectionContentHash,
                selectionDigest: personalProjection.selectionDigest,
              },
            }
          : {}),
      }),
      "utf8",
    )
    .digest("hex");
}

export function createPrivateConversationService(options: Options) {
  const now = options.now ?? (() => new Date());
  const createId = options.createId ?? randomUUID;
  const privateRuntimeProductExecutor = options.privateRuntimeProductExecutor;
  const modelAdapterFactory =
    options.modelAdapterFactory ??
    ((fixture: FakeModelFixtureId) => createFakeModelAdapter({ fixture }));
  const modelInputVNextExecutionAdmission =
    options.modelInputVNextExecutionAdmission ??
    disabledModelInputVNextExecutionAdmission;
  const privateConversationModelInputAuthorityReader =
    options.privateConversationModelInputAuthorityReader ??
    readPrivateConversationModelInputAuthorityUsing;
  const privateConversationExactSourceReader =
    options.privateConversationExactSourceReader ??
    readPrivateConversationExactSourceSelectionUsing;
  const privateConversationExactSourceReauthorizer =
    options.privateConversationExactSourceReauthorizer ??
    reauthorizePrivateConversationExactSourcesUsing;
  const privateConversationShadowObserver =
    options.privateConversationShadowObserver;
  const privateLivingMemoryConsumerMode =
    options.privateLivingMemoryConsumerMode ?? "legacy_only";
  const privatePersonalProjectionCompiler =
    options.privatePersonalProjectionCompiler ??
    compilePrivatePersonalProjectionUsing;
  const privatePersonalProjectionReauthorizer =
    options.privatePersonalProjectionReauthorizer ??
    reauthorizePrivatePersonalProjectionUsing;
  const privatePersonalProjectionShadowObserver =
    options.privatePersonalProjectionShadowObserver;
  const personalContextCompiler =
    options.personalContextCompiler ?? compilePrivatePersonalContextUsing;
  const privateMemoryCompiler =
    options.privateMemoryCompiler ?? compilePrivateConversationMemoryUsing;
  const privateMemoryReauthorizer =
    options.privateMemoryReauthorizer ??
    reauthorizePrivateConversationMemoryUsing;
  const privateReflectionMemoryCompiler =
    options.privateReflectionMemoryCompiler ?? compilePrivateMemoryUsing;
  const privateContinuityDecisionWriterEnabled =
    options.privateContinuityDecisionWriterEnabled ?? false;
  const privateLifecycleEnabled = options.privateLifecycleEnabled ?? false;
  const paginatedReadService = options.cursorSecret
    ? createPrivateConversationReadService({
        database: options.database,
        fixtureNamespace: options.fixtureNamespace,
        cursorSecret: options.cursorSecret,
        privateLifecycleEnabled,
        personalInterviewActionAccess: options.personalInterviewActionAccess ?? null,
      })
    : null;
  const activeConversationSources = new Map<
    string,
    Promise<ModelTaskExecutionResult>
  >();
  const activeConversationCounts = new Map<string, number>();

  async function readThreadUsing(
    database: PrivateConversationDatabase,
    ownerUserId: string,
    threadId: string,
  ): Promise<PrivateThreadReadModel> {
    const [thread] = await database
      .select({
        id: privateThreads.id,
        purpose: privateThreads.purpose,
        status: privateThreads.status,
        version: privateThreads.version,
        continuityEpoch: privateThreadContextAuthorities.continuityEpoch,
        eligibilityEpoch: privateThreadContextAuthorities.eligibilityEpoch,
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

    if (!thread) {
      throw new ApplicationError("not_found");
    }

    const [competingActiveThread] =
      thread.status === "archived"
        ? await database
            .select({ id: privateThreads.id })
            .from(privateThreads)
            .where(
              and(
                eq(privateThreads.ownerUserId, ownerUserId),
                eq(privateThreads.fixtureNamespace, options.fixtureNamespace),
                eq(privateThreads.purpose, thread.purpose),
                eq(privateThreads.status, "active"),
              ),
            )
            .limit(1)
        : [];

    const messages = await database
      .select({
        id: privateMessages.id,
        version: privateMessages.version,
        authorType: privateMessages.authorType,
        content: privateMessages.content,
        personalChatModule: privateMessages.personalChatModule,
        createdAt: privateMessages.createdAt,
        modelRunId: privateMessages.modelRunId,
        contextSegmentId: privateMessages.contextSegmentId,
        futureModelUseState: privateMessages.futureModelUseState,
        futureModelUseVersion: privateMessages.futureModelUseVersion,
      })
      .from(privateMessages)
      .where(
        and(
          eq(privateMessages.threadId, thread.id),
          eq(privateMessages.ownerUserId, ownerUserId),
          eq(privateMessages.fixtureNamespace, options.fixtureNamespace),
          eq(privateMessages.status, "committed"),
        ),
      )
      .orderBy(asc(privateMessages.threadSequence), asc(privateMessages.id));

    const modelRunIds = messages.flatMap((message) =>
      message.modelRunId ? [message.modelRunId] : [],
    );
    const rememberedContext =
      modelRunIds.length === 0
        ? []
        : await database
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
                eq(privateModelRuns.id, privateModelMemoryDependencies.runId),
                eq(privateModelRuns.ownerUserId, ownerUserId),
                eq(privateModelRuns.taskId, "AI-PRI-CONVERSE-001"),
                eq(privateModelRuns.fixtureNamespace, options.fixtureNamespace),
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
            .where(inArray(privateModelMemoryDependencies.runId, modelRunIds))
            .orderBy(
              asc(privateModelMemoryDependencies.runId),
              desc(privateMemoryItems.updatedAt),
              desc(privateMemoryItems.id),
            );
    const rememberedContextByRun = new Map<string, typeof rememberedContext>();
    for (const item of rememberedContext) {
      const current = rememberedContextByRun.get(item.runId) ?? [];
      current.push(item);
      rememberedContextByRun.set(item.runId, current);
    }

    const selectLatestRun = (conversationSourceId?: string) =>
      database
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
          and(
            eq(privateMessages.id, privateModelRuns.sourceMessageId),
            eq(privateMessages.threadId, thread.id),
            eq(privateMessages.ownerUserId, ownerUserId),
            eq(privateMessages.fixtureNamespace, options.fixtureNamespace),
          ),
        )
        .where(
          and(
            eq(privateModelRuns.threadId, thread.id),
            eq(privateModelRuns.ownerUserId, ownerUserId),
            eq(privateModelRuns.fixtureNamespace, options.fixtureNamespace),
            conversationSourceId
              ? and(
                  eq(privateModelRuns.taskId, "AI-PRI-CONVERSE-001"),
                  eq(privateModelRuns.sourceMessageId, conversationSourceId),
                )
              : inArray(privateModelRuns.taskId, [
                  "AI-PRI-CONVERSE-001",
                  "AI-PRI-REFLECT-001",
                ]),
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
      database
        .select({
          id: privateMessages.id,
          continuityEpoch: privateMessages.continuityEpoch,
          triggerOrdinal: privateMessages.triggerOrdinal,
        })
        .from(privateMessages)
        .where(
          and(
            eq(privateMessages.threadId, thread.id),
            eq(privateMessages.ownerUserId, ownerUserId),
            eq(privateMessages.fixtureNamespace, options.fixtureNamespace),
            eq(privateMessages.authorType, "human"),
          ),
        )
        .orderBy(desc(privateMessages.threadSequence), desc(privateMessages.id))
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
      (await hasVisiblePrivateReply(database, {
        fixtureNamespace: options.fixtureNamespace,
        ownerUserId,
        threadId: thread.id,
        continuityEpoch: latestHuman.continuityEpoch,
        triggerOrdinal: latestHuman.triggerOrdinal,
      })),
    );
    const projectRun = (value: typeof latestRun) =>
      value
        ? (({ startedAt, ...run }) => ({
            ...run,
            taskId: run.taskId as "AI-PRI-CONVERSE-001" | "AI-PRI-REFLECT-001",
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
              run.sourceContextSegmentId === thread.currentContextSegmentId &&
              run.sourceFutureModelUseState === "eligible",
          }))(value)
        : null;

    return {
      ...thread,
      lifecycleCapabilities: {
        canStartNewConversation:
          privateLifecycleEnabled && thread.status === "active",
        canArchive: privateLifecycleEnabled && thread.status === "active",
        canReopen:
          privateLifecycleEnabled &&
          thread.status === "archived" &&
          !competingActiveThread,
        canResetContinuity:
          privateLifecycleEnabled && thread.status === "active",
        canEnterCurrentSegmentOnly:
          privateLifecycleEnabled &&
          thread.status === "active" &&
          thread.contextMode === "ordinary",
      },
      messages: messages.map((message) => ({
        id: message.id,
        version: message.version,
        authorType: message.authorType,
        content: message.content,
        ...(message.personalChatModule
          ? { personalChatModule: message.personalChatModule }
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
          privateLifecycleEnabled && message.futureModelUseState === "eligible",
      })),
      latestRun: projectRun(latestRun),
      conversationStatusRun:
        latestConversation?.sourceStatus === "committed"
          ? projectRun(latestConversation)
          : null,
    };
  }

  function readThread(ownerUserId: string, threadId: string) {
    return readThreadUsing(options.database, ownerUserId, threadId);
  }

  function readProductThread(ownerUserId: string, threadId: string) {
    return paginatedReadService
      ? paginatedReadService.readTranscriptPage(ownerUserId, threadId)
      : readThread(ownerUserId, threadId);
  }

  const lifecycleService = createPrivateConversationLifecycleService({
    database: options.database,
    fixtureNamespace: options.fixtureNamespace,
    enabled: privateLifecycleEnabled,
    now,
    createId,
  });
  const lifecycleTransitionService =
    createPrivateConversationLifecycleTransitionService({
      database: options.database,
      fixtureNamespace: options.fixtureNamespace,
      enabled: privateLifecycleEnabled,
      now,
      createId,
    });
  const contextModeTransitionService =
    createPrivateContextModeTransitionService({
      database: options.database,
      fixtureNamespace: options.fixtureNamespace,
      enabled: privateLifecycleEnabled,
      now,
      createId,
    });
  const futureUseWithdrawalService =
    createPrivateMessageFutureUseWithdrawalService({
      database: options.database,
      fixtureNamespace: options.fixtureNamespace,
      enabled: privateLifecycleEnabled,
      now,
      createId,
    });

  async function startNewConversation(
    ...input: Parameters<typeof lifecycleService.startNewConversation>
  ) {
    const result = await lifecycleService.startNewConversation(...input);
    return {
      receipt: result.receipt,
      thread: await readProductThread(input[0], result.threadId),
    };
  }

  async function archiveConversation(
    ...input: Parameters<typeof lifecycleTransitionService.archiveConversation>
  ) {
    const result = await lifecycleTransitionService.archiveConversation(
      ...input,
    );
    return {
      receipt: result.receipt,
      thread: await readProductThread(input[0], result.threadId),
    };
  }

  async function reopenConversation(
    ...input: Parameters<typeof lifecycleTransitionService.reopenConversation>
  ) {
    const result = await lifecycleTransitionService.reopenConversation(
      ...input,
    );
    return {
      receipt: result.receipt,
      thread: await readProductThread(input[0], result.threadId),
    };
  }

  async function resetContinuity(
    ...input: Parameters<typeof lifecycleTransitionService.resetContinuity>
  ) {
    const result = await lifecycleTransitionService.resetContinuity(...input);
    return {
      receipt: result.receipt,
      thread: await readProductThread(input[0], result.threadId),
    };
  }

  async function enterCurrentSegmentOnly(
    ...input: Parameters<
      typeof contextModeTransitionService.enterCurrentSegmentOnly
    >
  ) {
    const result = await contextModeTransitionService.enterCurrentSegmentOnly(
      ...input,
    );
    return {
      receipt: result.receipt,
      thread: await readProductThread(input[0], result.threadId),
    };
  }

  async function withdrawMessageFutureUse(
    ...input: Parameters<typeof futureUseWithdrawalService.withdrawFutureUse>
  ) {
    const result = await futureUseWithdrawalService.withdrawFutureUse(...input);
    return {
      receipt: result.receipt,
      dependencyClosure: {
        dependentRunCount: result.dependentRunCount,
        dependentOutputCount: result.dependentOutputCount,
      },
      thread: await readProductThread(input[0], result.threadId),
    };
  }

  async function getOrCreateDailyThread(ownerUserId: string) {
    const [owner] = await options.database
      .select({ id: users.id })
      .from(users)
      .where(
        and(
          eq(users.id, ownerUserId),
          eq(users.fixtureNamespace, options.fixtureNamespace),
          eq(users.status, "active"),
        ),
      )
      .limit(1);

    if (!owner) {
      throw new ApplicationError("not_found");
    }

    const [existing] = await options.database
      .select({ id: privateThreads.id })
      .from(privateThreads)
      .where(
        and(
          eq(privateThreads.ownerUserId, ownerUserId),
          eq(privateThreads.fixtureNamespace, options.fixtureNamespace),
          eq(privateThreads.purpose, "daily_reflection"),
          eq(privateThreads.status, "active"),
        ),
      )
      .limit(1);

    if (existing) {
      return readProductThread(ownerUserId, existing.id);
    }

    const threadId = createId();
    const currentTime = now();

    try {
      await options.database.insert(privateThreads).values({
        id: threadId,
        ownerUserId,
        purpose: "daily_reflection",
        status: "active",
        createdAt: currentTime,
        updatedAt: currentTime,
        version: 1,
        fixtureNamespace: options.fixtureNamespace,
      });
      return readProductThread(ownerUserId, threadId);
    } catch (error) {
      const [concurrent] = await options.database
        .select({ id: privateThreads.id })
        .from(privateThreads)
        .where(
          and(
            eq(privateThreads.ownerUserId, ownerUserId),
            eq(privateThreads.fixtureNamespace, options.fixtureNamespace),
            eq(privateThreads.purpose, "daily_reflection"),
            eq(privateThreads.status, "active"),
          ),
        )
        .limit(1);

      if (concurrent) {
        return readProductThread(ownerUserId, concurrent.id);
      }

      throw error;
    }
  }

  async function getDailyThread(ownerUserId: string) {
    const [thread] = await options.database
      .select({ id: privateThreads.id })
      .from(privateThreads)
      .where(
        and(
          eq(privateThreads.ownerUserId, ownerUserId),
          eq(privateThreads.fixtureNamespace, options.fixtureNamespace),
          eq(privateThreads.purpose, "daily_reflection"),
          eq(privateThreads.status, "active"),
        ),
      )
      .limit(1);

    return thread ? readProductThread(ownerUserId, thread.id) : null;
  }

  async function appendHumanMessage(
    ownerUserId: string,
    threadId: string,
    input: AppendMessageInput,
  ): Promise<MessageResult> {
    const content = validateMessageInput(input);

    const result = await options.database.transaction(async (transaction) => {
      await transaction.execute(sql`
        select id
        from private_threads
        where id = ${threadId}
          and owner_user_id = ${ownerUserId}
          and fixture_namespace = ${options.fixtureNamespace}
        for update
      `);
      const [thread] = await transaction
        .select({ version: privateThreads.version })
        .from(privateThreads)
        .where(
          and(
            eq(privateThreads.id, threadId),
            eq(privateThreads.ownerUserId, ownerUserId),
            eq(privateThreads.fixtureNamespace, options.fixtureNamespace),
            eq(privateThreads.status, "active"),
          ),
        )
        .limit(1);

      if (!thread) {
        throw new ApplicationError("not_found");
      }

      const [existing] = await transaction
        .select({ id: privateMessages.id, content: privateMessages.content })
        .from(privateMessages)
        .where(
          and(
            eq(privateMessages.threadId, threadId),
            eq(privateMessages.ownerUserId, ownerUserId),
            eq(privateMessages.clientMessageId, input.clientMessageId),
            eq(privateMessages.fixtureNamespace, options.fixtureNamespace),
          ),
        )
        .limit(1);

      if (existing) {
        if (existing.content !== content) {
          throw new ApplicationError("duplicate_mismatch");
        }

        return {
          messageId: existing.id,
          idempotencyStatus: "replayed" as const,
        };
      }

      if (thread.version !== input.expectedThreadVersion) {
        throw new ApplicationError("stale_version");
      }

      await transaction.execute(sql`
        select thread_id
        from private_thread_context_authorities
        where thread_id = ${threadId}
          and owner_user_id = ${ownerUserId}
          and fixture_namespace = ${options.fixtureNamespace}
        for update
      `);
      const [contextAuthority] = await transaction
        .select({
          currentContextSegmentId:
            privateThreadContextAuthorities.currentContextSegmentId,
          continuityEpoch: privateThreadContextAuthorities.continuityEpoch,
          eligibilityEpoch: privateThreadContextAuthorities.eligibilityEpoch,
          authorityVersion: privateThreadContextAuthorities.authorityVersion,
          lifecycleVersion: privateThreadContextAuthorities.lifecycleVersion,
          correctionVersion: privateThreadContextAuthorities.correctionVersion,
          safetyVersion: privateThreadContextAuthorities.safetyVersion,
          contextMode: privateThreadContextAuthorities.contextMode,
          contextModeVersion:
            privateThreadContextAuthorities.contextModeVersion,
        })
        .from(privateThreadContextAuthorities)
        .where(
          and(
            eq(privateThreadContextAuthorities.threadId, threadId),
            eq(privateThreadContextAuthorities.ownerUserId, ownerUserId),
            eq(
              privateThreadContextAuthorities.fixtureNamespace,
              options.fixtureNamespace,
            ),
          ),
        )
        .limit(1);
      if (!contextAuthority) {
        throw new ApplicationError("internal_failure");
      }

      const messageId = createId();
      const operationId = createId();
      const currentTime = now();
      const [sourceMessage] = await transaction
        .insert(privateMessages)
        .values({
          id: messageId,
          threadId,
          ownerUserId,
          authorType: "human",
          content,
          clientMessageId: input.clientMessageId,
          status: "committed",
          threadSequence: thread.version,
          contextSegmentId: contextAuthority.currentContextSegmentId,
          continuityEpoch: contextAuthority.continuityEpoch,
          triggerOrdinal: null,
          replyToTriggerOrdinal: null,
          futureModelUseState: "eligible",
          futureModelUseVersion: 1,
          contextAuthorityProvenance: "new_write",
          contextAuthorityRecordedAt: currentTime,
          createdAt: currentTime,
          version: 1,
          fixtureNamespace: options.fixtureNamespace,
        })
        .returning({
          id: privateMessages.id,
          ownerUserId: privateMessages.ownerUserId,
          threadId: privateMessages.threadId,
          authorType: privateMessages.authorType,
          status: privateMessages.status,
          version: privateMessages.version,
          contextSegmentId: privateMessages.contextSegmentId,
          continuityEpoch: privateMessages.continuityEpoch,
          triggerOrdinal: privateMessages.triggerOrdinal,
          futureModelUseState: privateMessages.futureModelUseState,
          futureModelUseVersion: privateMessages.futureModelUseVersion,
          contextAuthorityProvenance:
            privateMessages.contextAuthorityProvenance,
          fixtureNamespace: privateMessages.fixtureNamespace,
        });
      if (!sourceMessage || sourceMessage.triggerOrdinal === null) {
        throw new ApplicationError("internal_failure");
      }
      const taskConfiguration =
        privateConversationOperationAuthorityContract.taskConfiguration;
      await transaction.insert(privateModelRuns).values({
        id: operationId,
        threadId,
        ownerUserId,
        sourceMessageId: messageId,
        taskId: privateConversationOperationAuthorityContract.taskId,
        taskVersion: taskConfiguration.taskVersion,
        promptVersion: taskConfiguration.promptVersion,
        schemaVersion: taskConfiguration.schemaVersion,
        idempotencyKey: `intent_${messageId}`,
        inputManifestHash: null,
        status: "withheld",
        failureKind: "pending_execution",
        createdAt: currentTime,
        fixtureNamespace: options.fixtureNamespace,
      });
      if (privateContinuityDecisionWriterEnabled) {
        const decision = createPrivateContinuityDecision(
          {
            fixtureNamespace: sourceMessage.fixtureNamespace,
            ownerUserId: sourceMessage.ownerUserId,
            threadId: sourceMessage.threadId,
            sourceMessageId: sourceMessage.id,
            sourceMessageVersion: sourceMessage.version,
            sourceAuthorType: sourceMessage.authorType,
            sourceStatus: sourceMessage.status,
            contextSegmentId: sourceMessage.contextSegmentId,
            continuityEpoch: sourceMessage.continuityEpoch,
            triggerOrdinal: sourceMessage.triggerOrdinal,
            futureModelUseState: sourceMessage.futureModelUseState,
            futureModelUseVersion: sourceMessage.futureModelUseVersion,
            contextAuthorityProvenance:
              sourceMessage.contextAuthorityProvenance,
            eligibilityEpoch: contextAuthority.eligibilityEpoch,
            authorityVersion: contextAuthority.authorityVersion,
            lifecycleVersion: contextAuthority.lifecycleVersion,
            correctionVersion: contextAuthority.correctionVersion,
            safetyVersion: contextAuthority.safetyVersion,
            contextMode: contextAuthority.contextMode,
            contextModeVersion: contextAuthority.contextModeVersion,
          },
          {
            initialOperationId: operationId,
            taskId: privateConversationOperationAuthorityContract.taskId,
            taskVersion: taskConfiguration.taskVersion,
            operationKind:
              privateConversationOperationAuthorityContract.operationKind,
            constraintPolicyVersion:
              privateConversationOperationAuthorityContract.constraintPolicy.id,
            confirmationPosture:
              privateConversationOperationAuthorityContract.confirmationPosture,
          },
          {
            policyAvailable:
              options.privateContinuityDecisionPolicyAvailable ?? true,
          },
        );
        await transaction
          .insert(privateContinuityEligibilityDecisions)
          .values({ ...decision, createdAt: currentTime });
      }
      await transaction
        .update(privateThreads)
        .set({ version: thread.version + 1, updatedAt: currentTime })
        .where(eq(privateThreads.id, threadId));

      return { messageId, idempotencyStatus: "created" as const };
    });

    return {
      ...result,
      thread: await readProductThread(ownerUserId, threadId),
    };
  }

  async function runPrivateReflection(
    ownerUserId: string,
    threadId: string,
    sourceMessageId: string,
    fixture: FakeModelFixtureId = "success",
    idempotencyKey = `reflection-${sourceMessageId}`,
  ) {
    if (!/^[A-Za-z0-9_-]{8,128}$/.test(idempotencyKey)) {
      throw new ApplicationError("invalid_request");
    }

    // A crashed worker can expire even when the source is now withdrawn or a
    // later authority read fails. This owner-scoped update reads no content.
    await convergeExpiredPrivateReflection({
      database: options.database,
      fixtureNamespace: options.fixtureNamespace,
      ownerUserId,
      threadId,
      sourceMessageId,
    });

    const readReflectionSource = (database: PrivateConversationDatabase) =>
      database
        .select({
          id: privateMessages.id,
          content: privateMessages.content,
          version: privateMessages.version,
          threadVersion: privateThreads.version,
          contextSegmentId: privateMessages.contextSegmentId,
          continuityEpoch: privateMessages.continuityEpoch,
          triggerOrdinal: privateMessages.triggerOrdinal,
          futureModelUseVersion: privateMessages.futureModelUseVersion,
          contextMode: privateThreadContextAuthorities.contextMode,
          contextModeVersion:
            privateThreadContextAuthorities.contextModeVersion,
          currentContextSegmentId:
            privateThreadContextAuthorities.currentContextSegmentId,
        })
        .from(privateMessages)
        .innerJoin(
          privateThreads,
          eq(privateThreads.id, privateMessages.threadId),
        )
        .innerJoin(
          privateThreadContextAuthorities,
          and(
            eq(
              privateThreadContextAuthorities.threadId,
              privateMessages.threadId,
            ),
            eq(
              privateThreadContextAuthorities.ownerUserId,
              privateMessages.ownerUserId,
            ),
            eq(
              privateThreadContextAuthorities.fixtureNamespace,
              privateMessages.fixtureNamespace,
            ),
          ),
        )
        .where(
          and(
            eq(privateMessages.id, sourceMessageId),
            eq(privateMessages.threadId, threadId),
            eq(privateMessages.ownerUserId, ownerUserId),
            eq(privateMessages.fixtureNamespace, options.fixtureNamespace),
            eq(privateMessages.authorType, "human"),
            eq(privateMessages.status, "committed"),
            eq(privateMessages.futureModelUseState, "eligible"),
            eq(
              privateMessages.contextSegmentId,
              privateThreadContextAuthorities.currentContextSegmentId,
            ),
            eq(
              privateMessages.continuityEpoch,
              privateThreadContextAuthorities.continuityEpoch,
            ),
            eq(privateThreads.ownerUserId, ownerUserId),
            eq(privateThreads.fixtureNamespace, options.fixtureNamespace),
            eq(privateThreads.status, "active"),
          ),
        )
        .limit(1);
    const [source] = await readReflectionSource(options.database);

    if (!source || source.triggerOrdinal === null) {
      throw new ApplicationError("not_found");
    }
    const matchesCurrentReflectionSource = (
      current: typeof source | undefined,
    ) =>
      Boolean(
        current &&
        current.triggerOrdinal !== null &&
        current.version === source.version &&
        current.contextSegmentId === source.contextSegmentId &&
        current.continuityEpoch === source.continuityEpoch &&
        current.futureModelUseVersion === source.futureModelUseVersion &&
        current.contextMode === source.contextMode &&
        current.contextModeVersion === source.contextModeVersion,
      );
    const retrySourceIsCurrent = async () => {
      const [current] = await readReflectionSource(options.database);
      return matchesCurrentReflectionSource(current);
    };

    const currentSegmentOnly = source.contextMode === "current_segment_only";
    const compiledMemory = currentSegmentOnly
      ? []
      : await privateReflectionMemoryCompiler(
          options.database,
          options.fixtureNamespace,
          ownerUserId,
          "future_private_support",
        );

    const reservation = await reservePrivateReflection({
      database: options.database,
      fixtureNamespace: options.fixtureNamespace,
      ownerUserId,
      threadId,
      source: { ...source, triggerOrdinal: source.triggerOrdinal },
      idempotencyKey,
      operationId: createId(),
      memoryVersions: compiledMemory.map(({ id, version }) => ({
        id,
        version,
      })),
      recheckSource: async (transaction) => {
        const [current] = await readReflectionSource(transaction);
        if (!current || current.triggerOrdinal === null) {
          throw new ApplicationError("not_found");
        }
        if (
          !matchesCurrentReflectionSource(current) ||
          current.threadVersion !== source.threadVersion
        ) {
          throw new ApplicationError("stale_version");
        }
        const currentMemory = currentSegmentOnly
          ? []
          : await privateReflectionMemoryCompiler(
              transaction,
              options.fixtureNamespace,
              ownerUserId,
              "future_private_support",
            );
        if (
          currentMemory.length !== compiledMemory.length ||
          !currentMemory.every(
            (item, index) =>
              item.id === compiledMemory[index]?.id &&
              item.version === compiledMemory[index]?.version,
          )
        )
          throw new ApplicationError("stale_version");
      },
    });
    if (reservation.kind === "error") {
      throw new ApplicationError(reservation.code);
    }
    if (reservation.kind === "replay") {
      const thread = await readProductThread(ownerUserId, threadId);
      return {
        ...thread,
        operationOutcome: reflectionOperationOutcome(
          sourceMessageId,
          reservation.run,
          reservation.retryAllowed && (await retrySourceIsCurrent()),
        ),
        runId: reservation.run.id,
        idempotencyStatus: "replayed" as const,
      };
    }
    const operationId = reservation.operationId;
    const sourceId = `private_message:${source.id}`;
    const memorySources = compiledMemory.map((memory) => ({
      sourceId: `private_memory:${memory.id}`,
      sourceVersion: memory.version,
      authority: "owner_private" as const,
    }));
    const taskRequest = {
      taskId: "AI-PRI-REFLECT-001" as const,
      taskVersion: "1.0.0" as const,
      promptVersion: "p1" as const,
      schemaVersion: "1" as const,
      operationId,
      principalScope: `owner:${ownerUserId}`,
      purpose: "private_reflection",
      locale: "en" as const,
      sourceManifest: [
        {
          sourceId,
          sourceVersion: source.version,
          authority: "owner_private" as const,
        },
        ...memorySources,
      ],
      content: [
        { sourceId, text: source.content },
        ...compiledMemory.map((memory) => ({
          sourceId: `private_memory:${memory.id}`,
          text: memory.exactText,
        })),
      ],
      currentState: {
        authorityVersion: source.threadVersion,
        contextStatus: "active" as const,
        charterMode: null,
      },
      constraints: {
        allowedProposedActions: ["continue_without_ai" as const],
        prohibitedEffects: [
          "authorize" as const,
          "consent" as const,
          "share" as const,
          "transition_state" as const,
          "notify" as const,
        ],
      },
    };
    let verifiedBudgetDenial = false;
    const execution = await executeModelTask({
      admission: modelInputVNextExecutionAdmission,
      createAdapter: () => {
        const adapter = modelAdapterFactory(fixture);
        return {
          invoke: async (request, signal, invocation) => {
            try {
              return await adapter.invoke(request, signal, invocation);
            } catch (error) {
              if (
                invocation &&
                consumeModelBudgetDenialEvidence(error, {
                  adapter,
                  operationId,
                  attemptNumber: invocation.attemptNumber,
                  taskId: "AI-PRI-REFLECT-001",
                  principalScope: `owner:${ownerUserId}`,
                })
              )
                verifiedBudgetDenial = true;
              throw error;
            }
          },
        } satisfies ModelAdapter;
      },
      request: taskRequest,
      forbiddenOutputCanaries: options.forbiddenOutputCanaries ?? [],
      readCurrentAuthority: async () => {
        let authorityVersion = source.threadVersion + 1;
        const claimStillStarted = await convergeExpiredPrivateReflection({
          database: options.database,
          fixtureNamespace: options.fixtureNamespace,
          ownerUserId,
          threadId,
          sourceMessageId: source.id,
          expectedOperationId: operationId,
          checkAuthority: async (transaction) => {
            const currentMemory = currentSegmentOnly
              ? []
              : await privateReflectionMemoryCompiler(
                  transaction,
                  options.fixtureNamespace,
                  ownerUserId,
                  "future_private_support",
                );
            const [currentSource] = await readReflectionSource(transaction);
            authorityVersion =
              currentSource?.threadVersion ?? source.threadVersion + 1;
            return (
              matchesCurrentReflectionSource(currentSource) &&
              currentMemory.length === compiledMemory.length &&
              currentMemory.every(
                (item, index) =>
                  item.id === compiledMemory[index]?.id &&
                  item.version === compiledMemory[index]?.version,
              )
            );
          },
        });
        return {
          authorityVersion,
          contextStatus: claimStillStarted ? "active" : "revoked",
        };
      },
    });
    // A proof arriving after the pipeline's timeout cannot change that result.
    const confirmedBudgetDenial =
      execution.status === "withheld" &&
      execution.failureKind === "model_budget_exhausted" &&
      verifiedBudgetDenial;
    const currentTime = now();

    const created = await options.database.transaction(async (transaction) => {
      await transaction.execute(sql`
        select id
        from private_threads
        where id = ${threadId}
          and owner_user_id = ${ownerUserId}
          and fixture_namespace = ${options.fixtureNamespace}
        for update
      `);
      const [claim] = await transaction
        .select({
          status: privateReflectionClaims.status,
          expired: sql<boolean>`${privateReflectionClaims.deadlineAt} <= clock_timestamp()`,
        })
        .from(privateReflectionClaims)
        .where(
          and(
            eq(privateReflectionClaims.id, operationId),
            eq(
              privateReflectionClaims.fixtureNamespace,
              options.fixtureNamespace,
            ),
            eq(privateReflectionClaims.ownerUserId, ownerUserId),
            eq(privateReflectionClaims.threadId, threadId),
            eq(privateReflectionClaims.sourceMessageId, source.id),
            eq(privateReflectionClaims.taskId, "AI-PRI-REFLECT-001"),
          ),
        )
        .limit(1);
      if (!claim || claim.status !== "started")
        return { kind: "unknown" as const };
      const markUnknown = async () => {
        await transaction
          .update(privateReflectionClaims)
          .set({ status: "delivery_unknown" })
          .where(
            and(
              eq(privateReflectionClaims.id, operationId),
              eq(privateReflectionClaims.status, "started"),
            ),
          );
        return { kind: "unknown" as const };
      };
      if (
        claim.expired ||
        (execution.status === "withheld" &&
          ([
            "timeout",
            "provider_error",
            "model_invocation_already_reserved",
            "delivery_unknown",
          ].includes(execution.failureKind) ||
            (execution.failureKind === "model_budget_exhausted" &&
              !confirmedBudgetDenial)))
      )
        return markUnknown();
      const [currentThread] = await transaction
        .select({
          version: privateThreads.version,
          status: privateThreads.status,
          currentContextSegmentId:
            privateThreadContextAuthorities.currentContextSegmentId,
          continuityEpoch: privateThreadContextAuthorities.continuityEpoch,
          contextMode: privateThreadContextAuthorities.contextMode,
          contextModeVersion:
            privateThreadContextAuthorities.contextModeVersion,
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
      const committedRuns = await transaction
        .select({
          id: privateModelRuns.id,
          idempotencyKey: privateModelRuns.idempotencyKey,
          status: privateModelRuns.status,
        })
        .from(privateModelRuns)
        .where(
          and(
            eq(privateModelRuns.threadId, threadId),
            eq(privateModelRuns.sourceMessageId, sourceMessageId),
            eq(privateModelRuns.ownerUserId, ownerUserId),
            eq(privateModelRuns.taskId, "AI-PRI-REFLECT-001"),
            eq(privateModelRuns.fixtureNamespace, options.fixtureNamespace),
          ),
        )
        .orderBy(desc(privateModelRuns.createdAt), desc(privateModelRuns.id));
      const committedRun =
        committedRuns.find((run) => run.idempotencyKey === idempotencyKey) ??
        committedRuns.find((run) => run.status === "validated");

      const [currentSource] = await readReflectionSource(transaction);
      const sourceStillCurrent = matchesCurrentReflectionSource(currentSource);

      if (committedRun) {
        // An unmarked writer raced this claim. Its provider history cannot be
        // recovered by adopting a run here; preserve the unknown fence.
        return markUnknown();
      }
      const [latestThreadRun] = await transaction
        .select({ createdAt: privateModelRuns.createdAt })
        .from(privateModelRuns)
        .where(
          and(
            eq(privateModelRuns.threadId, threadId),
            eq(privateModelRuns.ownerUserId, ownerUserId),
            eq(privateModelRuns.fixtureNamespace, options.fixtureNamespace),
          ),
        )
        .orderBy(desc(privateModelRuns.createdAt), desc(privateModelRuns.id))
        .limit(1);

      const selectedMemoryLocked = await lockPrivateReflectionMemorySources(
        transaction,
        options.fixtureNamespace,
        ownerUserId,
        compiledMemory,
      );
      const currentMemory = currentSegmentOnly
        ? []
        : await privateReflectionMemoryCompiler(
            transaction,
            options.fixtureNamespace,
            ownerUserId,
            "future_private_support",
          );
      const memoryStillCurrent =
        selectedMemoryLocked &&
        currentMemory.length === compiledMemory.length &&
        currentMemory.every(
          (item, index) =>
            item.id === compiledMemory[index]?.id &&
            item.version === compiledMemory[index]?.version,
        );

      // This is the publication eligibility point: all asynchronous
      // authority reads have finished while the thread lock is held.
      const [publicationClock] = await transaction
        .select({
          expired: sql<boolean>`${privateReflectionClaims.deadlineAt} <= clock_timestamp()`,
        })
        .from(privateReflectionClaims)
        .where(eq(privateReflectionClaims.id, operationId))
        .limit(1);
      if (!publicationClock || publicationClock.expired) return markUnknown();

      const authorityStillCurrent =
        currentThread?.status === "active" &&
        currentThread.version === source.threadVersion &&
        currentThread.currentContextSegmentId === source.contextSegmentId &&
        currentThread.continuityEpoch === source.continuityEpoch &&
        currentThread.contextMode === source.contextMode &&
        currentThread.contextModeVersion === source.contextModeVersion &&
        sourceStillCurrent &&
        memoryStillCurrent;
      const validated =
        execution.status === "validated" &&
        execution.routingSignal === null &&
        authorityStillCurrent;
      const failureKind =
        confirmedBudgetDenial && !authorityStillCurrent
          ? !sourceStillCurrent
            ? "context_revoked"
            : "authority_changed"
          : execution.status === "withheld"
            ? execution.failureKind
            : execution.routingSignal !== null
              ? "safety_signal"
              : !sourceStillCurrent
                ? "context_revoked"
                : authorityStillCurrent
                  ? null
                  : "authority_changed";
      const committedAt = new Date(
        Math.max(
          currentTime.getTime(),
          (latestThreadRun?.createdAt.getTime() ?? currentTime.getTime() - 1) +
            1,
        ),
      );

      await transaction.insert(privateModelRuns).values({
        id: operationId,
        threadId,
        ownerUserId,
        sourceMessageId,
        taskId: "AI-PRI-REFLECT-001",
        taskVersion: "1.0.0",
        promptVersion: "p1",
        schemaVersion: "1",
        idempotencyKey,
        inputManifestHash: manifestHash(
          source.id,
          source.version,
          compiledMemory,
        ),
        status: validated ? "validated" : "withheld",
        failureKind,
        returnedModel:
          validated && execution.status === "validated"
            ? execution.returnedModel
            : null,
        latencyMs:
          validated && execution.status === "validated"
            ? execution.latencyMs
            : null,
        createdAt: committedAt,
        completedAt: committedAt,
        fixtureNamespace: options.fixtureNamespace,
      });

      const [terminalRun] = await transaction
        .select({
          status: privateModelRuns.status,
          failureKind: privateModelRuns.failureKind,
          completedAt: privateModelRuns.completedAt,
        })
        .from(privateModelRuns)
        .where(eq(privateModelRuns.id, operationId))
        .limit(1);
      if (
        !terminalRun?.completedAt ||
        terminalRun.failureKind === "pending_execution" ||
        terminalRun.status !== (validated ? "validated" : "withheld")
      )
        throw new ApplicationError("internal_failure");

      if (validated) {
        if (compiledMemory.length > 0) {
          await transaction.insert(privateModelMemoryDependencies).values(
            compiledMemory.map((memory) => ({
              runId: operationId,
              itemId: memory.id,
              itemVersion: memory.version,
              fixtureNamespace: options.fixtureNamespace,
            })),
          );
        }
        const output = execution.output as { userVisibleText: string };
        await transaction.insert(privateMessages).values({
          id: createId(),
          threadId,
          ownerUserId,
          authorType: "private_ai",
          content: output.userVisibleText,
          modelRunId: operationId,
          status: "committed",
          threadSequence: currentThread.version,
          contextSegmentId: source.contextSegmentId,
          continuityEpoch: source.continuityEpoch,
          triggerOrdinal: null,
          replyToTriggerOrdinal: source.triggerOrdinal,
          futureModelUseState: "legacy_unknown",
          futureModelUseVersion: 0,
          contextAuthorityProvenance: "new_write",
          contextAuthorityRecordedAt: committedAt,
          createdAt: committedAt,
          version: 1,
          fixtureNamespace: options.fixtureNamespace,
        });
        await transaction
          .update(privateThreads)
          .set({ version: currentThread.version + 1, updatedAt: committedAt })
          .where(eq(privateThreads.id, threadId));
      }

      const [finalizedClaim] = await transaction
        .update(privateReflectionClaims)
        .set({
          status: validated ? "validated" : "known_failure",
          finalRunId: operationId,
          finalRunStatus: terminalRun.status,
          budgetDenialProof:
            confirmedBudgetDenial &&
            authorityStillCurrent &&
            terminalRun.status === "withheld" &&
            terminalRun.failureKind === "model_budget_exhausted"
              ? "budget_denied_before_handoff_v1"
              : null,
        })
        .where(
          and(
            eq(privateReflectionClaims.id, operationId),
            eq(privateReflectionClaims.status, "started"),
          ),
        )
        .returning({ id: privateReflectionClaims.id });
      if (!finalizedClaim) throw new ApplicationError("internal_failure");
      return { kind: "completed" as const, created: true, runId: operationId };
    });

    if (created.kind === "unknown")
      throw new ApplicationError("delivery_unknown");

    const thread = await readProductThread(ownerUserId, threadId);
    const [committedRun] = await options.database
      .select({
        id: privateModelRuns.id,
        sourceMessageId: privateModelRuns.sourceMessageId,
        taskId: privateModelRuns.taskId,
        status: privateModelRuns.status,
        failureKind: privateModelRuns.failureKind,
      })
      .from(privateModelRuns)
      .where(
        and(
          eq(privateModelRuns.id, created.runId),
          eq(privateModelRuns.threadId, threadId),
          eq(privateModelRuns.sourceMessageId, sourceMessageId),
          eq(privateModelRuns.taskId, "AI-PRI-REFLECT-001"),
          eq(privateModelRuns.ownerUserId, ownerUserId),
          eq(privateModelRuns.fixtureNamespace, options.fixtureNamespace),
        ),
      )
      .limit(1);

    if (!committedRun) {
      throw new ApplicationError("internal_failure");
    }

    return {
      ...thread,
      operationOutcome: reflectionOperationOutcome(
        sourceMessageId,
        committedRun,
        isRetryableModelTaskFailure(committedRun.failureKind) &&
          (await retrySourceIsCurrent()),
      ),
      runId: committedRun.id,
      idempotencyStatus: created.created
        ? ("created" as const)
        : ("replayed" as const),
    };
  }

  async function runPrivateConversationUncoalesced(
    ownerUserId: string,
    threadId: string,
    sourceMessageId: string,
    fixture: FakeModelFixtureId = "success",
    idempotencyKey = `conversation-${sourceMessageId}`,
  ) {
    if (!/^[A-Za-z0-9_-]{8,128}$/.test(idempotencyKey)) {
      throw new ApplicationError("invalid_request");
    }

    if (privateRuntimeProductExecutor) {
      const execution = await privateRuntimeProductExecutor.execute({
        ownerUserId,
        threadId,
        sourceMessageId,
        idempotencyKey,
      });
      const [committedRun] = await options.database
        .select({
          id: privateModelRuns.id,
          sourceMessageId: privateModelRuns.sourceMessageId,
          taskId: privateModelRuns.taskId,
          status: privateModelRuns.status,
          failureKind: privateModelRuns.failureKind,
          completedAt: privateModelRuns.completedAt,
        })
        .from(privateModelRuns)
        .where(
          and(
            eq(privateModelRuns.id, execution.operationId),
            eq(privateModelRuns.threadId, threadId),
            eq(privateModelRuns.sourceMessageId, sourceMessageId),
            eq(privateModelRuns.taskId, "AI-PRI-CONVERSE-001"),
            eq(privateModelRuns.ownerUserId, ownerUserId),
            eq(privateModelRuns.fixtureNamespace, options.fixtureNamespace),
          ),
        )
        .limit(1);
      if (!committedRun) throw new ApplicationError("internal_failure");
      if (
        committedRun.status !== "validated" &&
        !(
          committedRun.status === "withheld" &&
          committedRun.failureKind !== null &&
          committedRun.failureKind !== "pending_execution" &&
          committedRun.completedAt !== null
        )
      ) {
        throw new ApplicationError("conflict");
      }
      if (
        committedRun.status === "validated" &&
        (committedRun.failureKind !== null || committedRun.completedAt === null)
      ) {
        throw new ApplicationError("internal_failure");
      }

      const thread = await readProductThread(ownerUserId, threadId);
      return {
        ...thread,
        latestRun:
          thread.latestRun?.id === committedRun.id
            ? {
                ...committedRun,
                completedAt: committedRun.completedAt?.toISOString() ?? null,
                retryable: thread.latestRun.retryable,
              }
            : thread.latestRun,
        runId: committedRun.id,
        idempotencyStatus: execution.idempotencyStatus,
      };
    }

    const exactSourceSelection = await privateConversationExactSourceReader(
      options.database,
      {
        fixtureNamespace: options.fixtureNamespace,
        ownerUserId,
        threadId,
        currentMessageId: sourceMessageId,
      },
    );
    const source = exactSourceSelection.currentSource;
    const selected = exactSourceSelection.selectedTranscript;
    const currentSegmentOnly =
      exactSourceSelection.fence.contextMode === "current_segment_only";
    let personalContext: PrivatePersonalContextCompilation;
    if (currentSegmentOnly) {
      personalContext = {
        deliveryPolicy: compilePrivateConversationDeliveryPolicy([]),
        dependencies: [],
      };
    } else {
      try {
        personalContext = await personalContextCompiler(
          options.database,
          options.fixtureNamespace,
          ownerUserId,
        );
      } catch {
        personalContext = {
          deliveryPolicy: compilePrivateConversationDeliveryPolicy([]),
          dependencies: [],
        };
      }
    }
    const transcriptCharacters = selected.reduce(
      (total, item) => total + item.content.length,
      0,
    );
    const personalProjectionCandidateMode =
      privateLivingMemoryConsumerMode === "projection_candidate";
    let privateMemory: readonly PrivateConversationMemoryDependency[];
    if (currentSegmentOnly || personalProjectionCandidateMode) {
      privateMemory = [];
    } else {
      try {
        privateMemory = await privateMemoryCompiler(
          options.database,
          options.fixtureNamespace,
          ownerUserId,
          transcriptCharacters,
        );
      } catch {
        privateMemory = [];
      }
    }
    const priorRuns = await options.database
      .select({
        id: privateModelRuns.id,
        idempotencyKey: privateModelRuns.idempotencyKey,
        status: privateModelRuns.status,
        failureKind: privateModelRuns.failureKind,
      })
      .from(privateModelRuns)
      .where(
        and(
          eq(privateModelRuns.sourceMessageId, sourceMessageId),
          eq(privateModelRuns.ownerUserId, ownerUserId),
          eq(privateModelRuns.taskId, "AI-PRI-CONVERSE-001"),
          eq(privateModelRuns.fixtureNamespace, options.fixtureNamespace),
        ),
      );
    const exactTerminalRun = priorRuns.find(
      (run) =>
        run.idempotencyKey === idempotencyKey &&
        run.failureKind !== "pending_execution",
    );
    const replayedRun =
      exactTerminalRun ?? priorRuns.find((run) => run.status === "validated");
    if (replayedRun) {
      return {
        ...(await readProductThread(ownerUserId, threadId)),
        runId: replayedRun.id,
        idempotencyStatus: "replayed" as const,
      };
    }
    if (priorRuns.some((run) => run.failureKind === "delivery_unknown")) {
      throw new ApplicationError("delivery_unknown");
    }
    if (
      priorRuns.some((run) =>
        isAmbiguousPrivateConversationFailure(run.failureKind),
      )
    ) {
      throw new ApplicationError("conflict");
    }

    let personalProjectionCandidate: PrivatePersonalProjectionCompilation | null =
      null;
    if (personalProjectionCandidateMode) {
      if (currentSegmentOnly) {
        throw new ApplicationError("model_unavailable");
      }
      let result;
      try {
        result = await privatePersonalProjectionCompiler(options.database, {
          fixtureNamespace: options.fixtureNamespace,
          ownerUserId,
          transcriptCharacters,
          currentTime: now(),
        });
      } catch {
        throw new ApplicationError("model_unavailable");
      }
      if (result.kind !== "compiled") {
        throw new ApplicationError("model_unavailable");
      }
      personalProjectionCandidate = result.compilation;
    }

    let privatePersonalProjectionShadowPlan: PrivatePersonalProjectionShadowPlan | null =
      null;
    if (privateLivingMemoryConsumerMode === "shadow") {
      if (currentSegmentOnly) {
        privatePersonalProjectionShadowPlan = {
          kind: "not_compared_current_segment",
        };
      } else {
        try {
          privatePersonalProjectionShadowPlan = {
            kind: "evaluated",
            result: await privatePersonalProjectionCompiler(options.database, {
              fixtureNamespace: options.fixtureNamespace,
              ownerUserId,
              transcriptCharacters,
              currentTime: now(),
            }),
          };
        } catch {
          privatePersonalProjectionShadowPlan = {
            kind: "shadow_internal_error",
          };
        }
      }
    }

    let operationId = createId();
    const sourceIdFor = (messageId: string, version: number) =>
      `private_message:${messageId}:v${version}`;
    const memorySourceIdFor = (itemId: string, version: number) =>
      `private_memory:${itemId}:v${version}`;
    const candidateProjection = personalProjectionCandidate;
    const buildTaskRequest = (requestOperationId: string) =>
      candidateProjection
        ? projectPrivatePersonalSupportRequest({
            operationId: requestOperationId,
            ownerUserId,
            authorityVersion: exactSourceSelection.fence.threadVersion,
            selectedTranscript: selected,
            personalContext,
            personalProjection: candidateProjection,
          })
        : {
            taskId: "AI-PRI-CONVERSE-001" as const,
            taskVersion: "3.0.0" as const,
            promptVersion: "p1" as const,
            schemaVersion: "1" as const,
            operationId: requestOperationId,
            principalScope: `owner:${ownerUserId}`,
            purpose: "private_conversation",
            locale: "en" as const,
            sourceManifest: [
              ...privateMemory.map((item) => ({
                sourceId: memorySourceIdFor(item.id, item.version),
                sourceVersion: item.version,
                authority: "owner_private_memory" as const,
              })),
              ...selected.map((item) => ({
                sourceId: sourceIdFor(item.messageId, item.messageVersion),
                sourceVersion: item.messageVersion,
                authority: "owner_private" as const,
              })),
            ],
            content: [
              ...privateMemory.map((item) => ({
                sourceId: memorySourceIdFor(item.id, item.version),
                text: item.exactText,
              })),
              ...selected.map((item) => ({
                sourceId: sourceIdFor(item.messageId, item.messageVersion),
                text: item.content,
              })),
            ],
            deliveryPolicy: personalContext.deliveryPolicy,
            currentState: {
              authorityVersion: exactSourceSelection.fence.threadVersion,
              contextStatus: "active" as const,
              charterMode: null,
            },
            constraints: {
              allowedProposedActions: ["continue_without_ai" as const],
              prohibitedEffects: [
                "authorize" as const,
                "consent" as const,
                "share" as const,
                "transition_state" as const,
                "notify" as const,
              ],
            },
          };
    let taskRequest = buildTaskRequest(operationId);
    const inputManifestHash = conversationManifestHash(
      selected,
      exactSourceSelection.fence.digest,
      personalContext,
      privateMemory,
      candidateProjection ?? undefined,
    );
    const prepared = await options.database.transaction(async (transaction) => {
      await transaction.execute(sql`
        select id
        from private_threads
        where id = ${threadId}
          and owner_user_id = ${ownerUserId}
          and fixture_namespace = ${options.fixtureNamespace}
        for update
      `);
      const [existingRuntimeOperation] = await transaction
        .select({ operationId: privateRuntimeOperations.operationId })
        .from(privateRuntimeOperations)
        .where(
          and(
            eq(
              privateRuntimeOperations.fixtureNamespace,
              options.fixtureNamespace,
            ),
            eq(privateRuntimeOperations.ownerUserId, ownerUserId),
            eq(privateRuntimeOperations.threadId, threadId),
            eq(privateRuntimeOperations.sourceMessageId, sourceMessageId),
          ),
        )
        .limit(1);
      if (existingRuntimeOperation) throw new ApplicationError("conflict");
      if (
        candidateProjection &&
        !(await privatePersonalProjectionReauthorizer(
          transaction,
          {
            fixtureNamespace: options.fixtureNamespace,
            ownerUserId,
            transcriptCharacters,
            currentTime: now(),
          },
          candidateProjection,
        ).catch(() => false))
      ) {
        throw new ApplicationError("stale_version");
      }
      const currentOperations = await transaction
        .select({
          id: privateModelRuns.id,
          idempotencyKey: privateModelRuns.idempotencyKey,
          status: privateModelRuns.status,
          failureKind: privateModelRuns.failureKind,
          startedAt: privateModelRuns.startedAt,
          promptVersion: privateModelRuns.promptVersion,
        })
        .from(privateModelRuns)
        .where(
          and(
            eq(privateModelRuns.sourceMessageId, sourceMessageId),
            eq(privateModelRuns.ownerUserId, ownerUserId),
            eq(privateModelRuns.taskId, "AI-PRI-CONVERSE-001"),
            eq(privateModelRuns.fixtureNamespace, options.fixtureNamespace),
          ),
        )
        .orderBy(desc(privateModelRuns.createdAt), desc(privateModelRuns.id));
      const exactTerminal = currentOperations.find(
        (operation) =>
          operation.idempotencyKey === idempotencyKey &&
          operation.failureKind !== "pending_execution",
      );
      if (exactTerminal) {
        return { id: exactTerminal.id, replayed: true as const };
      }
      const currentValidated = currentOperations.find(
        (operation) => operation.status === "validated",
      );
      if (currentValidated) {
        return { id: currentValidated.id, replayed: true as const };
      }
      if (
        currentOperations.some(
          (operation) => operation.failureKind === "delivery_unknown",
        )
      ) {
        throw new ApplicationError("delivery_unknown");
      }
      if (
        currentOperations.some((operation) =>
          isAmbiguousPrivateConversationFailure(operation.failureKind),
        )
      ) {
        throw new ApplicationError("conflict");
      }
      if (
        currentOperations.some((operation) =>
          [
            "safety_signal",
            "provider_attempt_terminal",
            "provider_incomplete",
          ].includes(operation.failureKind ?? ""),
        )
      ) {
        throw new ApplicationError("invalid_transition");
      }
      if (
        currentOperations.some(
          (operation) =>
            operation.failureKind === "pending_execution" &&
            operation.startedAt !== null,
        )
      ) {
        throw new ApplicationError("conflict");
      }
      if (
        currentOperations.some(
          (operation) =>
            operation.failureKind === "private_source_anchor_invalid",
        )
      ) {
        throw new ApplicationError("invalid_transition");
      }
      if (
        currentOperations.some(
          (operation) =>
            operation.status === "withheld" &&
            operation.failureKind !== null &&
            operation.failureKind !== "pending_execution",
        )
      ) {
        const [latestHuman] = await transaction
          .select({ id: privateMessages.id })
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
          .limit(1);
        if (latestHuman?.id !== sourceMessageId) {
          throw new ApplicationError("stale_version");
        }
        if (
          await hasVisiblePrivateReply(transaction, {
            fixtureNamespace: options.fixtureNamespace,
            ownerUserId,
            threadId,
            continuityEpoch: source.continuityEpoch,
            triggerOrdinal: source.triggerOrdinal,
          })
        ) {
          throw new ApplicationError("invalid_transition");
        }
      }

      const currentPending = currentOperations.find(
        (operation) =>
          operation.status === "withheld" &&
          operation.failureKind === "pending_execution",
      );
      if (currentPending) {
        const storedDependencies = await transaction
          .select({
            itemId: personalContextModelDependencies.itemId,
            itemVersion: personalContextModelDependencies.itemVersion,
            ordinal: personalContextModelDependencies.ordinal,
            purpose: personalContextModelDependencies.purpose,
            policyVersion: personalContextModelDependencies.policyVersion,
            contentHash: personalContextModelDependencies.contentHash,
          })
          .from(personalContextModelDependencies)
          .where(eq(personalContextModelDependencies.runId, currentPending.id))
          .orderBy(asc(personalContextModelDependencies.ordinal));
        const storedMemoryDependencies = await transaction
          .select({
            itemId: privateModelMemoryDependencies.itemId,
            itemVersion: privateModelMemoryDependencies.itemVersion,
          })
          .from(privateModelMemoryDependencies)
          .where(eq(privateModelMemoryDependencies.runId, currentPending.id));
        const storedDependenciesMatch =
          storedDependencies.length === 0 ||
          (storedDependencies.length === personalContext.dependencies.length &&
            storedDependencies.every((stored, index) => {
              const current = personalContext.dependencies[index];
              return (
                current?.itemId === stored.itemId &&
                current.itemVersion === stored.itemVersion &&
                current.ordinal === stored.ordinal &&
                current.purpose === stored.purpose &&
                current.policyVersion === stored.policyVersion &&
                current.contentHash === stored.contentHash
              );
            }));
        const storedMemoryDependenciesMatch =
          storedMemoryDependencies.length === 0 ||
          (storedMemoryDependencies.length === privateMemory.length &&
            storedMemoryDependencies.every((stored) =>
              privateMemory.some(
                (current) =>
                  current.id === stored.itemId &&
                  current.version === stored.itemVersion,
              ),
            ));

        const storedProjectionSelectionExists =
          await privateProjectionRunSelectionExistsUsing(transaction, {
            fixtureNamespace: options.fixtureNamespace,
            runId: currentPending.id,
            ownerUserId,
          });
        const pendingCanAdoptProjection =
          candidateProjection !== null &&
          currentPending.promptVersion === "p1" &&
          !storedProjectionSelectionExists;
        const storedProjectionSelectionMatches = candidateProjection
          ? pendingCanAdoptProjection ||
            (currentPending.promptVersion === "p2" &&
              (await privateProjectionRunSelectionMatchesUsing(transaction, {
                fixtureNamespace: options.fixtureNamespace,
                runId: currentPending.id,
                ownerUserId,
                compilation: candidateProjection,
              })))
          : currentPending.promptVersion === "p1" &&
            !storedProjectionSelectionExists;

        if (
          storedDependenciesMatch &&
          storedMemoryDependenciesMatch &&
          storedProjectionSelectionMatches
        ) {
          operationId = currentPending.id;
          const claimedAt = now();
          await transaction
            .update(privateModelRuns)
            .set({
              taskVersion: "3.0.0",
              promptVersion: taskRequest.promptVersion,
              schemaVersion: "1",
              idempotencyKey,
              inputManifestHash,
              status: "withheld",
              failureKind: "pending_execution",
              returnedModel: null,
              latencyMs: null,
              startedAt: claimedAt,
              completedAt: null,
            })
            .where(eq(privateModelRuns.id, currentPending.id));
          if (
            storedDependencies.length === 0 &&
            personalContext.dependencies.length > 0
          ) {
            await transaction.insert(personalContextModelDependencies).values(
              personalContext.dependencies.map((dependency) => ({
                runId: operationId,
                ownerUserId,
                itemId: dependency.itemId,
                itemVersion: dependency.itemVersion,
                purpose: dependency.purpose,
                policyVersion: dependency.policyVersion,
                ordinal: dependency.ordinal,
                contentHash: dependency.contentHash,
                fixtureNamespace: options.fixtureNamespace,
              })),
            );
          }
          if (
            storedMemoryDependencies.length === 0 &&
            privateMemory.length > 0
          ) {
            await transaction.insert(privateModelMemoryDependencies).values(
              privateMemory.map((memory) => ({
                runId: operationId,
                itemId: memory.id,
                itemVersion: memory.version,
                fixtureNamespace: options.fixtureNamespace,
              })),
            );
          }
          if (pendingCanAdoptProjection) {
            await insertPrivateProjectionRunSelectionUsing(transaction, {
              fixtureNamespace: options.fixtureNamespace,
              runId: operationId,
              ownerUserId,
              compilation: candidateProjection,
            });
          }
          return {
            id: operationId,
            replayed: false as const,
            claimedAt,
            claimedKey: idempotencyKey,
          };
        }

        await transaction
          .update(privateModelRuns)
          .set({
            inputManifestHash,
            status: "withheld",
            failureKind: "authority_changed",
            returnedModel: null,
            latencyMs: null,
            completedAt: now(),
          })
          .where(eq(privateModelRuns.id, currentPending.id));
      }

      operationId = createId();
      const storedIdempotencyKey =
        currentOperations.length === 0
          ? idempotencyKey
          : `${idempotencyKey.slice(0, 80)}_${createHash("sha256")
              .update(operationId, "utf8")
              .digest("hex")
              .slice(0, 16)}`;
      const startedAt = now();
      await transaction.insert(privateModelRuns).values({
        id: operationId,
        threadId,
        ownerUserId,
        sourceMessageId,
        taskId: "AI-PRI-CONVERSE-001",
        taskVersion: "3.0.0",
        promptVersion: taskRequest.promptVersion,
        schemaVersion: "1",
        idempotencyKey: storedIdempotencyKey,
        inputManifestHash,
        status: "withheld",
        failureKind: "pending_execution",
        createdAt: startedAt,
        startedAt,
        fixtureNamespace: options.fixtureNamespace,
      });
      if (personalContext.dependencies.length > 0) {
        await transaction.insert(personalContextModelDependencies).values(
          personalContext.dependencies.map((dependency) => ({
            runId: operationId,
            ownerUserId,
            itemId: dependency.itemId,
            itemVersion: dependency.itemVersion,
            purpose: dependency.purpose,
            policyVersion: dependency.policyVersion,
            ordinal: dependency.ordinal,
            contentHash: dependency.contentHash,
            fixtureNamespace: options.fixtureNamespace,
          })),
        );
      }
      if (privateMemory.length > 0) {
        await transaction.insert(privateModelMemoryDependencies).values(
          privateMemory.map((memory) => ({
            runId: operationId,
            itemId: memory.id,
            itemVersion: memory.version,
            fixtureNamespace: options.fixtureNamespace,
          })),
        );
      }
      if (candidateProjection) {
        await insertPrivateProjectionRunSelectionUsing(transaction, {
          fixtureNamespace: options.fixtureNamespace,
          runId: operationId,
          ownerUserId,
          compilation: candidateProjection,
        });
      }
      return {
        id: operationId,
        replayed: false as const,
        claimedAt: startedAt,
        claimedKey: storedIdempotencyKey,
      };
    });
    if (prepared.replayed) {
      return {
        ...(await readProductThread(ownerUserId, threadId)),
        runId: prepared.id,
        idempotencyStatus: "replayed" as const,
      };
    }
    operationId = prepared.id;
    taskRequest = buildTaskRequest(operationId);
    const sourceCapacityKey = `${ownerUserId}:${threadId}:${sourceMessageId}`;
    const threadCapacityKey = `${ownerUserId}:${threadId}`;
    const activeCount = activeConversationCounts.get(threadCapacityKey) ?? 0;
    const activeSourceExecution =
      activeConversationSources.get(sourceCapacityKey);
    if (!activeSourceExecution && activeCount >= 2) {
      // This worker has not invoked the provider. Finalize only the claim it
      // owns; if the write fails or ownership changed, leave it conservative.
      await options.database.transaction(async (transaction) => {
        await transaction.execute(sql`
          select id
          from private_threads
          where id = ${threadId}
            and owner_user_id = ${ownerUserId}
            and fixture_namespace = ${options.fixtureNamespace}
          for update
        `);
        const finalized = await transaction
          .update(privateModelRuns)
          .set({
            idempotencyKey,
            failureKind: "rate_limited",
            completedAt: now(),
          })
          .where(
            and(
              eq(privateModelRuns.id, operationId),
              eq(privateModelRuns.fixtureNamespace, options.fixtureNamespace),
              eq(privateModelRuns.ownerUserId, ownerUserId),
              eq(privateModelRuns.failureKind, "pending_execution"),
              eq(privateModelRuns.startedAt, prepared.claimedAt),
              eq(privateModelRuns.idempotencyKey, prepared.claimedKey),
            ),
          )
          .returning({ id: privateModelRuns.id });
        if (finalized.length !== 1) throw new ApplicationError("conflict");
      });
      throw new ApplicationError("rate_limited");
    }
    let execution;
    if (activeSourceExecution) {
      execution = await activeSourceExecution;
    } else {
      activeConversationCounts.set(threadCapacityKey, activeCount + 1);
      const executionPromise = (async () => {
        let shadowPlan: PrivateConversationShadowIntegrationPlan | null = null;
        let dispatchRequest: unknown = taskRequest;
        let candidateCtxIsCurrent = true;
        if (modelInputVNextExecutionAdmission.mode === "shadow") {
          try {
            const authoritySnapshot =
              await privateConversationModelInputAuthorityReader(
                options.database,
                {
                  fixtureNamespace: options.fixtureNamespace,
                  ownerUserId,
                  threadId,
                  operationId,
                  sourceMessageId,
                },
              );
            shadowPlan = preparePrivateConversationShadowIntegration({
              namespace: options.fixtureNamespace,
              operationId,
              ownerUserId,
              threadId,
              currentMessageId: sourceMessageId,
              legacyAuthorityVersion: exactSourceSelection.fence.threadVersion,
              selectedTranscript: selected,
              availableMessages: selected.map((message) => ({
                id: message.messageId,
                content: message.content,
                version: message.messageVersion,
                threadSequence: message.order,
              })),
              confirmedMemory: privateMemory,
              personalContext,
              authoritySnapshot,
            });
            if (shadowPlan.kind === "prepared") {
              if (candidateProjection) {
                const compiled = compilePrivatePersonalSupportVNextCandidate(
                  shadowPlan.preparation,
                  candidateProjection,
                );
                const candidateInput =
                  compiled.status === "accepted"
                    ? compiled.input
                    : compiled.status === "accepted_shadow_only"
                      ? compiled.candidate
                      : null;
                const requestPersonalSupportContext =
                  "personalSupportContext" in taskRequest
                    ? taskRequest.personalSupportContext
                    : undefined;
                candidateCtxIsCurrent =
                  candidateInput !== null &&
                  candidateInput.inputProfileId ===
                    "private_conversation_personal_support_v1" &&
                  JSON.stringify(
                    candidateInput.protectedCurrentState.taskState,
                  ) ===
                    JSON.stringify({
                      inputProfileId:
                        "private_conversation_personal_support_v1",
                      deliveryPolicy: taskRequest.deliveryPolicy,
                      personalSupportContext: requestPersonalSupportContext,
                    });
              } else {
                dispatchRequest = shadowPlan.legacyRequest;
              }
            } else if (candidateProjection) {
              candidateCtxIsCurrent = false;
            }
          } catch {
            shadowPlan = { kind: "shadow_internal_error" };
            if (candidateProjection) candidateCtxIsCurrent = false;
          }
        }

        const execution: ModelTaskExecutionResult = candidateCtxIsCurrent
          ? await executeModelTask({
              admission: modelInputVNextExecutionAdmission,
              createAdapter: () => modelAdapterFactory(fixture),
              request: dispatchRequest,
              privateConversationCurrentSource: {
                messageId: source.id,
                messageVersion: source.version,
              },
              forbiddenOutputCanaries: options.forbiddenOutputCanaries ?? [],
              readCurrentAuthority: async () => {
                const [exactSourceAuthority, currentMemory, currentProjection] =
                  await Promise.all([
                    privateConversationExactSourceReauthorizer(
                      options.database,
                      exactSourceSelection.fence,
                    ).catch(() => ({ status: "context_revoked" as const })),
                    privateMemory.length === 0
                      ? Promise.resolve(true)
                      : privateMemoryReauthorizer(
                          options.database,
                          options.fixtureNamespace,
                          ownerUserId,
                          privateMemory,
                        ).catch(() => null),
                    candidateProjection
                      ? Promise.all([
                          privatePersonalProjectionReauthorizer(
                            options.database,
                            {
                              fixtureNamespace: options.fixtureNamespace,
                              ownerUserId,
                              transcriptCharacters,
                              currentTime: now(),
                            },
                            candidateProjection,
                          ).catch(() => false),
                          privateProjectionRunSelectionMatchesUsing(
                            options.database,
                            {
                              fixtureNamespace: options.fixtureNamespace,
                              runId: operationId,
                              ownerUserId,
                              compilation: candidateProjection,
                            },
                          ).catch(() => false),
                        ]).then(
                          ([projection, receipt]) => projection && receipt,
                        )
                      : Promise.resolve(true),
                  ]);
                const memoryStillCurrent =
                  privateMemory.length === 0 ||
                  (currentMemory !== null && currentMemory);
                if (
                  exactSourceAuthority.status === "context_revoked" ||
                  !memoryStillCurrent ||
                  !currentProjection
                ) {
                  return {
                    authorityVersion: exactSourceSelection.fence.threadVersion,
                    contextStatus: "revoked" as const,
                  };
                }
                return {
                  authorityVersion:
                    exactSourceAuthority.status === "current"
                      ? exactSourceSelection.fence.threadVersion
                      : exactSourceSelection.fence.threadVersion + 1,
                  contextStatus: "active" as const,
                };
              },
            })
          : {
              status: "withheld",
              failureKind: "invalid_request",
              applicationErrorCode: "invalid_request",
              retryable: false,
            };

        if (
          modelInputVNextExecutionAdmission.mode === "shadow" &&
          !candidateProjection &&
          shadowPlan &&
          privateConversationShadowObserver
        ) {
          try {
            const event = finalizePrivateConversationShadowComparison(
              shadowPlan,
              {
                namespace: options.fixtureNamespace,
                operationId,
                legacySelectedCount: taskRequest.sourceManifest.length,
                execution,
              },
            );
            privateConversationShadowObserver.observe({
              kind: "eligible",
              event,
            });
          } catch {
            // Shadow comparison and observation cannot alter legacy execution.
          }
        }
        return execution;
      })();
      activeConversationSources.set(sourceCapacityKey, executionPromise);
      try {
        execution = await executionPromise;
      } finally {
        activeConversationSources.delete(sourceCapacityKey);
        const remaining =
          (activeConversationCounts.get(threadCapacityKey) ?? 1) - 1;
        if (remaining <= 0) activeConversationCounts.delete(threadCapacityKey);
        else activeConversationCounts.set(threadCapacityKey, remaining);
      }
    }
    const currentTime = now();

    const created = await options.database.transaction(async (transaction) => {
      await transaction.execute(sql`
        select id
        from private_threads
        where id = ${threadId}
          and owner_user_id = ${ownerUserId}
          and fixture_namespace = ${options.fixtureNamespace}
        for update
      `);
      const [currentThread] = await transaction
        .select({
          version: privateThreads.version,
          status: privateThreads.status,
        })
        .from(privateThreads)
        .where(
          and(
            eq(privateThreads.id, threadId),
            eq(privateThreads.ownerUserId, ownerUserId),
            eq(privateThreads.fixtureNamespace, options.fixtureNamespace),
          ),
        )
        .limit(1);
      const [committedRun] = await transaction
        .select({
          id: privateModelRuns.id,
          idempotencyKey: privateModelRuns.idempotencyKey,
          status: privateModelRuns.status,
        })
        .from(privateModelRuns)
        .where(
          and(
            eq(privateModelRuns.sourceMessageId, sourceMessageId),
            eq(privateModelRuns.ownerUserId, ownerUserId),
            eq(privateModelRuns.taskId, "AI-PRI-CONVERSE-001"),
            eq(privateModelRuns.fixtureNamespace, options.fixtureNamespace),
          ),
        )
        .orderBy(desc(privateModelRuns.createdAt))
        .limit(1);
      if (committedRun?.status === "validated") {
        return { created: false, runId: committedRun.id };
      }

      const exactSourceAuthority =
        await loadPrivateConversationExactSourceReauthorizationUsing(
          transaction,
          exactSourceSelection.fence,
        ).catch(() => ({ status: "context_revoked" as const }));
      let projectionOwnerUnavailable = false;
      if (candidateProjection) {
        try {
          projectionOwnerUnavailable = !(await transaction.transaction(
            async (savepoint) => {
              const owner = await savepoint.execute(sql`
                select id from users
                where fixture_namespace = ${options.fixtureNamespace}
                  and id = ${ownerUserId}
                for share nowait
              `);
              return owner.rowCount === 1;
            },
          ));
        } catch {
          projectionOwnerUnavailable = true;
        }
      }
      let personalContextStillCurrent = !projectionOwnerUnavailable;
      if (
        personalContext.dependencies.length > 0 &&
        !projectionOwnerUnavailable
      ) {
        await transaction.execute(sql`
          select id
          from users
          where fixture_namespace = ${options.fixtureNamespace}
            and id = ${ownerUserId}
          for share
        `);
        try {
          const currentPersonalContext = await personalContextCompiler(
            transaction,
            options.fixtureNamespace,
            ownerUserId,
          );
          personalContextStillCurrent = samePrivatePersonalContextDependencies(
            personalContext.dependencies,
            currentPersonalContext.dependencies,
          );
        } catch {
          personalContextStillCurrent = false;
        }
      }
      let privateMemoryStillCurrent = true;
      if (privateMemory.length > 0) {
        await transaction.execute(sql`
          select id
          from private_memory_items
          where fixture_namespace = ${options.fixtureNamespace}
            and owner_user_id = ${ownerUserId}
          for share
        `);
        try {
          privateMemoryStillCurrent = await privateMemoryReauthorizer(
            transaction,
            options.fixtureNamespace,
            ownerUserId,
            privateMemory,
          );
        } catch {
          privateMemoryStillCurrent = false;
        }
      }
      let personalProjectionStillCurrent = true;
      let personalProjectionCheckUnavailable = projectionOwnerUnavailable;
      if (candidateProjection && !projectionOwnerUnavailable) {
        try {
          personalProjectionStillCurrent = await transaction.transaction(
            async (savepoint) => {
              const input = {
                fixtureNamespace: options.fixtureNamespace,
                ownerUserId,
                transcriptCharacters,
                currentTime: now(),
              };
              return (
                (await lockPrivatePersonalProjectionSourcesUsing(
                  savepoint,
                  input,
                  candidateProjection,
                )) &&
                (await privatePersonalProjectionReauthorizer(
                  savepoint,
                  input,
                  candidateProjection,
                )) &&
                (await privateProjectionRunSelectionMatchesUsing(savepoint, {
                  fixtureNamespace: options.fixtureNamespace,
                  runId: operationId,
                  ownerUserId,
                  compilation: candidateProjection,
                }))
              );
            },
          );
        } catch {
          personalProjectionStillCurrent = false;
          personalProjectionCheckUnavailable = true;
        }
      }
      const authorityStillCurrent =
        currentThread?.status === "active" &&
        currentThread.version === exactSourceSelection.fence.threadVersion &&
        exactSourceAuthority.status === "current" &&
        personalContextStillCurrent &&
        privateMemoryStillCurrent &&
        personalProjectionStillCurrent;
      const validated =
        execution.status === "validated" &&
        execution.routingSignal === null &&
        authorityStillCurrent;
      const failureKind =
        execution.status === "withheld"
          ? execution.failureKind
          : execution.routingSignal !== null
            ? "safety_signal"
            : authorityStillCurrent
              ? null
              : personalProjectionCheckUnavailable
                ? "authority_check_unavailable"
                : "authority_changed";

      await transaction
        .update(privateModelRuns)
        .set({
          idempotencyKey,
          inputManifestHash,
          status: validated ? "validated" : "withheld",
          failureKind,
          returnedModel:
            validated && execution.status === "validated"
              ? execution.returnedModel
              : null,
          latencyMs:
            validated && execution.status === "validated"
              ? execution.latencyMs
              : null,
          completedAt: currentTime,
        })
        .where(eq(privateModelRuns.id, operationId));
      const existingDependencies = await transaction
        .select({ ordinal: privateModelMessageDependencies.ordinal })
        .from(privateModelMessageDependencies)
        .where(eq(privateModelMessageDependencies.runId, operationId))
        .limit(1);
      if (
        existingDependencies.length === 0 &&
        exactSourceAuthority.status === "current"
      ) {
        await transaction.insert(privateModelMessageDependencies).values(
          selected.map((item) => ({
            runId: operationId,
            messageId: item.messageId,
            messageVersion: item.messageVersion,
            ordinal: item.ordinal,
            contentHash: item.contentHash,
            fixtureNamespace: options.fixtureNamespace,
          })),
        );
      }

      if (validated && currentThread && execution.status === "validated") {
        const output = execution.output as { userVisibleText: string };
        await transaction.insert(privateMessages).values({
          id: createId(),
          threadId,
          ownerUserId,
          authorType: "private_ai",
          content: output.userVisibleText,
          modelRunId: operationId,
          status: "committed",
          threadSequence: currentThread.version,
          contextSegmentId: source.contextSegmentId,
          continuityEpoch: source.continuityEpoch,
          triggerOrdinal: null,
          replyToTriggerOrdinal: source.triggerOrdinal,
          futureModelUseState: "legacy_unknown",
          futureModelUseVersion: 0,
          contextAuthorityProvenance: "new_write",
          contextAuthorityRecordedAt: currentTime,
          createdAt: currentTime,
          version: 1,
          fixtureNamespace: options.fixtureNamespace,
        });
        await transaction
          .update(privateThreads)
          .set({ version: currentThread.version + 1, updatedAt: currentTime })
          .where(eq(privateThreads.id, threadId));
      }
      return { created: true, runId: operationId };
    });

    const thread = await readProductThread(ownerUserId, threadId);
    const [committedRun] = await options.database
      .select({
        id: privateModelRuns.id,
        sourceMessageId: privateModelRuns.sourceMessageId,
        taskId: privateModelRuns.taskId,
        status: privateModelRuns.status,
        failureKind: privateModelRuns.failureKind,
        completedAt: privateModelRuns.completedAt,
      })
      .from(privateModelRuns)
      .where(
        and(
          eq(privateModelRuns.id, created.runId),
          eq(privateModelRuns.ownerUserId, ownerUserId),
          eq(privateModelRuns.fixtureNamespace, options.fixtureNamespace),
        ),
      )
      .limit(1);
    if (!committedRun) {
      throw new ApplicationError("internal_failure");
    }
    if (
      privateLivingMemoryConsumerMode === "shadow" &&
      privatePersonalProjectionShadowPlan &&
      privatePersonalProjectionShadowObserver
    ) {
      try {
        let stillCurrent =
          committedRun.failureKind !== "authority_changed" &&
          committedRun.failureKind !== "context_revoked";
        if (
          stillCurrent &&
          privatePersonalProjectionShadowPlan.kind === "evaluated" &&
          privatePersonalProjectionShadowPlan.result.kind === "compiled"
        ) {
          stillCurrent = await privatePersonalProjectionReauthorizer(
            options.database,
            {
              fixtureNamespace: options.fixtureNamespace,
              ownerUserId,
              transcriptCharacters,
              currentTime: now(),
            },
            privatePersonalProjectionShadowPlan.result.compilation,
          );
        }
        privatePersonalProjectionShadowObserver.observe(
          buildPrivatePersonalProjectionShadowEvent({
            namespace: options.fixtureNamespace,
            operationId: committedRun.id,
            legacyMemory: privateMemory,
            plan: privatePersonalProjectionShadowPlan,
            stillCurrent,
          }),
        );
      } catch {
        // Provider-inert shadow observation cannot alter legacy execution.
      }
    }
    return {
      ...thread,
      latestRun:
        thread.latestRun?.id === committedRun.id
          ? {
              ...committedRun,
              completedAt: committedRun.completedAt?.toISOString() ?? null,
              retryable: thread.latestRun.retryable,
            }
          : thread.latestRun,
      runId: committedRun.id,
      idempotencyStatus: created.created
        ? ("created" as const)
        : ("replayed" as const),
    };
  }

  const activeConversationRequests = new Map<
    string,
    {
      idempotencyKey: string;
      promise: ReturnType<typeof runPrivateConversationUncoalesced>;
    }
  >();

  function runPrivateConversation(
    ownerUserId: string,
    threadId: string,
    sourceMessageId: string,
    fixture: FakeModelFixtureId = "success",
    idempotencyKey = `conversation-${sourceMessageId}`,
  ): ReturnType<typeof runPrivateConversationUncoalesced> {
    if (!/^[A-Za-z0-9_-]{8,128}$/.test(idempotencyKey)) {
      return runPrivateConversationUncoalesced(
        ownerUserId,
        threadId,
        sourceMessageId,
        fixture,
        idempotencyKey,
      );
    }

    const requestKey = `${ownerUserId}:${threadId}:${sourceMessageId}`;
    const activeRequest = activeConversationRequests.get(requestKey);
    if (activeRequest) {
      if (
        privateRuntimeProductExecutor &&
        activeRequest.idempotencyKey !== idempotencyKey
      ) {
        return runPrivateConversationUncoalesced(
          ownerUserId,
          threadId,
          sourceMessageId,
          fixture,
          idempotencyKey,
        );
      }
      if (activeRequest.idempotencyKey !== idempotencyKey) {
        return activeRequest.promise.then((result) => {
          const conversation = result.conversationStatusRun;
          if (
            conversation?.id !== result.runId ||
            conversation.sourceMessageId !== sourceMessageId ||
            conversation.status !== "validated"
          ) {
            throw new ApplicationError("conflict");
          }
          return { ...result, idempotencyStatus: "replayed" as const };
        });
      }
      return activeRequest.promise.then((result) => ({
        ...result,
        idempotencyStatus: "replayed" as const,
      }));
    }

    const trackedRequest = Promise.resolve()
      .then(() =>
        runPrivateConversationUncoalesced(
          ownerUserId,
          threadId,
          sourceMessageId,
          fixture,
          idempotencyKey,
        ),
      )
      .finally(() => {
        activeConversationRequests.delete(requestKey);
      });
    activeConversationRequests.set(requestKey, {
      idempotencyKey,
      promise: trackedRequest,
    });
    return trackedRequest;
  }

  return {
    appendHumanMessage,
    archiveConversation,
    getDailyThread,
    getOrCreateDailyThread,
    getThread: readThread,
    listThreadPages: (
      ownerUserId: string,
      status: "active" | "archived" | "all",
      cursor?: string,
    ) => {
      if (!paginatedReadService) throw new ApplicationError("internal_failure");
      return paginatedReadService.listThreads(ownerUserId, status, cursor);
    },
    getThreadPage: (ownerUserId: string, threadId: string, cursor?: string) => {
      if (!paginatedReadService) throw new ApplicationError("internal_failure");
      return paginatedReadService.readTranscriptPage(
        ownerUserId,
        threadId,
        cursor,
      );
    },
    getRunHistoryPage: (
      ownerUserId: string,
      threadId: string,
      cursor?: string,
    ) => {
      if (!paginatedReadService) throw new ApplicationError("internal_failure");
      return paginatedReadService.readRunHistoryPage(
        ownerUserId,
        threadId,
        cursor,
      );
    },
    reopenConversation,
    resetContinuity,
    enterCurrentSegmentOnly,
    withdrawMessageFutureUse,
    startNewConversation,
    runPrivateConversation,
    runPrivateReflection,
  };
}
