import { randomUUID } from "node:crypto";

import { and, eq, isNotNull, sql } from "drizzle-orm";
import { z } from "zod";

import type { ModelAdapter } from "@/server/ai/adapter/model-adapter";
import { facilitatorInterventionOutputSchema } from "@/server/ai/contracts/output/shared-task-outputs";
import { modelTaskRegistry } from "@/server/ai/contracts/task-registry";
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
import type { EmorapyDatabase } from "@/server/data/database";
import { lockRelationshipAuthorityForCaseUsing } from "@/server/domain/relationship/relationship-authority-lock";
import {
  aiInterventionDependencies,
  aiInterventions,
  decisionCoreManifests,
  repairCases,
  roomDomainEvents,
  roomMessageExactContextDependencies,
  roomMessages,
} from "@/server/data/schema";
import { compileGuideInterventionDecisionCore } from "@/server/domain/room/decision-core-compiler";
import { hasDirectEmorapyMention } from "@/server/domain/room/direct-mention-policy";
import {
  buildSelectedMessageGuideCandidate,
  selectedMessageGuideCharterRuleId,
  type GuideTriggerCandidate,
} from "@/server/domain/room/guide-trigger-policy";
import { canonicalizeCharterProposal } from "@/server/domain/room/room-charter-policy";
import { authorizeRoomUsing } from "@/server/domain/room/room-service";
import { roomGuideInterventionRequestSchema } from "@/server/domain/room/room-request-schemas";
import {
  readCurrentSharedFrameUsing,
  readExactInterventionFrameCandidates,
} from "@/server/domain/room/shared-frame-read-model";
import {
  assertExactSelectedRoomMessagesUsing,
  assertSharedAiSourceTimeGateUsing,
  deriveRoomMessageSourceTime,
  historicalAiCompatibilityDigest,
  lockSourceTimeDispatchAuthorityUsing,
  readEligibleRoomMessageUsing,
  recordSharedAiSourceTimeReceiptUsing,
  sharedAiSourceTimeSourceSetDigest,
  type SharedAiSourceTimeRuntime,
} from "@/server/domain/room/shared-ai-source-time-authority";
import {
  readEffectiveInterventionCharter,
  type InterventionDatabase,
} from "@/server/domain/room/shared-intervention-service";
import { readDisplayedInterventionUsing } from "@/server/domain/room/shared-intervention-read-model";
import { isPostgresUniqueViolation } from "@/server/domain/relationship/relationship-contracts";
import { ApplicationError } from "@/shared/contracts/application-error";
import type { FacilitatorRoomMessageReadModel } from "@/shared/contracts/room";

type Options = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  now?: () => Date;
  createId?: () => string;
  modelAdapterFactory?: (fixture: FakeModelFixtureId) => ModelAdapter;
  modelInputVNextExecutionAdmission?: ModelInputVNextExecutionAdmission;
  forbiddenOutputCanaries?: readonly string[];
  sourceTimeRuntime?: SharedAiSourceTimeRuntime;
}>;

const inputSchema = roomGuideInterventionRequestSchema.extend({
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

const commandType = "shared_guide_intervention.request";

async function readSelectedGuideMessage(
  database: InterventionDatabase,
  fixtureNamespace: string,
  caseId: string,
  roomId: string,
  selectedMessageId: string,
  participantUserIds: readonly string[],
  now: Date,
) {
  const row = await readEligibleRoomMessageUsing(database, {
    fixtureNamespace,
    caseId,
    roomId,
    messageId: selectedMessageId,
    purpose: "facilitator_intervention",
    participantUserIds,
    now,
  });
  if (
    !row ||
    row.authorType !== "human" ||
    !row.authorUserId ||
    row.facilitatorRequested
  ) {
    return null;
  }
  return {
    id: row.messageId,
    version: row.messageVersion,
    authorUserId: row.authorUserId,
    text: row.exactText,
    roomVersion: row.roomVersion,
    sourceAuthorFutureUseVersion: row.sourceAuthorFutureUseVersion,
  };
}

export function createSharedGuideInterventionService(options: Options) {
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
    if (!row || !frame) throw new ApplicationError("internal_failure");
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

  async function readExistingCandidate(
    database: InterventionDatabase,
    actorUserId: string,
    caseId: string,
    candidateKey: string,
    directMentionMessageId: string,
  ) {
    const [operation] = await database
      .select({
        id: aiInterventions.id,
        status: aiInterventions.status,
        completedAt: aiInterventions.completedAt,
      })
      .from(aiInterventions)
      .where(
        and(
          eq(aiInterventions.caseId, caseId),
          eq(aiInterventions.triggerCandidateKey, candidateKey),
          eq(aiInterventions.directMentionMessageId, directMentionMessageId),
          eq(aiInterventions.fixtureNamespace, options.fixtureNamespace),
        ),
      )
      .limit(1);
    if (!operation || operation.status !== "displayed") return null;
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

  async function markWithheld(
    interventionId: string,
    failureKind: ModelTaskFailureKind | "safety_signal",
  ) {
    await options.database
      .update(aiInterventions)
      .set({ status: "withheld", failureKind, completedAt: now() })
      .where(
        and(
          eq(aiInterventions.id, interventionId),
          eq(aiInterventions.status, "pending"),
          eq(aiInterventions.fixtureNamespace, options.fixtureNamespace),
        ),
      );
  }

  async function readCurrentCompilation(
    database: InterventionDatabase,
    actorUserId: string,
    caseId: string,
    expectedRoomVersion: number,
    expectedCharterVersion: number,
    directMentionMessageId: string,
    selectedMessageId: string,
    expectedCandidate?: GuideTriggerCandidate,
    operationId?: string,
  ) {
    const room = await authorizeRoomUsing(
      database,
      options.fixtureNamespace,
      actorUserId,
      caseId,
    );
    const charter = await readEffectiveInterventionCharter(
      database,
      options.fixtureNamespace,
      caseId,
    );
    if (
      room.roomVersion !== expectedRoomVersion ||
      charter.effective.version !== expectedCharterVersion
    ) {
      throw new ApplicationError("stale_version", {
        currentVersion: room.roomVersion,
        currentState: "room_authority",
      });
    }
    const canonical = canonicalizeCharterProposal({
      mode: charter.effective.mode,
      triggerIds: charter.effective.triggerSet,
    });
    if (
      charter.pending ||
      canonical.mode !== "guide" ||
      !canonical.triggerIds.includes("clarify_fact_perspective_boundary")
    ) {
      return null;
    }
    const frame = await readCurrentSharedFrameUsing(
      database,
      options.fixtureNamespace,
      caseId,
    );
    if (!frame) throw new ApplicationError("invalid_transition");
    const selectedMessage = await readSelectedGuideMessage(
      database,
      options.fixtureNamespace,
      caseId,
      room.roomId,
      selectedMessageId,
      room.participants.map((participant) => participant.id),
      now(),
    );
    const candidate = selectedMessage
      ? buildSelectedMessageGuideCandidate({
          message: selectedMessage,
          boundaryRoomVersion:
            expectedCandidate?.boundaryRoomVersion ?? room.roomVersion,
          participantUserIds: room.participants.map(
            (participant) => participant.id,
          ),
        })
      : null;
    if (!selectedMessage || !candidate) return null;
    if (
      candidate.boundaryMessageId !== selectedMessageId ||
      candidate.boundaryRoomVersion > room.roomVersion
    ) {
      return null;
    }
    const [invocation] = await database
      .select({
        id: roomMessages.id,
        authorUserId: roomMessages.authorUserId,
        facilitatorRequested: roomMessages.facilitatorRequested,
        text: roomMessages.displayContent,
        version: roomMessages.version,
        invalidatedAt: roomMessages.invalidatedAt,
      })
      .from(roomMessages)
      .where(
        and(
          eq(roomMessages.fixtureNamespace, options.fixtureNamespace),
          eq(roomMessages.caseId, caseId),
          eq(roomMessages.roomId, room.roomId),
          eq(roomMessages.id, directMentionMessageId),
        ),
      )
      .limit(1);
    const [replyDependency] = await database
      .select({
        dependentMessageId:
          roomMessageExactContextDependencies.dependentMessageId,
      })
      .from(roomMessageExactContextDependencies)
      .where(
        and(
          eq(
            roomMessageExactContextDependencies.fixtureNamespace,
            options.fixtureNamespace,
          ),
          eq(roomMessageExactContextDependencies.caseId, caseId),
          eq(roomMessageExactContextDependencies.roomId, room.roomId),
          eq(
            roomMessageExactContextDependencies.dependentMessageId,
            directMentionMessageId,
          ),
          eq(
            roomMessageExactContextDependencies.dependentMessageVersion,
            invocation?.version ?? 0,
          ),
          eq(
            roomMessageExactContextDependencies.dependencyMessageId,
            selectedMessageId,
          ),
          eq(
            roomMessageExactContextDependencies.dependencyMessageVersion,
            selectedMessage.version,
          ),
          eq(roomMessageExactContextDependencies.dependencyKind, "reply"),
        ),
      )
      .limit(1);
    if (
      !invocation ||
      !invocation.authorUserId ||
      !room.participants.some(
        (participant) => participant.id === invocation.authorUserId,
      ) ||
      !invocation.facilitatorRequested ||
      invocation.invalidatedAt !== null ||
      !hasDirectEmorapyMention(invocation.text) ||
      !replyDependency
    ) {
      return null;
    }
    if (
      expectedCandidate &&
      (candidate.candidateKey !== expectedCandidate.candidateKey ||
        candidate.triggerId !== expectedCandidate.triggerId ||
        candidate.boundaryMessageId !== expectedCandidate.boundaryMessageId)
    ) {
      return null;
    }
    const frameCandidates = await readExactInterventionFrameCandidates(
      database,
      options.fixtureNamespace,
      caseId,
      frame,
    );
    const compiled = compileGuideInterventionDecisionCore({
      operationId: operationId ?? createId(),
      caseId,
      roomVersion: candidate.boundaryRoomVersion,
      charterVersion: charter.effective.version,
      charterMode: canonical.mode,
      participantUserIds: room.participants.map(
        (participant) => participant.id,
      ),
      currentFrameId: frame.id,
      currentFrameManifestHash: frame.manifestHash,
      candidates: frameCandidates,
      guideCandidate: candidate,
    });
    return {
      room,
      charter,
      frame,
      candidate,
      selectedMessage,
      invocationAuthorUserId: invocation.authorUserId,
      frameCandidates,
      compiled,
    };
  }

  async function request(
    actorUserId: string,
    caseId: string,
    rawInput: z.input<typeof inputSchema>,
  ) {
    const parsed = inputSchema.safeParse(rawInput);
    if (!parsed.success) throw new ApplicationError("invalid_request");
    const input = parsed.data;
    await authorizeRoomUsing(
      options.database,
      options.fixtureNamespace,
      actorUserId,
      caseId,
    );
    await assertSharedAiSourceTimeGateUsing(options.database, {
      runtime: sourceTimeRuntime,
      fixtureNamespace: options.fixtureNamespace,
      operationId: null,
      caseId,
      taskId: "AI-SHR-INTERVENE-001",
      purpose: "facilitator_intervention",
      phase: "selection",
      now: now(),
    });

    let prepared:
      | null
      | Awaited<ReturnType<typeof readExistingCandidate>>
      | Readonly<{
          operationId: string;
          manifestId: string;
          manifestHash: string;
          sourceTimeSourceSetDigest: string;
          roomId: string;
          frameId: string;
          frameManifestHash: string;
          candidate: GuideTriggerCandidate;
          request: ReturnType<
            typeof compileGuideInterventionDecisionCore
          >["request"];
          items: ReturnType<
            typeof compileGuideInterventionDecisionCore
          >["items"];
        }>;

    try {
      prepared = await options.database.transaction(async (transaction) => {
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
        const [preparedOperation] = await transaction
          .select({
            candidateKey: aiInterventions.triggerCandidateKey,
            triggerType: aiInterventions.triggerType,
            boundaryMessageId: aiInterventions.boundaryMessageId,
            boundaryRoomVersion: aiInterventions.boundaryRoomVersion,
            actorUserId: aiInterventions.actorUserId,
          })
          .from(aiInterventions)
          .where(
            and(
              eq(aiInterventions.fixtureNamespace, options.fixtureNamespace),
              eq(aiInterventions.caseId, caseId),
              eq(
                aiInterventions.directMentionMessageId,
                input.directMentionMessageId,
              ),
              eq(aiInterventions.boundaryMessageId, input.selectedMessageId),
              eq(aiInterventions.taskId, "AI-SHR-INTERVENE-001"),
              eq(aiInterventions.initiatorType, "participant"),
            ),
          )
          .limit(1);
        if (
          !preparedOperation?.candidateKey ||
          preparedOperation.triggerType !==
            "clarify_fact_perspective_boundary" ||
          !preparedOperation.boundaryMessageId ||
          !preparedOperation.boundaryRoomVersion
        ) {
          return null;
        }
        const preparedCandidate: GuideTriggerCandidate = {
          candidateKey: preparedOperation.candidateKey,
          triggerId: preparedOperation.triggerType,
          charterRuleId: selectedMessageGuideCharterRuleId,
          boundaryMessageId: preparedOperation.boundaryMessageId,
          boundaryRoomVersion: preparedOperation.boundaryRoomVersion,
          evidenceMessages: [],
        };
        const current = await readCurrentCompilation(
          transaction,
          actorUserId,
          caseId,
          input.expectedRoomVersion,
          input.expectedCharterVersion,
          input.directMentionMessageId,
          input.selectedMessageId,
          preparedCandidate,
        );
        if (!current) return null;
        const replay = await readExistingCandidate(
          transaction,
          actorUserId,
          caseId,
          current.candidate.candidateKey,
          input.directMentionMessageId,
        );
        if (replay) return replay;
        // The displayed result is shared; dispatch still belongs to its requester.
        if (
          preparedOperation.actorUserId !== actorUserId ||
          current.invocationAuthorUserId !== actorUserId
        ) {
          return null;
        }
        const [existing] = await transaction
          .select({
            id: aiInterventions.id,
            status: aiInterventions.status,
            manifestId: aiInterventions.manifestId,
            manifestHash: decisionCoreManifests.manifestHash,
            sourceTimeCompatibilityRevision:
              aiInterventions.sourceTimeCompatibilityRevision,
            sourceTimeSelectorRevision:
              aiInterventions.sourceTimeSelectorRevision,
            sourceTimeSourceSetDigest:
              aiInterventions.sourceTimeSourceSetDigest,
          })
          .from(aiInterventions)
          .innerJoin(
            decisionCoreManifests,
            eq(decisionCoreManifests.id, aiInterventions.manifestId),
          )
          .where(
            and(
              eq(aiInterventions.caseId, caseId),
              eq(
                aiInterventions.triggerCandidateKey,
                current.candidate.candidateKey,
              ),
              eq(
                aiInterventions.directMentionMessageId,
                input.directMentionMessageId,
              ),
              isNotNull(aiInterventions.manifestId),
              eq(aiInterventions.fixtureNamespace, options.fixtureNamespace),
            ),
          )
          .limit(1);
        if (!existing) return null;
        if (existing.manifestId === null) {
          throw new ApplicationError("internal_failure");
        }
        if (
          existing?.status === "withheld" ||
          existing?.status === "displayed" ||
          existing?.status === "invalidated"
        ) {
          return null;
        }
        if (existing) {
          const compiled = compileGuideInterventionDecisionCore({
            operationId: existing.id,
            caseId,
            roomVersion: current.candidate.boundaryRoomVersion,
            charterVersion: current.charter.effective.version,
            charterMode: "guide",
            participantUserIds: current.room.participants.map(
              (participant) => participant.id,
            ),
            currentFrameId: current.frame.id,
            currentFrameManifestHash: current.frame.manifestHash,
            candidates: current.frameCandidates,
            guideCandidate: current.candidate,
          });
          const sourceTimeSourceSetDigest = sharedAiSourceTimeSourceSetDigest([
            {
              messageId: current.selectedMessage.id,
              messageVersion: current.selectedMessage.version,
              sourceAuthorFutureUseVersion:
                current.selectedMessage.sourceAuthorFutureUseVersion,
            },
          ]);
          if (
            compiled.manifestHash !== existing.manifestHash ||
            existing.sourceTimeCompatibilityRevision !==
              sourceTimeRuntime.expectedCompatibilityRevision ||
            existing.sourceTimeSelectorRevision !==
              sourceTimeRuntime.selectorRevision ||
            existing.sourceTimeSourceSetDigest !== sourceTimeSourceSetDigest
          ) {
            return null;
          }
          return {
            operationId: existing.id,
            manifestId: existing.manifestId,
            roomId: current.room.roomId,
            manifestHash: compiled.manifestHash,
            sourceTimeSourceSetDigest,
            frameId: current.frame.id,
            frameManifestHash: current.frame.manifestHash,
            candidate: current.candidate,
            request: compiled.request,
            items: compiled.items,
          };
        }
        return null;
      });
    } catch (error) {
      if (isPostgresUniqueViolation(error)) return null;
      throw error;
    }
    if (!prepared || "receipt" in prepared) return prepared;

    let afterRequest;
    try {
      afterRequest = await readCurrentCompilation(
        options.database,
        actorUserId,
        caseId,
        input.expectedRoomVersion,
        input.expectedCharterVersion,
        input.directMentionMessageId,
        input.selectedMessageId,
        prepared.candidate,
        prepared.operationId,
      );
    } catch {
      afterRequest = null;
    }
    if (
      !afterRequest ||
      afterRequest.compiled.manifestHash !== prepared.manifestHash ||
      afterRequest.frame.id !== prepared.frameId ||
      afterRequest.frame.manifestHash !== prepared.frameManifestHash
    ) {
      await markWithheld(prepared.operationId, "authority_changed");
      await recordSharedAiSourceTimeReceiptUsing(options.database, {
        fixtureNamespace: options.fixtureNamespace,
        operationId: prepared.operationId,
        caseId,
        taskId: "AI-SHR-INTERVENE-001",
        purpose: "facilitator_intervention",
        phase: "dispatch",
        runtimeMode: sourceTimeRuntime.mode,
        compatibilityRevision: sourceTimeRuntime.expectedCompatibilityRevision,
        selectedSourceCount: 0,
        omittedSourceCount: 1,
        sourceSetDigest: prepared.sourceTimeSourceSetDigest,
        outcome: "denied",
        reasonCode: "dispatch_authority_changed",
        providerHandoffAllowed: false,
        createdAt: now(),
      });
      return null;
    }

    try {
      await options.database.transaction(async (transaction) => {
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
        await lockSourceTimeDispatchAuthorityUsing(transaction, {
          fixtureNamespace: options.fixtureNamespace,
          caseId,
          roomId: prepared.roomId,
          operationId: prepared.operationId,
          taskId: "AI-SHR-INTERVENE-001",
          charterVersion: input.expectedCharterVersion,
          manifestId: prepared.manifestId,
        });
        await assertSharedAiSourceTimeGateUsing(transaction, {
          runtime: sourceTimeRuntime,
          fixtureNamespace: options.fixtureNamespace,
          operationId: prepared.operationId,
          caseId,
          taskId: "AI-SHR-INTERVENE-001",
          purpose: "facilitator_intervention",
          phase: "dispatch",
          now: now(),
        });
        const room = await authorizeRoomUsing(
          transaction,
          options.fixtureNamespace,
          actorUserId,
          caseId,
        );
        const exact = await assertExactSelectedRoomMessagesUsing(transaction, {
          fixtureNamespace: options.fixtureNamespace,
          caseId,
          roomId: room.roomId,
          operationId: prepared.operationId,
          taskId: "AI-SHR-INTERVENE-001",
          purpose: "facilitator_intervention",
          participantUserIds: room.participants.map(
            (participant) => participant.id,
          ),
          manifestId: prepared.manifestId,
          expectedSourceSetDigest: prepared.sourceTimeSourceSetDigest,
          now: now(),
        });
        await recordSharedAiSourceTimeReceiptUsing(transaction, {
          fixtureNamespace: options.fixtureNamespace,
          operationId: prepared.operationId,
          caseId,
          taskId: "AI-SHR-INTERVENE-001",
          purpose: "facilitator_intervention",
          phase: "dispatch",
          runtimeMode: sourceTimeRuntime.mode,
          compatibilityRevision:
            sourceTimeRuntime.expectedCompatibilityRevision,
          selectedSourceCount: exact.selectedSourceCount,
          omittedSourceCount: 0,
          sourceSetDigest: exact.sourceSetDigest,
          outcome: "allowed",
          reasonCode: "local_dispatch_authorized",
          providerHandoffAllowed: false,
          createdAt: now(),
        });
      });
    } catch (error) {
      await markWithheld(prepared.operationId, "authority_changed");
      await recordSharedAiSourceTimeReceiptUsing(options.database, {
        fixtureNamespace: options.fixtureNamespace,
        operationId: prepared.operationId,
        caseId,
        taskId: "AI-SHR-INTERVENE-001",
        purpose: "facilitator_intervention",
        phase: "dispatch",
        runtimeMode: sourceTimeRuntime.mode,
        compatibilityRevision: sourceTimeRuntime.expectedCompatibilityRevision,
        selectedSourceCount: 0,
        omittedSourceCount: 1,
        sourceSetDigest: prepared.sourceTimeSourceSetDigest,
        outcome: "denied",
        reasonCode:
          error instanceof ApplicationError && error.currentState
            ? error.currentState
            : "dispatch_authority_changed",
        providerHandoffAllowed: false,
        createdAt: now(),
      });
      return null;
    }

    const execution = await executeModelTask({
      admission: modelInputVNextExecutionAdmission,
      createAdapter: () => modelAdapterFactory(input.fixture ?? "success"),
      request: prepared.request,
      forbiddenOutputCanaries: options.forbiddenOutputCanaries ?? [
        "missing-test-canary",
      ],
      readCurrentAuthority: async () => {
        try {
          const current = await readCurrentCompilation(
            options.database,
            actorUserId,
            caseId,
            input.expectedRoomVersion,
            input.expectedCharterVersion,
            input.directMentionMessageId,
            input.selectedMessageId,
            prepared.candidate,
            prepared.operationId,
          );
          return {
            authorityVersion: current?.room.roomVersion ?? 0,
            contextStatus:
              current?.compiled.manifestHash === prepared.manifestHash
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
    if (execution.status === "withheld") {
      await markWithheld(prepared.operationId, execution.failureKind);
      return null;
    }
    if (execution.routingSignal) {
      await markWithheld(prepared.operationId, "safety_signal");
      return null;
    }
    const output = facilitatorInterventionOutputSchema.safeParse(
      execution.output,
    );
    if (
      !output.success ||
      output.data.intervention.triggerId !== prepared.candidate.triggerId ||
      output.data.intervention.charterRuleId !==
        selectedMessageGuideCharterRuleId ||
      output.data.moduleOffer !== undefined
    ) {
      await markWithheld(prepared.operationId, "invalid_output_schema");
      return null;
    }

    const committed = await options.database.transaction(
      async (transaction) => {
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
        let current;
        try {
          current = await readCurrentCompilation(
            transaction,
            actorUserId,
            caseId,
            input.expectedRoomVersion,
            input.expectedCharterVersion,
            input.directMentionMessageId,
            input.selectedMessageId,
            prepared.candidate,
            prepared.operationId,
          );
        } catch {
          return null;
        }
        if (
          !current ||
          current.compiled.manifestHash !== prepared.manifestHash
        ) {
          return null;
        }
        const [operation] = await transaction
          .select({ status: aiInterventions.status })
          .from(aiInterventions)
          .where(
            and(
              eq(aiInterventions.id, prepared.operationId),
              eq(aiInterventions.caseId, caseId),
              eq(aiInterventions.fixtureNamespace, options.fixtureNamespace),
            ),
          )
          .for("update")
          .limit(1);
        if (operation?.status !== "pending") return null;
        const currentTime = now();
        const displayMessageId = createId();
        const nextRoomVersion = current.room.roomVersion + 1;
        const sourceTime = deriveRoomMessageSourceTime(
          current.charter.effective,
        );
        const configuration = modelTaskRegistry["AI-SHR-INTERVENE-001"];
        const producingModelCompatibilityDigest =
          historicalAiCompatibilityDigest({
            taskId: "AI-SHR-INTERVENE-001",
            taskVersion: configuration.taskVersion,
            promptVersion: configuration.promptVersion,
            schemaVersion: configuration.schemaVersion,
            manifestHash: prepared.manifestHash,
            compatibilityRevision:
              sourceTimeRuntime.expectedCompatibilityRevision,
          });
        await transaction.insert(roomMessages).values({
          id: displayMessageId,
          caseId,
          authorType: "shared_facilitator",
          authorUserId: null,
          messageType: "facilitator_intervention",
          displayContent: output.data.intervention.userVisibleText,
          clientMessageId: null,
          roomVersion: nextRoomVersion,
          status: "saved",
          version: 1,
          createdAt: currentTime,
          ...sourceTime,
          producingModelCompatibilityDigest,
          sourceTimeMigratedAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        });
        await transaction
          .update(aiInterventions)
          .set({
            output: output.data,
            status: "displayed",
            returnedModel: execution.returnedModel,
            latencyMs: execution.latencyMs,
            displayMessageId,
            completedAt: currentTime,
          })
          .where(
            and(
              eq(aiInterventions.id, prepared.operationId),
              eq(aiInterventions.status, "pending"),
              eq(aiInterventions.fixtureNamespace, options.fixtureNamespace),
            ),
          );
        const claimItems = prepared.items.filter(
          (item) => item.subjectType === "shared_claim",
        );
        await transaction.insert(aiInterventionDependencies).values(
          claimItems.map((item, ordinal) => ({
            interventionId: prepared.operationId,
            ordinal,
            claimId: item.claimId,
            claimVersion: item.claimVersion,
          })),
        );
        await transaction
          .update(repairCases)
          .set({ version: nextRoomVersion, updatedAt: currentTime })
          .where(
            and(
              eq(repairCases.id, caseId),
              eq(repairCases.version, input.expectedRoomVersion),
              eq(repairCases.status, "room_active"),
              eq(repairCases.fixtureNamespace, options.fixtureNamespace),
            ),
          );
        await transaction.insert(roomDomainEvents).values({
          id: createId(),
          caseId,
          messageId: displayMessageId,
          eventType: "room_message.saved",
          roomVersion: nextRoomVersion,
          createdAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        });
        await recordSharedAiSourceTimeReceiptUsing(transaction, {
          fixtureNamespace: options.fixtureNamespace,
          operationId: prepared.operationId,
          caseId,
          taskId: "AI-SHR-INTERVENE-001",
          purpose: "facilitator_intervention",
          phase: "publication",
          runtimeMode: sourceTimeRuntime.mode,
          compatibilityRevision:
            sourceTimeRuntime.expectedCompatibilityRevision,
          selectedSourceCount: 1,
          omittedSourceCount: 0,
          sourceSetDigest: prepared.sourceTimeSourceSetDigest,
          outcome: "allowed",
          reasonCode: "output_published",
          providerHandoffAllowed: false,
          createdAt: currentTime,
        });
        return { roomVersion: nextRoomVersion, currentTime };
      },
    );
    if (!committed) {
      await markWithheld(prepared.operationId, "authority_changed");
      return null;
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

  return { request };
}
