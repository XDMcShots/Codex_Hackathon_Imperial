import { createHash, randomUUID } from "node:crypto";

import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";

import type { EmorapyDatabase } from "@/server/data/database";
import { lockRelationshipAuthorityForCaseUsing } from "@/server/domain/relationship/relationship-authority-lock";
import {
  aiInterventionDependencies,
  aiInterventions,
  caseInvitations,
  caseParticipants,
  inProductNotifications,
  operationReceipts,
  repairCases,
  roomMessages,
  safetyHolds,
  safetyHoldVersions,
  sharedFrameDependencies,
  sharedFrameMemoryDependencies,
  sharedFrameRuns,
  sharedFrames,
} from "@/server/data/schema";
import {
  authorizeSafetyParticipantUsing,
  readSafetyPrincipalUsing,
  readSafetyUsing,
  type SafetyDatabase,
} from "@/server/domain/safety/safety-read-model";
import {
  openSafetyCheckRequestSchema,
  safetyCheckActionRequestSchema,
} from "@/server/domain/safety/safety-request-schemas";
import { isPostgresUniqueViolation } from "@/server/domain/relationship/relationship-contracts";
import { invalidatePendingAgreementsForFramesUsing } from "@/server/domain/room/agreement-invalidation";
import { ApplicationError } from "@/shared/contracts/application-error";
import type {
  SafetyCommandReceipt,
  SafetyCommandResult,
} from "@/shared/contracts/safety";

type Transaction = Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];
type Options = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  now?: () => Date;
  createId?: () => string;
}>;
type OpenInput = z.input<typeof openSafetyCheckRequestSchema> &
  Readonly<{ idempotencyKey: string }>;
type ActionInput = z.input<typeof safetyCheckActionRequestSchema> &
  Readonly<{ idempotencyKey: string }>;

const idempotencyKeySchema = z.string().regex(/^[A-Za-z0-9_-]{8,128}$/);
const openCommandSchema = openSafetyCheckRequestSchema.extend({
  idempotencyKey: idempotencyKeySchema,
});
const actionCommandSchema = safetyCheckActionRequestSchema.extend({
  idempotencyKey: idempotencyKeySchema,
});
const openCommand = "safety_check.open";
const activateCommand = "safety_hold.activate";
const dismissCommand = "safety_check.dismiss";
const modelOfferCommand = "safety_check.private_model_offer";

function fingerprint(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function receiptModel(
  receipt: typeof operationReceipts.$inferSelect,
  idempotencyStatus: SafetyCommandReceipt["idempotencyStatus"],
): SafetyCommandReceipt {
  return {
    operationId: receipt.id,
    commandType: receipt.commandType,
    targetId: receipt.targetId,
    resultingVersion: receipt.resultingVersion,
    idempotencyStatus,
    committedAt: receipt.committedAt.toISOString(),
  };
}

async function lockCase(
  transaction: Transaction,
  fixtureNamespace: string,
  caseId: string,
) {
  await lockRelationshipAuthorityForCaseUsing(
    transaction,
    fixtureNamespace,
    caseId,
  );
  await transaction.execute(sql`
    select id from repair_cases
    where id = ${caseId} and fixture_namespace = ${fixtureNamespace}
    for update
  `);
}

async function invalidateSharedAiForCase(
  transaction: Transaction,
  fixtureNamespace: string,
  caseId: string,
  operationId: string,
  changedAt: Date,
) {
  const frameRows = await transaction
    .select({ id: sharedFrames.id })
    .from(sharedFrames)
    .where(
      and(
        eq(sharedFrames.fixtureNamespace, fixtureNamespace),
        eq(sharedFrames.caseId, caseId),
        eq(sharedFrames.status, "current"),
      ),
    );
  const frameIds = frameRows.map((row) => row.id);
  if (frameIds.length > 0) {
    await invalidatePendingAgreementsForFramesUsing(transaction, {
      fixtureNamespace,
      frameIds,
      operationId,
      changedAt,
    });
    await transaction
      .update(sharedFrameDependencies)
      .set({ invalidatedAt: changedAt, invalidatedByOperationId: operationId })
      .where(
        and(
          inArray(sharedFrameDependencies.frameId, frameIds),
          isNull(sharedFrameDependencies.invalidatedAt),
        ),
      );
    await transaction
      .update(sharedFrameMemoryDependencies)
      .set({ invalidatedAt: changedAt, invalidatedByOperationId: operationId })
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
        invalidatedAt: changedAt,
        invalidatedByOperationId: operationId,
      })
      .where(inArray(sharedFrames.id, frameIds));
  }
  await transaction
    .update(sharedFrameRuns)
    .set({
      status: "withheld",
      failureKind: "safety_hold",
      completedAt: changedAt,
    })
    .where(
      and(
        eq(sharedFrameRuns.fixtureNamespace, fixtureNamespace),
        eq(sharedFrameRuns.caseId, caseId),
        eq(sharedFrameRuns.status, "pending"),
      ),
    );

  const interventions = await transaction
    .select({
      id: aiInterventions.id,
      status: aiInterventions.status,
      displayMessageId: aiInterventions.displayMessageId,
    })
    .from(aiInterventions)
    .where(
      and(
        eq(aiInterventions.fixtureNamespace, fixtureNamespace),
        eq(aiInterventions.caseId, caseId),
        inArray(aiInterventions.status, ["pending", "displayed"]),
      ),
    );
  const displayed = interventions.filter((row) => row.status === "displayed");
  const displayedIds = displayed.map((row) => row.id);
  const messageIds = displayed.flatMap((row) =>
    row.displayMessageId ? [row.displayMessageId] : [],
  );
  if (displayedIds.length > 0) {
    await transaction
      .update(aiInterventionDependencies)
      .set({ invalidatedAt: changedAt, invalidatedByOperationId: operationId })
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
        invalidatedAt: changedAt,
        invalidatedByOperationId: operationId,
      })
      .where(inArray(aiInterventions.id, displayedIds));
    if (messageIds.length > 0) {
      await transaction
        .update(roomMessages)
        .set({
          invalidatedAt: changedAt,
          invalidatedByOperationId: operationId,
        })
        .where(
          and(
            inArray(roomMessages.id, messageIds),
            isNull(roomMessages.invalidatedAt),
          ),
        );
    }
  }
  const pendingIds = interventions
    .filter((row) => row.status === "pending")
    .map((row) => row.id);
  if (pendingIds.length > 0) {
    await transaction
      .update(aiInterventions)
      .set({
        status: "withheld",
        failureKind: "safety_hold",
        completedAt: changedAt,
      })
      .where(inArray(aiInterventions.id, pendingIds));
  }
}

async function suppressCaseDelivery(
  transaction: Transaction,
  fixtureNamespace: string,
  caseId: string,
  changedAt: Date,
) {
  const invitations = await transaction
    .select({ id: caseInvitations.id })
    .from(caseInvitations)
    .where(
      and(
        eq(caseInvitations.fixtureNamespace, fixtureNamespace),
        eq(caseInvitations.caseId, caseId),
      ),
    );
  if (invitations.length === 0) return;
  await transaction
    .update(caseInvitations)
    .set({ status: "withdrawn", updatedAt: changedAt })
    .where(
      and(
        eq(caseInvitations.fixtureNamespace, fixtureNamespace),
        eq(caseInvitations.caseId, caseId),
        eq(caseInvitations.status, "sent"),
      ),
    );
  await transaction
    .update(inProductNotifications)
    .set({ status: "suppressed" })
    .where(
      and(
        eq(inProductNotifications.fixtureNamespace, fixtureNamespace),
        inArray(
          inProductNotifications.targetId,
          invitations.map((row) => row.id),
        ),
        inArray(inProductNotifications.status, [
          "pending",
          "sent",
          "failed_retryable",
        ]),
      ),
    );
}

async function replayUsing(
  database: SafetyDatabase,
  options: Pick<Options, "fixtureNamespace">,
  actorUserId: string,
  caseId: string,
  commandType: string,
  idempotencyKey: string,
  requestFingerprint: string,
): Promise<SafetyCommandResult | null> {
  const [receipt] = await database
    .select()
    .from(operationReceipts)
    .where(
      and(
        eq(operationReceipts.fixtureNamespace, options.fixtureNamespace),
        eq(operationReceipts.actorUserId, actorUserId),
        eq(operationReceipts.commandType, commandType),
        eq(operationReceipts.idempotencyKey, idempotencyKey),
      ),
    )
    .limit(1);
  if (!receipt) return null;
  const safety = await readSafetyUsing(
    database,
    options.fixtureNamespace,
    actorUserId,
    caseId,
  );
  if (receipt.requestFingerprint !== requestFingerprint) {
    throw new ApplicationError("duplicate_mismatch");
  }
  return {
    safety,
    receipt: receiptModel(receipt, "replayed"),
  };
}

export async function offerPrivateModelSafetyCheckUsing(
  transaction: Transaction,
  input: Readonly<{
    fixtureNamespace: string;
    ownerUserId: string;
    caseId: string;
    sourceId: string;
    changedAt: Date;
    createId: () => string;
  }>,
) {
  const [prior] = await transaction
    .select({ id: safetyHolds.id })
    .from(safetyHolds)
    .where(
      and(
        eq(safetyHolds.fixtureNamespace, input.fixtureNamespace),
        eq(safetyHolds.ownerUserId, input.ownerUserId),
        eq(safetyHolds.sourceType, "private_model_check_requested"),
        eq(safetyHolds.sourceId, input.sourceId),
      ),
    )
    .limit(1);
  if (prior) return prior.id;
  let authorized;
  try {
    authorized = await authorizeSafetyParticipantUsing(
      transaction,
      input.fixtureNamespace,
      input.ownerUserId,
      input.caseId,
    );
  } catch (error) {
    if (
      error instanceof ApplicationError &&
      ["not_found", "relationship_paused", "relationship_unlinked"].includes(
        error.code,
      )
    ) {
      return null;
    }
    throw error;
  }
  if (!authorized || authorized.caseStatus !== "room_active") return null;
  const [current] = await transaction
    .select({ id: safetyHolds.id })
    .from(safetyHolds)
    .where(
      and(
        eq(safetyHolds.fixtureNamespace, input.fixtureNamespace),
        eq(safetyHolds.caseId, input.caseId),
        eq(safetyHolds.ownerUserId, input.ownerUserId),
        eq(safetyHolds.currentStatus, "private_check"),
      ),
    )
    .limit(1);
  if (current) return current.id;
  const holdId = input.createId();
  const operationId = input.createId();
  const idempotencyKey = `safety_model_${fingerprint({ sourceId: input.sourceId }).slice(0, 64)}`;
  await transaction.insert(operationReceipts).values({
    id: operationId,
    actorUserId: input.ownerUserId,
    commandType: modelOfferCommand,
    idempotencyKey,
    requestFingerprint: fingerprint({
      caseId: input.caseId,
      sourceId: input.sourceId,
    }),
    targetId: holdId,
    resultingVersion: 1,
    committedAt: input.changedAt,
    fixtureNamespace: input.fixtureNamespace,
  });
  await transaction.insert(safetyHolds).values({
    id: holdId,
    caseId: input.caseId,
    ownerUserId: input.ownerUserId,
    sourceType: "private_model_check_requested",
    sourceId: input.sourceId,
    createdAt: input.changedAt,
    updatedAt: input.changedAt,
    fixtureNamespace: input.fixtureNamespace,
  });
  await transaction.insert(safetyHoldVersions).values({
    holdId,
    version: 1,
    status: "private_check",
    action: "check_opened",
    actorUserId: input.ownerUserId,
    sourceType: "private_model_check_requested",
    operationId,
    createdAt: input.changedAt,
    fixtureNamespace: input.fixtureNamespace,
  });
  return holdId;
}

export function createSafetyService(options: Options) {
  const now = options.now ?? (() => new Date());
  const createId = options.createId ?? randomUUID;

  async function getSafety(actorUserId: string, caseId: string) {
    return readSafetyUsing(
      options.database,
      options.fixtureNamespace,
      actorUserId,
      caseId,
    );
  }

  async function openCheck(
    actorUserId: string,
    caseId: string,
    rawInput: OpenInput,
  ): Promise<SafetyCommandResult> {
    const parsed = openCommandSchema.safeParse(rawInput);
    if (!parsed.success) throw new ApplicationError("invalid_request");
    const requestFingerprint = fingerprint({
      caseId,
      expectedCaseVersion: parsed.data.expectedCaseVersion,
      sourceType: "participant_requested",
    });
    const replay = await replayUsing(
      options.database,
      options,
      actorUserId,
      caseId,
      openCommand,
      parsed.data.idempotencyKey,
      requestFingerprint,
    );
    if (replay) return replay;
    try {
      return await options.database.transaction(async (transaction) => {
        await lockCase(transaction, options.fixtureNamespace, caseId);
        const transactionReplay = await replayUsing(
          transaction,
          options,
          actorUserId,
          caseId,
          openCommand,
          parsed.data.idempotencyKey,
          requestFingerprint,
        );
        if (transactionReplay) return transactionReplay;
        const authorized = await authorizeSafetyParticipantUsing(
          transaction,
          options.fixtureNamespace,
          actorUserId,
          caseId,
        );
        if (authorized.caseStatus === "safety_hold") {
          throw new ApplicationError("safety_hold");
        }
        if (authorized.caseVersion !== parsed.data.expectedCaseVersion) {
          throw new ApplicationError("stale_version", {
            currentVersion: authorized.caseVersion,
            currentState: authorized.caseStatus,
          });
        }
        const [existing] = await transaction
          .select({ id: safetyHolds.id })
          .from(safetyHolds)
          .where(
            and(
              eq(safetyHolds.fixtureNamespace, options.fixtureNamespace),
              eq(safetyHolds.caseId, caseId),
              eq(safetyHolds.ownerUserId, actorUserId),
              eq(safetyHolds.currentStatus, "private_check"),
            ),
          )
          .limit(1);
        if (existing) throw new ApplicationError("conflict");
        const holdId = createId();
        const operationId = createId();
        const changedAt = now();
        await transaction.insert(operationReceipts).values({
          id: operationId,
          actorUserId,
          commandType: openCommand,
          idempotencyKey: parsed.data.idempotencyKey,
          requestFingerprint,
          targetId: holdId,
          resultingVersion: 1,
          committedAt: changedAt,
          fixtureNamespace: options.fixtureNamespace,
        });
        await transaction.insert(safetyHolds).values({
          id: holdId,
          caseId,
          ownerUserId: actorUserId,
          sourceType: "participant_requested",
          createdAt: changedAt,
          updatedAt: changedAt,
          fixtureNamespace: options.fixtureNamespace,
        });
        await transaction.insert(safetyHoldVersions).values({
          holdId,
          version: 1,
          status: "private_check",
          action: "check_opened",
          actorUserId,
          sourceType: "participant_requested",
          operationId,
          createdAt: changedAt,
          fixtureNamespace: options.fixtureNamespace,
        });
        return {
          safety: await readSafetyUsing(
            transaction,
            options.fixtureNamespace,
            actorUserId,
            caseId,
          ),
          receipt: {
            operationId,
            commandType: openCommand,
            targetId: holdId,
            resultingVersion: 1,
            idempotencyStatus: "created",
            committedAt: changedAt.toISOString(),
          },
        };
      });
    } catch (error) {
      if (!isPostgresUniqueViolation(error)) throw error;
      const conflictReplay = await replayUsing(
        options.database,
        options,
        actorUserId,
        caseId,
        openCommand,
        parsed.data.idempotencyKey,
        requestFingerprint,
      );
      if (conflictReplay) return conflictReplay;
      throw new ApplicationError("conflict", { cause: error });
    }
  }

  async function actOnCheck(
    actorUserId: string,
    caseId: string,
    checkId: string,
    rawInput: ActionInput,
  ): Promise<SafetyCommandResult> {
    const parsed = actionCommandSchema.safeParse(rawInput);
    if (!parsed.success) throw new ApplicationError("invalid_request");
    const commandType =
      parsed.data.action === "activate_hold" ? activateCommand : dismissCommand;
    const requestFingerprint = fingerprint({
      caseId,
      checkId,
      expectedCheckVersion: parsed.data.expectedCheckVersion,
      expectedCaseVersion: parsed.data.expectedCaseVersion,
      action: parsed.data.action,
    });
    const replay = await replayUsing(
      options.database,
      options,
      actorUserId,
      caseId,
      commandType,
      parsed.data.idempotencyKey,
      requestFingerprint,
    );
    if (replay) return replay;
    return options.database.transaction(async (transaction) => {
      await lockCase(transaction, options.fixtureNamespace, caseId);
      await transaction.execute(sql`
        select id from safety_holds
        where id = ${checkId}
          and case_id = ${caseId}
          and owner_user_id = ${actorUserId}
          and fixture_namespace = ${options.fixtureNamespace}
        for update
      `);
      const transactionReplay = await replayUsing(
        transaction,
        options,
        actorUserId,
        caseId,
        commandType,
        parsed.data.idempotencyKey,
        requestFingerprint,
      );
      if (transactionReplay) return transactionReplay;
      const principal = await readSafetyPrincipalUsing(
        transaction,
        options.fixtureNamespace,
        actorUserId,
        caseId,
      );
      const [check] = await transaction
        .select()
        .from(safetyHolds)
        .where(
          and(
            eq(safetyHolds.id, checkId),
            eq(safetyHolds.caseId, caseId),
            eq(safetyHolds.ownerUserId, actorUserId),
            eq(safetyHolds.fixtureNamespace, options.fixtureNamespace),
          ),
        )
        .limit(1);
      if (!check) throw new ApplicationError("not_found");
      if (
        principal.caseVersion !== parsed.data.expectedCaseVersion ||
        check.currentVersion !== parsed.data.expectedCheckVersion
      ) {
        throw new ApplicationError("stale_version", {
          currentVersion: principal.caseVersion,
          currentState: principal.caseStatus,
        });
      }
      if (check.currentStatus !== "private_check") {
        throw new ApplicationError("invalid_transition");
      }
      const authorized =
        parsed.data.action === "activate_hold"
          ? await authorizeSafetyParticipantUsing(
              transaction,
              options.fixtureNamespace,
              actorUserId,
              caseId,
            )
          : principal;
      if (
        parsed.data.action === "activate_hold" &&
        authorized.caseStatus !== "room_active"
      ) {
        throw new ApplicationError("invalid_transition");
      }
      const changedAt = now();
      const operationId = createId();
      const nextCheckVersion = check.currentVersion + 1;
      await transaction.insert(operationReceipts).values({
        id: operationId,
        actorUserId,
        commandType,
        idempotencyKey: parsed.data.idempotencyKey,
        requestFingerprint,
        targetId: checkId,
        resultingVersion: nextCheckVersion,
        committedAt: changedAt,
        fixtureNamespace: options.fixtureNamespace,
      });
      if (parsed.data.action === "dismiss") {
        await transaction.insert(safetyHoldVersions).values({
          holdId: checkId,
          version: nextCheckVersion,
          status: "dismissed",
          action: "check_dismissed",
          actorUserId,
          sourceType: check.sourceType,
          operationId,
          createdAt: changedAt,
          fixtureNamespace: options.fixtureNamespace,
        });
        await transaction
          .update(safetyHolds)
          .set({
            currentVersion: nextCheckVersion,
            currentStatus: "dismissed",
            updatedAt: changedAt,
            resolvedAt: changedAt,
          })
          .where(eq(safetyHolds.id, checkId));
      } else {
        await transaction.insert(safetyHoldVersions).values({
          holdId: checkId,
          version: nextCheckVersion,
          status: "active_hold",
          action: "hold_activated",
          actorUserId,
          sourceType: check.sourceType,
          operationId,
          createdAt: changedAt,
          fixtureNamespace: options.fixtureNamespace,
        });
        await transaction
          .update(safetyHolds)
          .set({
            currentVersion: nextCheckVersion,
            currentStatus: "active_hold",
            heldFromCaseStatus: authorized.caseStatus,
            updatedAt: changedAt,
            activatedAt: changedAt,
          })
          .where(eq(safetyHolds.id, checkId));

        const otherChecks = await transaction
          .select()
          .from(safetyHolds)
          .where(
            and(
              eq(safetyHolds.fixtureNamespace, options.fixtureNamespace),
              eq(safetyHolds.caseId, caseId),
              eq(safetyHolds.currentStatus, "private_check"),
            ),
          );
        for (const otherCheck of otherChecks) {
          const nextVersion = otherCheck.currentVersion + 1;
          await transaction.insert(safetyHoldVersions).values({
            holdId: otherCheck.id,
            version: nextVersion,
            status: "superseded",
            action: "check_superseded",
            actorUserId,
            sourceType: otherCheck.sourceType,
            operationId,
            createdAt: changedAt,
            fixtureNamespace: options.fixtureNamespace,
          });
          await transaction
            .update(safetyHolds)
            .set({
              currentVersion: nextVersion,
              currentStatus: "superseded",
              updatedAt: changedAt,
              resolvedAt: changedAt,
            })
            .where(eq(safetyHolds.id, otherCheck.id));
        }
        await transaction
          .update(repairCases)
          .set({
            status: "safety_hold",
            publicStatusReason: null,
            version: authorized.caseVersion + 1,
            updatedAt: changedAt,
          })
          .where(
            and(
              eq(repairCases.id, caseId),
              eq(repairCases.version, authorized.caseVersion),
              eq(repairCases.status, "room_active"),
            ),
          );
        await transaction
          .update(caseParticipants)
          .set({
            nextActionCode: "continue_privately",
            version: sql`${caseParticipants.version} + 1`,
          })
          .where(
            and(
              eq(caseParticipants.caseId, caseId),
              eq(caseParticipants.fixtureNamespace, options.fixtureNamespace),
            ),
          );
        await invalidateSharedAiForCase(
          transaction,
          options.fixtureNamespace,
          caseId,
          operationId,
          changedAt,
        );
        await suppressCaseDelivery(
          transaction,
          options.fixtureNamespace,
          caseId,
          changedAt,
        );
      }
      return {
        safety: await readSafetyUsing(
          transaction,
          options.fixtureNamespace,
          actorUserId,
          caseId,
        ),
        receipt: {
          operationId,
          commandType,
          targetId: checkId,
          resultingVersion: nextCheckVersion,
          idempotencyStatus: "created",
          committedAt: changedAt.toISOString(),
        },
      };
    });
  }

  return { getSafety, openCheck, actOnCheck };
}
