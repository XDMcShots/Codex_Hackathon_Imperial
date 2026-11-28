import { randomUUID } from "node:crypto";

import { and, eq } from "drizzle-orm";
import { z } from "zod";

import type { EmorapyDatabase } from "@/server/data/database";
import {
  operationReceipts,
  protocolModuleDecisions,
  protocolModules,
  protocolModuleVersions,
} from "@/server/data/schema";
import { isPostgresUniqueViolation } from "@/server/domain/relationship/relationship-contracts";
import { perspectiveExchangeRulesVersion } from "@/server/domain/room/perspective-exchange-policy";
import { readPerspectiveExchangeUsing } from "@/server/domain/room/perspective-exchange-read-model";
import {
  perspectiveExchangeDecisionRequestSchema,
  perspectiveExchangeProposalRequestSchema,
} from "@/server/domain/room/perspective-exchange-request-schemas";
import {
  lockPerspectiveExchangeCaseUsing,
  perspectiveExchangeFingerprint,
  publishPerspectiveExchangeChangeUsing,
  replayPerspectiveExchangeReceiptUsing,
} from "@/server/domain/room/perspective-exchange-service-contracts";
import { authorizeRoomUsing } from "@/server/domain/room/room-service";
import { ApplicationError } from "@/shared/contracts/application-error";

type Options = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  now?: () => Date;
  createId?: () => string;
}>;

const idempotencyKey = z.string().regex(/^[A-Za-z0-9_-]{8,128}$/);
const proposalInputSchema = perspectiveExchangeProposalRequestSchema.extend({
  idempotencyKey,
});
const decisionInputSchema = perspectiveExchangeDecisionRequestSchema.extend({
  idempotencyKey,
});
const proposalCommand = "perspective_exchange.propose";
const decisionCommand = "perspective_exchange.decide";

export function createPerspectiveExchangeConsentService(options: Options) {
  const now = options.now ?? (() => new Date());
  const createId = options.createId ?? randomUUID;

  async function propose(
    actorUserId: string,
    caseId: string,
    rawInput: z.input<typeof proposalInputSchema>,
  ) {
    const parsed = proposalInputSchema.safeParse(rawInput);
    if (!parsed.success) throw new ApplicationError("invalid_request");
    const input = parsed.data;
    const requestFingerprint = perspectiveExchangeFingerprint({
      caseId,
      expectedRoomVersion: input.expectedRoomVersion,
    });
    const replay = await replayPerspectiveExchangeReceiptUsing(
      options.database,
      options.fixtureNamespace,
      actorUserId,
      caseId,
      proposalCommand,
      input.idempotencyKey,
      requestFingerprint,
    );
    if (replay) {
      const exchange = await readPerspectiveExchangeUsing(
        options.database,
        options.fixtureNamespace,
        actorUserId,
        caseId,
      );
      if (!exchange) throw new ApplicationError("internal_failure");
      return { module: exchange, receipt: replay };
    }

    try {
      return await options.database.transaction(async (transaction) => {
        await lockPerspectiveExchangeCaseUsing(
          transaction,
          options.fixtureNamespace,
          caseId,
        );
        const transactionReplay = await replayPerspectiveExchangeReceiptUsing(
          transaction,
          options.fixtureNamespace,
          actorUserId,
          caseId,
          proposalCommand,
          input.idempotencyKey,
          requestFingerprint,
        );
        if (transactionReplay) {
          const exchange = await readPerspectiveExchangeUsing(
            transaction,
            options.fixtureNamespace,
            actorUserId,
            caseId,
          );
          if (!exchange) throw new ApplicationError("internal_failure");
          return { module: exchange, receipt: transactionReplay };
        }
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
        const [current] = await transaction
          .select()
          .from(protocolModules)
          .where(
            and(
              eq(protocolModules.caseId, caseId),
              eq(protocolModules.moduleType, "perspective_exchange"),
              eq(protocolModules.fixtureNamespace, options.fixtureNamespace),
            ),
          )
          .limit(1);
        if (
          current &&
          (current.status === "offered" || current.status === "active")
        ) {
          throw new ApplicationError("invalid_transition", {
            currentVersion: current.stateVersion,
            currentState: current.status,
          });
        }

        const currentTime = now();
        const moduleId = current?.id ?? createId();
        const proposalVersion = (current?.proposalVersion ?? 0) + 1;
        const stateVersion = (current?.stateVersion ?? 0) + 1;
        const operationId = createId();
        await transaction.insert(operationReceipts).values({
          id: operationId,
          actorUserId,
          commandType: proposalCommand,
          idempotencyKey: input.idempotencyKey,
          requestFingerprint,
          targetId: moduleId,
          resultingVersion: stateVersion,
          committedAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        });
        if (current) {
          const updated = await transaction
            .update(protocolModules)
            .set({
              rulesVersion: perspectiveExchangeRulesVersion,
              proposalVersion,
              stateVersion,
              status: "offered",
              currentStep: "awaiting_decisions",
              proposerUserId: actorUserId,
              firstSpeakerUserId: actorUserId,
              currentTurnUserId: null,
              updatedAt: currentTime,
            })
            .where(
              and(
                eq(protocolModules.id, current.id),
                eq(protocolModules.stateVersion, current.stateVersion),
                eq(protocolModules.fixtureNamespace, options.fixtureNamespace),
              ),
            )
            .returning({ id: protocolModules.id });
          if (updated.length !== 1) {
            throw new ApplicationError("stale_version", {
              currentVersion: current.stateVersion,
              currentState: current.status,
            });
          }
        } else {
          await transaction.insert(protocolModules).values({
            id: moduleId,
            caseId,
            moduleType: "perspective_exchange",
            rulesVersion: perspectiveExchangeRulesVersion,
            proposalVersion,
            stateVersion,
            status: "offered",
            currentStep: "awaiting_decisions",
            proposerUserId: actorUserId,
            firstSpeakerUserId: actorUserId,
            currentTurnUserId: null,
            createdAt: currentTime,
            updatedAt: currentTime,
            fixtureNamespace: options.fixtureNamespace,
          });
        }
        await transaction.insert(protocolModuleVersions).values({
          moduleId,
          stateVersion,
          caseId,
          proposalVersion,
          rulesVersion: perspectiveExchangeRulesVersion,
          status: "offered",
          currentStep: "awaiting_decisions",
          proposerUserId: actorUserId,
          firstSpeakerUserId: actorUserId,
          currentTurnUserId: null,
          resolutionKind: current ? "reoffered" : "offered",
          createdByUserId: actorUserId,
          operationId,
          createdAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        });
        await publishPerspectiveExchangeChangeUsing(transaction, {
          fixtureNamespace: options.fixtureNamespace,
          caseId,
          expectedRoomVersion: room.roomVersion,
          protocolModuleId: moduleId,
          eventId: createId(),
          changedAt: currentTime,
        });
        const exchange = await readPerspectiveExchangeUsing(
          transaction,
          options.fixtureNamespace,
          actorUserId,
          caseId,
        );
        if (!exchange) throw new ApplicationError("internal_failure");
        return {
          module: exchange,
          receipt: {
            operationId,
            commandType: proposalCommand,
            targetId: moduleId,
            resultingVersion: stateVersion,
            idempotencyStatus: "created" as const,
            committedAt: currentTime.toISOString(),
          },
        };
      });
    } catch (error) {
      if (!isPostgresUniqueViolation(error)) throw error;
      const concurrentReplay = await replayPerspectiveExchangeReceiptUsing(
        options.database,
        options.fixtureNamespace,
        actorUserId,
        caseId,
        proposalCommand,
        input.idempotencyKey,
        requestFingerprint,
      );
      if (!concurrentReplay) throw error;
      const exchange = await readPerspectiveExchangeUsing(
        options.database,
        options.fixtureNamespace,
        actorUserId,
        caseId,
      );
      if (!exchange) throw new ApplicationError("internal_failure");
      return { module: exchange, receipt: concurrentReplay };
    }
  }

  async function decide(
    actorUserId: string,
    caseId: string,
    moduleId: string,
    rawInput: z.input<typeof decisionInputSchema>,
  ) {
    const parsed = decisionInputSchema.safeParse(rawInput);
    if (!parsed.success) throw new ApplicationError("invalid_request");
    const input = parsed.data;
    const requestFingerprint = perspectiveExchangeFingerprint({
      caseId,
      moduleId,
      decision: input.decision,
      expectedProposalVersion: input.expectedProposalVersion,
      expectedStateVersion: input.expectedStateVersion,
    });
    const replay = await replayPerspectiveExchangeReceiptUsing(
      options.database,
      options.fixtureNamespace,
      actorUserId,
      caseId,
      decisionCommand,
      input.idempotencyKey,
      requestFingerprint,
    );
    if (replay) {
      const exchange = await readPerspectiveExchangeUsing(
        options.database,
        options.fixtureNamespace,
        actorUserId,
        caseId,
      );
      if (!exchange || exchange.id !== moduleId) {
        throw new ApplicationError("internal_failure");
      }
      return { module: exchange, receipt: replay };
    }

    try {
      return await options.database.transaction(async (transaction) => {
        await lockPerspectiveExchangeCaseUsing(
          transaction,
          options.fixtureNamespace,
          caseId,
        );
        const transactionReplay = await replayPerspectiveExchangeReceiptUsing(
          transaction,
          options.fixtureNamespace,
          actorUserId,
          caseId,
          decisionCommand,
          input.idempotencyKey,
          requestFingerprint,
        );
        if (transactionReplay) {
          const exchange = await readPerspectiveExchangeUsing(
            transaction,
            options.fixtureNamespace,
            actorUserId,
            caseId,
          );
          if (!exchange || exchange.id !== moduleId) {
            throw new ApplicationError("internal_failure");
          }
          return { module: exchange, receipt: transactionReplay };
        }
        const room = await authorizeRoomUsing(
          transaction,
          options.fixtureNamespace,
          actorUserId,
          caseId,
        );
        const [exchange] = await transaction
          .select()
          .from(protocolModules)
          .where(
            and(
              eq(protocolModules.id, moduleId),
              eq(protocolModules.caseId, caseId),
              eq(protocolModules.fixtureNamespace, options.fixtureNamespace),
            ),
          )
          .limit(1);
        if (!exchange) throw new ApplicationError("not_found");
        if (
          exchange.status !== "offered" ||
          exchange.proposalVersion !== input.expectedProposalVersion ||
          exchange.stateVersion !== input.expectedStateVersion
        ) {
          throw new ApplicationError("stale_version", {
            currentVersion: exchange.stateVersion,
            currentState: exchange.status,
          });
        }
        const [existing] = await transaction
          .select({ id: protocolModuleDecisions.id })
          .from(protocolModuleDecisions)
          .where(
            and(
              eq(protocolModuleDecisions.moduleId, moduleId),
              eq(
                protocolModuleDecisions.proposalVersion,
                exchange.proposalVersion,
              ),
              eq(protocolModuleDecisions.participantUserId, actorUserId),
              eq(
                protocolModuleDecisions.fixtureNamespace,
                options.fixtureNamespace,
              ),
            ),
          )
          .limit(1);
        if (existing) throw new ApplicationError("invalid_transition");

        const currentTime = now();
        const operationId = createId();
        await transaction.insert(operationReceipts).values({
          id: operationId,
          actorUserId,
          commandType: decisionCommand,
          idempotencyKey: input.idempotencyKey,
          requestFingerprint,
          targetId: moduleId,
          resultingVersion: exchange.stateVersion,
          committedAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        });
        await transaction.insert(protocolModuleDecisions).values({
          id: createId(),
          moduleId,
          proposalVersion: exchange.proposalVersion,
          participantUserId: actorUserId,
          decision: input.decision,
          operationId,
          createdAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        });
        const decisions = await transaction
          .select({
            participantUserId: protocolModuleDecisions.participantUserId,
            decision: protocolModuleDecisions.decision,
          })
          .from(protocolModuleDecisions)
          .where(
            and(
              eq(protocolModuleDecisions.moduleId, moduleId),
              eq(
                protocolModuleDecisions.proposalVersion,
                exchange.proposalVersion,
              ),
              eq(
                protocolModuleDecisions.fixtureNamespace,
                options.fixtureNamespace,
              ),
            ),
          );
        const resolvedDecline = decisions.some(
          (decision) => decision.decision === "decline",
        );
        const acceptedUsers = new Set(
          decisions
            .filter((decision) => decision.decision === "accept")
            .map((decision) => decision.participantUserId),
        );
        const resolvedAccept =
          !resolvedDecline &&
          room.participants.length === 2 &&
          room.participants.every((participant) =>
            acceptedUsers.has(participant.id),
          );

        let resultingVersion = exchange.stateVersion;
        if (resolvedDecline || resolvedAccept) {
          resultingVersion = exchange.stateVersion + 1;
          const nextStatus = resolvedDecline ? "declined" : "active";
          const nextStep = resolvedDecline ? null : "first_perspective";
          const nextTurn = resolvedDecline ? null : exchange.firstSpeakerUserId;
          const changed = await transaction
            .update(protocolModules)
            .set({
              stateVersion: resultingVersion,
              status: nextStatus,
              currentStep: nextStep,
              currentTurnUserId: nextTurn,
              updatedAt: currentTime,
            })
            .where(
              and(
                eq(protocolModules.id, moduleId),
                eq(protocolModules.stateVersion, exchange.stateVersion),
                eq(protocolModules.status, "offered"),
                eq(protocolModules.fixtureNamespace, options.fixtureNamespace),
              ),
            )
            .returning({ id: protocolModules.id });
          if (changed.length !== 1) {
            throw new ApplicationError("stale_version", {
              currentVersion: exchange.stateVersion,
              currentState: exchange.status,
            });
          }
          await transaction.insert(protocolModuleVersions).values({
            moduleId,
            stateVersion: resultingVersion,
            caseId,
            proposalVersion: exchange.proposalVersion,
            rulesVersion: exchange.rulesVersion,
            status: nextStatus,
            currentStep: nextStep,
            proposerUserId: exchange.proposerUserId,
            firstSpeakerUserId: exchange.firstSpeakerUserId,
            currentTurnUserId: nextTurn,
            resolutionKind: resolvedDecline
              ? "declined"
              : "bilateral_activation",
            createdByUserId: actorUserId,
            operationId,
            createdAt: currentTime,
            fixtureNamespace: options.fixtureNamespace,
          });
          await transaction
            .update(operationReceipts)
            .set({ resultingVersion })
            .where(eq(operationReceipts.id, operationId));
          await publishPerspectiveExchangeChangeUsing(transaction, {
            fixtureNamespace: options.fixtureNamespace,
            caseId,
            expectedRoomVersion: room.roomVersion,
            protocolModuleId: moduleId,
            eventId: createId(),
            changedAt: currentTime,
          });
        }
        const readModel = await readPerspectiveExchangeUsing(
          transaction,
          options.fixtureNamespace,
          actorUserId,
          caseId,
        );
        if (!readModel) throw new ApplicationError("internal_failure");
        return {
          module: readModel,
          receipt: {
            operationId,
            commandType: decisionCommand,
            targetId: moduleId,
            resultingVersion,
            idempotencyStatus: "created" as const,
            committedAt: currentTime.toISOString(),
          },
        };
      });
    } catch (error) {
      if (!isPostgresUniqueViolation(error)) throw error;
      const concurrentReplay = await replayPerspectiveExchangeReceiptUsing(
        options.database,
        options.fixtureNamespace,
        actorUserId,
        caseId,
        decisionCommand,
        input.idempotencyKey,
        requestFingerprint,
      );
      if (!concurrentReplay) throw error;
      const exchange = await readPerspectiveExchangeUsing(
        options.database,
        options.fixtureNamespace,
        actorUserId,
        caseId,
      );
      if (!exchange || exchange.id !== moduleId) {
        throw new ApplicationError("internal_failure");
      }
      return { module: exchange, receipt: concurrentReplay };
    }
  }

  return { propose, decide };
}
