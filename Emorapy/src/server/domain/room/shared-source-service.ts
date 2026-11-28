import { createHash, randomUUID } from "node:crypto";

import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";

import type { EmorapyDatabase } from "@/server/data/database";
import { lockRelationshipAuthorityForCaseUsing } from "@/server/domain/relationship/relationship-authority-lock";
import {
  aiInterventionDependencies,
  aiInterventions,
  capsuleConsentRecords,
  contextCapsules,
  contextCapsuleVersions,
  contextCapsuleVersionSources,
  operationReceipts,
  repairCases,
  roomDomainEvents,
  roomMessages,
  sharedClaims,
  sharedClaimTransitions,
  sharedClaimVersions,
  sharedFrameDependencies,
  sharedFrames,
} from "@/server/data/schema";
import { isPostgresUniqueViolation } from "@/server/domain/relationship/relationship-contracts";
import { invalidatePendingAgreementsForFramesUsing } from "@/server/domain/room/agreement-invalidation";
import { authorizeRoomUsing } from "@/server/domain/room/room-service";
import { roomSharedSourceChangeRequestSchema } from "@/server/domain/room/room-request-schemas";
import { ApplicationError } from "@/shared/contracts/application-error";

type SharedSourceTransaction = Parameters<
  Parameters<EmorapyDatabase["transaction"]>[0]
>[0];
type SharedSourceDatabase = EmorapyDatabase | SharedSourceTransaction;

type Options = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  now?: () => Date;
  createId?: () => string;
}>;

type Input = z.input<typeof roomSharedSourceChangeRequestSchema> &
  Readonly<{ idempotencyKey: string }>;

type ChangeResult = Readonly<{
  change: Readonly<{
    operationId: string;
    action: "corrected" | "withdrawn";
    claimId: string;
    claimVersion: number;
    sourceCapsuleVersion: number;
    roomVersion: number;
    invalidatedFrame: boolean;
    invalidatedInterventionCount: number;
    changedAt: string;
  }>;
  receipt: Readonly<{
    operationId: string;
    commandType: "shared_source.change";
    targetId: string;
    resultingVersion: number;
    idempotencyStatus: "created" | "replayed";
    committedAt: string;
  }>;
}>;

const commandType = "shared_source.change" as const;
const idempotencyKeySchema = z.string().regex(/^[A-Za-z0-9_-]{8,128}$/);

function hash(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

async function replayUsing(
  database: SharedSourceDatabase,
  fixtureNamespace: string,
  actorUserId: string,
  caseId: string,
  idempotencyKey: string,
  requestFingerprint: string,
): Promise<ChangeResult | null> {
  const [record] = await database
    .select({
      operationId: operationReceipts.id,
      requestFingerprint: operationReceipts.requestFingerprint,
      targetId: operationReceipts.targetId,
      resultingVersion: operationReceipts.resultingVersion,
      committedAt: operationReceipts.committedAt,
      action: sharedClaimTransitions.action,
      toClaimVersion: sharedClaimTransitions.toClaimVersion,
      toSourceCapsuleVersion: sharedClaimTransitions.toSourceCapsuleVersion,
      roomVersion: sharedClaimTransitions.roomVersion,
      invalidatedFrameCount: sharedClaimTransitions.invalidatedFrameCount,
      invalidatedInterventionCount:
        sharedClaimTransitions.invalidatedInterventionCount,
    })
    .from(operationReceipts)
    .innerJoin(
      sharedClaimTransitions,
      eq(sharedClaimTransitions.operationId, operationReceipts.id),
    )
    .where(
      and(
        eq(operationReceipts.actorUserId, actorUserId),
        eq(operationReceipts.commandType, commandType),
        eq(operationReceipts.idempotencyKey, idempotencyKey),
        eq(operationReceipts.fixtureNamespace, fixtureNamespace),
        eq(sharedClaimTransitions.fixtureNamespace, fixtureNamespace),
      ),
    )
    .limit(1);
  if (!record) return null;
  await authorizeRoomUsing(database, fixtureNamespace, actorUserId, caseId);
  if (record.requestFingerprint !== requestFingerprint) {
    throw new ApplicationError("duplicate_mismatch");
  }
  return {
    change: {
      operationId: record.operationId,
      action: record.action === "correct" ? "corrected" : "withdrawn",
      claimId: record.targetId,
      claimVersion: record.toClaimVersion,
      sourceCapsuleVersion: record.toSourceCapsuleVersion,
      roomVersion: record.roomVersion,
      invalidatedFrame: record.invalidatedFrameCount > 0,
      invalidatedInterventionCount: record.invalidatedInterventionCount,
      changedAt: record.committedAt.toISOString(),
    },
    receipt: {
      operationId: record.operationId,
      commandType,
      targetId: record.targetId,
      resultingVersion: record.resultingVersion,
      idempotencyStatus: "replayed",
      committedAt: record.committedAt.toISOString(),
    },
  };
}

export function createSharedSourceService(options: Options) {
  const now = options.now ?? (() => new Date());
  const createId = options.createId ?? randomUUID;

  async function change(
    actorUserId: string,
    caseId: string,
    claimId: string,
    rawInput: Input,
  ): Promise<ChangeResult> {
    const key = idempotencyKeySchema.safeParse(rawInput.idempotencyKey);
    const parsed = roomSharedSourceChangeRequestSchema.safeParse(
      Object.fromEntries(
        Object.entries(rawInput).filter(([name]) => name !== "idempotencyKey"),
      ),
    );
    if (!key.success || !parsed.success) {
      throw new ApplicationError("invalid_request");
    }
    const input = parsed.data;
    const requestFingerprint = hash({ caseId, claimId, ...input });
    const replay = await replayUsing(
      options.database,
      options.fixtureNamespace,
      actorUserId,
      caseId,
      key.data,
      requestFingerprint,
    );
    if (replay) return replay;

    try {
      return await options.database.transaction(async (transaction) => {
        await lockRelationshipAuthorityForCaseUsing(
          transaction,
          options.fixtureNamespace,
          caseId,
        );
        await transaction.execute(sql`
          select id
          from repair_cases
          where id = ${caseId}
            and fixture_namespace = ${options.fixtureNamespace}
          for update
        `);
        const transactionReplay = await replayUsing(
          transaction,
          options.fixtureNamespace,
          actorUserId,
          caseId,
          key.data,
          requestFingerprint,
        );
        if (transactionReplay) return transactionReplay;
        const room = await authorizeRoomUsing(
          transaction,
          options.fixtureNamespace,
          actorUserId,
          caseId,
        );
        if (room.roomVersion !== input.expectedRoomVersion) {
          throw new ApplicationError("stale_version", {
            currentVersion: room.roomVersion,
            currentState: "room_authority",
          });
        }

        const [source] = await transaction
          .select({
            claimId: sharedClaims.id,
            claimVersion: sharedClaims.currentVersion,
            sourceUserId: sharedClaims.sourceUserId,
            sourceCapsuleId: sharedClaims.sourceCapsuleId,
            sourceCapsuleCurrentVersion: contextCapsules.currentVersion,
            claimSourceCapsuleVersion: sharedClaimVersions.sourceCapsuleVersion,
            claimType: sharedClaimVersions.claimType,
            audience: sharedClaimVersions.audience,
            purpose: sharedClaimVersions.purpose,
            visibilityScope: sharedClaimVersions.visibilityScope,
            duration: sharedClaimVersions.duration,
            expectedEffect: sharedClaimVersions.expectedEffect,
            claimStatus: sharedClaimVersions.status,
            exactText: contextCapsuleVersions.exactText,
          })
          .from(sharedClaims)
          .innerJoin(
            sharedClaimVersions,
            and(
              eq(sharedClaimVersions.claimId, sharedClaims.id),
              eq(sharedClaimVersions.version, sharedClaims.currentVersion),
              eq(
                sharedClaimVersions.fixtureNamespace,
                options.fixtureNamespace,
              ),
            ),
          )
          .innerJoin(
            contextCapsules,
            and(
              eq(contextCapsules.id, sharedClaims.sourceCapsuleId),
              eq(contextCapsules.caseId, caseId),
              eq(contextCapsules.sourceUserId, actorUserId),
              eq(contextCapsules.fixtureNamespace, options.fixtureNamespace),
            ),
          )
          .innerJoin(
            contextCapsuleVersions,
            and(
              eq(
                contextCapsuleVersions.capsuleId,
                sharedClaimVersions.sourceCapsuleId,
              ),
              eq(
                contextCapsuleVersions.version,
                sharedClaimVersions.sourceCapsuleVersion,
              ),
            ),
          )
          .where(
            and(
              eq(sharedClaims.id, claimId),
              eq(sharedClaims.caseId, caseId),
              eq(sharedClaims.sourceUserId, actorUserId),
              eq(sharedClaims.fixtureNamespace, options.fixtureNamespace),
            ),
          )
          .limit(1);
        if (!source) throw new ApplicationError("not_found");
        if (
          source.claimVersion !== input.expectedClaimVersion ||
          source.claimSourceCapsuleVersion !==
            input.expectedSourceCapsuleVersion ||
          source.sourceCapsuleCurrentVersion !==
            input.expectedSourceCapsuleVersion
        ) {
          throw new ApplicationError("stale_version", {
            currentVersion: source.claimVersion,
            currentState: "shared_source",
          });
        }
        if (source.claimStatus !== "current") {
          throw new ApplicationError("invalid_transition", {
            currentVersion: source.claimVersion,
            currentState: source.claimStatus,
          });
        }

        const currentTime = now();
        const operationId = createId();
        const toClaimVersion = source.claimVersion + 1;
        const toSourceCapsuleVersion =
          input.action === "correct"
            ? source.claimSourceCapsuleVersion + 1
            : source.claimSourceCapsuleVersion;
        await transaction.insert(operationReceipts).values({
          id: operationId,
          actorUserId,
          commandType,
          idempotencyKey: key.data,
          requestFingerprint,
          targetId: claimId,
          resultingVersion: toClaimVersion,
          committedAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        });
        const superseded = await transaction
          .update(sharedClaimVersions)
          .set({ status: "superseded" })
          .where(
            and(
              eq(sharedClaimVersions.claimId, claimId),
              eq(sharedClaimVersions.version, source.claimVersion),
              eq(sharedClaimVersions.status, "current"),
              eq(
                sharedClaimVersions.fixtureNamespace,
                options.fixtureNamespace,
              ),
            ),
          )
          .returning({ claimId: sharedClaimVersions.claimId });
        if (superseded.length !== 1) {
          throw new ApplicationError("stale_version", {
            currentVersion: source.claimVersion,
            currentState: "shared_source",
          });
        }

        let nextExactText = source.exactText;
        let nextClaimType = source.claimType;
        if (input.action === "correct") {
          nextExactText = input.exactText;
          nextClaimType = input.claimType;
          const versionSources = await transaction
            .select({
              ordinal: contextCapsuleVersionSources.ordinal,
              structuredItemId: contextCapsuleVersionSources.structuredItemId,
              structuredItemVersion:
                contextCapsuleVersionSources.structuredItemVersion,
            })
            .from(contextCapsuleVersionSources)
            .where(
              and(
                eq(
                  contextCapsuleVersionSources.capsuleId,
                  source.sourceCapsuleId,
                ),
                eq(
                  contextCapsuleVersionSources.capsuleVersion,
                  source.claimSourceCapsuleVersion,
                ),
              ),
            )
            .orderBy(asc(contextCapsuleVersionSources.ordinal));
          if (versionSources.length === 0) {
            throw new ApplicationError("internal_failure");
          }
          await transaction.insert(contextCapsuleVersions).values({
            capsuleId: source.sourceCapsuleId,
            version: toSourceCapsuleVersion,
            exactText: input.exactText,
            claimType: input.claimType,
            audience: source.audience,
            purpose: source.purpose,
            visibilityScope: source.visibilityScope,
            duration: source.duration,
            expectedEffect: source.expectedEffect,
            initialStatus: "proposed_for_share",
            authorType: "owner",
            modelRunId: null,
            supersedesVersion: source.claimSourceCapsuleVersion,
            createdByUserId: actorUserId,
            createdAt: currentTime,
          });
          await transaction.insert(contextCapsuleVersionSources).values(
            versionSources.map((versionSource) => ({
              capsuleId: source.sourceCapsuleId,
              capsuleVersion: toSourceCapsuleVersion,
              ordinal: versionSource.ordinal,
              structuredItemId: versionSource.structuredItemId,
              structuredItemVersion: versionSource.structuredItemVersion,
            })),
          );
          const advancedCapsule = await transaction
            .update(contextCapsules)
            .set({
              currentVersion: toSourceCapsuleVersion,
              updatedAt: currentTime,
            })
            .where(
              and(
                eq(contextCapsules.id, source.sourceCapsuleId),
                eq(
                  contextCapsules.currentVersion,
                  source.claimSourceCapsuleVersion,
                ),
                eq(contextCapsules.fixtureNamespace, options.fixtureNamespace),
              ),
            )
            .returning({ id: contextCapsules.id });
          if (advancedCapsule.length !== 1) {
            throw new ApplicationError("stale_version", {
              currentVersion: source.claimSourceCapsuleVersion,
              currentState: "context_capsule",
            });
          }
        }

        await transaction.insert(capsuleConsentRecords).values({
          id: createId(),
          capsuleId: source.sourceCapsuleId,
          capsuleVersion: toSourceCapsuleVersion,
          sourceUserId: actorUserId,
          decision: input.action === "correct" ? "source_approve" : "withdraw",
          audience: source.audience,
          purpose: source.purpose,
          visibilityScope: source.visibilityScope,
          duration: source.duration,
          expectedEffect: source.expectedEffect,
          operationId,
          createdAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        });
        await transaction.insert(sharedClaimVersions).values({
          claimId,
          version: toClaimVersion,
          sourceCapsuleId: source.sourceCapsuleId,
          sourceCapsuleVersion: toSourceCapsuleVersion,
          sourceUserId: actorUserId,
          claimType: nextClaimType,
          audience: source.audience,
          purpose: source.purpose,
          visibilityScope: source.visibilityScope,
          duration: source.duration,
          expectedEffect: source.expectedEffect,
          contentHash: createHash("sha256").update(nextExactText).digest("hex"),
          status: input.action === "correct" ? "current" : "withdrawn",
          createdAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        });
        const advancedClaim = await transaction
          .update(sharedClaims)
          .set({ currentVersion: toClaimVersion })
          .where(
            and(
              eq(sharedClaims.id, claimId),
              eq(sharedClaims.currentVersion, source.claimVersion),
              eq(sharedClaims.fixtureNamespace, options.fixtureNamespace),
            ),
          )
          .returning({ id: sharedClaims.id });
        if (advancedClaim.length !== 1) {
          throw new ApplicationError("stale_version", {
            currentVersion: source.claimVersion,
            currentState: "shared_source",
          });
        }

        const frameRows = await transaction
          .select({ id: sharedFrames.id })
          .from(sharedFrameDependencies)
          .innerJoin(
            sharedFrames,
            and(
              eq(sharedFrames.id, sharedFrameDependencies.frameId),
              eq(sharedFrames.status, "current"),
              eq(sharedFrames.fixtureNamespace, options.fixtureNamespace),
            ),
          )
          .where(
            and(
              eq(sharedFrameDependencies.claimId, claimId),
              eq(sharedFrameDependencies.claimVersion, source.claimVersion),
              isNull(sharedFrameDependencies.invalidatedAt),
            ),
          );
        const frameIds = [...new Set(frameRows.map((frame) => frame.id))];
        const interventionRows = await transaction
          .select({
            id: aiInterventions.id,
            displayMessageId: aiInterventions.displayMessageId,
          })
          .from(aiInterventionDependencies)
          .innerJoin(
            aiInterventions,
            and(
              eq(aiInterventions.id, aiInterventionDependencies.interventionId),
              eq(aiInterventions.status, "displayed"),
              eq(aiInterventions.fixtureNamespace, options.fixtureNamespace),
            ),
          )
          .where(
            and(
              eq(aiInterventionDependencies.claimId, claimId),
              eq(aiInterventionDependencies.claimVersion, source.claimVersion),
              isNull(aiInterventionDependencies.invalidatedAt),
            ),
          );
        const interventionIds = [
          ...new Set(interventionRows.map((intervention) => intervention.id)),
        ];
        const displayMessageIds = [
          ...new Set(
            interventionRows
              .map((intervention) => intervention.displayMessageId)
              .filter((id): id is string => id !== null),
          ),
        ];
        await transaction
          .update(sharedFrameDependencies)
          .set({
            invalidatedAt: currentTime,
            invalidatedByOperationId: operationId,
          })
          .where(
            and(
              frameIds.length
                ? inArray(sharedFrameDependencies.frameId, frameIds)
                : sql`false`,
              isNull(sharedFrameDependencies.invalidatedAt),
            ),
          );
        await transaction
          .update(aiInterventionDependencies)
          .set({
            invalidatedAt: currentTime,
            invalidatedByOperationId: operationId,
          })
          .where(
            and(
              interventionIds.length
                ? inArray(
                    aiInterventionDependencies.interventionId,
                    interventionIds,
                  )
                : sql`false`,
              isNull(aiInterventionDependencies.invalidatedAt),
            ),
          );
        if (frameIds.length > 0) {
          await invalidatePendingAgreementsForFramesUsing(transaction, {
            fixtureNamespace: options.fixtureNamespace,
            frameIds,
            operationId,
            changedAt: currentTime,
          });
          await transaction
            .update(sharedFrames)
            .set({
              status: "invalidated",
              invalidatedAt: currentTime,
              invalidatedByOperationId: operationId,
            })
            .where(
              and(
                inArray(sharedFrames.id, frameIds),
                eq(sharedFrames.status, "current"),
                eq(sharedFrames.fixtureNamespace, options.fixtureNamespace),
              ),
            );
        }
        if (interventionIds.length > 0) {
          await transaction
            .update(aiInterventions)
            .set({
              status: "invalidated",
              invalidatedAt: currentTime,
              invalidatedByOperationId: operationId,
            })
            .where(
              and(
                inArray(aiInterventions.id, interventionIds),
                eq(aiInterventions.status, "displayed"),
                eq(aiInterventions.fixtureNamespace, options.fixtureNamespace),
              ),
            );
        }
        if (displayMessageIds.length > 0) {
          await transaction
            .update(roomMessages)
            .set({
              invalidatedAt: currentTime,
              invalidatedByOperationId: operationId,
            })
            .where(
              and(
                inArray(roomMessages.id, displayMessageIds),
                isNull(roomMessages.invalidatedAt),
                eq(roomMessages.authorType, "shared_facilitator"),
                eq(roomMessages.fixtureNamespace, options.fixtureNamespace),
              ),
            );
        }

        const nextRoomVersion = room.roomVersion + 1;
        await transaction.insert(sharedClaimTransitions).values({
          operationId,
          caseId,
          claimId,
          sourceUserId: actorUserId,
          action: input.action,
          fromClaimVersion: source.claimVersion,
          toClaimVersion,
          sourceCapsuleId: source.sourceCapsuleId,
          fromSourceCapsuleVersion: source.claimSourceCapsuleVersion,
          toSourceCapsuleVersion,
          roomVersion: nextRoomVersion,
          invalidatedFrameCount: frameIds.length,
          invalidatedInterventionCount: interventionIds.length,
          createdAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        });
        const changedCase = await transaction
          .update(repairCases)
          .set({ version: nextRoomVersion, updatedAt: currentTime })
          .where(
            and(
              eq(repairCases.id, caseId),
              eq(repairCases.version, room.roomVersion),
              eq(repairCases.status, "room_active"),
              eq(repairCases.fixtureNamespace, options.fixtureNamespace),
            ),
          )
          .returning({ id: repairCases.id });
        if (changedCase.length !== 1) {
          throw new ApplicationError("stale_version", {
            currentVersion: room.roomVersion,
            currentState: "room_authority",
          });
        }
        await transaction.insert(roomDomainEvents).values({
          id: createId(),
          caseId,
          invalidationOperationId: operationId,
          eventType: "room_shared_source.invalidated",
          roomVersion: nextRoomVersion,
          createdAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        });

        return {
          change: {
            operationId,
            action: input.action === "correct" ? "corrected" : "withdrawn",
            claimId,
            claimVersion: toClaimVersion,
            sourceCapsuleVersion: toSourceCapsuleVersion,
            roomVersion: nextRoomVersion,
            invalidatedFrame: frameIds.length > 0,
            invalidatedInterventionCount: interventionIds.length,
            changedAt: currentTime.toISOString(),
          },
          receipt: {
            operationId,
            commandType,
            targetId: claimId,
            resultingVersion: toClaimVersion,
            idempotencyStatus: "created",
            committedAt: currentTime.toISOString(),
          },
        };
      });
    } catch (error) {
      if (!isPostgresUniqueViolation(error)) throw error;
      const concurrentReplay = await replayUsing(
        options.database,
        options.fixtureNamespace,
        actorUserId,
        caseId,
        key.data,
        requestFingerprint,
      );
      if (!concurrentReplay) throw error;
      return concurrentReplay;
    }
  }

  async function readChangeReceipt(
    actorUserId: string,
    caseId: string,
    claimId: string,
    rawInput: Input,
  ) {
    const key = idempotencyKeySchema.safeParse(rawInput.idempotencyKey);
    const parsed = roomSharedSourceChangeRequestSchema.safeParse(
      Object.fromEntries(
        Object.entries(rawInput).filter(([name]) => name !== "idempotencyKey"),
      ),
    );
    if (!key.success || !parsed.success) {
      throw new ApplicationError("invalid_request");
    }
    const requestFingerprint = hash({ caseId, claimId, ...parsed.data });
    return options.database.transaction(
      async (transaction) => {
        await authorizeRoomUsing(
          transaction,
          options.fixtureNamespace,
          actorUserId,
          caseId,
        );
        // Ownership remains bound to the claim even if a successful withdrawal
        // has already changed its current version or status.
        const [owned] = await transaction
          .select({ id: sharedClaims.id })
          .from(sharedClaims)
          .where(
            and(
              eq(sharedClaims.id, claimId),
              eq(sharedClaims.caseId, caseId),
              eq(sharedClaims.sourceUserId, actorUserId),
              eq(sharedClaims.fixtureNamespace, options.fixtureNamespace),
            ),
          )
          .limit(1);
        if (!owned) throw new ApplicationError("not_found");
        const replay = await replayUsing(
          transaction,
          options.fixtureNamespace,
          actorUserId,
          caseId,
          key.data,
          requestFingerprint,
        );
        if (!replay) return { state: "not_observed" as const };
        if (replay.receipt.targetId !== claimId) {
          throw new ApplicationError("duplicate_mismatch");
        }
        return {
          state: "matched" as const,
          change: replay.change,
          receipt: {
            operationId: replay.receipt.operationId,
            commandType: replay.receipt.commandType,
            targetId: replay.receipt.targetId,
            resultingVersion: replay.receipt.resultingVersion,
            committedAt: replay.receipt.committedAt,
          },
        };
      },
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );
  }

  return { change, readChangeReceipt };
}
