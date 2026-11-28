import { createHash, randomUUID } from "node:crypto";

import { and, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";

import type { ModelAdapter } from "@/server/ai/adapter/model-adapter";
import { applicationErrorForModelTaskFailure } from "@/server/ai/contracts/model-task-failure";
import { projectSharedExactLongHistoryCandidateToModelTaskRequest } from "@/server/ai/contracts/model-input-vnext-shared-long-history-runtime-projection";
import { sharedConversationOutputSchema } from "@/server/ai/contracts/output/shared-task-outputs";
import { resolveModelTaskConfiguration } from "@/server/ai/contracts/task-registry";
import {
  createFakeModelAdapter,
  type FakeModelFixtureId,
} from "@/server/ai/fake/fake-model-adapter";
import {
  executeModelTask,
  type ModelTaskFailureKind,
} from "@/server/ai/pipeline/execute-model-task";
import {
  disabledModelInputVNextExecutionAdmission,
  type ModelInputVNextExecutionAdmission,
} from "@/server/ai/pipeline/model-input-vnext-execution-admission";
import { getSharedAiSourceTimeEnvironment } from "@/server/config/shared-ai-source-time-environment";
import {
  disabledSharedExactLongHistoryEnvironment,
  type SharedExactLongHistoryEnvironment,
} from "@/server/config/shared-exact-long-history-environment";
import type { EmorapyDatabase } from "@/server/data/database";
import {
  hashSharedRelationshipContextShadowRequest,
  observeSharedRelationshipContextShadowPhaseUsing,
  prepareSharedRelationshipContextShadowAttemptUsing,
  readSharedRelationshipContextCandidateRetryDispositionUsing,
  type SharedRelationshipContextShadowRuntimeMode,
} from "@/server/domain/living-memory/living-memory-shared-context-shadow-runtime";
import { lockRelationshipAuthorityForCaseUsing } from "@/server/domain/relationship/relationship-authority-lock";
import {
  aiInterventions,
  decisionCoreManifestItems,
  decisionCoreManifests,
  roomCharterVersions,
  roomMessages,
} from "@/server/data/schema";
import { compileDirectMentionConversationCore } from "@/server/domain/room/decision-core-compiler";
import { isAmbiguousDirectMentionFailure } from "@/server/domain/room/direct-mention-recovery";
import { hasDirectEmorapyMention } from "@/server/domain/room/direct-mention-policy";
import { publishFacilitatorRoomMessageUsing } from "@/server/domain/room/facilitator-room-publication";
import { isPostgresUniqueViolation } from "@/server/domain/relationship/relationship-contracts";
import { authorizeRoomUsing } from "@/server/domain/room/room-service";
import { readCurrentSharedLongHistoryCharterUsing } from "@/server/domain/room/shared-long-history-charter-service";
import { createSharedLongHistoryExactSelector } from "@/server/domain/room/shared-long-history-exact-selector";
import {
  materializeSharedExactLongHistoryCandidateUsing,
  prepareSharedExactLongHistoryRuntimeUsing,
} from "@/server/domain/room/shared-exact-long-history-runtime";
import { roomInterventionRequestSchema } from "@/server/domain/room/room-request-schemas";
import { readCurrentSharedFrameUsing } from "@/server/domain/room/shared-frame-read-model";
import {
  assertExactSelectedRoomMessagesUsing,
  assertSharedAiSourceTimeGateUsing,
  deriveRoomMessageSourceTime,
  historicalAiCompatibilityDigest,
  isSharedAiSourceTimeSelectionEnabledUsing,
  lockSourceTimeDispatchAuthorityUsing,
  recordSharedAiSourceTimeReceiptUsing,
  selectEligibleConversationMessagesUsing,
  sharedAiSourceTimeSourceSetDigest,
  type SharedAiSourceTimeRuntime,
} from "@/server/domain/room/shared-ai-source-time-authority";
import { readDisplayedInterventionUsing } from "@/server/domain/room/shared-intervention-read-model";
import {
  readSharedRuntimeRoomLaneUsing,
  type SharedRuntimeRoomAdmissionContext,
} from "@/server/domain/room/shared-runtime-room-admission";
import type { SharedDirectMentionProvider } from "@/server/runtime/shared-direct-mention-provider";
import { ApplicationError } from "@/shared/contracts/application-error";
import type { FacilitatorRoomMessageReadModel } from "@/shared/contracts/room";

type InterventionTransaction = Parameters<
  Parameters<EmorapyDatabase["transaction"]>[0]
>[0];
export type InterventionDatabase = EmorapyDatabase | InterventionTransaction;

type Options = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  now?: () => Date;
  createId?: () => string;
  modelAdapterFactory?: (fixture: FakeModelFixtureId) => ModelAdapter;
  directMentionProvider?: SharedDirectMentionProvider;
  modelInputVNextExecutionAdmission?: ModelInputVNextExecutionAdmission;
  forbiddenOutputCanaries?: readonly string[];
  sourceTimeRuntime?: SharedAiSourceTimeRuntime;
  sharedRuntimeRoomAdmissionContext?: SharedRuntimeRoomAdmissionContext;
  sharedExactLongHistoryEnvironment?: SharedExactLongHistoryEnvironment;
  sharedLongHistoryExactSelector?: ReturnType<
    typeof createSharedLongHistoryExactSelector
  >;
  beforeSourceTimeDispatch?: () => Promise<void>;
  sharedRelationshipContextShadowMode?: SharedRelationshipContextShadowRuntimeMode;
}>;

const inputSchema = roomInterventionRequestSchema.extend({
  idempotencyKey: z.string().regex(/^[A-Za-z0-9_-]{8,128}$/),
  fixture: z
    .enum([
      "success",
      "refusal",
      "invalid_schema",
      "extra_effect_field",
      "wrong_provenance",
      "hidden_content_canary",
      "timeout",
      "rate_limited",
      "delayed_success",
      "revoked_context",
      "safety_signal",
    ])
    .optional(),
});

const commandType = "shared_intervention.request";

export function hashInterventionValue(value: unknown) {
  return createHash("sha256")
    .update(typeof value === "string" ? value : JSON.stringify(value))
    .digest("hex");
}

function activeInterventionCharterMode(
  mode: "listen" | "mention" | "guide",
): "mention" | "guide" {
  if (mode === "listen") throw new ApplicationError("charter_required");
  return mode;
}

export function applicationErrorForInterventionFailure(failureKind: string) {
  if (isAmbiguousDirectMentionFailure(failureKind)) {
    return new ApplicationError("delivery_unknown");
  }
  if (failureKind === "max_output_tokens") {
    return new ApplicationError("model_unavailable");
  }
  return failureKind === "safety_signal"
    ? new ApplicationError("safety_hold")
    : applicationErrorForModelTaskFailure(failureKind);
}

export async function readEffectiveInterventionCharter(
  database: InterventionDatabase,
  fixtureNamespace: string,
  caseId: string,
) {
  const rows = await database
    .select({
      id: roomCharterVersions.id,
      version: roomCharterVersions.version,
      mode: roomCharterVersions.mode,
      triggerSet: roomCharterVersions.triggerSet,
      status: roomCharterVersions.status,
    })
    .from(roomCharterVersions)
    .where(
      and(
        eq(roomCharterVersions.caseId, caseId),
        eq(roomCharterVersions.fixtureNamespace, fixtureNamespace),
        inArray(roomCharterVersions.status, ["effective", "pending"]),
      ),
    );
  const effective = rows.find((row) => row.status === "effective");
  const pending = rows.find((row) => row.status === "pending") ?? null;
  if (!effective) throw new ApplicationError("internal_failure");
  return { effective, pending };
}

async function readDirectMention(
  database: InterventionDatabase,
  fixtureNamespace: string,
  caseId: string,
  actorUserId: string,
  messageId: string,
) {
  const [message] = await database
    .select({
      id: roomMessages.id,
      caseId: roomMessages.caseId,
      authorType: roomMessages.authorType,
      authorUserId: roomMessages.authorUserId,
      messageType: roomMessages.messageType,
      text: roomMessages.displayContent,
      roomVersion: roomMessages.roomVersion,
      messageSequence: roomMessages.messageSequence,
      version: roomMessages.version,
      facilitatorRequested: roomMessages.facilitatorRequested,
      createdAt: roomMessages.createdAt,
    })
    .from(roomMessages)
    .where(
      and(
        eq(roomMessages.id, messageId),
        eq(roomMessages.fixtureNamespace, fixtureNamespace),
        isNull(roomMessages.invalidatedAt),
      ),
    )
    .limit(1);
  if (!message || message.caseId !== caseId) {
    throw new ApplicationError("invalid_transition");
  }
  if (message.authorUserId !== actorUserId) {
    throw new ApplicationError("forbidden");
  }
  if (
    message.authorType !== "human" ||
    message.messageType !== "human" ||
    message.version !== 1 ||
    !message.messageSequence ||
    !message.facilitatorRequested ||
    !hasDirectEmorapyMention(message.text)
  ) {
    throw new ApplicationError("invalid_transition");
  }
  return {
    messageId: message.id,
    messageVersion: message.version,
    authorUserId: actorUserId,
    exactText: message.text,
    roomVersion: message.roomVersion,
    messageSequence: message.messageSequence,
    createdAt: message.createdAt,
  };
}

export function createSharedInterventionService(options: Options) {
  const now = options.now ?? (() => new Date());
  const createId = options.createId ?? randomUUID;
  const modelAdapterFactory =
    options.modelAdapterFactory ??
    ((fixture: FakeModelFixtureId) => createFakeModelAdapter({ fixture }));
  const modelInputVNextExecutionAdmission =
    options.modelInputVNextExecutionAdmission ??
    disabledModelInputVNextExecutionAdmission;
  const sourceTimeRuntime = options.sourceTimeRuntime ?? {
    ...getSharedAiSourceTimeEnvironment(),
    modelProvider: "fake" as const,
  };
  const directMentionProvider =
    sourceTimeRuntime.modelProvider === "openai"
      ? options.directMentionProvider
      : undefined;
  const sharedExactLongHistoryEnvironment =
    options.sharedExactLongHistoryEnvironment ??
    disabledSharedExactLongHistoryEnvironment;
  const sharedLongHistoryExactSelector =
    options.sharedLongHistoryExactSelector ??
    createSharedLongHistoryExactSelector({
      database: options.database,
      fixtureNamespace: options.fixtureNamespace,
      now,
    });
  const sharedRelationshipContextShadowMode =
    options.sharedRelationshipContextShadowMode ?? "disabled";
  const activeConversationSources = new Map<string, string>();
  const activeConversationCases = new Map<string, string>();

  function releaseConversationCapacity(caseId: string, operationId: string) {
    if (activeConversationCases.get(caseId) === operationId) {
      activeConversationCases.delete(caseId);
    }
    for (const [source, owner] of activeConversationSources) {
      if (owner === operationId) activeConversationSources.delete(source);
    }
  }

  async function readDisplayedResult(
    database: InterventionDatabase,
    actorUserId: string,
    caseId: string,
    interventionId: string,
  ) {
    await authorizeRoomUsing(
      database,
      options.fixtureNamespace,
      actorUserId,
      caseId,
    );
    const [row] = await database
      .select({
        messageId: roomMessages.id,
        text: roomMessages.displayContent,
        status: roomMessages.status,
        version: roomMessages.version,
        roomVersion: roomMessages.roomVersion,
        createdAt: roomMessages.createdAt,
      })
      .from(aiInterventions)
      .innerJoin(
        roomMessages,
        eq(roomMessages.id, aiInterventions.displayMessageId),
      )
      .where(
        and(
          eq(aiInterventions.id, interventionId),
          eq(aiInterventions.caseId, caseId),
          eq(aiInterventions.status, "displayed"),
          eq(aiInterventions.fixtureNamespace, options.fixtureNamespace),
          eq(roomMessages.fixtureNamespace, options.fixtureNamespace),
        ),
      )
      .limit(1);
    const frame = await readCurrentSharedFrameUsing(
      database,
      options.fixtureNamespace,
      caseId,
    );
    if (!row) throw new ApplicationError("internal_failure");
    const message: FacilitatorRoomMessageReadModel = {
      id: row.messageId,
      authorType: "shared_facilitator",
      authorUserId: null,
      authorDisplayName: "Shared Facilitator",
      authorAvatarKey: "emorapy",
      isCurrentUser: false,
      messageType: "facilitator_intervention",
      text: row.text,
      status: row.status,
      version: row.version,
      createdAt: row.createdAt.toISOString(),
      intervention: await readDisplayedInterventionUsing(
        database,
        options.fixtureNamespace,
        caseId,
        row.messageId,
        row.text,
        frame,
      ),
    };
    return { message, roomVersion: row.roomVersion };
  }

  async function replayUsing(
    database: InterventionDatabase,
    actorUserId: string,
    caseId: string,
    idempotencyKey: string,
    requestFingerprint: string,
  ) {
    const [operation] = await database
      .select({
        id: aiInterventions.id,
        executionKind: aiInterventions.executionKind,
        status: aiInterventions.status,
        failureKind: aiInterventions.failureKind,
        promptVersion: aiInterventions.promptVersion,
        claimRuntime: aiInterventions.directMentionClaimRuntime,
        requestFingerprint: aiInterventions.requestFingerprint,
        startedAt: aiInterventions.startedAt,
        completedAt: aiInterventions.completedAt,
      })
      .from(aiInterventions)
      .where(
        and(
          eq(aiInterventions.actorUserId, actorUserId),
          eq(aiInterventions.caseId, caseId),
          eq(aiInterventions.idempotencyKey, idempotencyKey),
          eq(aiInterventions.fixtureNamespace, options.fixtureNamespace),
        ),
      )
      .limit(1);
    if (!operation) return null;
    await authorizeRoomUsing(
      database,
      options.fixtureNamespace,
      actorUserId,
      caseId,
    );
    if (operation.executionKind === "conversation_runtime") {
      throw new ApplicationError("model_unavailable", {
        currentState: "shared_runtime_not_connected",
      });
    }
    if (operation.requestFingerprint !== requestFingerprint) {
      throw new ApplicationError("duplicate_mismatch");
    }
    if (operation.status === "pending") {
      const configuration =
        operation.promptVersion === "p1"
          ? resolveModelTaskConfiguration("AI-SHR-CONVERSE-001", "p1")
          : null;
      // An expired locally claimed fake operation must be reconciled under
      // the Relationship and Case locks before its error can be returned.
      if (
        operation.claimRuntime === "local_fake_p1_v1" &&
        operation.startedAt &&
        configuration &&
        now().getTime() - operation.startedAt.getTime() >=
          configuration.timeoutMs
      )
        return {
          expiredFakeClaim: operation.id,
          claimStartedAt: operation.startedAt,
        } as const;
      if (
        directMentionProvider &&
        operation.startedAt &&
        configuration &&
        now().getTime() - operation.startedAt.getTime() >=
          configuration.timeoutMs
      ) {
        const failure = await directMentionProvider.readReplayFailureUsing(
          database,
          operation.id,
        );
        if (failure) {
          await database
            .update(aiInterventions)
            .set({
              status: "withheld",
              failureKind: failure,
              completedAt: now(),
            })
            .where(
              and(
                eq(aiInterventions.id, operation.id),
                eq(aiInterventions.fixtureNamespace, options.fixtureNamespace),
                eq(aiInterventions.status, "pending"),
              ),
            );
          throw applicationErrorForInterventionFailure(failure);
        }
      }
      throw new ApplicationError("retryable_failure");
    }
    if (operation.status === "withheld") {
      if (
        sharedRelationshipContextShadowMode === "candidate_fake" &&
        operation.promptVersion === "p2"
      ) {
        const retryDisposition =
          await readSharedRelationshipContextCandidateRetryDispositionUsing(
            database,
            {
              fixtureNamespace: options.fixtureNamespace,
              interventionId: operation.id,
            },
          );
        if (retryDisposition === "delivery_unknown") {
          throw new ApplicationError("delivery_unknown");
        }
      }
      throw applicationErrorForInterventionFailure(
        operation.failureKind ?? "invalid_output_schema",
      );
    }
    if (operation.status === "invalidated") {
      throw new ApplicationError("conflict");
    }
    if (!operation.completedAt) throw new ApplicationError("internal_failure");
    const result = await readDisplayedResult(
      database,
      actorUserId,
      caseId,
      operation.id,
    );
    return {
      result,
      receipt: {
        operationId: operation.id,
        commandType,
        targetId: caseId,
        resultingVersion: result.roomVersion,
        idempotencyStatus: "replayed" as const,
        committedAt: operation.completedAt.toISOString(),
      },
    };
  }

  async function convergeFakeClaimUsing(
    transaction: InterventionTransaction,
    operationId: string,
    startedAt: Date,
  ) {
    const [converged] = await transaction
      .update(aiInterventions)
      .set({
        status: "withheld",
        failureKind: "delivery_unknown",
        completedAt: now(),
      })
      .where(
        and(
          eq(aiInterventions.id, operationId),
          eq(aiInterventions.fixtureNamespace, options.fixtureNamespace),
          eq(aiInterventions.status, "pending"),
          eq(aiInterventions.directMentionClaimRuntime, "local_fake_p1_v1"),
          eq(aiInterventions.startedAt, startedAt),
        ),
      )
      .returning({ id: aiInterventions.id });
    return converged?.id ?? null;
  }

  async function reconcileFakeClaim(
    actorUserId: string,
    caseId: string,
    sourceMessageId: string,
  ) {
    const result = await options.database.transaction(async (transaction) => {
      await lockRelationshipAuthorityForCaseUsing(
        transaction,
        options.fixtureNamespace,
        caseId,
      );
      await transaction.execute(sql`select id from repair_cases where id = ${caseId}
        and fixture_namespace = ${options.fixtureNamespace} for update`);
      await authorizeRoomUsing(
        transaction,
        options.fixtureNamespace,
        actorUserId,
        caseId,
      );
      await readDirectMention(
        transaction,
        options.fixtureNamespace,
        caseId,
        actorUserId,
        sourceMessageId,
      );
      const [claim] = await transaction
        .select({
          id: aiInterventions.id,
          actorUserId: aiInterventions.actorUserId,
          status: aiInterventions.status,
          failureKind: aiInterventions.failureKind,
          claimRuntime: aiInterventions.directMentionClaimRuntime,
          startedAt: aiInterventions.startedAt,
        })
        .from(aiInterventions)
        .where(
          and(
            eq(aiInterventions.caseId, caseId),
            eq(aiInterventions.directMentionMessageId, sourceMessageId),
            eq(aiInterventions.fixtureNamespace, options.fixtureNamespace),
          ),
        )
        .for("update")
        .limit(1);
      if (
        !claim ||
        claim.actorUserId !== actorUserId ||
        claim.claimRuntime !== "local_fake_p1_v1"
      )
        return { state: "unavailable" as const };
      if (
        claim.status === "withheld" &&
        claim.failureKind === "delivery_unknown"
      )
        return { state: "delivery_unknown" as const };
      if (claim.status !== "pending" || !claim.startedAt)
        return { state: "unavailable" as const };
      const configuration = resolveModelTaskConfiguration(
        "AI-SHR-CONVERSE-001",
        "p1",
      );
      if (!configuration) throw new ApplicationError("internal_failure");
      if (now().getTime() - claim.startedAt.getTime() < configuration.timeoutMs)
        return { state: "pending" as const };
      const converged = await convergeFakeClaimUsing(
        transaction,
        claim.id,
        claim.startedAt,
      );
      if (!converged) throw new ApplicationError("retryable_failure");
      return { state: "delivery_unknown" as const, converged };
    });
    if ("converged" in result)
      releaseConversationCapacity(caseId, result.converged);
    return { sourceMessageId, state: result.state };
  }

  async function resolveExpiredReplay(
    actorUserId: string,
    caseId: string,
    idempotencyKey: string,
    requestFingerprint: string,
  ) {
    const result = await options.database.transaction(async (transaction) => {
      await lockRelationshipAuthorityForCaseUsing(
        transaction,
        options.fixtureNamespace,
        caseId,
      );
      await transaction.execute(sql`select id from repair_cases where id = ${caseId}
        and fixture_namespace = ${options.fixtureNamespace} for update`);
      const replay = await replayUsing(
        transaction,
        actorUserId,
        caseId,
        idempotencyKey,
        requestFingerprint,
      );
      if (!replay || !("expiredFakeClaim" in replay))
        return { replay } as const;
      if (!replay.claimStartedAt)
        throw new ApplicationError("retryable_failure");
      const converged = await convergeFakeClaimUsing(
        transaction,
        replay.expiredFakeClaim,
        replay.claimStartedAt,
      );
      if (!converged) throw new ApplicationError("retryable_failure");
      return { converged } as const;
    });
    if ("converged" in result) {
      releaseConversationCapacity(caseId, result.converged);
      throw new ApplicationError("delivery_unknown");
    }
    return result.replay;
  }

  async function markWithheld(
    interventionId: string,
    failureKind: ModelTaskFailureKind | "safety_signal",
  ) {
    const effectiveFailure = directMentionProvider
      ? await directMentionProvider.normalizeFailure(
          interventionId,
          failureKind,
        )
      : failureKind === "timeout"
        ? "delivery_unknown"
        : failureKind;
    const [withheld] = await options.database
      .update(aiInterventions)
      .set({
        status: "withheld",
        failureKind: effectiveFailure,
        completedAt: now(),
      })
      .where(
        and(
          eq(aiInterventions.id, interventionId),
          eq(aiInterventions.status, "pending"),
          eq(aiInterventions.fixtureNamespace, options.fixtureNamespace),
        ),
      )
      .returning({ id: aiInterventions.id });
    if (!withheld) {
      const [existing] = await options.database
        .select({
          status: aiInterventions.status,
          failureKind: aiInterventions.failureKind,
          claimRuntime: aiInterventions.directMentionClaimRuntime,
        })
        .from(aiInterventions)
        .where(
          and(
            eq(aiInterventions.id, interventionId),
            eq(aiInterventions.fixtureNamespace, options.fixtureNamespace),
          ),
        )
        .limit(1);
      if (
        existing?.status === "withheld" &&
        existing.failureKind === "delivery_unknown" &&
        existing.claimRuntime === "local_fake_p1_v1"
      )
        return "delivery_unknown";
    }
    return effectiveFailure;
  }

  async function request(
    actorUserId: string,
    caseId: string,
    rawInput: z.input<typeof inputSchema>,
  ) {
    const parsed = inputSchema.safeParse(rawInput);
    if (!parsed.success) throw new ApplicationError("invalid_request");
    const input = parsed.data;
    if (directMentionProvider && input.fixture && input.fixture !== "success") {
      throw new ApplicationError("invalid_request");
    }
    const requestFingerprint = hashInterventionValue({
      caseId,
      directMentionMessageId: input.directMentionMessageId,
      expectedRoomVersion: input.expectedRoomVersion,
      expectedCharterVersion: input.expectedCharterVersion,
    });
    const existing = await replayUsing(
      options.database,
      actorUserId,
      caseId,
      input.idempotencyKey,
      requestFingerprint,
    );
    if (existing) {
      if (!("expiredFakeClaim" in existing)) return existing;
      const replay = await resolveExpiredReplay(
        actorUserId,
        caseId,
        input.idempotencyKey,
        requestFingerprint,
      );
      if (replay) return replay;
    }
    await authorizeRoomUsing(
      options.database,
      options.fixtureNamespace,
      actorUserId,
      caseId,
    );
    const nativeMention = await options.database
      .select({ id: aiInterventions.id })
      .from(aiInterventions)
      .where(
        and(
          eq(aiInterventions.caseId, caseId),
          eq(aiInterventions.actorUserId, actorUserId),
          eq(
            aiInterventions.directMentionMessageId,
            input.directMentionMessageId,
          ),
          eq(aiInterventions.executionKind, "conversation_runtime"),
          eq(aiInterventions.fixtureNamespace, options.fixtureNamespace),
        ),
      )
      .limit(1);
    if (nativeMention.length > 0) {
      throw new ApplicationError("model_unavailable", {
        currentState: "shared_runtime_not_connected",
      });
    }
    await assertSharedAiSourceTimeGateUsing(options.database, {
      runtime: sourceTimeRuntime,
      fixtureNamespace: options.fixtureNamespace,
      operationId: null,
      caseId,
      taskId: "AI-SHR-CONVERSE-001",
      purpose: "shared_conversation",
      phase: "selection",
      now: now(),
    });
    if (
      sharedRelationshipContextShadowMode === "candidate_fake" &&
      sourceTimeRuntime.modelProvider !== "fake"
    ) {
      throw new ApplicationError("model_unavailable", {
        currentState: "relationship_candidate_fake_only",
      });
    }

    let prepared: Awaited<ReturnType<typeof prepareOperation>>;
    async function prepareOperation() {
      return options.database.transaction(async (transaction) => {
        await lockRelationshipAuthorityForCaseUsing(
          transaction,
          options.fixtureNamespace,
          caseId,
        );
        await transaction.execute(sql`
          select id from repair_cases
          where id = ${caseId}
            and fixture_namespace = ${options.fixtureNamespace}
          for update
        `);
        const concurrentReplay = await replayUsing(
          transaction,
          actorUserId,
          caseId,
          input.idempotencyKey,
          requestFingerprint,
        );
        if (concurrentReplay) {
          if ("expiredFakeClaim" in concurrentReplay) {
            if (!concurrentReplay.claimStartedAt)
              throw new ApplicationError("retryable_failure");
            const converged = await convergeFakeClaimUsing(
              transaction,
              concurrentReplay.expiredFakeClaim,
              concurrentReplay.claimStartedAt,
            );
            if (!converged) throw new ApplicationError("retryable_failure");
            return { convergedSource: converged } as const;
          }
          return { concurrentReplay } as const;
        }
        const [existingMentionOperation] = await transaction
          .select({
            id: aiInterventions.id,
            executionKind: aiInterventions.executionKind,
            actorUserId: aiInterventions.actorUserId,
            manifestId: aiInterventions.manifestId,
            taskId: aiInterventions.taskId,
            taskVersion: aiInterventions.taskVersion,
            promptVersion: aiInterventions.promptVersion,
            schemaVersion: aiInterventions.schemaVersion,
            charterVersionId: aiInterventions.charterVersionId,
            charterVersion: aiInterventions.charterVersion,
            status: aiInterventions.status,
            failureKind: aiInterventions.failureKind,
            createdAt: aiInterventions.createdAt,
            startedAt: aiInterventions.startedAt,
            claimRuntime: aiInterventions.directMentionClaimRuntime,
            completedAt: aiInterventions.completedAt,
            sourceTimeCompatibilityRevision:
              aiInterventions.sourceTimeCompatibilityRevision,
            sourceTimeSelectorRevision:
              aiInterventions.sourceTimeSelectorRevision,
            sourceTimeSourceSetDigest:
              aiInterventions.sourceTimeSourceSetDigest,
          })
          .from(aiInterventions)
          .where(
            and(
              eq(aiInterventions.caseId, caseId),
              eq(
                aiInterventions.directMentionMessageId,
                input.directMentionMessageId,
              ),
              eq(aiInterventions.fixtureNamespace, options.fixtureNamespace),
            ),
          )
          .limit(1);
        const room = await authorizeRoomUsing(
          transaction,
          options.fixtureNamespace,
          actorUserId,
          caseId,
        );
        if (
          options.sharedRuntimeRoomAdmissionContext &&
          !existingMentionOperation
        ) {
          const roomLane = await readSharedRuntimeRoomLaneUsing(transaction, {
            context: options.sharedRuntimeRoomAdmissionContext,
            fixtureNamespace: options.fixtureNamespace,
            room: {
              roomId: room.roomId,
              caseId: room.caseId,
              relationshipId: room.relationshipId,
            },
            sourceTimeEnvironment: sourceTimeRuntime,
            evaluateNativeAdmission: false,
          });
          if (roomLane.blockNewLegacyDirectMention) {
            throw new ApplicationError("model_unavailable", {
              currentState: "shared_runtime_not_connected",
            });
          }
        }
        if (
          existingMentionOperation?.actorUserId !== undefined &&
          existingMentionOperation.actorUserId !== actorUserId
        )
          throw new ApplicationError("forbidden");
        if (
          existingMentionOperation?.executionKind === "conversation_runtime"
        ) {
          throw new ApplicationError("model_unavailable", {
            currentState: "shared_runtime_not_connected",
          });
        }
        if (existingMentionOperation?.manifestId === null) {
          throw new ApplicationError("internal_failure");
        }
        const fakeConfiguration = resolveModelTaskConfiguration(
          "AI-SHR-CONVERSE-001",
          "p1",
        );
        if (
          existingMentionOperation?.status === "pending" &&
          existingMentionOperation.claimRuntime === "local_fake_p1_v1" &&
          existingMentionOperation.startedAt &&
          fakeConfiguration &&
          now().getTime() - existingMentionOperation.startedAt.getTime() >=
            fakeConfiguration.timeoutMs
        ) {
          await readDirectMention(
            transaction,
            options.fixtureNamespace,
            caseId,
            actorUserId,
            input.directMentionMessageId,
          );
          const converged = await convergeFakeClaimUsing(
            transaction,
            existingMentionOperation.id,
            existingMentionOperation.startedAt,
          );
          if (!converged) throw new ApplicationError("retryable_failure");
          return { convergedSource: converged } as const;
        }
        const charter = await readEffectiveInterventionCharter(
          transaction,
          options.fixtureNamespace,
          caseId,
        );
        if (
          room.roomVersion !== input.expectedRoomVersion ||
          charter.effective.version !== input.expectedCharterVersion
        ) {
          throw new ApplicationError("stale_version", {
            currentVersion: room.roomVersion,
            currentState: "room_authority",
          });
        }
        if (
          existingMentionOperation &&
          existingMentionOperation.taskId !== "AI-SHR-CONVERSE-001"
        ) {
          throw new ApplicationError("conflict");
        }
        if (charter.pending || charter.effective.mode === "listen") {
          throw new ApplicationError("charter_required");
        }
        if (
          !(await isSharedAiSourceTimeSelectionEnabledUsing(transaction, {
            fixtureNamespace: options.fixtureNamespace,
            runtime: sourceTimeRuntime,
          }))
        ) {
          throw new ApplicationError("model_unavailable");
        }
        if (
          existingMentionOperation?.actorUserId !== undefined &&
          existingMentionOperation.actorUserId !== actorUserId
        ) {
          throw new ApplicationError("forbidden");
        }
        if (existingMentionOperation?.status === "displayed") {
          const result = await readDisplayedResult(
            transaction,
            actorUserId,
            caseId,
            existingMentionOperation.id,
          );
          return {
            concurrentReplay: {
              result,
              receipt: {
                operationId: existingMentionOperation.id,
                commandType,
                targetId: caseId,
                resultingVersion: result.roomVersion,
                idempotencyStatus: "replayed" as const,
                committedAt:
                  existingMentionOperation.completedAt?.toISOString() ??
                  now().toISOString(),
              },
            },
          } as const;
        }
        if (existingMentionOperation?.status === "invalidated") {
          throw new ApplicationError("conflict");
        }
        const directMention = await readDirectMention(
          transaction,
          options.fixtureNamespace,
          caseId,
          actorUserId,
          input.directMentionMessageId,
        );
        if (
          existingMentionOperation?.status === "withheld" &&
          isAmbiguousDirectMentionFailure(existingMentionOperation.failureKind)
        ) {
          throw new ApplicationError("delivery_unknown");
        }
        const longHistoryCharter = sharedExactLongHistoryEnvironment.enabled
          ? await readCurrentSharedLongHistoryCharterUsing(transaction, {
              fixtureNamespace: options.fixtureNamespace,
              actorUserId,
              caseId,
              now: now(),
            })
          : null;
        const useSharedExactLongHistory = Boolean(
          longHistoryCharter?.authorityState === "effective" &&
          longHistoryCharter.status === "effective",
        );
        if (
          useSharedExactLongHistory &&
          (sourceTimeRuntime.mode !== "enforced" ||
            sourceTimeRuntime.modelProvider !== "fake")
        ) {
          throw new ApplicationError("model_unavailable", {
            currentState: "shared_exact_long_history_runtime_not_authorized",
          });
        }
        const selectedPromptVersion =
          sharedRelationshipContextShadowMode === "candidate_fake"
            ? "p2"
            : "p1";
        const configuration = resolveModelTaskConfiguration(
          "AI-SHR-CONVERSE-001",
          selectedPromptVersion,
        );
        if (!configuration) throw new ApplicationError("internal_failure");
        if (
          existingMentionOperation &&
          (existingMentionOperation.taskVersion !== configuration.taskVersion ||
            existingMentionOperation.promptVersion !==
              configuration.promptVersion ||
            existingMentionOperation.schemaVersion !==
              configuration.schemaVersion)
        ) {
          throw new ApplicationError("conflict", {
            currentState: "shared_intervention_profile_changed",
          });
        }
        if (
          sharedRelationshipContextShadowMode === "candidate_fake" &&
          existingMentionOperation?.status === "withheld"
        ) {
          const retryDisposition =
            await readSharedRelationshipContextCandidateRetryDispositionUsing(
              transaction,
              {
                fixtureNamespace: options.fixtureNamespace,
                interventionId: existingMentionOperation.id,
              },
            );
          if (retryDisposition === "delivery_unknown") {
            throw new ApplicationError("delivery_unknown");
          }
        }
        if (
          sourceTimeRuntime.modelProvider === "fake" &&
          selectedPromptVersion === "p1" &&
          existingMentionOperation?.status === "pending" &&
          existingMentionOperation.startedAt !== null &&
          now().getTime() - existingMentionOperation.startedAt.getTime() >=
            configuration.timeoutMs
        ) {
          // Legacy started claims have no trustworthy runtime provenance.
          throw new ApplicationError("retryable_failure");
        }
        if (
          existingMentionOperation?.status === "pending" &&
          existingMentionOperation.startedAt !== null &&
          now().getTime() - existingMentionOperation.startedAt.getTime() <
            configuration.timeoutMs
        ) {
          throw new ApplicationError("retryable_failure");
        }
        if (existingMentionOperation && directMentionProvider) {
          const failure = await directMentionProvider.readReplayFailureUsing(
            transaction,
            existingMentionOperation.id,
          );
          if (failure) {
            await transaction
              .update(aiInterventions)
              .set({
                status: "withheld",
                failureKind: failure,
                completedAt: now(),
              })
              .where(
                and(
                  eq(aiInterventions.id, existingMentionOperation.id),
                  eq(
                    aiInterventions.fixtureNamespace,
                    options.fixtureNamespace,
                  ),
                  eq(aiInterventions.status, "pending"),
                ),
              );
            return { providerReplayFailure: failure } as const;
          }
        }
        if (
          existingMentionOperation?.status === "withheld" &&
          !(
            sharedRelationshipContextShadowMode === "candidate_fake" &&
            existingMentionOperation.failureKind ===
              "relationship_context_unavailable"
          )
        ) {
          throw new ApplicationError("conflict");
        }
        if (
          sharedRelationshipContextShadowMode === "candidate_fake" &&
          existingMentionOperation?.status === "pending"
        ) {
          const retryDisposition =
            await readSharedRelationshipContextCandidateRetryDispositionUsing(
              transaction,
              {
                fixtureNamespace: options.fixtureNamespace,
                interventionId: existingMentionOperation.id,
              },
            );
          if (retryDisposition === "delivery_unknown") {
            await transaction
              .update(aiInterventions)
              .set({
                status: "withheld",
                failureKind: "delivery_unknown",
                completedAt: now(),
              })
              .where(
                and(
                  eq(aiInterventions.id, existingMentionOperation.id),
                  eq(aiInterventions.status, "pending"),
                  eq(
                    aiInterventions.fixtureNamespace,
                    options.fixtureNamespace,
                  ),
                ),
              );
            return {
              candidateDeliveryUnknown: true,
              operationId: existingMentionOperation.id,
            } as const;
          }
        }
        const operationId = existingMentionOperation?.id ?? createId();
        const blockingOperations = await transaction
          .select({
            id: aiInterventions.id,
            taskId: aiInterventions.taskId,
            promptVersion: aiInterventions.promptVersion,
            startedAt: aiInterventions.startedAt,
            claimRuntime: aiInterventions.directMentionClaimRuntime,
          })
          .from(aiInterventions)
          .innerJoin(
            roomMessages,
            eq(roomMessages.id, aiInterventions.directMentionMessageId),
          )
          .where(
            and(
              eq(aiInterventions.caseId, caseId),
              eq(aiInterventions.status, "pending"),
              eq(aiInterventions.fixtureNamespace, options.fixtureNamespace),
              sql`${aiInterventions.id} <> ${operationId}`,
              or(
                isNotNull(aiInterventions.startedAt),
                sql`${roomMessages.roomVersion} < ${directMention.roomVersion}`,
              ),
            ),
          );
        const convergedBlockers: string[] = [];
        for (const blockingOperation of blockingOperations) {
          const fakeP1 = resolveModelTaskConfiguration(
            "AI-SHR-CONVERSE-001",
            "p1",
          );
          if (
            blockingOperation.taskId !== "AI-SHR-CONVERSE-001" ||
            blockingOperation.promptVersion !== "p1" ||
            blockingOperation.claimRuntime !== "local_fake_p1_v1" ||
            !blockingOperation.startedAt ||
            !fakeP1 ||
            now().getTime() - blockingOperation.startedAt.getTime() <
              fakeP1.timeoutMs
          )
            throw new ApplicationError("rate_limited");
          const [converged] = await transaction
            .update(aiInterventions)
            .set({
              status: "withheld",
              failureKind: "delivery_unknown",
              completedAt: now(),
            })
            .where(
              and(
                eq(aiInterventions.id, blockingOperation.id),
                eq(aiInterventions.fixtureNamespace, options.fixtureNamespace),
                eq(aiInterventions.status, "pending"),
                eq(
                  aiInterventions.directMentionClaimRuntime,
                  "local_fake_p1_v1",
                ),
                eq(aiInterventions.startedAt, blockingOperation.startedAt),
              ),
            )
            .returning({ id: aiInterventions.id });
          if (!converged) throw new ApplicationError("rate_limited");
          convergedBlockers.push(converged.id);
        }
        const compilation = useSharedExactLongHistory
          ? await (async () => {
              return prepareSharedExactLongHistoryRuntimeUsing(transaction, {
                fixtureNamespace: options.fixtureNamespace,
                actorUserId,
                caseId,
                roomId: room.roomId,
                operationId,
                currentMessageId: directMention.messageId,
                charterMode: activeInterventionCharterMode(
                  charter.effective.mode,
                ),
                currentTime: now(),
                selector: sharedLongHistoryExactSelector,
              });
            })()
          : await (async () => {
              const selection = await selectEligibleConversationMessagesUsing(
                transaction,
                {
                  fixtureNamespace: options.fixtureNamespace,
                  caseId,
                  roomId: room.roomId,
                  purpose: "shared_conversation",
                  participantUserIds: room.participants.map(
                    (participant) => participant.id,
                  ),
                  throughMessageSequence: directMention.messageSequence,
                  mandatoryMessageId: directMention.messageId,
                  now: now(),
                },
              );
              const compiled = compileDirectMentionConversationCore({
                operationId,
                caseId,
                roomVersion: directMention.roomVersion,
                charterVersion: charter.effective.version,
                charterMode: charter.effective.mode,
                participantUserIds: room.participants.map(
                  (participant) => participant.id,
                ),
                directMentionMessageId: directMention.messageId,
                messages: selection.messages,
              });
              const selectedMessagesById = new Map(
                selection.messages.map((message) => [
                  message.messageId,
                  message,
                ]),
              );
              return {
                compiled,
                sourceTimeSourceSetDigest: sharedAiSourceTimeSourceSetDigest(
                  compiled.items.map((item) =>
                    selectedMessagesById.get(item.roomMessageId)!,
                  ),
                ),
                omittedSourceCount: selection.omittedSourceCount,
                longHistoryCandidate: null,
              };
            })();
        const {
          compiled,
          sourceTimeSourceSetDigest,
          omittedSourceCount,
          longHistoryCandidate,
        } = compilation;
        const manifestId = existingMentionOperation?.manifestId ?? createId();
        const currentTime = now();
        if (existingMentionOperation) {
          const [storedManifest] = await transaction
            .select({ manifestHash: decisionCoreManifests.manifestHash })
            .from(decisionCoreManifests)
            .where(eq(decisionCoreManifests.id, manifestId))
            .limit(1);
          if (
            existingMentionOperation.taskId !== "AI-SHR-CONVERSE-001" ||
            existingMentionOperation.charterVersionId !==
              charter.effective.id ||
            existingMentionOperation.charterVersion !==
              charter.effective.version ||
            storedManifest?.manifestHash !== compiled.manifestHash ||
            existingMentionOperation.sourceTimeCompatibilityRevision !==
              sourceTimeRuntime.expectedCompatibilityRevision ||
            existingMentionOperation.sourceTimeSelectorRevision !==
              sourceTimeRuntime.selectorRevision ||
            existingMentionOperation.sourceTimeSourceSetDigest !==
              sourceTimeSourceSetDigest
          ) {
            throw new ApplicationError("conflict");
          }
          await transaction
            .update(aiInterventions)
            .set({
              idempotencyKey: input.idempotencyKey,
              requestFingerprint,
              status: "pending",
              failureKind: null,
              output: null,
              returnedModel: null,
              latencyMs: null,
              displayMessageId: null,
              sourceTimeCompatibilityRevision:
                sourceTimeRuntime.expectedCompatibilityRevision,
              sourceTimeSelectorRevision: sourceTimeRuntime.selectorRevision,
              sourceTimeSourceSetDigest,
              startedAt: currentTime,
              directMentionClaimRuntime:
                sourceTimeRuntime.modelProvider === "fake" &&
                selectedPromptVersion === "p1"
                  ? "local_fake_p1_v1"
                  : null,
              completedAt: null,
            })
            .where(eq(aiInterventions.id, operationId));
        } else {
          await transaction.insert(decisionCoreManifests).values({
            id: manifestId,
            caseId,
            operationId,
            taskId: "AI-SHR-CONVERSE-001",
            roomVersion: directMention.roomVersion,
            charterVersionId: charter.effective.id,
            charterVersion: charter.effective.version,
            charterMode: charter.effective.mode,
            manifestHash: compiled.manifestHash,
            createdByUserId: actorUserId,
            createdAt: currentTime,
            fixtureNamespace: options.fixtureNamespace,
          });
          await transaction.insert(decisionCoreManifestItems).values(
            compiled.items.map((item) => ({
              manifestId,
              ordinal: item.ordinal,
              subjectType: item.subjectType,
              sourceId: item.sourceId,
              sourceVersion: item.sourceVersion,
              sourceUserId: item.sourceUserId,
              claimId: null,
              claimVersion: null,
              roomMessageId: item.roomMessageId,
              authority: item.authority,
              contentHash: item.contentHash,
            })),
          );
          await transaction.insert(aiInterventions).values({
            id: operationId,
            caseId,
            actorUserId,
            directMentionMessageId: directMention.messageId,
            idempotencyKey: input.idempotencyKey,
            requestFingerprint,
            triggerType: "direct_mention",
            charterVersionId: charter.effective.id,
            charterVersion: charter.effective.version,
            manifestId,
            taskId: "AI-SHR-CONVERSE-001",
            taskVersion: configuration.taskVersion,
            promptVersion: configuration.promptVersion,
            schemaVersion: configuration.schemaVersion,
            sourceTimeCompatibilityRevision:
              sourceTimeRuntime.expectedCompatibilityRevision,
            sourceTimeSelectorRevision: sourceTimeRuntime.selectorRevision,
            sourceTimeSourceSetDigest,
            status: "pending",
            createdAt: currentTime,
            startedAt: currentTime,
            directMentionClaimRuntime:
              sourceTimeRuntime.modelProvider === "fake" &&
              selectedPromptVersion === "p1"
                ? "local_fake_p1_v1"
                : null,
            fixtureNamespace: options.fixtureNamespace,
          });
        }
        await recordSharedAiSourceTimeReceiptUsing(transaction, {
          fixtureNamespace: options.fixtureNamespace,
          operationId,
          caseId,
          taskId: "AI-SHR-CONVERSE-001",
          purpose: "shared_conversation",
          phase: "selection",
          runtimeMode: sourceTimeRuntime.mode,
          compatibilityRevision:
            sourceTimeRuntime.expectedCompatibilityRevision,
          selectedSourceCount: compiled.items.length,
          omittedSourceCount,
          sourceSetDigest: sourceTimeSourceSetDigest,
          outcome: "allowed",
          reasonCode: useSharedExactLongHistory
            ? "shared_exact_long_history_selected"
            : "eligible_exact_sources",
          providerHandoffAllowed: false,
          createdAt: currentTime,
        });
        const relationshipContextSelection =
          await prepareSharedRelationshipContextShadowAttemptUsing(
            transaction,
            {
              mode: sharedRelationshipContextShadowMode,
              fixtureNamespace: options.fixtureNamespace,
              interventionId: operationId,
              relationshipId: room.relationshipId,
              caseId,
              roomId: room.roomId,
              legacyRequest: compiled.request,
              currentTime,
            },
          );
        if (relationshipContextSelection.kind === "unavailable") {
          await transaction
            .update(aiInterventions)
            .set({
              status: "withheld",
              failureKind: "relationship_context_unavailable",
              completedAt: currentTime,
            })
            .where(
              and(
                eq(aiInterventions.id, operationId),
                eq(aiInterventions.status, "pending"),
                eq(aiInterventions.fixtureNamespace, options.fixtureNamespace),
              ),
            );
          return {
            candidateUnavailable: true,
            operationId,
            reason: relationshipContextSelection.reason,
            convergedBlockers,
          } as const;
        }
        return {
          operationId,
          manifestId,
          roomId: room.roomId,
          manifestHash: compiled.manifestHash,
          request: relationshipContextSelection.request,
          items: compiled.items,
          directMention,
          sourceTimeSourceSetDigest,
          longHistoryCandidate,
          shadowAttempt: relationshipContextSelection.attempt,
          convergedBlockers,
        };
      });
    }

    try {
      prepared = await prepareOperation();
    } catch (error) {
      if (isPostgresUniqueViolation(error)) {
        const replay = await replayUsing(
          options.database,
          actorUserId,
          caseId,
          input.idempotencyKey,
          requestFingerprint,
        );
        if (replay) {
          if (!("expiredFakeClaim" in replay)) return replay;
          const resolved = await resolveExpiredReplay(
            actorUserId,
            caseId,
            input.idempotencyKey,
            requestFingerprint,
          );
          if (resolved) return resolved;
        }
        throw new ApplicationError("conflict", { cause: error });
      }
      throw error;
    }
    if ("concurrentReplay" in prepared) return prepared.concurrentReplay;
    if ("convergedSource" in prepared) {
      releaseConversationCapacity(caseId, prepared.convergedSource);
      throw new ApplicationError("delivery_unknown");
    }
    if ("providerReplayFailure" in prepared) {
      throw applicationErrorForInterventionFailure(
        prepared.providerReplayFailure,
      );
    }
    if ("candidateDeliveryUnknown" in prepared) {
      throw new ApplicationError("delivery_unknown");
    }
    if ("convergedBlockers" in prepared) {
      for (const operationId of prepared.convergedBlockers) {
        releaseConversationCapacity(caseId, operationId);
      }
    }
    if ("candidateUnavailable" in prepared) {
      throw new ApplicationError("model_unavailable", {
        currentState: prepared.reason ?? "relationship_context_unavailable",
      });
    }

    // Another service instance may have converged our local worker's claim.
    // Retire only that exact token once its durable state confirms convergence.
    const activeOperationId = activeConversationCases.get(caseId);
    if (activeOperationId && activeOperationId !== prepared.operationId) {
      const [activeClaim] = await options.database
        .select({
          status: aiInterventions.status,
          failureKind: aiInterventions.failureKind,
          claimRuntime: aiInterventions.directMentionClaimRuntime,
        })
        .from(aiInterventions)
        .where(
          and(
            eq(aiInterventions.id, activeOperationId),
            eq(aiInterventions.caseId, caseId),
            eq(aiInterventions.fixtureNamespace, options.fixtureNamespace),
          ),
        )
        .limit(1);
      if (
        activeClaim?.status === "withheld" &&
        activeClaim.failureKind === "delivery_unknown" &&
        activeClaim.claimRuntime === "local_fake_p1_v1"
      )
        releaseConversationCapacity(caseId, activeOperationId);
    }
    const sourceCapacityKey = `${caseId}:${input.directMentionMessageId}`;
    if (activeConversationSources.has(sourceCapacityKey)) {
      throw new ApplicationError("retryable_failure");
    }
    if (activeConversationCases.has(caseId)) {
      await markWithheld(prepared.operationId, "rate_limited");
      throw new ApplicationError("rate_limited");
    }
    activeConversationSources.set(sourceCapacityKey, prepared.operationId);
    activeConversationCases.set(caseId, prepared.operationId);
    let execution;
    let providerDispatchDenied: unknown;
    try {
      await options.beforeSourceTimeDispatch?.();
      const authorizeDispatch = async (
        transaction: InterventionTransaction,
      ) => {
        await lockRelationshipAuthorityForCaseUsing(
          transaction,
          options.fixtureNamespace,
          caseId,
        );
        await transaction.execute(sql`
          select id from repair_cases
          where id = ${caseId}
            and fixture_namespace = ${options.fixtureNamespace}
          for update
        `);
        if (
          sourceTimeRuntime.modelProvider === "fake" &&
          sharedRelationshipContextShadowMode !== "candidate_fake"
        ) {
          const [claim] = await transaction
            .select({
              status: aiInterventions.status,
              failureKind: aiInterventions.failureKind,
              claimRuntime: aiInterventions.directMentionClaimRuntime,
            })
            .from(aiInterventions)
            .where(
              and(
                eq(aiInterventions.id, prepared.operationId),
                eq(aiInterventions.fixtureNamespace, options.fixtureNamespace),
              ),
            )
            .for("update")
            .limit(1);
          if (
            claim?.status === "withheld" &&
            claim.failureKind === "delivery_unknown" &&
            claim.claimRuntime === "local_fake_p1_v1"
          ) {
            throw new ApplicationError("delivery_unknown");
          }
        }
        await lockSourceTimeDispatchAuthorityUsing(transaction, {
          fixtureNamespace: options.fixtureNamespace,
          caseId,
          roomId: prepared.roomId,
          operationId: prepared.operationId,
          taskId: "AI-SHR-CONVERSE-001",
          charterVersion: input.expectedCharterVersion,
          manifestId: prepared.manifestId,
        });
        await assertSharedAiSourceTimeGateUsing(transaction, {
          runtime: sourceTimeRuntime,
          fixtureNamespace: options.fixtureNamespace,
          operationId: prepared.operationId,
          caseId,
          taskId: "AI-SHR-CONVERSE-001",
          purpose: "shared_conversation",
          phase: "dispatch",
          directMentionProviderIntegrated: Boolean(directMentionProvider),
          now: now(),
        });
        const room = await authorizeRoomUsing(
          transaction,
          options.fixtureNamespace,
          actorUserId,
          caseId,
        );
        const charter = await readEffectiveInterventionCharter(
          transaction,
          options.fixtureNamespace,
          caseId,
        );
        if (
          charter.pending ||
          charter.effective.version !== input.expectedCharterVersion ||
          charter.effective.mode === "listen"
        ) {
          throw new ApplicationError("charter_required");
        }
        if (prepared.longHistoryCandidate) {
          const refreshed =
            await sharedLongHistoryExactSelector.revalidateWithin(
              transaction,
              actorUserId,
              caseId,
              prepared.longHistoryCandidate,
              now(),
            );
          const projection =
            projectSharedExactLongHistoryCandidateToModelTaskRequest(
              refreshed,
              {
                caseId,
                charterMode: activeInterventionCharterMode(
                  charter.effective.mode,
                ),
              },
            );
          if (projection.projectionDigest !== prepared.manifestHash) {
            throw new ApplicationError("consent_required", {
              currentState: "shared_exact_runtime_projection_drifted",
            });
          }
        }
        const exact = await assertExactSelectedRoomMessagesUsing(transaction, {
          fixtureNamespace: options.fixtureNamespace,
          caseId,
          roomId: room.roomId,
          operationId: prepared.operationId,
          taskId: "AI-SHR-CONVERSE-001",
          purpose: "shared_conversation",
          participantUserIds: room.participants.map(
            (participant) => participant.id,
          ),
          manifestId: prepared.manifestId,
          expectedSourceSetDigest: prepared.sourceTimeSourceSetDigest,
          now: now(),
        });
        const relationshipContextObservation =
          await observeSharedRelationshipContextShadowPhaseUsing(transaction, {
            attempt: prepared.shadowAttempt,
            phase: "dispatch",
            requestDigest: hashSharedRelationshipContextShadowRequest(
              prepared.request,
            ),
            currentTime: now(),
          });
        if (
          sharedRelationshipContextShadowMode === "candidate_fake" &&
          relationshipContextObservation?.outcome !== "matched"
        ) {
          return {
            deniedReason:
              relationshipContextObservation?.reasonCode ??
              "relationship_context_unavailable",
          };
        }
        await recordSharedAiSourceTimeReceiptUsing(transaction, {
          fixtureNamespace: options.fixtureNamespace,
          operationId: prepared.operationId,
          caseId,
          taskId: "AI-SHR-CONVERSE-001",
          purpose: "shared_conversation",
          phase: "dispatch",
          runtimeMode: sourceTimeRuntime.mode,
          compatibilityRevision:
            sourceTimeRuntime.expectedCompatibilityRevision,
          selectedSourceCount: exact.selectedSourceCount,
          omittedSourceCount: 0,
          sourceSetDigest: exact.sourceSetDigest,
          outcome: "allowed",
          reasonCode: directMentionProvider
            ? "provider_dispatch_authorized"
            : "local_dispatch_authorized",
          providerHandoffAllowed: Boolean(directMentionProvider),
          createdAt: now(),
        });
        return { deniedReason: null };
      };
      let dispatchResult: Readonly<{ deniedReason: string | null }>;
      try {
        dispatchResult = directMentionProvider
          ? { deniedReason: null }
          : await options.database.transaction(authorizeDispatch);
      } catch (error) {
        await markWithheld(prepared.operationId, "authority_changed");
        await recordSharedAiSourceTimeReceiptUsing(options.database, {
          fixtureNamespace: options.fixtureNamespace,
          operationId: prepared.operationId,
          caseId,
          taskId: "AI-SHR-CONVERSE-001",
          purpose: "shared_conversation",
          phase: "dispatch",
          runtimeMode: sourceTimeRuntime.mode,
          compatibilityRevision:
            sourceTimeRuntime.expectedCompatibilityRevision,
          selectedSourceCount: 0,
          omittedSourceCount: prepared.items.length,
          sourceSetDigest: prepared.sourceTimeSourceSetDigest,
          outcome: "denied",
          reasonCode:
            error instanceof ApplicationError && error.currentState
              ? error.currentState
              : "dispatch_authority_changed",
          providerHandoffAllowed: false,
          createdAt: now(),
        });
        throw error;
      }
      if (dispatchResult.deniedReason) {
        await markWithheld(
          prepared.operationId,
          "relationship_context_unavailable",
        );
        await recordSharedAiSourceTimeReceiptUsing(options.database, {
          fixtureNamespace: options.fixtureNamespace,
          operationId: prepared.operationId,
          caseId,
          taskId: "AI-SHR-CONVERSE-001",
          purpose: "shared_conversation",
          phase: "dispatch",
          runtimeMode: sourceTimeRuntime.mode,
          compatibilityRevision:
            sourceTimeRuntime.expectedCompatibilityRevision,
          selectedSourceCount: 0,
          omittedSourceCount: prepared.items.length,
          sourceSetDigest: prepared.sourceTimeSourceSetDigest,
          outcome: "denied",
          reasonCode: dispatchResult.deniedReason,
          providerHandoffAllowed: false,
          createdAt: now(),
        });
        throw new ApplicationError("model_unavailable", {
          currentState: dispatchResult.deniedReason,
        });
      }
      const createAdapter = () =>
        directMentionProvider?.createAdapter({
          request: prepared.request,
          roomReference: { roomId: prepared.roomId, caseId },
          authorizeWithin: async (transaction) => {
            try {
              const result = await authorizeDispatch(transaction);
              if (result.deniedReason)
                throw new ApplicationError("model_unavailable", {
                  currentState: result.deniedReason,
                });
            } catch (error) {
              providerDispatchDenied = error;
              throw error;
            }
          },
        }) ?? modelAdapterFactory(input.fixture ?? "success");
      execution = await executeModelTask({
        admission: modelInputVNextExecutionAdmission,
        createAdapter,
        request: prepared.request,
        forbiddenOutputCanaries: options.forbiddenOutputCanaries ?? [
          "missing-test-canary",
        ],
        readCurrentAuthority: async () => {
          try {
            const room = await authorizeRoomUsing(
              options.database,
              options.fixtureNamespace,
              actorUserId,
              caseId,
            );
            const charter = await readEffectiveInterventionCharter(
              options.database,
              options.fixtureNamespace,
              caseId,
            );
            await readDirectMention(
              options.database,
              options.fixtureNamespace,
              caseId,
              actorUserId,
              input.directMentionMessageId,
            );
            if (prepared.longHistoryCandidate) {
              const refreshed = await sharedLongHistoryExactSelector.revalidate(
                actorUserId,
                caseId,
                prepared.longHistoryCandidate,
              );
              const projection =
                projectSharedExactLongHistoryCandidateToModelTaskRequest(
                  refreshed,
                  {
                    caseId,
                    charterMode: activeInterventionCharterMode(
                      charter.effective.mode,
                    ),
                  },
                );
              if (projection.projectionDigest !== prepared.manifestHash) {
                throw new ApplicationError("consent_required", {
                  currentState: "shared_exact_runtime_projection_drifted",
                });
              }
            }
            await assertExactSelectedRoomMessagesUsing(options.database, {
              fixtureNamespace: options.fixtureNamespace,
              caseId,
              roomId: room.roomId,
              operationId: prepared.operationId,
              taskId: "AI-SHR-CONVERSE-001",
              purpose: "shared_conversation",
              participantUserIds: room.participants.map(
                (participant) => participant.id,
              ),
              manifestId: prepared.manifestId,
              expectedSourceSetDigest: prepared.sourceTimeSourceSetDigest,
              now: now(),
            });
            return {
              authorityVersion: prepared.directMention.roomVersion,
              contextStatus:
                room.roomVersion >= prepared.directMention.roomVersion &&
                !charter.pending &&
                charter.effective.version === input.expectedCharterVersion &&
                charter.effective.mode !== "listen"
                  ? ("active" as const)
                  : ("revoked" as const),
            };
          } catch {
            return {
              authorityVersion: input.expectedRoomVersion + 1,
              contextStatus: "revoked" as const,
            };
          }
        },
      });
    } finally {
      releaseConversationCapacity(caseId, prepared.operationId);
    }
    if (execution.status === "withheld") {
      const failure = await markWithheld(
        prepared.operationId,
        providerDispatchDenied ? "authority_changed" : execution.failureKind,
      );
      if (providerDispatchDenied) {
        await recordSharedAiSourceTimeReceiptUsing(options.database, {
          fixtureNamespace: options.fixtureNamespace,
          operationId: prepared.operationId,
          caseId,
          taskId: "AI-SHR-CONVERSE-001",
          purpose: "shared_conversation",
          phase: "dispatch",
          runtimeMode: sourceTimeRuntime.mode,
          compatibilityRevision:
            sourceTimeRuntime.expectedCompatibilityRevision,
          selectedSourceCount: 0,
          omittedSourceCount: prepared.items.length,
          sourceSetDigest: prepared.sourceTimeSourceSetDigest,
          outcome: "denied",
          reasonCode: "dispatch_authority_changed",
          providerHandoffAllowed: false,
          createdAt: now(),
        });
        throw providerDispatchDenied;
      }
      throw applicationErrorForInterventionFailure(failure);
    }
    if (execution.routingSignal) {
      const failure = await markWithheld(prepared.operationId, "safety_signal");
      throw applicationErrorForInterventionFailure(failure);
    }
    const output = sharedConversationOutputSchema.safeParse(execution.output);
    if (
      !output.success ||
      output.data.replyToSourceId !==
        `message:${prepared.directMention.messageId}:v${prepared.directMention.messageVersion}`
    ) {
      const failure = await markWithheld(
        prepared.operationId,
        "invalid_output_schema",
      );
      throw applicationErrorForInterventionFailure(failure);
    }

    const committed = await options.database
      .transaction(async (transaction) => {
        await lockRelationshipAuthorityForCaseUsing(
          transaction,
          options.fixtureNamespace,
          caseId,
        );
        await transaction.execute(sql`
          select id from repair_cases
          where id = ${caseId}
            and fixture_namespace = ${options.fixtureNamespace}
          for update
        `);
        const [pendingOperation] = await transaction
          .select({
            status: aiInterventions.status,
            failureKind: aiInterventions.failureKind,
            claimRuntime: aiInterventions.directMentionClaimRuntime,
          })
          .from(aiInterventions)
          .where(
            and(
              eq(aiInterventions.id, prepared.operationId),
              eq(aiInterventions.fixtureNamespace, options.fixtureNamespace),
            ),
          )
          .for("update")
          .limit(1);
        if (pendingOperation?.status !== "pending") {
          if (
            pendingOperation?.status === "withheld" &&
            pendingOperation.failureKind === "delivery_unknown" &&
            pendingOperation.claimRuntime === "local_fake_p1_v1"
          )
            return { failureKind: "delivery_unknown" as const };
          return { failureKind: "authority_changed" as const };
        }
        const room = await authorizeRoomUsing(
          transaction,
          options.fixtureNamespace,
          actorUserId,
          caseId,
        );
        const charter = await readEffectiveInterventionCharter(
          transaction,
          options.fixtureNamespace,
          caseId,
        );
        if (
          room.roomVersion < input.expectedRoomVersion ||
          charter.pending ||
          charter.effective.version !== input.expectedCharterVersion ||
          charter.effective.mode === "listen"
        ) {
          return { failureKind: "authority_changed" as const };
        }
        let directMention;
        try {
          directMention = await readDirectMention(
            transaction,
            options.fixtureNamespace,
            caseId,
            actorUserId,
            input.directMentionMessageId,
          );
        } catch {
          return { failureKind: "context_revoked" as const };
        }
        const preparedLongHistoryCandidate = prepared.longHistoryCandidate;
        const validation = preparedLongHistoryCandidate
          ? await (async () => {
              const candidate =
                await sharedLongHistoryExactSelector.revalidateWithin(
                  transaction,
                  actorUserId,
                  caseId,
                  preparedLongHistoryCandidate,
                  now(),
                );
              const projection =
                projectSharedExactLongHistoryCandidateToModelTaskRequest(
                  candidate,
                  {
                    caseId,
                    charterMode: activeInterventionCharterMode(
                      charter.effective.mode,
                    ),
                  },
                );
              const materialized =
                await materializeSharedExactLongHistoryCandidateUsing(
                  transaction,
                  {
                    fixtureNamespace: options.fixtureNamespace,
                    caseId,
                    roomId: room.roomId,
                    candidate,
                  },
                );
              return {
                current: {
                  manifestHash: projection.projectionDigest,
                  items: materialized.items,
                },
                currentSourceTimeSourceSetDigest:
                  materialized.sourceTimeSourceSetDigest,
                omittedSourceCount:
                  candidate.selectionReceipt.omittedSourceCount,
              };
            })()
          : await (async () => {
              const selection = await selectEligibleConversationMessagesUsing(
                transaction,
                {
                  fixtureNamespace: options.fixtureNamespace,
                  caseId,
                  roomId: room.roomId,
                  purpose: "shared_conversation",
                  participantUserIds: room.participants.map(
                    (participant) => participant.id,
                  ),
                  throughMessageSequence: directMention.messageSequence,
                  mandatoryMessageId: directMention.messageId,
                  now: now(),
                },
              );
              const current = compileDirectMentionConversationCore({
                operationId: prepared.operationId,
                caseId,
                roomVersion: directMention.roomVersion,
                charterVersion: charter.effective.version,
                charterMode: charter.effective.mode,
                participantUserIds: room.participants.map(
                  (participant) => participant.id,
                ),
                directMentionMessageId: directMention.messageId,
                messages: selection.messages,
              });
              const selectedMessagesById = new Map(
                selection.messages.map((message) => [
                  message.messageId,
                  message,
                ]),
              );
              return {
                current,
                currentSourceTimeSourceSetDigest:
                  sharedAiSourceTimeSourceSetDigest(
                    current.items.map((item) =>
                      selectedMessagesById.get(item.roomMessageId)!,
                    ),
                  ),
                omittedSourceCount: selection.omittedSourceCount,
              };
            })();
        const {
          current,
          currentSourceTimeSourceSetDigest,
          omittedSourceCount,
        } = validation;
        if (
          current.manifestHash !== prepared.manifestHash ||
          currentSourceTimeSourceSetDigest !==
            prepared.sourceTimeSourceSetDigest
        ) {
          return { failureKind: "context_revoked" as const };
        }

        const currentTime = now();
        const relationshipContextObservation =
          await observeSharedRelationshipContextShadowPhaseUsing(transaction, {
            attempt: prepared.shadowAttempt,
            phase: "publication",
            requestDigest: hashSharedRelationshipContextShadowRequest(
              prepared.request,
            ),
            currentTime,
          });
        if (
          sharedRelationshipContextShadowMode === "candidate_fake" &&
          relationshipContextObservation?.outcome !== "matched"
        ) {
          return {
            failureKind: "relationship_context_unavailable" as const,
          };
        }
        const displayMessageId = createId();
        const sourceTime = deriveRoomMessageSourceTime(charter.effective);
        const configuration = resolveModelTaskConfiguration(
          "AI-SHR-CONVERSE-001",
          prepared.request.promptVersion,
        );
        if (!configuration) {
          return { failureKind: "invalid_request" as const };
        }
        const producingModelCompatibilityDigest =
          historicalAiCompatibilityDigest({
            taskId: "AI-SHR-CONVERSE-001",
            taskVersion: configuration.taskVersion,
            promptVersion: configuration.promptVersion,
            schemaVersion: configuration.schemaVersion,
            manifestHash: prepared.manifestHash,
            compatibilityRevision:
              sourceTimeRuntime.expectedCompatibilityRevision,
          });
        const publication = await publishFacilitatorRoomMessageUsing(
          transaction,
          {
            fixtureNamespace: options.fixtureNamespace,
            caseId,
            roomId: room.roomId,
            operationId: prepared.operationId,
            expectedCaseVersion: room.roomVersion,
            displayMessageId,
            eventId: createId(),
            displayContent: output.data.userVisibleText,
            output: output.data,
            sourceTime,
            producingModelCompatibilityDigest,
            changedAt: currentTime,
            execution: {
              executionKind: "single_model",
              returnedModel: execution.returnedModel,
              latencyMs: execution.latencyMs,
            },
          },
        );
        await directMentionProvider?.publishWithin(
          transaction,
          prepared.operationId,
        );
        await recordSharedAiSourceTimeReceiptUsing(transaction, {
          fixtureNamespace: options.fixtureNamespace,
          operationId: prepared.operationId,
          caseId,
          taskId: "AI-SHR-CONVERSE-001",
          purpose: "shared_conversation",
          phase: "publication",
          runtimeMode: sourceTimeRuntime.mode,
          compatibilityRevision:
            sourceTimeRuntime.expectedCompatibilityRevision,
          selectedSourceCount: current.items.length,
          omittedSourceCount,
          sourceSetDigest: prepared.sourceTimeSourceSetDigest,
          outcome: "allowed",
          reasonCode: "output_published",
          // Only dispatch receipts can authorize handoff. Publication records
          // the committed result and never grants another provider call.
          providerHandoffAllowed: false,
          createdAt: currentTime,
        });
        return {
          displayMessageId,
          roomVersion: publication.roomVersion,
          currentTime,
        };
      })
      .catch(async (error: unknown) => {
        if (!directMentionProvider) throw error;
        const failure = await markWithheld(
          prepared.operationId,
          "provider_attempt_terminal",
        );
        await recordSharedAiSourceTimeReceiptUsing(options.database, {
          fixtureNamespace: options.fixtureNamespace,
          operationId: prepared.operationId,
          caseId,
          taskId: "AI-SHR-CONVERSE-001",
          purpose: "shared_conversation",
          phase: "publication",
          runtimeMode: sourceTimeRuntime.mode,
          compatibilityRevision:
            sourceTimeRuntime.expectedCompatibilityRevision,
          selectedSourceCount: 0,
          omittedSourceCount: prepared.items.length,
          sourceSetDigest: prepared.sourceTimeSourceSetDigest,
          outcome: "denied",
          reasonCode: "publication_transaction_failed",
          providerHandoffAllowed: false,
          createdAt: now(),
        });
        throw applicationErrorForInterventionFailure(failure);
      });
    if ("failureKind" in committed) {
      const failure = await markWithheld(
        prepared.operationId,
        committed.failureKind,
      );
      throw applicationErrorForInterventionFailure(failure);
    }
    return {
      result: await readDisplayedResult(
        options.database,
        actorUserId,
        caseId,
        prepared.operationId,
      ),
      receipt: {
        operationId: prepared.operationId,
        commandType,
        targetId: caseId,
        resultingVersion: committed.roomVersion,
        idempotencyStatus: "created" as const,
        committedAt: committed.currentTime.toISOString(),
      },
    };
  }

  return { request, reconcileFakeClaim };
}
