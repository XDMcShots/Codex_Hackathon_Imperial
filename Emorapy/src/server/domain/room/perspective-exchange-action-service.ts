import { randomUUID } from "node:crypto";

import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";

import type { EmorapyDatabase } from "@/server/data/database";
import {
  operationReceipts,
  perspectiveExchangeDrafts,
  perspectiveExchangeEntries,
  protocolModules,
  protocolModuleVersions,
} from "@/server/data/schema";
import { isPostgresUniqueViolation } from "@/server/domain/relationship/relationship-contracts";
import {
  isPerspectiveExchangeReviewStep,
  isPerspectiveExchangeTextStep,
  nextReviewStep,
  nextTextStep,
} from "@/server/domain/room/perspective-exchange-policy";
import { readPerspectiveExchangeUsing } from "@/server/domain/room/perspective-exchange-read-model";
import {
  perspectiveExchangeActionRequestSchema,
  perspectiveExchangeDraftRequestSchema,
} from "@/server/domain/room/perspective-exchange-request-schemas";
import {
  lockPerspectiveExchangeCaseUsing,
  perspectiveExchangeFingerprint,
  publishPerspectiveExchangeChangeUsing,
  replayPerspectiveExchangeReceiptUsing,
} from "@/server/domain/room/perspective-exchange-service-contracts";
import { authorizeRoomUsing } from "@/server/domain/room/room-service";
import { ApplicationError } from "@/shared/contracts/application-error";
import type {
  PerspectiveExchangeReviewOutcome,
  PerspectiveExchangeStep,
} from "@/shared/contracts/room";

type Options = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  now?: () => Date;
  createId?: () => string;
}>;

const idempotencyKey = z.string().regex(/^[A-Za-z0-9_-]{8,128}$/);
const draftInputSchema = perspectiveExchangeDraftRequestSchema.extend({
  idempotencyKey,
});
type ActionInput = z.input<typeof perspectiveExchangeActionRequestSchema> &
  Readonly<{ idempotencyKey: string }>;
const draftCommand = "perspective_exchange.draft.save";
const actionCommand = "perspective_exchange.act";

export function createPerspectiveExchangeActionService(options: Options) {
  const now = options.now ?? (() => new Date());
  const createId = options.createId ?? randomUUID;

  async function saveDraft(
    actorUserId: string,
    caseId: string,
    moduleId: string,
    rawInput: z.input<typeof draftInputSchema>,
  ) {
    const parsed = draftInputSchema.safeParse(rawInput);
    if (!parsed.success) throw new ApplicationError("invalid_request");
    const input = parsed.data;
    const requestFingerprint = perspectiveExchangeFingerprint({
      caseId,
      moduleId,
      ...input,
      idempotencyKey: undefined,
    });
    const replay = await replayPerspectiveExchangeReceiptUsing(
      options.database,
      options.fixtureNamespace,
      actorUserId,
      caseId,
      draftCommand,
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
          draftCommand,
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
        await authorizeRoomUsing(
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
          exchange.status !== "active" ||
          exchange.currentTurnUserId !== actorUserId ||
          exchange.currentStep !== input.step ||
          exchange.proposalVersion !== input.expectedProposalVersion ||
          exchange.stateVersion !== input.expectedStateVersion
        ) {
          throw new ApplicationError("stale_version", {
            currentVersion: exchange.stateVersion,
            currentState: exchange.currentStep ?? exchange.status,
          });
        }
        const [draft] = await transaction
          .select()
          .from(perspectiveExchangeDrafts)
          .where(
            and(
              eq(perspectiveExchangeDrafts.moduleId, moduleId),
              eq(
                perspectiveExchangeDrafts.proposalVersion,
                exchange.proposalVersion,
              ),
              eq(perspectiveExchangeDrafts.ownerUserId, actorUserId),
              eq(perspectiveExchangeDrafts.step, input.step),
              eq(
                perspectiveExchangeDrafts.fixtureNamespace,
                options.fixtureNamespace,
              ),
            ),
          )
          .limit(1);
        const currentDraftVersion = draft?.version ?? 0;
        if (currentDraftVersion !== input.expectedDraftVersion) {
          throw new ApplicationError("stale_version", {
            currentVersion: currentDraftVersion,
            currentState: "private_module_draft",
          });
        }
        const currentTime = now();
        const nextDraftVersion = currentDraftVersion + 1;
        const operationId = createId();
        await transaction.insert(operationReceipts).values({
          id: operationId,
          actorUserId,
          commandType: draftCommand,
          idempotencyKey: input.idempotencyKey,
          requestFingerprint,
          targetId: moduleId,
          resultingVersion: nextDraftVersion,
          committedAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        });
        if (draft) {
          const updated = await transaction
            .update(perspectiveExchangeDrafts)
            .set({
              exactText: input.exactText,
              version: nextDraftVersion,
              submittedEntryId: null,
              updatedAt: currentTime,
            })
            .where(
              and(
                eq(perspectiveExchangeDrafts.id, draft.id),
                eq(perspectiveExchangeDrafts.version, currentDraftVersion),
                eq(
                  perspectiveExchangeDrafts.fixtureNamespace,
                  options.fixtureNamespace,
                ),
              ),
            )
            .returning({ id: perspectiveExchangeDrafts.id });
          if (updated.length !== 1) {
            throw new ApplicationError("stale_version", {
              currentVersion: currentDraftVersion,
              currentState: "private_module_draft",
            });
          }
        } else {
          await transaction.insert(perspectiveExchangeDrafts).values({
            id: createId(),
            moduleId,
            proposalVersion: exchange.proposalVersion,
            ownerUserId: actorUserId,
            step: input.step,
            exactText: input.exactText,
            version: nextDraftVersion,
            createdAt: currentTime,
            updatedAt: currentTime,
            fixtureNamespace: options.fixtureNamespace,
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
            commandType: draftCommand,
            targetId: moduleId,
            resultingVersion: nextDraftVersion,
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
        draftCommand,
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

  async function act(
    actorUserId: string,
    caseId: string,
    moduleId: string,
    rawInput: ActionInput,
  ) {
    const { idempotencyKey: rawKey, ...rawAction } = rawInput;
    const parsedKey = idempotencyKey.safeParse(rawKey);
    const parsedAction =
      perspectiveExchangeActionRequestSchema.safeParse(rawAction);
    if (!parsedKey.success || !parsedAction.success) {
      throw new ApplicationError("invalid_request");
    }
    const input = {
      ...parsedAction.data,
      idempotencyKey: parsedKey.data,
    };
    const requestFingerprint = perspectiveExchangeFingerprint({
      caseId,
      moduleId,
      ...input,
      idempotencyKey: undefined,
    });
    const replay = await replayPerspectiveExchangeReceiptUsing(
      options.database,
      options.fixtureNamespace,
      actorUserId,
      caseId,
      actionCommand,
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
          actionCommand,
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
          exchange.status !== "active" ||
          exchange.proposalVersion !== input.expectedProposalVersion ||
          exchange.stateVersion !== input.expectedStateVersion
        ) {
          throw new ApplicationError("stale_version", {
            currentVersion: exchange.stateVersion,
            currentState: exchange.currentStep ?? exchange.status,
          });
        }
        if (
          input.action !== "leave" &&
          exchange.currentTurnUserId !== actorUserId
        ) {
          throw new ApplicationError("forbidden");
        }
        const firstSpeakerUserId = exchange.firstSpeakerUserId;
        const secondSpeaker = room.participants.find(
          (participant) => participant.id !== firstSpeakerUserId,
        );
        if (
          room.participants.length !== 2 ||
          !room.participants.some(
            (participant) => participant.id === firstSpeakerUserId,
          ) ||
          !secondSpeaker
        ) {
          throw new ApplicationError("internal_failure");
        }
        const secondSpeakerUserId = secondSpeaker.id;
        const currentStep = exchange.currentStep as PerspectiveExchangeStep;

        const currentTime = now();
        const operationId = createId();
        const nextStateVersion = exchange.stateVersion + 1;
        let nextStatus: "active" | "left" | "completed" = "active";
        let nextStep: PerspectiveExchangeStep | null = currentStep;
        let nextTurnUserId: string | null = exchange.currentTurnUserId;
        let resolutionKind:
          "step_advanced" | "correction_requested" | "left" | "completed" =
          "step_advanced";
        let entry:
          | Readonly<{
              id: string;
              phase: "first" | "second";
              entryType:
                | "perspective"
                | "restatement"
                | "correction_request"
                | "review_resolution";
              exactText: string | null;
              reviewOutcome: PerspectiveExchangeReviewOutcome | null;
              subjectUserId: string;
              supersedesEntryId: string | null;
            }>
          | undefined;

        if (input.action === "leave") {
          nextStatus = "left";
          nextStep = null;
          nextTurnUserId = null;
          resolutionKind = "left";
        } else if (
          input.action === "submit_perspective" &&
          isPerspectiveExchangeTextStep(currentStep) &&
          (currentStep === "first_perspective" ||
            currentStep === "second_perspective")
        ) {
          const phase = currentStep.startsWith("first") ? "first" : "second";
          const next = nextTextStep(
            currentStep,
            firstSpeakerUserId,
            secondSpeakerUserId,
          );
          nextStep = next.step;
          nextTurnUserId = next.currentTurnUserId;
          entry = {
            id: createId(),
            phase,
            entryType: "perspective",
            exactText: input.exactText,
            reviewOutcome: null,
            subjectUserId:
              phase === "first" ? secondSpeakerUserId : firstSpeakerUserId,
            supersedesEntryId: null,
          };
        } else if (
          input.action === "submit_restatement" &&
          isPerspectiveExchangeTextStep(currentStep) &&
          [
            "first_restatement",
            "first_restatement_correction",
            "second_restatement",
            "second_restatement_correction",
          ].includes(currentStep)
        ) {
          const phase = currentStep.startsWith("first") ? "first" : "second";
          const correcting = currentStep.endsWith("correction");
          const [latestRestatement] = correcting
            ? await transaction
                .select({ id: perspectiveExchangeEntries.id })
                .from(perspectiveExchangeEntries)
                .where(
                  and(
                    eq(perspectiveExchangeEntries.moduleId, moduleId),
                    eq(
                      perspectiveExchangeEntries.proposalVersion,
                      exchange.proposalVersion,
                    ),
                    eq(perspectiveExchangeEntries.phase, phase),
                    eq(perspectiveExchangeEntries.entryType, "restatement"),
                    eq(
                      perspectiveExchangeEntries.fixtureNamespace,
                      options.fixtureNamespace,
                    ),
                  ),
                )
                .orderBy(desc(perspectiveExchangeEntries.stateVersion))
                .limit(1)
            : [];
          if (correcting && !latestRestatement) {
            throw new ApplicationError("internal_failure");
          }
          const next = nextTextStep(
            currentStep,
            firstSpeakerUserId,
            secondSpeakerUserId,
          );
          nextStep = next.step;
          nextTurnUserId = next.currentTurnUserId;
          entry = {
            id: createId(),
            phase,
            entryType: "restatement",
            exactText: input.exactText,
            reviewOutcome: null,
            subjectUserId:
              phase === "first" ? firstSpeakerUserId : secondSpeakerUserId,
            supersedesEntryId: latestRestatement?.id ?? null,
          };
        } else if (
          input.action === "review_restatement" &&
          isPerspectiveExchangeReviewStep(currentStep)
        ) {
          const phase = currentStep === "first_review" ? "first" : "second";
          const next = nextReviewStep(
            currentStep,
            input.outcome,
            firstSpeakerUserId,
            secondSpeakerUserId,
          );
          nextStatus = next.status;
          nextStep = next.step;
          nextTurnUserId = next.currentTurnUserId;
          resolutionKind =
            input.outcome === "correction_requested"
              ? "correction_requested"
              : next.status === "completed"
                ? "completed"
                : "step_advanced";
          entry = {
            id: createId(),
            phase,
            entryType:
              input.outcome === "correction_requested"
                ? "correction_request"
                : "review_resolution",
            exactText:
              input.outcome === "correction_requested"
                ? input.correctionText
                : null,
            reviewOutcome: input.outcome,
            subjectUserId:
              phase === "first" ? secondSpeakerUserId : firstSpeakerUserId,
            supersedesEntryId: null,
          };
        } else {
          throw new ApplicationError("invalid_transition", {
            currentVersion: exchange.stateVersion,
            currentState: currentStep,
          });
        }

        await transaction.insert(operationReceipts).values({
          id: operationId,
          actorUserId,
          commandType: actionCommand,
          idempotencyKey: input.idempotencyKey,
          requestFingerprint,
          targetId: moduleId,
          resultingVersion: nextStateVersion,
          committedAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        });
        const updated = await transaction
          .update(protocolModules)
          .set({
            stateVersion: nextStateVersion,
            status: nextStatus,
            currentStep: nextStep,
            currentTurnUserId: nextTurnUserId,
            updatedAt: currentTime,
          })
          .where(
            and(
              eq(protocolModules.id, moduleId),
              eq(protocolModules.stateVersion, exchange.stateVersion),
              eq(protocolModules.status, "active"),
              eq(protocolModules.fixtureNamespace, options.fixtureNamespace),
            ),
          )
          .returning({ id: protocolModules.id });
        if (updated.length !== 1) {
          throw new ApplicationError("stale_version", {
            currentVersion: exchange.stateVersion,
            currentState: currentStep,
          });
        }
        await transaction.insert(protocolModuleVersions).values({
          moduleId,
          stateVersion: nextStateVersion,
          caseId,
          proposalVersion: exchange.proposalVersion,
          rulesVersion: exchange.rulesVersion,
          status: nextStatus,
          currentStep: nextStep,
          proposerUserId: exchange.proposerUserId,
          firstSpeakerUserId,
          currentTurnUserId: nextTurnUserId,
          resolutionKind,
          createdByUserId: actorUserId,
          operationId,
          createdAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        });
        if (entry) {
          await transaction.insert(perspectiveExchangeEntries).values({
            ...entry,
            moduleId,
            proposalVersion: exchange.proposalVersion,
            stateVersion: nextStateVersion,
            authorUserId: actorUserId,
            operationId,
            createdAt: currentTime,
            fixtureNamespace: options.fixtureNamespace,
          });
          await transaction
            .update(perspectiveExchangeDrafts)
            .set({
              submittedEntryId: entry.id,
              updatedAt: currentTime,
            })
            .where(
              and(
                eq(perspectiveExchangeDrafts.moduleId, moduleId),
                eq(
                  perspectiveExchangeDrafts.proposalVersion,
                  exchange.proposalVersion,
                ),
                eq(perspectiveExchangeDrafts.ownerUserId, actorUserId),
                eq(perspectiveExchangeDrafts.step, currentStep),
                eq(
                  perspectiveExchangeDrafts.fixtureNamespace,
                  options.fixtureNamespace,
                ),
              ),
            );
        }
        await publishPerspectiveExchangeChangeUsing(transaction, {
          fixtureNamespace: options.fixtureNamespace,
          caseId,
          expectedRoomVersion: room.roomVersion,
          protocolModuleId: moduleId,
          eventId: createId(),
          changedAt: currentTime,
        });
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
            commandType: actionCommand,
            targetId: moduleId,
            resultingVersion: nextStateVersion,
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
        actionCommand,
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

  return { saveDraft, act };
}
