import { randomUUID } from "node:crypto";

import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";

import type { EmorapyDatabase } from "@/server/data/database";
import { lockRelationshipAuthorityForCaseUsing } from "@/server/domain/relationship/relationship-authority-lock";
import {
  activityRounds,
  operationReceipts,
  privateLearningProposalVersions,
  privateLearningProposals,
  privateMemoryItems,
  privateMemoryItemVersions,
  privateOutcomes,
  privateOutcomeVersions,
  repairPlanCompletionReports,
  repairPlanCompletionReportVersions,
  repairPlans,
  sharedMemoryItems,
  sharedMemoryItemVersions,
  sharedMemoryProposals,
  sharedMemoryProposalVersions,
} from "@/server/data/schema";
import { readPrivateOutcomeUsing } from "@/server/domain/outcomes/outcome-read-model";
import { invalidateFramesForSharedMemoryChange } from "@/server/domain/memory/shared-memory-invalidation";
import {
  privateOutcomeSkipRequestSchema,
  privateOutcomeSaveRequestSchema,
  privateOutcomeSubmitRequestSchema,
  repairPlanCompletionReportRequestSchema,
} from "@/server/domain/outcomes/outcome-request-schemas";
import { perspectiveExchangeFingerprint } from "@/server/domain/room/perspective-exchange-service-contracts";
import { ApplicationError } from "@/shared/contracts/application-error";
import type { PrivateOutcomeAnswers } from "@/shared/contracts/outcome";

type Options = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  now?: () => Date;
  createId?: () => string;
}>;
type Transaction = Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];
const idempotencyKey = z.string().regex(/^[A-Za-z0-9_-]{8,128}$/);
const writeSchema = z.discriminatedUnion("action", [
  privateOutcomeSaveRequestSchema.extend({ idempotencyKey }),
  privateOutcomeSubmitRequestSchema.extend({ idempotencyKey }),
]);
const skipSchema = privateOutcomeSkipRequestSchema.extend({ idempotencyKey });
const completionSchema = repairPlanCompletionReportRequestSchema.extend({
  idempotencyKey,
});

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

async function invalidateDependentPrivateLearning(
  transaction: Transaction,
  fixtureNamespace: string,
  outcomeId: string,
  operationId: string,
  changedAt: Date,
) {
  const [proposal] = await transaction
    .select()
    .from(privateLearningProposals)
    .where(
      and(
        eq(privateLearningProposals.fixtureNamespace, fixtureNamespace),
        eq(privateLearningProposals.sourceOutcomeId, outcomeId),
      ),
    )
    .for("update")
    .limit(1);
  if (!proposal || proposal.currentStatus === "invalidated") return;
  const [proposalVersion] = await transaction
    .select()
    .from(privateLearningProposalVersions)
    .where(
      and(
        eq(privateLearningProposalVersions.proposalId, proposal.id),
        eq(privateLearningProposalVersions.version, proposal.currentVersion),
      ),
    )
    .for("update")
    .limit(1);
  if (!proposalVersion) throw new ApplicationError("internal_failure");
  const nextProposalVersion = proposal.currentVersion + 1;
  await transaction.insert(privateLearningProposalVersions).values({
    ...proposalVersion,
    version: nextProposalVersion,
    status: "invalidated",
    authorType: "owner",
    modelRunId: null,
    operationId,
    createdAt: changedAt,
  });
  await transaction
    .update(privateLearningProposals)
    .set({
      currentVersion: nextProposalVersion,
      currentStatus: "invalidated",
      updatedAt: changedAt,
      resolvedAt: changedAt,
    })
    .where(eq(privateLearningProposals.id, proposal.id));

  const [memory] = await transaction
    .select()
    .from(privateMemoryItems)
    .where(
      and(
        eq(privateMemoryItems.fixtureNamespace, fixtureNamespace),
        eq(privateMemoryItems.proposalId, proposal.id),
        eq(privateMemoryItems.currentStatus, "active"),
      ),
    )
    .for("update")
    .limit(1);
  if (!memory) return;
  const [memoryVersion] = await transaction
    .select()
    .from(privateMemoryItemVersions)
    .where(
      and(
        eq(privateMemoryItemVersions.itemId, memory.id),
        eq(privateMemoryItemVersions.version, memory.currentVersion),
      ),
    )
    .for("update")
    .limit(1);
  if (!memoryVersion) throw new ApplicationError("internal_failure");
  const nextMemoryVersion = memory.currentVersion + 1;
  await transaction.insert(privateMemoryItemVersions).values({
    ...memoryVersion,
    version: nextMemoryVersion,
    status: "invalidated",
    operationId,
    createdAt: changedAt,
  });
  await transaction
    .update(privateMemoryItems)
    .set({
      currentVersion: nextMemoryVersion,
      currentStatus: "invalidated",
      updatedAt: changedAt,
      invalidatedAt: changedAt,
      withdrawnAt: null,
    })
    .where(eq(privateMemoryItems.id, memory.id));
}

async function invalidateDependentSharedMemory(
  transaction: Transaction,
  fixtureNamespace: string,
  outcomeId: string,
  operationId: string,
  changedAt: Date,
  createId: () => string,
) {
  const [proposal] = await transaction
    .select()
    .from(sharedMemoryProposals)
    .where(
      and(
        eq(sharedMemoryProposals.fixtureNamespace, fixtureNamespace),
        eq(sharedMemoryProposals.sourceOutcomeId, outcomeId),
      ),
    )
    .for("update")
    .limit(1);
  if (!proposal || proposal.currentStatus === "invalidated") return;
  const [proposalVersion] = await transaction
    .select()
    .from(sharedMemoryProposalVersions)
    .where(
      and(
        eq(sharedMemoryProposalVersions.proposalId, proposal.id),
        eq(sharedMemoryProposalVersions.version, proposal.currentVersion),
      ),
    )
    .for("update")
    .limit(1);
  if (!proposalVersion) throw new ApplicationError("internal_failure");
  const wasPublic = [
    "awaiting_partner",
    "active",
    "correction_pending",
  ].includes(proposal.currentStatus);
  const nextProposalVersion = proposal.currentVersion + 1;
  await transaction.insert(sharedMemoryProposalVersions).values({
    ...proposalVersion,
    version: nextProposalVersion,
    status: "invalidated",
    operationId,
    createdAt: changedAt,
  });
  await transaction
    .update(sharedMemoryProposals)
    .set({
      currentVersion: nextProposalVersion,
      currentStatus: "invalidated",
      updatedAt: changedAt,
      resolvedAt: changedAt,
    })
    .where(eq(sharedMemoryProposals.id, proposal.id));

  const [item] = await transaction
    .select()
    .from(sharedMemoryItems)
    .where(
      and(
        eq(sharedMemoryItems.fixtureNamespace, fixtureNamespace),
        eq(sharedMemoryItems.proposalId, proposal.id),
      ),
    )
    .for("update")
    .limit(1);
  const itemChanged =
    item !== undefined && item.currentStatus !== "invalidated";
  if (itemChanged) {
    const [itemVersion] = await transaction
      .select()
      .from(sharedMemoryItemVersions)
      .where(
        and(
          eq(sharedMemoryItemVersions.itemId, item.id),
          eq(sharedMemoryItemVersions.version, item.currentVersion),
        ),
      )
      .for("update")
      .limit(1);
    if (!itemVersion) throw new ApplicationError("internal_failure");
    const nextItemVersion = item.currentVersion + 1;
    await transaction.insert(sharedMemoryItemVersions).values({
      ...itemVersion,
      version: nextItemVersion,
      status: "invalidated",
      operationId,
      createdAt: changedAt,
    });
    await transaction
      .update(sharedMemoryItems)
      .set({
        currentVersion: nextItemVersion,
        currentStatus: "invalidated",
        updatedAt: changedAt,
        invalidatedAt: changedAt,
        withdrawnAt: null,
      })
      .where(eq(sharedMemoryItems.id, item.id));
  }
  if (wasPublic || itemChanged) {
    await invalidateFramesForSharedMemoryChange(transaction, {
      fixtureNamespace,
      relationshipId: proposal.relationshipId,
      originCaseId: proposal.caseId,
      target: proposal.target,
      operationId,
      changedAt,
      createId,
      frameEffect: item
        ? {
            kind: "dependency",
            itemId: item.id,
            itemVersion: item.currentVersion,
          }
        : { kind: "none" },
    });
  }
}

function classifyPrivateOutcome(answers: PrivateOutcomeAnswers) {
  if (
    answers.activityEffect === "added_stress" ||
    answers.activityEffect === "no_effect" ||
    answers.feltHeard === "no" ||
    answers.accurateRepresentation === "no" ||
    answers.agreementRealistic === "no" ||
    answers.communicationBehavior === "no"
  ) {
    return "negative" as const;
  }
  if (
    answers.feltHeard === "prefer_not_to_answer" ||
    answers.accurateRepresentation === "prefer_not_to_answer" ||
    answers.agreementRealistic === "prefer_not_to_answer" ||
    answers.communicationBehavior === "prefer_not_to_answer" ||
    answers.activityEffect === "prefer_not_to_answer" ||
    answers.activityEffect === "not_applicable"
  ) {
    return "incomplete" as const;
  }
  if (
    answers.feltHeard === "partly" ||
    answers.accurateRepresentation === "partly" ||
    answers.agreementRealistic === "partly" ||
    answers.communicationBehavior === "partly" ||
    answers.activityEffect === "mixed"
  ) {
    return "mixed" as const;
  }
  return "unclassified" as const;
}

function receiptReadModel(receipt: typeof operationReceipts.$inferSelect) {
  return {
    operationId: receipt.id,
    commandType: receipt.commandType,
    targetId: receipt.targetId,
    resultingVersion: receipt.resultingVersion,
    idempotencyStatus: "replayed" as const,
    committedAt: receipt.committedAt.toISOString(),
  };
}

export function createOutcomeService(options: Options) {
  const now = options.now ?? (() => new Date());
  const createId = options.createId ?? randomUUID;

  async function replayUsing(
    database: EmorapyDatabase | Transaction,
    actorUserId: string,
    caseId: string,
    commandType: string,
    key: string,
    fingerprint: string,
  ) {
    const [receipt] = await database
      .select()
      .from(operationReceipts)
      .where(
        and(
          eq(operationReceipts.fixtureNamespace, options.fixtureNamespace),
          eq(operationReceipts.actorUserId, actorUserId),
          eq(operationReceipts.commandType, commandType),
          eq(operationReceipts.idempotencyKey, key),
        ),
      )
      .limit(1);
    if (!receipt) return null;
    if (receipt.requestFingerprint !== fingerprint) {
      throw new ApplicationError("duplicate_mismatch");
    }
    return {
      outcome: await readPrivateOutcomeUsing(
        database,
        options.fixtureNamespace,
        actorUserId,
        caseId,
      ),
      receipt: receiptReadModel(receipt),
    };
  }

  async function getOutcome(actorUserId: string, caseId: string) {
    return readPrivateOutcomeUsing(
      options.database,
      options.fixtureNamespace,
      actorUserId,
      caseId,
    );
  }

  async function write(
    actorUserId: string,
    caseId: string,
    rawInput: z.input<typeof writeSchema>,
  ) {
    const parsed = writeSchema.safeParse(rawInput);
    if (!parsed.success) throw new ApplicationError("invalid_request");
    const input = parsed.data;
    const commandType =
      input.action === "save" ? "outcome.save" : "outcome.submit";
    const fingerprint = perspectiveExchangeFingerprint({
      caseId,
      ...input,
      idempotencyKey: undefined,
    });
    const replay = await replayUsing(
      options.database,
      actorUserId,
      caseId,
      commandType,
      input.idempotencyKey,
      fingerprint,
    );
    if (replay) return replay;

    return options.database.transaction(async (transaction) => {
      await lockCase(transaction, options.fixtureNamespace, caseId);
      const transactionReplay = await replayUsing(
        transaction,
        actorUserId,
        caseId,
        commandType,
        input.idempotencyKey,
        fingerprint,
      );
      if (transactionReplay) return transactionReplay;
      await readPrivateOutcomeUsing(
        transaction,
        options.fixtureNamespace,
        actorUserId,
        caseId,
      );
      const [outcome] = await transaction
        .select()
        .from(privateOutcomes)
        .where(
          and(
            eq(privateOutcomes.caseId, caseId),
            eq(privateOutcomes.ownerUserId, actorUserId),
            eq(privateOutcomes.fixtureNamespace, options.fixtureNamespace),
          ),
        )
        .orderBy(desc(privateOutcomes.createdAt), desc(privateOutcomes.id))
        .limit(1);
      if (
        !outcome ||
        outcome.currentVersion !== input.expectedOutcomeVersion ||
        outcome.promptSchemaVersion !== input.expectedPromptSchemaVersion
      ) {
        throw new ApplicationError("stale_version");
      }
      if (
        outcome.currentStatus === "awaiting_completion_report" ||
        outcome.currentStatus === "skipped"
      ) {
        throw new ApplicationError("invalid_transition");
      }
      const changedAt = now();
      const operationId = createId();
      const nextVersion = outcome.currentVersion + 1;
      const nextStatus = input.action === "save" ? "draft" : "submitted";
      await transaction.insert(operationReceipts).values({
        id: operationId,
        actorUserId,
        commandType,
        idempotencyKey: input.idempotencyKey,
        requestFingerprint: fingerprint,
        targetId: outcome.id,
        resultingVersion: nextVersion,
        committedAt: changedAt,
        fixtureNamespace: options.fixtureNamespace,
      });
      await transaction.insert(privateOutcomeVersions).values({
        outcomeId: outcome.id,
        version: nextVersion,
        status: nextStatus,
        ...input.answers,
        operationId,
        createdAt: changedAt,
        fixtureNamespace: options.fixtureNamespace,
      });
      await transaction
        .update(privateOutcomes)
        .set({
          currentVersion: nextVersion,
          currentStatus: nextStatus,
          internalClassification:
            input.action === "submit"
              ? classifyPrivateOutcome(input.answers)
              : null,
          submittedAt: input.action === "submit" ? changedAt : null,
          skippedAt: null,
          updatedAt: changedAt,
        })
        .where(eq(privateOutcomes.id, outcome.id));
      await invalidateDependentPrivateLearning(
        transaction,
        options.fixtureNamespace,
        outcome.id,
        operationId,
        changedAt,
      );
      await invalidateDependentSharedMemory(
        transaction,
        options.fixtureNamespace,
        outcome.id,
        operationId,
        changedAt,
        createId,
      );
      return {
        outcome: await readPrivateOutcomeUsing(
          transaction,
          options.fixtureNamespace,
          actorUserId,
          caseId,
        ),
        receipt: {
          operationId,
          commandType,
          targetId: outcome.id,
          resultingVersion: nextVersion,
          idempotencyStatus: "created" as const,
          committedAt: changedAt.toISOString(),
        },
      };
    });
  }

  async function skip(
    actorUserId: string,
    caseId: string,
    outcomeId: string,
    rawInput: z.input<typeof skipSchema>,
  ) {
    const parsed = skipSchema.safeParse(rawInput);
    if (!parsed.success) throw new ApplicationError("invalid_request");
    const input = parsed.data;
    const commandType = "outcome.skip";
    const fingerprint = perspectiveExchangeFingerprint({
      caseId,
      outcomeId,
      ...input,
      idempotencyKey: undefined,
    });
    const replay = await replayUsing(
      options.database,
      actorUserId,
      caseId,
      commandType,
      input.idempotencyKey,
      fingerprint,
    );
    if (replay) return replay;

    return options.database.transaction(async (transaction) => {
      await lockCase(transaction, options.fixtureNamespace, caseId);
      const transactionReplay = await replayUsing(
        transaction,
        actorUserId,
        caseId,
        commandType,
        input.idempotencyKey,
        fingerprint,
      );
      if (transactionReplay) return transactionReplay;
      await readPrivateOutcomeUsing(
        transaction,
        options.fixtureNamespace,
        actorUserId,
        caseId,
      );
      const [outcome] = await transaction
        .select()
        .from(privateOutcomes)
        .where(
          and(
            eq(privateOutcomes.id, outcomeId),
            eq(privateOutcomes.caseId, caseId),
            eq(privateOutcomes.ownerUserId, actorUserId),
            eq(privateOutcomes.fixtureNamespace, options.fixtureNamespace),
          ),
        )
        .limit(1);
      if (!outcome) throw new ApplicationError("not_found");
      if (outcome.currentVersion !== input.expectedOutcomeVersion) {
        throw new ApplicationError("stale_version");
      }
      if (
        outcome.currentStatus === "submitted" ||
        outcome.currentStatus === "skipped"
      ) {
        throw new ApplicationError("invalid_transition");
      }
      const changedAt = now();
      const operationId = createId();
      const nextVersion = outcome.currentVersion + 1;
      await transaction.insert(operationReceipts).values({
        id: operationId,
        actorUserId,
        commandType,
        idempotencyKey: input.idempotencyKey,
        requestFingerprint: fingerprint,
        targetId: outcome.id,
        resultingVersion: nextVersion,
        committedAt: changedAt,
        fixtureNamespace: options.fixtureNamespace,
      });
      await transaction.insert(privateOutcomeVersions).values({
        outcomeId: outcome.id,
        version: nextVersion,
        status: "skipped",
        operationId,
        createdAt: changedAt,
        fixtureNamespace: options.fixtureNamespace,
      });
      await transaction
        .update(privateOutcomes)
        .set({
          currentVersion: nextVersion,
          currentStatus: "skipped",
          internalClassification: "incomplete",
          submittedAt: null,
          skippedAt: changedAt,
          updatedAt: changedAt,
        })
        .where(eq(privateOutcomes.id, outcome.id));
      return {
        outcome: await readPrivateOutcomeUsing(
          transaction,
          options.fixtureNamespace,
          actorUserId,
          caseId,
        ),
        receipt: {
          operationId,
          commandType,
          targetId: outcome.id,
          resultingVersion: nextVersion,
          idempotencyStatus: "created" as const,
          committedAt: changedAt.toISOString(),
        },
      };
    });
  }

  async function reportCompletion(
    actorUserId: string,
    caseId: string,
    planId: string,
    rawInput: z.input<typeof completionSchema>,
  ) {
    const parsed = completionSchema.safeParse(rawInput);
    if (!parsed.success) throw new ApplicationError("invalid_request");
    const input = parsed.data;
    const commandType = "repair_plan.completion_report";
    const fingerprint = perspectiveExchangeFingerprint({
      caseId,
      planId,
      ...input,
      idempotencyKey: undefined,
    });
    const replay = await replayUsing(
      options.database,
      actorUserId,
      caseId,
      commandType,
      input.idempotencyKey,
      fingerprint,
    );
    if (replay) return replay;

    return options.database.transaction(async (transaction) => {
      await lockCase(transaction, options.fixtureNamespace, caseId);
      const transactionReplay = await replayUsing(
        transaction,
        actorUserId,
        caseId,
        commandType,
        input.idempotencyKey,
        fingerprint,
      );
      if (transactionReplay) return transactionReplay;
      await readPrivateOutcomeUsing(
        transaction,
        options.fixtureNamespace,
        actorUserId,
        caseId,
      );
      const [outcome] = await transaction
        .select()
        .from(privateOutcomes)
        .where(
          and(
            eq(privateOutcomes.caseId, caseId),
            eq(privateOutcomes.ownerUserId, actorUserId),
            eq(privateOutcomes.sourcePlanId, planId),
            eq(privateOutcomes.fixtureNamespace, options.fixtureNamespace),
          ),
        )
        .limit(1);
      const [plan] = await transaction
        .select()
        .from(repairPlans)
        .where(
          and(
            eq(repairPlans.id, planId),
            eq(repairPlans.caseId, caseId),
            eq(repairPlans.fixtureNamespace, options.fixtureNamespace),
          ),
        )
        .limit(1);
      const [round] = outcome?.sourceRoundId
        ? await transaction
            .select()
            .from(activityRounds)
            .where(
              and(
                eq(activityRounds.id, outcome.sourceRoundId),
                eq(activityRounds.caseId, caseId),
                eq(activityRounds.fixtureNamespace, options.fixtureNamespace),
              ),
            )
            .limit(1)
        : [];
      const [report] = outcome
        ? await transaction
            .select()
            .from(repairPlanCompletionReports)
            .where(
              and(
                eq(repairPlanCompletionReports.outcomeId, outcome.id),
                eq(repairPlanCompletionReports.ownerUserId, actorUserId),
                eq(
                  repairPlanCompletionReports.fixtureNamespace,
                  options.fixtureNamespace,
                ),
              ),
            )
            .limit(1)
        : [];
      if (
        !outcome ||
        !plan ||
        outcome.currentVersion !== input.expectedOutcomeVersion ||
        outcome.sourcePlanVersion !== input.expectedPlanVersion ||
        plan.currentVersion !== input.expectedPlanVersion ||
        plan.currentStatus !== "active" ||
        (plan.roundId
          ? !round ||
            round.status !== "plan_active" ||
            round.planId !== planId ||
            outcome.sourceRoundId !== round.id
          : !plan.designSessionId ||
            round !== undefined ||
            outcome.sourceRoundId !== null ||
            outcome.sourceRoundVersion !== null) ||
        (report?.currentVersion ?? 0) !== input.expectedReportVersion
      ) {
        throw new ApplicationError("stale_version");
      }
      if (
        outcome.currentStatus === "submitted" ||
        outcome.currentStatus === "skipped"
      ) {
        throw new ApplicationError("invalid_transition");
      }
      const changedAt = now();
      const operationId = createId();
      const reportId = report?.id ?? createId();
      const nextReportVersion = (report?.currentVersion ?? 0) + 1;
      await transaction.insert(operationReceipts).values({
        id: operationId,
        actorUserId,
        commandType,
        idempotencyKey: input.idempotencyKey,
        requestFingerprint: fingerprint,
        targetId: reportId,
        resultingVersion: nextReportVersion,
        committedAt: changedAt,
        fixtureNamespace: options.fixtureNamespace,
      });
      if (report) {
        await transaction
          .update(repairPlanCompletionReports)
          .set({
            currentVersion: nextReportVersion,
            currentValue: input.completion,
            updatedAt: changedAt,
          })
          .where(eq(repairPlanCompletionReports.id, report.id));
      } else {
        await transaction.insert(repairPlanCompletionReports).values({
          id: reportId,
          outcomeId: outcome.id,
          caseId,
          planId,
          ownerUserId: actorUserId,
          currentVersion: nextReportVersion,
          currentValue: input.completion,
          createdAt: changedAt,
          updatedAt: changedAt,
          fixtureNamespace: options.fixtureNamespace,
        });
      }
      await transaction.insert(repairPlanCompletionReportVersions).values({
        reportId,
        version: nextReportVersion,
        outcomeId: outcome.id,
        planId,
        planVersion: input.expectedPlanVersion,
        ownerUserId: actorUserId,
        value: input.completion,
        operationId,
        createdAt: changedAt,
        fixtureNamespace: options.fixtureNamespace,
      });
      if (outcome.currentStatus === "awaiting_completion_report") {
        const nextOutcomeVersion = outcome.currentVersion + 1;
        await transaction.insert(privateOutcomeVersions).values({
          outcomeId: outcome.id,
          version: nextOutcomeVersion,
          status: "available",
          operationId,
          createdAt: changedAt,
          fixtureNamespace: options.fixtureNamespace,
        });
        await transaction
          .update(privateOutcomes)
          .set({
            currentVersion: nextOutcomeVersion,
            currentStatus: "available",
            updatedAt: changedAt,
          })
          .where(eq(privateOutcomes.id, outcome.id));
      }
      return {
        outcome: await readPrivateOutcomeUsing(
          transaction,
          options.fixtureNamespace,
          actorUserId,
          caseId,
        ),
        receipt: {
          operationId,
          commandType,
          targetId: reportId,
          resultingVersion: nextReportVersion,
          idempotencyStatus: "created" as const,
          committedAt: changedAt.toISOString(),
        },
      };
    });
  }

  return { getOutcome, write, skip, reportCompletion };
}

export type OutcomeService = ReturnType<typeof createOutcomeService>;
