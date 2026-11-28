import { randomUUID } from "node:crypto";

import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";

import type { EmorapyDatabase } from "@/server/data/database";
import { lockRelationshipAuthorityForCaseUsing } from "@/server/domain/relationship/relationship-authority-lock";
import {
  agreementDecisions,
  agreementDraftRuns,
  agreements,
  agreementUnresolvedRecords,
  agreementVersions,
  operationReceipts,
  protocolModules,
  repairCases,
  roomDomainEvents,
} from "@/server/data/schema";
import { isPostgresUniqueViolation } from "@/server/domain/relationship/relationship-contracts";
import { readAgreementUsing } from "@/server/domain/room/agreement-read-model";
import {
  perspectiveExchangeFingerprint,
  replayPerspectiveExchangeReceiptUsing,
} from "@/server/domain/room/perspective-exchange-service-contracts";
import { authorizeRoomUsing } from "@/server/domain/room/room-service";
import {
  roomAgreementActionRequestSchema,
  roomAgreementDecisionRequestSchema,
  roomAgreementProposalRequestSchema,
} from "@/server/domain/room/room-request-schemas";
import { readCurrentSharedFrameUsing } from "@/server/domain/room/shared-frame-read-model";
import { ApplicationError } from "@/shared/contracts/application-error";

type Options = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  now?: () => Date;
  createId?: () => string;
}>;
type Transaction = Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];

const idempotencyKey = z.string().regex(/^[A-Za-z0-9_-]{8,128}$/);
const proposalInputSchema = roomAgreementProposalRequestSchema.extend({
  idempotencyKey,
});
const decisionInputSchema = roomAgreementDecisionRequestSchema.extend({
  idempotencyKey,
});
const actionInputSchema = z.discriminatedUnion("action", [
  roomAgreementActionRequestSchema.options[0].extend({ idempotencyKey }),
  roomAgreementActionRequestSchema.options[1].extend({ idempotencyKey }),
]);
const proposalCommand = "agreement.propose";
const decisionCommand = "agreement.decide";
const skipCommand = "agreement.skip";
const retireCommand = "agreement.retire";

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

async function publishChange(
  transaction: Transaction,
  input: Readonly<{
    fixtureNamespace: string;
    caseId: string;
    expectedRoomVersion: number;
    agreementId: string | null;
    agreementUnresolvedId?: string | null;
    eventId: string;
    changedAt: Date;
  }>,
) {
  const nextVersion = input.expectedRoomVersion + 1;
  const changed = await transaction
    .update(repairCases)
    .set({ version: nextVersion, updatedAt: input.changedAt })
    .where(
      and(
        eq(repairCases.id, input.caseId),
        eq(repairCases.version, input.expectedRoomVersion),
        eq(repairCases.status, "room_active"),
        eq(repairCases.fixtureNamespace, input.fixtureNamespace),
      ),
    )
    .returning({ id: repairCases.id });
  if (changed.length !== 1) throw new ApplicationError("stale_version");
  await transaction.insert(roomDomainEvents).values({
    id: input.eventId,
    caseId: input.caseId,
    agreementId: input.agreementId,
    agreementUnresolvedId: input.agreementUnresolvedId ?? null,
    eventType: "room_agreement.changed",
    roomVersion: nextVersion,
    createdAt: input.changedAt,
    fixtureNamespace: input.fixtureNamespace,
  });
}

async function assertProposalBoundary(
  transaction: Transaction,
  options: Options,
  actorUserId: string,
  caseId: string,
  input: z.infer<typeof proposalInputSchema>,
) {
  const room = await authorizeRoomUsing(
    transaction,
    options.fixtureNamespace,
    actorUserId,
    caseId,
  );
  if (room.roomVersion !== input.expectedRoomVersion) {
    throw new ApplicationError("stale_version");
  }
  const [exchange] = await transaction
    .select({ status: protocolModules.status })
    .from(protocolModules)
    .where(
      and(
        eq(protocolModules.caseId, caseId),
        eq(protocolModules.moduleType, "perspective_exchange"),
        eq(protocolModules.fixtureNamespace, options.fixtureNamespace),
      ),
    )
    .limit(1);
  if (exchange && ["offered", "active"].includes(exchange.status)) {
    throw new ApplicationError("invalid_transition");
  }
  const frame = await readCurrentSharedFrameUsing(
    transaction,
    options.fixtureNamespace,
    caseId,
    options.now?.(),
  );
  if (
    !frame ||
    frame.id !== input.sourceFrameId ||
    frame.version !== input.sourceFrameVersion ||
    frame.manifestHash !== input.sourceManifestHash
  ) {
    throw new ApplicationError("stale_version");
  }
  if (
    (input.responsibilityKind === "both" && input.responsibleUserId !== null) ||
    (input.responsibilityKind === "participant" &&
      (!input.responsibleUserId ||
        !room.participants.some(
          (participant) => participant.id === input.responsibleUserId,
        )))
  ) {
    throw new ApplicationError("invalid_request");
  }
  const [aggregate] = await transaction
    .select()
    .from(agreements)
    .where(
      and(
        eq(agreements.caseId, caseId),
        eq(agreements.fixtureNamespace, options.fixtureNamespace),
      ),
    )
    .limit(1);
  if (
    (aggregate?.latestVersion ?? 0) !== input.expectedLatestAgreementVersion ||
    (aggregate?.pendingVersion ?? null) !==
      input.expectedPendingAgreementVersion ||
    (aggregate?.activeVersion ?? null) !== input.expectedActiveAgreementVersion
  ) {
    throw new ApplicationError("stale_version");
  }
  if (input.aiRunId) {
    const [draftRun] = await transaction
      .select({ id: agreementDraftRuns.id })
      .from(agreementDraftRuns)
      .where(
        and(
          eq(agreementDraftRuns.id, input.aiRunId),
          eq(agreementDraftRuns.caseId, caseId),
          eq(agreementDraftRuns.status, "validated"),
          eq(agreementDraftRuns.fixtureNamespace, options.fixtureNamespace),
        ),
      )
      .limit(1);
    if (!draftRun) throw new ApplicationError("invalid_request");
  }
  return { room, frame, aggregate: aggregate ?? null };
}

export function createAgreementService(options: Options) {
  const now = options.now ?? (() => new Date());
  const createId = options.createId ?? randomUUID;

  async function replay(
    actorUserId: string,
    caseId: string,
    commandType: string,
    key: string,
    fingerprint: string,
  ) {
    return replayUsing(
      options.database,
      actorUserId,
      caseId,
      commandType,
      key,
      fingerprint,
    );
  }

  async function replayUsing(
    database: EmorapyDatabase | Transaction,
    actorUserId: string,
    caseId: string,
    commandType: string,
    key: string,
    fingerprint: string,
  ) {
    const receipt = await replayPerspectiveExchangeReceiptUsing(
      database,
      options.fixtureNamespace,
      actorUserId,
      caseId,
      commandType,
      key,
      fingerprint,
    );
    if (!receipt) return null;
    const agreement = await readAgreementUsing(
      database,
      options.fixtureNamespace,
      actorUserId,
      caseId,
      now(),
    );
    if (!agreement) throw new ApplicationError("internal_failure");
    return { agreement, receipt };
  }

  async function propose(
    actorUserId: string,
    caseId: string,
    rawInput: z.input<typeof proposalInputSchema>,
  ) {
    const parsed = proposalInputSchema.safeParse(rawInput);
    if (!parsed.success) throw new ApplicationError("invalid_request");
    const input = parsed.data;
    const fingerprint = perspectiveExchangeFingerprint({
      caseId,
      ...input,
      idempotencyKey: undefined,
    });
    const existing = await replay(
      actorUserId,
      caseId,
      proposalCommand,
      input.idempotencyKey,
      fingerprint,
    );
    if (existing) return existing;
    try {
      return await options.database.transaction(async (transaction) => {
        await lockCase(transaction, options.fixtureNamespace, caseId);
        const transactionReplay = await replayUsing(
          transaction,
          actorUserId,
          caseId,
          proposalCommand,
          input.idempotencyKey,
          fingerprint,
        );
        if (transactionReplay) return transactionReplay;
        const boundary = await assertProposalBoundary(
          transaction,
          options,
          actorUserId,
          caseId,
          input,
        );
        const currentTime = now();
        const agreementId = boundary.aggregate?.id ?? createId();
        const version = (boundary.aggregate?.latestVersion ?? 0) + 1;
        const operationId = createId();
        await transaction.insert(operationReceipts).values({
          id: operationId,
          actorUserId,
          commandType: proposalCommand,
          idempotencyKey: input.idempotencyKey,
          requestFingerprint: fingerprint,
          targetId: agreementId,
          resultingVersion: version,
          committedAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        });
        if (!boundary.aggregate) {
          await transaction.insert(agreements).values({
            id: agreementId,
            caseId,
            latestVersion: 0,
            createdAt: currentTime,
            updatedAt: currentTime,
            fixtureNamespace: options.fixtureNamespace,
          });
        }
        if (boundary.aggregate?.pendingVersion) {
          await transaction
            .update(agreementVersions)
            .set({
              status: "superseded",
              resolvedAt: currentTime,
              supersededAt: currentTime,
            })
            .where(
              and(
                eq(agreementVersions.agreementId, agreementId),
                eq(
                  agreementVersions.version,
                  boundary.aggregate.pendingVersion,
                ),
                eq(agreementVersions.status, "proposed"),
                eq(
                  agreementVersions.fixtureNamespace,
                  options.fixtureNamespace,
                ),
              ),
            );
        }
        await transaction.insert(agreementVersions).values({
          agreementId,
          version,
          caseId,
          status: "proposed",
          exactText: input.exactText,
          purpose: input.purpose,
          responsibilityKind: input.responsibilityKind,
          responsibleUserId: input.responsibleUserId,
          responsibilities: input.responsibilities,
          expectedAction: input.expectedAction,
          trigger: input.trigger,
          exceptions: input.exceptions,
          fallback: input.fallback,
          reviewCondition: input.reviewCondition,
          unresolvedItems: input.unresolvedItems,
          sourceFrameId: input.sourceFrameId,
          sourceFrameVersion: input.sourceFrameVersion,
          sourceManifestHash: input.sourceManifestHash,
          authorKind: input.aiRunId
            ? "participant_from_ai_draft"
            : "participant",
          proposerUserId: actorUserId,
          aiRunId: input.aiRunId,
          supersedesVersion:
            boundary.aggregate && boundary.aggregate.latestVersion > 0
              ? boundary.aggregate.latestVersion
              : null,
          operationId,
          createdAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        });
        await transaction
          .update(agreements)
          .set({
            latestVersion: version,
            pendingVersion: version,
            updatedAt: currentTime,
          })
          .where(eq(agreements.id, agreementId));
        await publishChange(transaction, {
          fixtureNamespace: options.fixtureNamespace,
          caseId,
          expectedRoomVersion: boundary.room.roomVersion,
          agreementId,
          eventId: createId(),
          changedAt: currentTime,
        });
        const agreement = await readAgreementUsing(
          transaction,
          options.fixtureNamespace,
          actorUserId,
          caseId,
          currentTime,
        );
        if (!agreement) throw new ApplicationError("internal_failure");
        return {
          agreement,
          receipt: {
            operationId,
            commandType: proposalCommand,
            targetId: agreementId,
            resultingVersion: version,
            idempotencyStatus: "created" as const,
            committedAt: currentTime.toISOString(),
          },
        };
      });
    } catch (error) {
      if (!isPostgresUniqueViolation(error)) throw error;
      const concurrent = await replay(
        actorUserId,
        caseId,
        proposalCommand,
        input.idempotencyKey,
        fingerprint,
      );
      if (!concurrent) throw error;
      return concurrent;
    }
  }

  async function decide(
    actorUserId: string,
    caseId: string,
    agreementId: string,
    rawInput: z.input<typeof decisionInputSchema>,
  ) {
    const parsed = decisionInputSchema.safeParse(rawInput);
    if (!parsed.success) throw new ApplicationError("invalid_request");
    const input = parsed.data;
    const commandFingerprint = perspectiveExchangeFingerprint({
      caseId,
      agreementId,
      ...input,
      idempotencyKey: undefined,
    });
    const existing = await replay(
      actorUserId,
      caseId,
      decisionCommand,
      input.idempotencyKey,
      commandFingerprint,
    );
    if (existing) return existing;
    return options.database.transaction(async (transaction) => {
      await lockCase(transaction, options.fixtureNamespace, caseId);
      const transactionReplay = await replayUsing(
        transaction,
        actorUserId,
        caseId,
        decisionCommand,
        input.idempotencyKey,
        commandFingerprint,
      );
      if (transactionReplay) return transactionReplay;
      const room = await authorizeRoomUsing(
        transaction,
        options.fixtureNamespace,
        actorUserId,
        caseId,
      );
      const [aggregate] = await transaction
        .select()
        .from(agreements)
        .where(
          and(
            eq(agreements.id, agreementId),
            eq(agreements.caseId, caseId),
            eq(agreements.fixtureNamespace, options.fixtureNamespace),
          ),
        )
        .limit(1);
      if (!aggregate) throw new ApplicationError("not_found");
      if (
        room.roomVersion !== input.expectedRoomVersion ||
        aggregate.pendingVersion !== input.expectedAgreementVersion
      )
        throw new ApplicationError("stale_version");
      const [pending] = await transaction
        .select()
        .from(agreementVersions)
        .where(
          and(
            eq(agreementVersions.agreementId, agreementId),
            eq(agreementVersions.version, input.expectedAgreementVersion),
            eq(agreementVersions.status, "proposed"),
            eq(agreementVersions.fixtureNamespace, options.fixtureNamespace),
          ),
        )
        .limit(1);
      if (!pending) throw new ApplicationError("stale_version");
      const currentTime = now();
      if (input.decision === "accept") {
        const currentFrame = await readCurrentSharedFrameUsing(
          transaction,
          options.fixtureNamespace,
          caseId,
          currentTime,
        );
        if (
          !currentFrame ||
          currentFrame.id !== pending.sourceFrameId ||
          currentFrame.version !== pending.sourceFrameVersion ||
          currentFrame.manifestHash !== pending.sourceManifestHash
        ) {
          throw new ApplicationError("stale_version");
        }
      }
      const operationId = createId();
      const [currentActorDecision] = await transaction
        .select({ id: agreementDecisions.id })
        .from(agreementDecisions)
        .where(
          and(
            eq(agreementDecisions.agreementId, agreementId),
            eq(agreementDecisions.agreementVersion, pending.version),
            eq(agreementDecisions.participantUserId, actorUserId),
            sql`${agreementDecisions.supersededAt} is null`,
            eq(agreementDecisions.fixtureNamespace, options.fixtureNamespace),
          ),
        )
        .limit(1);
      await transaction.insert(operationReceipts).values({
        id: operationId,
        actorUserId,
        commandType: decisionCommand,
        idempotencyKey: input.idempotencyKey,
        requestFingerprint: commandFingerprint,
        targetId: agreementId,
        resultingVersion: pending.version,
        committedAt: currentTime,
        fixtureNamespace: options.fixtureNamespace,
      });
      if (currentActorDecision) {
        await transaction
          .update(agreementDecisions)
          .set({ supersededAt: currentTime })
          .where(eq(agreementDecisions.id, currentActorDecision.id));
      }
      await transaction.insert(agreementDecisions).values({
        id: createId(),
        agreementId,
        agreementVersion: pending.version,
        participantUserId: actorUserId,
        decision: input.decision,
        operationId,
        createdAt: currentTime,
        fixtureNamespace: options.fixtureNamespace,
      });
      const decisions = await transaction
        .select({
          participantUserId: agreementDecisions.participantUserId,
          decision: agreementDecisions.decision,
        })
        .from(agreementDecisions)
        .where(
          and(
            eq(agreementDecisions.agreementId, agreementId),
            eq(agreementDecisions.agreementVersion, pending.version),
            sql`${agreementDecisions.supersededAt} is null`,
            eq(agreementDecisions.fixtureNamespace, options.fixtureNamespace),
          ),
        );
      const accepted = new Set(
        decisions
          .filter((item) => item.decision === "accept")
          .map((item) => item.participantUserId),
      );
      const bilateral = room.participants.every((participant) =>
        accepted.has(participant.id),
      );
      const resolution =
        input.decision === "request_revision"
          ? "revision_requested"
          : input.decision === "reject"
            ? "rejected"
            : bilateral
              ? "active"
              : null;
      if (resolution) {
        if (resolution === "active" && aggregate.activeVersion) {
          await transaction
            .update(agreementVersions)
            .set({ status: "superseded", supersededAt: currentTime })
            .where(
              and(
                eq(agreementVersions.agreementId, agreementId),
                eq(agreementVersions.version, aggregate.activeVersion),
                eq(agreementVersions.status, "active"),
                eq(
                  agreementVersions.fixtureNamespace,
                  options.fixtureNamespace,
                ),
              ),
            );
        }
        await transaction
          .update(agreementVersions)
          .set({
            status: resolution,
            resolvedAt: currentTime,
            activatedAt: resolution === "active" ? currentTime : null,
          })
          .where(
            and(
              eq(agreementVersions.agreementId, agreementId),
              eq(agreementVersions.version, pending.version),
              eq(agreementVersions.status, "proposed"),
              eq(agreementVersions.fixtureNamespace, options.fixtureNamespace),
            ),
          );
        await transaction
          .update(agreements)
          .set({
            pendingVersion: null,
            activeVersion:
              resolution === "active"
                ? pending.version
                : aggregate.activeVersion,
            updatedAt: currentTime,
          })
          .where(eq(agreements.id, agreementId));
        if (resolution !== "active") {
          await transaction.insert(agreementUnresolvedRecords).values({
            id: createId(),
            caseId,
            agreementId,
            agreementVersion: pending.version,
            sourceAgreementLatestVersion: aggregate.latestVersion,
            issueText: pending.exactText,
            resolutionKind: resolution,
            sourceFrameId: pending.sourceFrameId,
            sourceFrameVersion: pending.sourceFrameVersion,
            sourceManifestHash: pending.sourceManifestHash,
            unresolvedItems: pending.unresolvedItems,
            operationId,
            createdAt: currentTime,
            fixtureNamespace: options.fixtureNamespace,
          });
        }
        await publishChange(transaction, {
          fixtureNamespace: options.fixtureNamespace,
          caseId,
          expectedRoomVersion: room.roomVersion,
          agreementId,
          eventId: createId(),
          changedAt: currentTime,
        });
      }
      const agreement = await readAgreementUsing(
        transaction,
        options.fixtureNamespace,
        actorUserId,
        caseId,
        currentTime,
      );
      if (!agreement) throw new ApplicationError("internal_failure");
      return {
        agreement,
        receipt: {
          operationId,
          commandType: decisionCommand,
          targetId: agreementId,
          resultingVersion: pending.version,
          idempotencyStatus: "created" as const,
          committedAt: currentTime.toISOString(),
        },
      };
    });
  }

  async function act(
    actorUserId: string,
    caseId: string,
    agreementId: string | null,
    rawInput: z.input<typeof actionInputSchema>,
  ) {
    const parsed = actionInputSchema.safeParse(rawInput);
    if (!parsed.success) throw new ApplicationError("invalid_request");
    const input = parsed.data;
    const commandType = input.action === "skip" ? skipCommand : retireCommand;
    const commandFingerprint = perspectiveExchangeFingerprint({
      caseId,
      agreementId,
      ...input,
      idempotencyKey: undefined,
    });
    const existing = await replay(
      actorUserId,
      caseId,
      commandType,
      input.idempotencyKey,
      commandFingerprint,
    );
    if (existing) return existing;
    return options.database.transaction(async (transaction) => {
      await lockCase(transaction, options.fixtureNamespace, caseId);
      const transactionReplay = await replayUsing(
        transaction,
        actorUserId,
        caseId,
        commandType,
        input.idempotencyKey,
        commandFingerprint,
      );
      if (transactionReplay) return transactionReplay;
      const room = await authorizeRoomUsing(
        transaction,
        options.fixtureNamespace,
        actorUserId,
        caseId,
      );
      if (room.roomVersion !== input.expectedRoomVersion)
        throw new ApplicationError("stale_version");
      const [aggregate] = await transaction
        .select()
        .from(agreements)
        .where(
          and(
            eq(agreements.caseId, caseId),
            eq(agreements.fixtureNamespace, options.fixtureNamespace),
          ),
        )
        .limit(1);
      const currentTime = now();
      const operationId = createId();
      const unresolvedId = createId();
      const targetId = aggregate?.id ?? unresolvedId;
      if (agreementId && agreementId !== targetId)
        throw new ApplicationError("not_found");
      if (input.action === "skip") {
        if (
          (aggregate?.latestVersion ?? 0) !==
            input.expectedLatestAgreementVersion ||
          aggregate?.pendingVersion
        )
          throw new ApplicationError("stale_version");
        const frame = await readCurrentSharedFrameUsing(
          transaction,
          options.fixtureNamespace,
          caseId,
          currentTime,
        );
        if (
          !frame ||
          frame.id !== input.sourceFrameId ||
          frame.version !== input.sourceFrameVersion ||
          frame.manifestHash !== input.sourceManifestHash
        )
          throw new ApplicationError("stale_version");
        await transaction.insert(operationReceipts).values({
          id: operationId,
          actorUserId,
          commandType,
          idempotencyKey: input.idempotencyKey,
          requestFingerprint: commandFingerprint,
          targetId,
          resultingVersion: room.roomVersion + 1,
          committedAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        });
        await transaction.insert(agreementUnresolvedRecords).values({
          id: unresolvedId,
          caseId,
          agreementId: aggregate?.id ?? null,
          agreementVersion: null,
          sourceAgreementLatestVersion: aggregate?.latestVersion ?? 0,
          issueText: "No joint agreement was selected at this stage.",
          resolutionKind: "skipped",
          sourceFrameId: input.sourceFrameId,
          sourceFrameVersion: input.sourceFrameVersion,
          sourceManifestHash: input.sourceManifestHash,
          unresolvedItems: [],
          operationId,
          createdAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        });
      } else {
        if (
          !aggregate ||
          aggregate.activeVersion !== input.expectedAgreementVersion
        )
          throw new ApplicationError("stale_version");
        await transaction.insert(operationReceipts).values({
          id: operationId,
          actorUserId,
          commandType,
          idempotencyKey: input.idempotencyKey,
          requestFingerprint: commandFingerprint,
          targetId,
          resultingVersion: aggregate.latestVersion,
          committedAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        });
        await transaction
          .update(agreementVersions)
          .set({ status: "retired", retiredAt: currentTime })
          .where(
            and(
              eq(agreementVersions.agreementId, targetId),
              eq(agreementVersions.version, input.expectedAgreementVersion),
              eq(agreementVersions.status, "active"),
              eq(agreementVersions.fixtureNamespace, options.fixtureNamespace),
            ),
          );
        await transaction
          .update(agreements)
          .set({ activeVersion: null, updatedAt: currentTime })
          .where(eq(agreements.id, targetId));
      }
      await publishChange(transaction, {
        fixtureNamespace: options.fixtureNamespace,
        caseId,
        expectedRoomVersion: room.roomVersion,
        agreementId: aggregate?.id ?? null,
        agreementUnresolvedId: aggregate ? null : unresolvedId,
        eventId: createId(),
        changedAt: currentTime,
      });
      const agreement = await readAgreementUsing(
        transaction,
        options.fixtureNamespace,
        actorUserId,
        caseId,
        currentTime,
      );
      if (!agreement) throw new ApplicationError("internal_failure");
      return {
        agreement,
        receipt: {
          operationId,
          commandType,
          targetId,
          resultingVersion:
            input.action === "skip"
              ? room.roomVersion + 1
              : agreement.latestVersion,
          idempotencyStatus: "created" as const,
          committedAt: currentTime.toISOString(),
        },
      };
    });
  }

  return { propose, decide, act };
}
