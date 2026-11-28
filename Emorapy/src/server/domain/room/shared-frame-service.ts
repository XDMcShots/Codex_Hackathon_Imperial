import { createHash, randomUUID } from "node:crypto";

import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNull,
  notInArray,
  sql,
} from "drizzle-orm";
import { z } from "zod";

import type { ModelAdapter } from "@/server/ai/adapter/model-adapter";
import { applicationErrorForModelTaskFailure } from "@/server/ai/contracts/model-task-failure";
import { sharedFrameOutputSchema } from "@/server/ai/contracts/output/shared-task-outputs";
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
import type { EmorapyDatabase } from "@/server/data/database";
import {
  capsuleConsentRecords,
  contextCapsules,
  contextCapsuleVersions,
  decisionCoreMemoryManifestItems,
  decisionCoreManifestItems,
  decisionCoreManifests,
  operationReceipts,
  repairCases,
  roomCharterVersions,
  roomDomainEvents,
  sharedClaims,
  sharedClaimVersions,
  sharedFrameDependencies,
  sharedFrameMemoryDependencies,
  sharedFrameRuns,
  sharedFrames,
} from "@/server/data/schema";
import { compileSharedMemoryForCaseUsing } from "@/server/domain/memory/shared-memory-compiler";
import { lockRelationshipAuthorityForCaseUsing } from "@/server/domain/relationship/relationship-authority-lock";
import {
  compileSharedFrameDecisionCore,
  type SharedFrameClaimCandidate,
} from "@/server/domain/room/decision-core-compiler";
import { authorizeRoomUsing } from "@/server/domain/room/room-service";
import { invalidatePendingAgreementsForFramesUsing } from "@/server/domain/room/agreement-invalidation";
import { roomSharedFrameRequestSchema } from "@/server/domain/room/room-request-schemas";
import { readCurrentSharedFrameUsing } from "@/server/domain/room/shared-frame-read-model";
import { ApplicationError } from "@/shared/contracts/application-error";

type SharedFrameTransaction = Parameters<
  Parameters<EmorapyDatabase["transaction"]>[0]
>[0];
type SharedFrameDatabase = EmorapyDatabase | SharedFrameTransaction;

type Options = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  now?: () => Date;
  createId?: () => string;
  modelAdapterFactory?: (fixture: FakeModelFixtureId) => ModelAdapter;
  modelInputVNextExecutionAdmission?: ModelInputVNextExecutionAdmission;
  forbiddenOutputCanaries?: readonly string[];
}>;

const inputSchema = roomSharedFrameRequestSchema.extend({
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

const commandType = "shared_frame.generate";

function hash(value: unknown) {
  return createHash("sha256")
    .update(typeof value === "string" ? value : JSON.stringify(value))
    .digest("hex");
}

function applicationErrorForFailure(failureKind: string) {
  return failureKind === "safety_signal"
    ? new ApplicationError("safety_hold")
    : applicationErrorForModelTaskFailure(failureKind);
}

async function readEffectiveCharter(
  database: SharedFrameDatabase,
  fixtureNamespace: string,
  caseId: string,
) {
  const rows = await database
    .select({
      id: roomCharterVersions.id,
      version: roomCharterVersions.version,
      mode: roomCharterVersions.mode,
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
  const pending = rows.find((row) => row.status === "pending");
  if (!effective) throw new ApplicationError("internal_failure");
  return { effective, pending: pending ?? null };
}

async function readEligibleCapsules(
  database: SharedFrameDatabase,
  fixtureNamespace: string,
  caseId: string,
  participantUserIds: readonly string[],
) {
  const withdrawn = await database
    .select({ capsuleId: capsuleConsentRecords.capsuleId })
    .from(capsuleConsentRecords)
    .innerJoin(
      contextCapsules,
      and(
        eq(contextCapsules.id, capsuleConsentRecords.capsuleId),
        eq(contextCapsules.caseId, caseId),
        eq(
          contextCapsules.currentVersion,
          capsuleConsentRecords.capsuleVersion,
        ),
        eq(contextCapsules.fixtureNamespace, fixtureNamespace),
      ),
    )
    .where(
      and(
        eq(capsuleConsentRecords.decision, "withdraw"),
        eq(capsuleConsentRecords.fixtureNamespace, fixtureNamespace),
      ),
    );
  const withdrawnIds = [...new Set(withdrawn.map((row) => row.capsuleId))];
  const rows = await database
    .select({
      capsuleId: contextCapsules.id,
      capsuleVersion: contextCapsules.currentVersion,
      sourceUserId: contextCapsules.sourceUserId,
      exactText: contextCapsuleVersions.exactText,
      claimType: contextCapsuleVersions.claimType,
      audience: contextCapsuleVersions.audience,
      purpose: contextCapsuleVersions.purpose,
      scope: contextCapsuleVersions.visibilityScope,
      duration: contextCapsuleVersions.duration,
      expectedEffect: contextCapsuleVersions.expectedEffect,
    })
    .from(contextCapsules)
    .innerJoin(
      contextCapsuleVersions,
      and(
        eq(contextCapsuleVersions.capsuleId, contextCapsules.id),
        eq(contextCapsuleVersions.version, contextCapsules.currentVersion),
      ),
    )
    .innerJoin(
      capsuleConsentRecords,
      and(
        eq(capsuleConsentRecords.capsuleId, contextCapsules.id),
        eq(
          capsuleConsentRecords.capsuleVersion,
          contextCapsules.currentVersion,
        ),
        eq(capsuleConsentRecords.sourceUserId, contextCapsules.sourceUserId),
        eq(capsuleConsentRecords.audience, contextCapsuleVersions.audience),
        eq(capsuleConsentRecords.purpose, contextCapsuleVersions.purpose),
        eq(
          capsuleConsentRecords.visibilityScope,
          contextCapsuleVersions.visibilityScope,
        ),
        eq(capsuleConsentRecords.duration, contextCapsuleVersions.duration),
        eq(
          capsuleConsentRecords.expectedEffect,
          contextCapsuleVersions.expectedEffect,
        ),
        eq(capsuleConsentRecords.decision, "source_approve"),
        eq(capsuleConsentRecords.fixtureNamespace, fixtureNamespace),
      ),
    )
    .where(
      and(
        eq(contextCapsules.caseId, caseId),
        eq(contextCapsules.fixtureNamespace, fixtureNamespace),
        inArray(contextCapsules.sourceUserId, [...participantUserIds]),
        withdrawnIds.length
          ? notInArray(contextCapsules.id, withdrawnIds)
          : undefined,
      ),
    )
    .orderBy(asc(contextCapsules.sourceUserId), asc(contextCapsules.id));

  const exactRows = new Map(rows.map((row) => [row.capsuleId, row]));
  return [...exactRows.values()];
}

async function projectClaims(
  database: SharedFrameDatabase,
  options: Options,
  sources: Awaited<ReturnType<typeof readEligibleCapsules>>,
  caseId: string,
  currentTime: Date,
  createId: () => string,
): Promise<readonly SharedFrameClaimCandidate[]> {
  const existing = sources.length
    ? await database
        .select({
          claimId: sharedClaims.id,
          capsuleId: sharedClaims.sourceCapsuleId,
          claimVersion: sharedClaims.currentVersion,
          sourceCapsuleVersion: sharedClaimVersions.sourceCapsuleVersion,
          sourceUserId: sharedClaimVersions.sourceUserId,
          contentHash: sharedClaimVersions.contentHash,
          status: sharedClaimVersions.status,
        })
        .from(sharedClaims)
        .innerJoin(
          sharedClaimVersions,
          and(
            eq(sharedClaimVersions.claimId, sharedClaims.id),
            eq(sharedClaimVersions.version, sharedClaims.currentVersion),
            eq(sharedClaimVersions.fixtureNamespace, options.fixtureNamespace),
          ),
        )
        .where(
          and(
            eq(sharedClaims.caseId, caseId),
            eq(sharedClaims.fixtureNamespace, options.fixtureNamespace),
            inArray(
              sharedClaims.sourceCapsuleId,
              sources.map((source) => source.capsuleId),
            ),
          ),
        )
    : [];
  const existingByCapsule = new Map(
    existing.map((claim) => [claim.capsuleId, claim]),
  );
  const candidates: SharedFrameClaimCandidate[] = [];
  for (const source of sources) {
    const current = existingByCapsule.get(source.capsuleId);
    const contentHash = hash(source.exactText);
    if (
      current &&
      (current.claimVersion < 1 ||
        current.sourceCapsuleVersion !== source.capsuleVersion ||
        current.sourceUserId !== source.sourceUserId ||
        current.contentHash !== contentHash ||
        current.status !== "current")
    ) {
      throw new ApplicationError("invalid_transition");
    }
    const claimId = current?.claimId ?? createId();
    if (!current) {
      await database.insert(sharedClaims).values({
        id: claimId,
        caseId,
        sourceUserId: source.sourceUserId,
        sourceCapsuleId: source.capsuleId,
        currentVersion: 1,
        createdAt: currentTime,
        fixtureNamespace: options.fixtureNamespace,
      });
      await database.insert(sharedClaimVersions).values({
        claimId,
        version: 1,
        sourceCapsuleId: source.capsuleId,
        sourceCapsuleVersion: source.capsuleVersion,
        sourceUserId: source.sourceUserId,
        claimType: source.claimType,
        audience: source.audience,
        purpose: source.purpose,
        visibilityScope: source.scope,
        duration: source.duration,
        expectedEffect: source.expectedEffect,
        contentHash,
        status: "current",
        createdAt: currentTime,
        fixtureNamespace: options.fixtureNamespace,
      });
    }
    candidates.push({
      claimId,
      claimVersion: current?.claimVersion ?? 1,
      sourceCapsuleId: source.capsuleId,
      sourceCapsuleVersion: source.capsuleVersion,
      sourceUserId: source.sourceUserId,
      exactText: source.exactText,
      claimType: source.claimType,
      audience: source.audience,
      purpose: source.purpose,
      scope: source.scope,
      duration: source.duration,
      expectedEffect: source.expectedEffect,
    });
  }
  return candidates;
}

export function createSharedFrameService(options: Options) {
  const now = options.now ?? (() => new Date());
  const createId = options.createId ?? randomUUID;
  const modelAdapterFactory =
    options.modelAdapterFactory ??
    ((fixture: FakeModelFixtureId) => createFakeModelAdapter({ fixture }));
  const modelInputVNextExecutionAdmission =
    options.modelInputVNextExecutionAdmission ??
    disabledModelInputVNextExecutionAdmission;

  async function replayUsing(
    database: SharedFrameDatabase,
    actorUserId: string,
    caseId: string,
    idempotencyKey: string,
    requestFingerprint: string,
  ) {
    const [run] = await database
      .select({
        id: sharedFrameRuns.id,
        status: sharedFrameRuns.status,
        failureKind: sharedFrameRuns.failureKind,
        requestFingerprint: sharedFrameRuns.requestFingerprint,
        completedAt: sharedFrameRuns.completedAt,
        sourceRoomVersion: decisionCoreManifests.roomVersion,
      })
      .from(sharedFrameRuns)
      .innerJoin(
        decisionCoreManifests,
        eq(decisionCoreManifests.id, sharedFrameRuns.manifestId),
      )
      .where(
        and(
          eq(sharedFrameRuns.actorUserId, actorUserId),
          eq(sharedFrameRuns.caseId, caseId),
          eq(sharedFrameRuns.idempotencyKey, idempotencyKey),
          eq(sharedFrameRuns.fixtureNamespace, options.fixtureNamespace),
        ),
      )
      .limit(1);
    if (!run) return null;
    await authorizeRoomUsing(
      database,
      options.fixtureNamespace,
      actorUserId,
      caseId,
    );
    if (run.requestFingerprint !== requestFingerprint) {
      throw new ApplicationError("duplicate_mismatch");
    }
    if (run.status === "pending") {
      throw new ApplicationError("retryable_failure");
    }
    if (run.status === "withheld") {
      throw applicationErrorForFailure(
        run.failureKind ?? "invalid_output_schema",
      );
    }
    const [runFrame] = await database
      .select({ id: sharedFrames.id, status: sharedFrames.status })
      .from(sharedFrames)
      .where(
        and(
          eq(sharedFrames.runId, run.id),
          eq(sharedFrames.fixtureNamespace, options.fixtureNamespace),
        ),
      )
      .limit(1);
    if (!runFrame || runFrame.status !== "current") {
      throw new ApplicationError("conflict");
    }
    const frame = await readCurrentSharedFrameUsing(
      database,
      options.fixtureNamespace,
      caseId,
      now(),
    );
    if (!frame || frame.id !== runFrame.id || !run.completedAt) {
      throw new ApplicationError("conflict");
    }
    return {
      result: { frame, roomVersion: run.sourceRoomVersion + 1 },
      receipt: {
        operationId: run.id,
        commandType,
        targetId: caseId,
        resultingVersion: run.sourceRoomVersion + 1,
        idempotencyStatus: "replayed" as const,
        committedAt: run.completedAt.toISOString(),
      },
    };
  }

  async function markWithheld(
    runId: string,
    failureKind: ModelTaskFailureKind | "safety_signal",
  ) {
    await options.database
      .update(sharedFrameRuns)
      .set({
        status: "withheld",
        failureKind,
        completedAt: now(),
      })
      .where(
        and(
          eq(sharedFrameRuns.id, runId),
          eq(sharedFrameRuns.status, "pending"),
          eq(sharedFrameRuns.fixtureNamespace, options.fixtureNamespace),
        ),
      );
  }

  async function generate(
    actorUserId: string,
    caseId: string,
    rawInput: z.input<typeof inputSchema>,
  ) {
    const parsed = inputSchema.safeParse(rawInput);
    if (!parsed.success) throw new ApplicationError("invalid_request");
    const input = parsed.data;
    const requestFingerprint = hash({
      caseId,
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
    if (existing) return existing;

    const prepared = await options.database.transaction(async (transaction) => {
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
      if (concurrentReplay) return { concurrentReplay } as const;
      const room = await authorizeRoomUsing(
        transaction,
        options.fixtureNamespace,
        actorUserId,
        caseId,
      );
      const charter = await readEffectiveCharter(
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
        charter.pending ||
        charter.effective.mode === "listen" ||
        (await readCurrentSharedFrameUsing(
          transaction,
          options.fixtureNamespace,
          caseId,
          now(),
        ))
      ) {
        throw new ApplicationError("charter_required");
      }
      const participantUserIds = room.participants.map(
        (participant) => participant.id,
      );
      const sources = await readEligibleCapsules(
        transaction,
        options.fixtureNamespace,
        caseId,
        participantUserIds,
      );
      const currentTime = now();
      const candidates = await projectClaims(
        transaction,
        options,
        sources,
        caseId,
        currentTime,
        createId,
      );
      const memories = await compileSharedMemoryForCaseUsing(
        transaction,
        options.fixtureNamespace,
        room.relationshipId,
        caseId,
        currentTime,
        Math.max(0, Math.min(8, 32 - candidates.length)),
      );
      const operationId = createId();
      const compiled = compileSharedFrameDecisionCore({
        operationId,
        caseId,
        roomVersion: room.roomVersion,
        charterVersion: charter.effective.version,
        charterMode: charter.effective.mode,
        participantUserIds,
        candidates,
        memories,
      });
      const manifestId = createId();
      await transaction.insert(decisionCoreManifests).values({
        id: manifestId,
        caseId,
        operationId,
        taskId: "AI-SHR-FRAME-001",
        roomVersion: room.roomVersion,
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
          subjectType: "shared_claim" as const,
          sourceId: item.sourceId,
          sourceVersion: item.sourceVersion,
          sourceUserId: item.sourceUserId,
          claimId: item.claimId,
          claimVersion: item.claimVersion,
          roomMessageId: null,
          authority: item.authority,
          contentHash: item.contentHash,
        })),
      );
      if (compiled.memoryItems.length > 0) {
        await transaction.insert(decisionCoreMemoryManifestItems).values(
          compiled.memoryItems.map((item) => ({
            manifestId,
            ordinal: item.ordinal,
            sourceId: item.sourceId,
            sourceVersion: item.sourceVersion,
            sourceUserId: item.sourceUserId,
            memoryItemId: item.memoryItemId,
            memoryItemVersion: item.memoryItemVersion,
            authority: item.authority,
            contentHash: item.contentHash,
          })),
        );
      }
      const configuration = modelTaskRegistry["AI-SHR-FRAME-001"];
      await transaction.insert(sharedFrameRuns).values({
        id: operationId,
        caseId,
        actorUserId,
        idempotencyKey: input.idempotencyKey,
        requestFingerprint,
        manifestId,
        taskId: "AI-SHR-FRAME-001",
        taskVersion: configuration.taskVersion,
        promptVersion: configuration.promptVersion,
        schemaVersion: configuration.schemaVersion,
        status: "pending",
        createdAt: currentTime,
        fixtureNamespace: options.fixtureNamespace,
      });
      return {
        operationId,
        manifestId,
        manifestHash: compiled.manifestHash,
        request: compiled.request,
        items: compiled.items,
        memoryItems: compiled.memoryItems,
      };
    });
    if ("concurrentReplay" in prepared) return prepared.concurrentReplay;

    const execution = await executeModelTask({
      admission: modelInputVNextExecutionAdmission,
      createAdapter: () => modelAdapterFactory(input.fixture ?? "success"),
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
          const charter = await readEffectiveCharter(
            options.database,
            options.fixtureNamespace,
            caseId,
          );
          return {
            authorityVersion: room.roomVersion,
            contextStatus:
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
    if (execution.status === "withheld") {
      await markWithheld(prepared.operationId, execution.failureKind);
      throw applicationErrorForFailure(execution.failureKind);
    }
    if (execution.routingSignal) {
      await markWithheld(prepared.operationId, "safety_signal");
      throw new ApplicationError("safety_hold");
    }
    const output = sharedFrameOutputSchema.safeParse(execution.output);
    if (!output.success) {
      await markWithheld(prepared.operationId, "invalid_output_schema");
      throw new ApplicationError("invalid_model_output");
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
        const room = await authorizeRoomUsing(
          transaction,
          options.fixtureNamespace,
          actorUserId,
          caseId,
        );
        const charter = await readEffectiveCharter(
          transaction,
          options.fixtureNamespace,
          caseId,
        );
        if (
          room.roomVersion !== input.expectedRoomVersion ||
          charter.pending ||
          charter.effective.version !== input.expectedCharterVersion ||
          charter.effective.mode === "listen"
        ) {
          return { failureKind: "authority_changed" as const };
        }
        const participantUserIds = room.participants.map(
          (participant) => participant.id,
        );
        const sources = await readEligibleCapsules(
          transaction,
          options.fixtureNamespace,
          caseId,
          participantUserIds,
        );
        const candidates = await projectClaims(
          transaction,
          options,
          sources,
          caseId,
          now(),
          createId,
        );
        const memories = await compileSharedMemoryForCaseUsing(
          transaction,
          options.fixtureNamespace,
          room.relationshipId,
          caseId,
          now(),
          Math.max(0, Math.min(8, 32 - candidates.length)),
        );
        const current = compileSharedFrameDecisionCore({
          operationId: prepared.operationId,
          caseId,
          roomVersion: room.roomVersion,
          charterVersion: charter.effective.version,
          charterMode: charter.effective.mode,
          participantUserIds,
          candidates,
          memories,
        });
        if (
          current.manifestHash !== prepared.manifestHash ||
          (await readCurrentSharedFrameUsing(
            transaction,
            options.fixtureNamespace,
            caseId,
            now(),
          ))
        ) {
          return { failureKind: "context_revoked" as const };
        }
        const [staleCurrentFrame] = await transaction
          .select({ id: sharedFrames.id, version: sharedFrames.version })
          .from(sharedFrames)
          .where(
            and(
              eq(sharedFrames.caseId, caseId),
              eq(sharedFrames.status, "current"),
              eq(sharedFrames.fixtureNamespace, options.fixtureNamespace),
            ),
          )
          .for("update")
          .limit(1);
        if (staleCurrentFrame) {
          const invalidatedAt = now();
          const invalidationOperationId = createId();
          await transaction.insert(operationReceipts).values({
            id: invalidationOperationId,
            actorUserId,
            commandType: "shared_frame.invalidate_stale_memory",
            idempotencyKey: input.idempotencyKey,
            requestFingerprint,
            targetId: staleCurrentFrame.id,
            resultingVersion: staleCurrentFrame.version,
            committedAt: invalidatedAt,
            fixtureNamespace: options.fixtureNamespace,
          });
          await transaction
            .update(sharedFrameMemoryDependencies)
            .set({
              invalidatedAt,
              invalidatedByOperationId: invalidationOperationId,
            })
            .where(
              and(
                eq(sharedFrameMemoryDependencies.frameId, staleCurrentFrame.id),
                isNull(sharedFrameMemoryDependencies.invalidatedAt),
              ),
            );
          await invalidatePendingAgreementsForFramesUsing(transaction, {
            fixtureNamespace: options.fixtureNamespace,
            frameIds: [staleCurrentFrame.id],
            operationId: invalidationOperationId,
            changedAt: invalidatedAt,
          });
          await transaction
            .update(sharedFrames)
            .set({
              status: "invalidated",
              invalidatedAt,
              invalidatedByOperationId: invalidationOperationId,
            })
            .where(
              and(
                eq(sharedFrames.id, staleCurrentFrame.id),
                eq(sharedFrames.status, "current"),
                eq(sharedFrames.fixtureNamespace, options.fixtureNamespace),
              ),
            );
        }
        const [latestFrame] = await transaction
          .select({ version: sharedFrames.version })
          .from(sharedFrames)
          .where(
            and(
              eq(sharedFrames.caseId, caseId),
              eq(sharedFrames.fixtureNamespace, options.fixtureNamespace),
            ),
          )
          .orderBy(desc(sharedFrames.version))
          .limit(1);
        const frameId = createId();
        const frameVersion = (latestFrame?.version ?? 0) + 1;
        const currentTime = now();
        await transaction
          .update(sharedFrameRuns)
          .set({
            status: "validated",
            returnedModel: execution.returnedModel,
            latencyMs: execution.latencyMs,
            completedAt: currentTime,
          })
          .where(
            and(
              eq(sharedFrameRuns.id, prepared.operationId),
              eq(sharedFrameRuns.status, "pending"),
              eq(sharedFrameRuns.fixtureNamespace, options.fixtureNamespace),
            ),
          );
        await transaction.insert(sharedFrames).values({
          id: frameId,
          caseId,
          version: frameVersion,
          manifestId: prepared.manifestId,
          runId: prepared.operationId,
          output: output.data,
          status: "current",
          createdAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        });
        await transaction.insert(sharedFrameDependencies).values(
          prepared.items.map((item) => ({
            frameId,
            ordinal: item.ordinal,
            claimId: item.claimId,
            claimVersion: item.claimVersion,
          })),
        );
        if (prepared.memoryItems.length > 0) {
          await transaction.insert(sharedFrameMemoryDependencies).values(
            prepared.memoryItems.map((item) => ({
              frameId,
              ordinal: item.ordinal,
              itemId: item.memoryItemId,
              itemVersion: item.memoryItemVersion,
            })),
          );
        }
        const nextRoomVersion = room.roomVersion + 1;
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
          sharedFrameId: frameId,
          eventType: "room_shared_frame.changed",
          roomVersion: nextRoomVersion,
          createdAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        });
        return {
          frameId,
          roomVersion: nextRoomVersion,
          committedAt: currentTime,
        };
      },
    );
    if ("failureKind" in committed) {
      await markWithheld(prepared.operationId, committed.failureKind);
      throw applicationErrorForFailure(committed.failureKind);
    }
    const frame = await readCurrentSharedFrameUsing(
      options.database,
      options.fixtureNamespace,
      caseId,
      now(),
    );
    if (!frame || frame.id !== committed.frameId) {
      throw new ApplicationError("internal_failure");
    }
    return {
      result: { frame, roomVersion: committed.roomVersion },
      receipt: {
        operationId: prepared.operationId,
        commandType,
        targetId: caseId,
        resultingVersion: committed.roomVersion,
        idempotencyStatus: "created" as const,
        committedAt: committed.committedAt.toISOString(),
      },
    };
  }

  return { generate };
}
