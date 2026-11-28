import { randomUUID } from "node:crypto";

import { and, eq, inArray, isNull, sql } from "drizzle-orm";

import type { EmorapyDatabase } from "@/server/data/database";
import {
  aiInterventionDependencies,
  aiInterventions,
  caseInvitations,
  inProductNotifications,
  operationReceipts,
  relationshipLifecycleTransitions,
  relationshipParticipants,
  relationshipResumeProposalDecisions,
  relationshipResumeProposals,
  relationshipResumeProposalVersions,
  relationships,
  repairCases,
  roomMessages,
  sharedFrameDependencies,
  sharedFrameMemoryDependencies,
  sharedFrameRuns,
  sharedFrames,
  sharedMemoryItems,
  sharedMemoryProposals,
} from "@/server/data/schema";
import {
  isPostgresUniqueViolation,
  requestFingerprint,
  type RelationshipCommandReceipt,
  type RelationshipServiceRuntime,
  validateIdempotencyKey,
} from "@/server/domain/relationship/relationship-contracts";
import {
  expireCurrentResumeProposalUsing,
  readRelationshipLifecycleForCaseUsing,
  readRelationshipLifecycleUsing,
} from "@/server/domain/relationship/relationship-lifecycle-read-model";
import { lockRelationshipAuthorityUsing } from "@/server/domain/relationship/relationship-authority-lock";
import { invalidatePendingAgreementsForFramesUsing } from "@/server/domain/room/agreement-invalidation";
import { ApplicationError } from "@/shared/contracts/application-error";
import type {
  RelationshipLifecycleReadModel,
  RelationshipProposalDecision,
} from "@/shared/contracts/relationship";

type Transaction = Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];

type Options = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  now?: () => Date;
  createId?: () => string;
  invalidatePublishedLivingMemoryRuns?: (
    transaction: Transaction,
    input: Readonly<{
      fixtureNamespace: string;
      relationshipId: string;
      operationId: string;
      changedAt: Date;
    }>,
  ) => Promise<unknown>;
}>;

type VersionedLifecycleInput = Readonly<{
  expectedVersion: number;
  idempotencyKey: string;
}>;

type CreateResumeProposalInput = Readonly<{
  expectedRelationshipVersion: number;
  expiresAt: Date;
  idempotencyKey: string;
}>;

type DecideResumeProposalInput = Readonly<{
  proposalVersion: number;
  expectedRelationshipVersion: number;
  decision: RelationshipProposalDecision;
  idempotencyKey: string;
}>;

type WithdrawResumeProposalInput = Readonly<{
  proposalVersion: number;
  expectedRelationshipVersion: number;
  idempotencyKey: string;
}>;

type LifecycleResult = Readonly<{
  lifecycle: RelationshipLifecycleReadModel;
  receipt: RelationshipCommandReceipt;
}>;

const resumeEffectCopy =
  "Resume shared relationship activity. Existing private boundaries remain unchanged, and independently expired, corrected, or withdrawn permissions are not restored.";
const sevenDaysMs = 7 * 24 * 60 * 60 * 1_000;

const pauseCommand = "relationship.pause";
const createResumeCommand = "relationship.resume_proposal.create";
const decideResumeCommand = "relationship.resume_proposal.decide";
const withdrawResumeCommand = "relationship.resume_proposal.withdraw";
const unlinkCommand = "relationship.unlink";

function receiptReadModel(
  row: typeof operationReceipts.$inferSelect,
  idempotencyStatus: RelationshipCommandReceipt["idempotencyStatus"],
): RelationshipCommandReceipt {
  return {
    operationId: row.id,
    commandType: row.commandType,
    targetId: row.targetId,
    resultingVersion: row.resultingVersion,
    idempotencyStatus,
    committedAt: row.committedAt.toISOString(),
  };
}

async function replayUsing(
  runtime: RelationshipServiceRuntime,
  actorUserId: string,
  relationshipId: string,
  commandType: string,
  idempotencyKey: string,
  fingerprint: string,
  database: EmorapyDatabase | Transaction = runtime.database,
): Promise<LifecycleResult | null> {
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
  if (!receipt) return null;
  if (receipt.requestFingerprint !== fingerprint) {
    throw new ApplicationError("duplicate_mismatch");
  }
  return {
    lifecycle: await readRelationshipLifecycleUsing(
      runtime,
      database,
      actorUserId,
      relationshipId,
    ),
    receipt: receiptReadModel(receipt, "replayed"),
  };
}

async function lockRelationshipUsing(
  runtime: RelationshipServiceRuntime,
  transaction: Transaction,
  actorUserId: string,
  relationshipId: string,
) {
  await lockRelationshipAuthorityUsing(
    transaction,
    runtime.fixtureNamespace,
    relationshipId,
  );
  const [row] = await transaction
    .select({
      id: relationships.id,
      status: relationships.status,
      version: relationships.version,
      accessEndedAt: relationshipParticipants.accessEndedAt,
    })
    .from(relationships)
    .innerJoin(
      relationshipParticipants,
      and(
        eq(relationshipParticipants.relationshipId, relationships.id),
        eq(relationshipParticipants.userId, actorUserId),
        eq(relationshipParticipants.fixtureNamespace, runtime.fixtureNamespace),
      ),
    )
    .where(
      and(
        eq(relationships.id, relationshipId),
        eq(relationships.fixtureNamespace, runtime.fixtureNamespace),
      ),
    )
    .limit(1);
  if (!row) throw new ApplicationError("not_found");
  if (row.accessEndedAt !== null || row.status === "unlinked") {
    throw new ApplicationError("relationship_unlinked");
  }
  return row;
}

async function invalidateDerivedSharedAuthority(
  transaction: Transaction,
  input: Readonly<{
    relationshipId: string;
    operationId: string;
    changedAt: Date;
    fixtureNamespace: string;
    invalidateMemory: boolean;
  }>,
) {
  const caseRows = await transaction
    .select({ id: repairCases.id })
    .from(repairCases)
    .where(
      and(
        eq(repairCases.relationshipId, input.relationshipId),
        eq(repairCases.fixtureNamespace, input.fixtureNamespace),
      ),
    );
  const caseIds = caseRows.map((row) => row.id);
  if (caseIds.length === 0) {
    return {
      invalidatedFrameCount: 0,
      invalidatedInterventionCount: 0,
      invalidatedMemoryCount: 0,
    };
  }

  const frameRows = await transaction
    .select({ id: sharedFrames.id })
    .from(sharedFrames)
    .where(
      and(
        eq(sharedFrames.fixtureNamespace, input.fixtureNamespace),
        inArray(sharedFrames.caseId, caseIds),
        eq(sharedFrames.status, "current"),
      ),
    );
  const frameIds = frameRows.map((row) => row.id);
  if (frameIds.length > 0) {
    await invalidatePendingAgreementsForFramesUsing(transaction, {
      fixtureNamespace: input.fixtureNamespace,
      frameIds,
      operationId: input.operationId,
      changedAt: input.changedAt,
    });
    await transaction
      .update(sharedFrameDependencies)
      .set({
        invalidatedAt: input.changedAt,
        invalidatedByOperationId: input.operationId,
      })
      .where(
        and(
          inArray(sharedFrameDependencies.frameId, frameIds),
          isNull(sharedFrameDependencies.invalidatedAt),
        ),
      );
    await transaction
      .update(sharedFrameMemoryDependencies)
      .set({
        invalidatedAt: input.changedAt,
        invalidatedByOperationId: input.operationId,
      })
      .where(
        and(
          inArray(sharedFrameMemoryDependencies.frameId, frameIds),
          isNull(sharedFrameMemoryDependencies.invalidatedAt),
        ),
      );
    await transaction
      .update(sharedFrames)
      .set({
        status: "invalidated",
        invalidatedAt: input.changedAt,
        invalidatedByOperationId: input.operationId,
      })
      .where(inArray(sharedFrames.id, frameIds));
  }
  await transaction
    .update(sharedFrameRuns)
    .set({
      status: "withheld",
      failureKind: "relationship_authority_changed",
      completedAt: input.changedAt,
    })
    .where(
      and(
        eq(sharedFrameRuns.fixtureNamespace, input.fixtureNamespace),
        inArray(sharedFrameRuns.caseId, caseIds),
        eq(sharedFrameRuns.status, "pending"),
      ),
    );

  const interventionRows = await transaction
    .select({
      id: aiInterventions.id,
      status: aiInterventions.status,
      displayMessageId: aiInterventions.displayMessageId,
    })
    .from(aiInterventions)
    .where(
      and(
        eq(aiInterventions.fixtureNamespace, input.fixtureNamespace),
        inArray(aiInterventions.caseId, caseIds),
        inArray(aiInterventions.status, ["pending", "displayed"]),
      ),
    );
  const displayedInterventions = interventionRows.filter(
    (row) => row.status === "displayed",
  );
  const displayedIds = displayedInterventions.map((row) => row.id);
  const displayedMessageIds = displayedInterventions.flatMap((row) =>
    row.displayMessageId ? [row.displayMessageId] : [],
  );
  if (displayedIds.length > 0) {
    await transaction
      .update(aiInterventionDependencies)
      .set({
        invalidatedAt: input.changedAt,
        invalidatedByOperationId: input.operationId,
      })
      .where(
        and(
          inArray(aiInterventionDependencies.interventionId, displayedIds),
          isNull(aiInterventionDependencies.invalidatedAt),
        ),
      );
    await transaction
      .update(aiInterventions)
      .set({
        status: "invalidated",
        invalidatedAt: input.changedAt,
        invalidatedByOperationId: input.operationId,
      })
      .where(inArray(aiInterventions.id, displayedIds));
    if (displayedMessageIds.length > 0) {
      await transaction
        .update(roomMessages)
        .set({
          invalidatedAt: input.changedAt,
          invalidatedByOperationId: input.operationId,
        })
        .where(
          and(
            inArray(roomMessages.id, displayedMessageIds),
            isNull(roomMessages.invalidatedAt),
          ),
        );
    }
  }
  const pendingIds = interventionRows
    .filter((row) => row.status === "pending")
    .map((row) => row.id);
  if (pendingIds.length > 0) {
    await transaction
      .update(aiInterventions)
      .set({
        status: "withheld",
        failureKind: "relationship_authority_changed",
        completedAt: input.changedAt,
      })
      .where(inArray(aiInterventions.id, pendingIds));
  }

  let invalidatedMemoryCount = 0;
  if (input.invalidateMemory) {
    const memoryRows = await transaction
      .update(sharedMemoryItems)
      .set({
        currentStatus: "invalidated",
        invalidatedAt: input.changedAt,
        updatedAt: input.changedAt,
      })
      .where(
        and(
          eq(sharedMemoryItems.fixtureNamespace, input.fixtureNamespace),
          eq(sharedMemoryItems.relationshipId, input.relationshipId),
          inArray(sharedMemoryItems.currentStatus, [
            "active",
            "correction_pending",
          ]),
        ),
      )
      .returning({ id: sharedMemoryItems.id });
    invalidatedMemoryCount = memoryRows.length;
    await transaction
      .update(sharedMemoryProposals)
      .set({
        currentStatus: "invalidated",
        resolvedAt: input.changedAt,
        updatedAt: input.changedAt,
      })
      .where(
        and(
          eq(sharedMemoryProposals.fixtureNamespace, input.fixtureNamespace),
          eq(sharedMemoryProposals.relationshipId, input.relationshipId),
          inArray(sharedMemoryProposals.currentStatus, [
            "draft",
            "awaiting_partner",
            "correction_pending",
          ]),
        ),
      );
  }

  return {
    invalidatedFrameCount: frameIds.length,
    invalidatedInterventionCount: interventionRows.length,
    invalidatedMemoryCount,
  };
}

async function suppressOutstandingInvitations(
  transaction: Transaction,
  fixtureNamespace: string,
  relationshipId: string,
  changedAt: Date,
) {
  const caseRows = await transaction
    .select({ id: repairCases.id })
    .from(repairCases)
    .where(
      and(
        eq(repairCases.fixtureNamespace, fixtureNamespace),
        eq(repairCases.relationshipId, relationshipId),
      ),
    );
  const caseIds = caseRows.map((row) => row.id);
  if (caseIds.length === 0) return 0;
  const invitationRows = await transaction
    .update(caseInvitations)
    .set({ status: "withdrawn", updatedAt: changedAt })
    .where(
      and(
        eq(caseInvitations.fixtureNamespace, fixtureNamespace),
        inArray(caseInvitations.caseId, caseIds),
        eq(caseInvitations.status, "sent"),
      ),
    )
    .returning({ id: caseInvitations.id });
  const invitationIds = invitationRows.map((row) => row.id);
  if (invitationIds.length === 0) return 0;
  const notifications = await transaction
    .update(inProductNotifications)
    .set({ status: "suppressed" })
    .where(
      and(
        eq(inProductNotifications.fixtureNamespace, fixtureNamespace),
        inArray(inProductNotifications.targetId, invitationIds),
        inArray(inProductNotifications.status, [
          "pending",
          "sent",
          "failed_retryable",
        ]),
      ),
    )
    .returning({ id: inProductNotifications.id });
  return notifications.length;
}

export function createRelationshipLifecycleService(options: Options) {
  const now = options.now ?? (() => new Date());
  const createId = options.createId ?? randomUUID;
  const runtime: RelationshipServiceRuntime = {
    database: options.database,
    fixtureNamespace: options.fixtureNamespace,
    now,
    createId,
  };

  async function transition(
    actorUserId: string,
    relationshipId: string,
    input: VersionedLifecycleInput,
    action: "pause" | "unlink",
  ): Promise<LifecycleResult> {
    validateIdempotencyKey(input.idempotencyKey);
    if (!Number.isInteger(input.expectedVersion) || input.expectedVersion < 1) {
      throw new ApplicationError("invalid_request");
    }
    const commandType = action === "pause" ? pauseCommand : unlinkCommand;
    const fingerprint = requestFingerprint({
      relationshipId,
      expectedVersion: input.expectedVersion,
    });
    const replay = await replayUsing(
      runtime,
      actorUserId,
      relationshipId,
      commandType,
      input.idempotencyKey,
      fingerprint,
    );
    if (replay) return replay;
    const changedAt = now();

    try {
      return await options.database.transaction(async (transaction) => {
        const concurrentReplay = await replayUsing(
          runtime,
          actorUserId,
          relationshipId,
          commandType,
          input.idempotencyKey,
          fingerprint,
          transaction,
        );
        if (concurrentReplay) return concurrentReplay;
        const current = await lockRelationshipUsing(
          runtime,
          transaction,
          actorUserId,
          relationshipId,
        );
        const replayAfterLock = await replayUsing(
          runtime,
          actorUserId,
          relationshipId,
          commandType,
          input.idempotencyKey,
          fingerprint,
          transaction,
        );
        if (replayAfterLock) return replayAfterLock;
        if (current.version !== input.expectedVersion) {
          throw new ApplicationError("stale_version", {
            currentVersion: current.version,
            currentState: current.status,
          });
        }
        if (
          (action === "pause" && current.status !== "linked") ||
          (action === "unlink" &&
            !["linked", "paused"].includes(current.status))
        ) {
          throw new ApplicationError("invalid_transition");
        }
        const operationId = createId();
        const nextVersion = current.version + 1;
        await transaction.insert(operationReceipts).values({
          id: operationId,
          actorUserId,
          commandType,
          idempotencyKey: input.idempotencyKey,
          requestFingerprint: fingerprint,
          targetId: relationshipId,
          resultingVersion: nextVersion,
          committedAt: changedAt,
          fixtureNamespace: options.fixtureNamespace,
        });
        await transaction
          .update(relationships)
          .set(
            action === "pause"
              ? {
                  status: "paused",
                  pausedAt: changedAt,
                  updatedAt: changedAt,
                  version: nextVersion,
                }
              : {
                  status: "unlinked",
                  unlinkedAt: changedAt,
                  updatedAt: changedAt,
                  version: nextVersion,
                },
          )
          .where(
            and(
              eq(relationships.id, relationshipId),
              eq(relationships.version, current.version),
            ),
          );

        const invalidation = await invalidateDerivedSharedAuthority(
          transaction,
          {
            relationshipId,
            operationId,
            changedAt,
            fixtureNamespace: options.fixtureNamespace,
            invalidateMemory: action === "unlink",
          },
        );
        await options.invalidatePublishedLivingMemoryRuns?.(transaction, {
          fixtureNamespace: options.fixtureNamespace,
          relationshipId,
          operationId,
          changedAt,
        });
        let suppressedNotificationCount = 0;
        if (action === "unlink") {
          await transaction
            .update(relationshipParticipants)
            .set({
              accessEndedAt: changedAt,
              version: sql`${relationshipParticipants.version} + 1`,
            })
            .where(
              and(
                eq(relationshipParticipants.relationshipId, relationshipId),
                eq(
                  relationshipParticipants.fixtureNamespace,
                  options.fixtureNamespace,
                ),
                isNull(relationshipParticipants.accessEndedAt),
              ),
            );
          await transaction
            .update(relationshipResumeProposals)
            .set({
              status: "superseded",
              resolvedAt: changedAt,
              updatedAt: changedAt,
            })
            .where(
              and(
                eq(relationshipResumeProposals.relationshipId, relationshipId),
                eq(
                  relationshipResumeProposals.fixtureNamespace,
                  options.fixtureNamespace,
                ),
                inArray(relationshipResumeProposals.status, [
                  "proposed",
                  "accepted_by_one",
                ]),
              ),
            );
          suppressedNotificationCount = await suppressOutstandingInvitations(
            transaction,
            options.fixtureNamespace,
            relationshipId,
            changedAt,
          );
        }
        await transaction.insert(relationshipLifecycleTransitions).values({
          operationId,
          relationshipId,
          actorUserId,
          action,
          fromStatus: current.status,
          toStatus: action === "pause" ? "paused" : "unlinked",
          fromVersion: current.version,
          toVersion: nextVersion,
          ...invalidation,
          suppressedNotificationCount,
          createdAt: changedAt,
          fixtureNamespace: options.fixtureNamespace,
        });
        const lifecycle = await readRelationshipLifecycleUsing(
          runtime,
          transaction,
          actorUserId,
          relationshipId,
        );
        return {
          lifecycle,
          receipt: {
            operationId,
            commandType,
            targetId: relationshipId,
            resultingVersion: nextVersion,
            idempotencyStatus: "created",
            committedAt: changedAt.toISOString(),
          },
        };
      });
    } catch (error) {
      if (!isPostgresUniqueViolation(error)) throw error;
      const replayAfterConflict = await replayUsing(
        runtime,
        actorUserId,
        relationshipId,
        commandType,
        input.idempotencyKey,
        fingerprint,
      );
      if (replayAfterConflict) return replayAfterConflict;
      throw new ApplicationError("conflict", { cause: error });
    }
  }

  async function createResumeProposal(
    actorUserId: string,
    relationshipId: string,
    input: CreateResumeProposalInput,
  ): Promise<LifecycleResult> {
    validateIdempotencyKey(input.idempotencyKey);
    const currentTime = now();
    if (
      !Number.isInteger(input.expectedRelationshipVersion) ||
      input.expectedRelationshipVersion < 1 ||
      !Number.isFinite(input.expiresAt.getTime()) ||
      input.expiresAt <= currentTime ||
      input.expiresAt.getTime() > currentTime.getTime() + sevenDaysMs
    ) {
      throw new ApplicationError("invalid_request");
    }
    const fingerprint = requestFingerprint({
      relationshipId,
      expectedRelationshipVersion: input.expectedRelationshipVersion,
      expiresAt: input.expiresAt.toISOString(),
      effectCopy: resumeEffectCopy,
    });
    const replay = await replayUsing(
      runtime,
      actorUserId,
      relationshipId,
      createResumeCommand,
      input.idempotencyKey,
      fingerprint,
    );
    if (replay) return replay;
    await expireCurrentResumeProposalUsing(
      runtime,
      relationshipId,
      currentTime,
    );

    try {
      return await options.database.transaction(async (transaction) => {
        const concurrentReplay = await replayUsing(
          runtime,
          actorUserId,
          relationshipId,
          createResumeCommand,
          input.idempotencyKey,
          fingerprint,
          transaction,
        );
        if (concurrentReplay) return concurrentReplay;
        const current = await lockRelationshipUsing(
          runtime,
          transaction,
          actorUserId,
          relationshipId,
        );
        const replayAfterLock = await replayUsing(
          runtime,
          actorUserId,
          relationshipId,
          createResumeCommand,
          input.idempotencyKey,
          fingerprint,
          transaction,
        );
        if (replayAfterLock) return replayAfterLock;
        if (current.version !== input.expectedRelationshipVersion) {
          throw new ApplicationError("stale_version", {
            currentVersion: current.version,
            currentState: current.status,
          });
        }
        if (current.status !== "paused") {
          throw new ApplicationError("invalid_transition");
        }
        const [existing] = await transaction
          .select({ id: relationshipResumeProposals.id })
          .from(relationshipResumeProposals)
          .where(
            and(
              eq(relationshipResumeProposals.relationshipId, relationshipId),
              eq(
                relationshipResumeProposals.fixtureNamespace,
                options.fixtureNamespace,
              ),
              inArray(relationshipResumeProposals.status, [
                "proposed",
                "accepted_by_one",
              ]),
            ),
          )
          .limit(1);
        if (existing) throw new ApplicationError("conflict");
        const proposalId = createId();
        const operationId = createId();
        await transaction.insert(operationReceipts).values({
          id: operationId,
          actorUserId,
          commandType: createResumeCommand,
          idempotencyKey: input.idempotencyKey,
          requestFingerprint: fingerprint,
          targetId: proposalId,
          resultingVersion: 1,
          committedAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        });
        await transaction.insert(relationshipResumeProposals).values({
          id: proposalId,
          relationshipId,
          currentVersion: 1,
          status: "proposed",
          createdByUserId: actorUserId,
          createdAt: currentTime,
          updatedAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        });
        await transaction.insert(relationshipResumeProposalVersions).values({
          proposalId,
          version: 1,
          relationshipVersion: current.version,
          effectCopy: resumeEffectCopy,
          expiresAt: input.expiresAt,
          createdByUserId: actorUserId,
          createdAt: currentTime,
        });
        return {
          lifecycle: await readRelationshipLifecycleUsing(
            runtime,
            transaction,
            actorUserId,
            relationshipId,
          ),
          receipt: {
            operationId,
            commandType: createResumeCommand,
            targetId: proposalId,
            resultingVersion: 1,
            idempotencyStatus: "created",
            committedAt: currentTime.toISOString(),
          },
        };
      });
    } catch (error) {
      if (!isPostgresUniqueViolation(error)) throw error;
      const replayAfterConflict = await replayUsing(
        runtime,
        actorUserId,
        relationshipId,
        createResumeCommand,
        input.idempotencyKey,
        fingerprint,
      );
      if (replayAfterConflict) return replayAfterConflict;
      throw new ApplicationError("conflict", { cause: error });
    }
  }

  async function decideResumeProposal(
    actorUserId: string,
    relationshipId: string,
    proposalId: string,
    input: DecideResumeProposalInput,
  ): Promise<LifecycleResult> {
    validateIdempotencyKey(input.idempotencyKey);
    if (
      !Number.isInteger(input.proposalVersion) ||
      input.proposalVersion < 1 ||
      !Number.isInteger(input.expectedRelationshipVersion) ||
      input.expectedRelationshipVersion < 1
    ) {
      throw new ApplicationError("invalid_request");
    }
    const currentTime = now();
    const fingerprint = requestFingerprint({
      relationshipId,
      proposalId,
      proposalVersion: input.proposalVersion,
      expectedRelationshipVersion: input.expectedRelationshipVersion,
      decision: input.decision,
    });
    const replay = await replayUsing(
      runtime,
      actorUserId,
      relationshipId,
      decideResumeCommand,
      input.idempotencyKey,
      fingerprint,
    );
    if (replay) return replay;
    await expireCurrentResumeProposalUsing(
      runtime,
      relationshipId,
      currentTime,
    );

    return options.database.transaction(async (transaction) => {
      const concurrentReplay = await replayUsing(
        runtime,
        actorUserId,
        relationshipId,
        decideResumeCommand,
        input.idempotencyKey,
        fingerprint,
        transaction,
      );
      if (concurrentReplay) return concurrentReplay;
      const current = await lockRelationshipUsing(
        runtime,
        transaction,
        actorUserId,
        relationshipId,
      );
      const replayAfterLock = await replayUsing(
        runtime,
        actorUserId,
        relationshipId,
        decideResumeCommand,
        input.idempotencyKey,
        fingerprint,
        transaction,
      );
      if (replayAfterLock) return replayAfterLock;
      if (current.version !== input.expectedRelationshipVersion) {
        throw new ApplicationError("stale_version", {
          currentVersion: current.version,
          currentState: current.status,
        });
      }
      if (current.status !== "paused") {
        throw new ApplicationError("invalid_transition");
      }
      await transaction.execute(sql`
        select id
        from relationship_resume_proposals
        where id = ${proposalId}
          and relationship_id = ${relationshipId}
          and fixture_namespace = ${options.fixtureNamespace}
        for update
      `);
      const [proposal] = await transaction
        .select({
          version: relationshipResumeProposals.currentVersion,
          status: relationshipResumeProposals.status,
          relationshipVersion:
            relationshipResumeProposalVersions.relationshipVersion,
          expiresAt: relationshipResumeProposalVersions.expiresAt,
        })
        .from(relationshipResumeProposals)
        .innerJoin(
          relationshipResumeProposalVersions,
          and(
            eq(
              relationshipResumeProposalVersions.proposalId,
              relationshipResumeProposals.id,
            ),
            eq(
              relationshipResumeProposalVersions.version,
              relationshipResumeProposals.currentVersion,
            ),
          ),
        )
        .where(
          and(
            eq(relationshipResumeProposals.id, proposalId),
            eq(relationshipResumeProposals.relationshipId, relationshipId),
            eq(
              relationshipResumeProposals.fixtureNamespace,
              options.fixtureNamespace,
            ),
          ),
        )
        .limit(1);
      if (!proposal) throw new ApplicationError("not_found");
      if (
        proposal.version !== input.proposalVersion ||
        proposal.relationshipVersion !== current.version
      ) {
        throw new ApplicationError("stale_version");
      }
      if (proposal.expiresAt <= currentTime) {
        throw new ApplicationError("expired");
      }
      if (!["proposed", "accepted_by_one"].includes(proposal.status)) {
        throw new ApplicationError("invalid_transition");
      }
      const [existingDecision] = await transaction
        .select({ id: relationshipResumeProposalDecisions.id })
        .from(relationshipResumeProposalDecisions)
        .where(
          and(
            eq(relationshipResumeProposalDecisions.proposalId, proposalId),
            eq(
              relationshipResumeProposalDecisions.proposalVersion,
              proposal.version,
            ),
            eq(relationshipResumeProposalDecisions.userId, actorUserId),
            eq(
              relationshipResumeProposalDecisions.fixtureNamespace,
              options.fixtureNamespace,
            ),
          ),
        )
        .limit(1);
      if (existingDecision) throw new ApplicationError("invalid_transition");
      const operationId = createId();
      await transaction.insert(relationshipResumeProposalDecisions).values({
        id: createId(),
        proposalId,
        proposalVersion: proposal.version,
        userId: actorUserId,
        decision: input.decision,
        operationId,
        createdAt: currentTime,
        fixtureNamespace: options.fixtureNamespace,
      });
      const [acceptance] = await transaction
        .select({ value: sql<number>`count(*)::int` })
        .from(relationshipResumeProposalDecisions)
        .where(
          and(
            eq(relationshipResumeProposalDecisions.proposalId, proposalId),
            eq(
              relationshipResumeProposalDecisions.proposalVersion,
              proposal.version,
            ),
            eq(relationshipResumeProposalDecisions.decision, "accept"),
          ),
        );
      const acceptanceCount = Number(acceptance?.value ?? 0);
      const resumes = input.decision === "accept" && acceptanceCount === 2;
      const resultingVersion = resumes ? current.version + 1 : current.version;
      await transaction.insert(operationReceipts).values({
        id: operationId,
        actorUserId,
        commandType: decideResumeCommand,
        idempotencyKey: input.idempotencyKey,
        requestFingerprint: fingerprint,
        targetId: relationshipId,
        resultingVersion,
        committedAt: currentTime,
        fixtureNamespace: options.fixtureNamespace,
      });
      if (input.decision === "decline") {
        await transaction
          .update(relationshipResumeProposals)
          .set({
            status: "rejected",
            resolvedAt: currentTime,
            updatedAt: currentTime,
          })
          .where(eq(relationshipResumeProposals.id, proposalId));
      } else if (resumes) {
        await transaction
          .update(relationshipResumeProposals)
          .set({
            status: "confirmed",
            resolvedAt: currentTime,
            updatedAt: currentTime,
          })
          .where(eq(relationshipResumeProposals.id, proposalId));
        await transaction
          .update(relationships)
          .set({
            status: "linked",
            pausedAt: null,
            version: resultingVersion,
            updatedAt: currentTime,
          })
          .where(
            and(
              eq(relationships.id, relationshipId),
              eq(relationships.version, current.version),
              eq(relationships.status, "paused"),
            ),
          );
        await transaction.insert(relationshipLifecycleTransitions).values({
          operationId,
          relationshipId,
          actorUserId,
          action: "resume",
          fromStatus: "paused",
          toStatus: "linked",
          fromVersion: current.version,
          toVersion: resultingVersion,
          invalidatedFrameCount: 0,
          invalidatedInterventionCount: 0,
          invalidatedMemoryCount: 0,
          suppressedNotificationCount: 0,
          createdAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        });
      } else {
        await transaction
          .update(relationshipResumeProposals)
          .set({ status: "accepted_by_one", updatedAt: currentTime })
          .where(eq(relationshipResumeProposals.id, proposalId));
      }
      return {
        lifecycle: await readRelationshipLifecycleUsing(
          runtime,
          transaction,
          actorUserId,
          relationshipId,
        ),
        receipt: {
          operationId,
          commandType: decideResumeCommand,
          targetId: relationshipId,
          resultingVersion,
          idempotencyStatus: "created",
          committedAt: currentTime.toISOString(),
        },
      };
    });
  }

  async function withdrawResumeProposal(
    actorUserId: string,
    relationshipId: string,
    proposalId: string,
    input: WithdrawResumeProposalInput,
  ): Promise<LifecycleResult> {
    validateIdempotencyKey(input.idempotencyKey);
    if (
      !Number.isInteger(input.proposalVersion) ||
      input.proposalVersion < 1 ||
      !Number.isInteger(input.expectedRelationshipVersion) ||
      input.expectedRelationshipVersion < 1
    ) {
      throw new ApplicationError("invalid_request");
    }
    const currentTime = now();
    const fingerprint = requestFingerprint({
      relationshipId,
      proposalId,
      proposalVersion: input.proposalVersion,
      expectedRelationshipVersion: input.expectedRelationshipVersion,
    });
    const replay = await replayUsing(
      runtime,
      actorUserId,
      relationshipId,
      withdrawResumeCommand,
      input.idempotencyKey,
      fingerprint,
    );
    if (replay) return replay;
    await expireCurrentResumeProposalUsing(
      runtime,
      relationshipId,
      currentTime,
    );
    return options.database.transaction(async (transaction) => {
      const current = await lockRelationshipUsing(
        runtime,
        transaction,
        actorUserId,
        relationshipId,
      );
      const replayAfterLock = await replayUsing(
        runtime,
        actorUserId,
        relationshipId,
        withdrawResumeCommand,
        input.idempotencyKey,
        fingerprint,
        transaction,
      );
      if (replayAfterLock) return replayAfterLock;
      if (
        current.status !== "paused" ||
        current.version !== input.expectedRelationshipVersion
      ) {
        throw new ApplicationError("stale_version");
      }
      const [proposal] = await transaction
        .select({
          version: relationshipResumeProposals.currentVersion,
          status: relationshipResumeProposals.status,
          createdByUserId: relationshipResumeProposals.createdByUserId,
        })
        .from(relationshipResumeProposals)
        .where(
          and(
            eq(relationshipResumeProposals.id, proposalId),
            eq(relationshipResumeProposals.relationshipId, relationshipId),
            eq(
              relationshipResumeProposals.fixtureNamespace,
              options.fixtureNamespace,
            ),
          ),
        )
        .limit(1);
      if (!proposal) throw new ApplicationError("not_found");
      if (
        proposal.createdByUserId !== actorUserId ||
        proposal.version !== input.proposalVersion ||
        !["proposed", "accepted_by_one"].includes(proposal.status)
      ) {
        throw new ApplicationError("invalid_transition");
      }
      const operationId = createId();
      await transaction.insert(operationReceipts).values({
        id: operationId,
        actorUserId,
        commandType: withdrawResumeCommand,
        idempotencyKey: input.idempotencyKey,
        requestFingerprint: fingerprint,
        targetId: proposalId,
        resultingVersion: proposal.version,
        committedAt: currentTime,
        fixtureNamespace: options.fixtureNamespace,
      });
      await transaction
        .update(relationshipResumeProposals)
        .set({
          status: "withdrawn",
          resolvedAt: currentTime,
          updatedAt: currentTime,
        })
        .where(eq(relationshipResumeProposals.id, proposalId));
      return {
        lifecycle: await readRelationshipLifecycleUsing(
          runtime,
          transaction,
          actorUserId,
          relationshipId,
        ),
        receipt: {
          operationId,
          commandType: withdrawResumeCommand,
          targetId: proposalId,
          resultingVersion: proposal.version,
          idempotencyStatus: "created",
          committedAt: currentTime.toISOString(),
        },
      };
    });
  }

  return {
    createResumeProposal,
    decideResumeProposal,
    getLifecycle: async (actorUserId: string, relationshipId: string) => {
      await expireCurrentResumeProposalUsing(runtime, relationshipId, now());
      return readRelationshipLifecycleUsing(
        runtime,
        options.database,
        actorUserId,
        relationshipId,
      );
    },
    getLifecycleForCase: (actorUserId: string, caseId: string) =>
      readRelationshipLifecycleForCaseUsing(runtime, actorUserId, caseId),
    pause: (
      actorUserId: string,
      relationshipId: string,
      input: VersionedLifecycleInput,
    ) => transition(actorUserId, relationshipId, input, "pause"),
    unlink: (
      actorUserId: string,
      relationshipId: string,
      input: VersionedLifecycleInput,
    ) => transition(actorUserId, relationshipId, input, "unlink"),
    withdrawResumeProposal,
  };
}
