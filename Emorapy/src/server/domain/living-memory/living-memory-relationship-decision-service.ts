import { randomUUID } from "node:crypto";

import { and, eq } from "drizzle-orm";
import type { z } from "zod";

import type { EmorapyDatabase } from "@/server/data/database";
import {
  livingMemoryRelationshipDecisions,
  livingMemoryRelationshipResolutionDecisions,
  livingMemoryRelationshipResolutions,
  operationReceipts,
} from "@/server/data/schema";
import { ApplicationError } from "@/shared/contracts/application-error";

import {
  livingMemoryReceiptView,
  livingMemoryRequestFingerprint,
  requireLivingMemoryEnabled,
  validateLivingMemoryIdempotencyKey,
  type LivingMemoryDatabase,
} from "./living-memory-command-support";
import type { createLivingMemoryItemService } from "./living-memory-item-service";
import {
  appendLivingMemoryLifecycleVersionUsing,
  appendLivingMemoryPromotionVersionUsing,
  markTargetLivingMemoryProjectionStaleUsing,
} from "./living-memory-persistence";
import { assertRelationshipSupportPatternActivationPolicy } from "./living-memory-policy";
import {
  loadLivingMemoryRelationshipDecisionAuthorityUsing,
  lockLivingMemoryRelationshipDecisionTargetUsing,
} from "./living-memory-relationship-decision-authority";
import { readLivingMemoryRelationshipGovernanceUsing } from "./living-memory-relationship-governance-read-model";
import { livingMemoryRelationshipDecisionRequestSchema } from "./living-memory-request-schemas";

type ItemService = Pick<
  ReturnType<typeof createLivingMemoryItemService>,
  "readInTransaction"
>;

type Options = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  enabled: boolean;
  items: ItemService;
  now?: () => Date;
  createId?: () => string;
}>;

type DecisionInput = z.input<
  typeof livingMemoryRelationshipDecisionRequestSchema
> &
  Readonly<{ idempotencyKey: string }>;

const commandByDecision = {
  accept: "living_memory.relationship.accept",
  decline: "living_memory.relationship.decline",
} as const;

export function createLivingMemoryRelationshipDecisionService(
  options: Options,
) {
  const now = options.now ?? (() => new Date());
  const createId = options.createId ?? randomUUID;

  async function readGovernanceUsing(
    database: LivingMemoryDatabase,
    actorUserId: string,
    itemId: string,
  ) {
    return readLivingMemoryRelationshipGovernanceUsing(database, {
      fixtureNamespace: options.fixtureNamespace,
      actorUserId,
      itemId,
      items: options.items,
    });
  }

  async function replayUsing(
    database: LivingMemoryDatabase,
    actorUserId: string,
    itemId: string,
    commandType: string,
    idempotencyKey: string,
    requestFingerprint: string,
  ) {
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
    if (
      receipt.targetId !== itemId ||
      receipt.requestFingerprint !== requestFingerprint
    ) {
      throw new ApplicationError("duplicate_mismatch");
    }
    return {
      governance: await readGovernanceUsing(database, actorUserId, itemId),
      receipt: livingMemoryReceiptView(receipt, "replayed"),
    };
  }

  async function decide(
    actorUserId: string,
    itemId: string,
    rawInput: DecisionInput,
  ) {
    requireLivingMemoryEnabled(options.enabled);
    validateLivingMemoryIdempotencyKey(rawInput.idempotencyKey);
    const { idempotencyKey, ...request } = rawInput;
    const parsed =
      livingMemoryRelationshipDecisionRequestSchema.safeParse(request);
    if (!parsed.success) throw new ApplicationError("invalid_request");
    const commandType = commandByDecision[parsed.data.decision];
    const requestFingerprint = livingMemoryRequestFingerprint({
      itemId,
      ...parsed.data,
    });
    const replay = await replayUsing(
      options.database,
      actorUserId,
      itemId,
      commandType,
      idempotencyKey,
      requestFingerprint,
    );
    if (replay) return replay;

    return options.database.transaction(async (transaction) => {
      const relationshipId =
        await lockLivingMemoryRelationshipDecisionTargetUsing(transaction, {
          fixtureNamespace: options.fixtureNamespace,
          itemId,
        });
      const transactionReplay = await replayUsing(
        transaction,
        actorUserId,
        itemId,
        commandType,
        idempotencyKey,
        requestFingerprint,
      );
      if (transactionReplay) return transactionReplay;
      const changedAt = now();
      const authority =
        await loadLivingMemoryRelationshipDecisionAuthorityUsing(transaction, {
          fixtureNamespace: options.fixtureNamespace,
          actorUserId,
          itemId,
          relationshipId,
          decision: parsed.data.decision,
          expectedItemVersion: parsed.data.expectedItemVersion,
          expectedRelationshipVersion: parsed.data.expectedRelationshipVersion,
          now: changedAt,
        });
      const {
        relationship,
        participants: activeParticipants,
        actor,
        item,
        versionOrigin,
        atom,
        dependencies: dependencyViews,
        authorityByUser,
        actorAuthority,
      } = authority;

      const previousDecisions = await transaction
        .select()
        .from(livingMemoryRelationshipDecisions)
        .where(
          and(
            eq(
              livingMemoryRelationshipDecisions.fixtureNamespace,
              options.fixtureNamespace,
            ),
            eq(livingMemoryRelationshipDecisions.itemId, item.id),
            eq(
              livingMemoryRelationshipDecisions.itemVersion,
              item.currentVersion,
            ),
          ),
        );
      const exactExisting = previousDecisions.find(
        (decision) =>
          decision.actorUserId === actorUserId &&
          decision.relationshipVersion === relationship.version &&
          decision.participantVersion === actor.version &&
          decision.memoryAuthorityVersion ===
            (parsed.data.decision === "accept"
              ? (actorAuthority?.currentVersion ?? null)
              : null),
      );
      if (exactExisting) throw new ApplicationError("invalid_transition");

      const decisionId = createId();
      const operationId = createId();
      const currentDecision = {
        id: decisionId,
        itemId: item.id,
        itemVersion: item.currentVersion,
        relationshipId,
        actorUserId,
        decision: parsed.data.decision,
        relationshipVersion: relationship.version,
        participantVersion: actor.version,
        memoryAuthorityVersion:
          parsed.data.decision === "accept"
            ? (actorAuthority?.currentVersion ?? null)
            : null,
        contractVersion: parsed.data.contractVersion,
        operationId,
        createdAt: changedAt,
        fixtureNamespace: options.fixtureNamespace,
      } as const;

      const currentParticipantById = new Map(
        activeParticipants.map((participant) => [
          participant.userId,
          participant,
        ]),
      );
      const exactAccepts = [...previousDecisions, currentDecision].filter(
        (decision) => {
          if (
            decision.decision !== "accept" ||
            decision.relationshipVersion !== relationship.version
          ) {
            return false;
          }
          const participant = currentParticipantById.get(decision.actorUserId);
          const authority = authorityByUser.get(decision.actorUserId);
          return (
            participant?.version === decision.participantVersion &&
            authority?.currentState === "granted" &&
            authority.currentVersion === decision.memoryAuthorityVersion
          );
        },
      );
      const resolvesAccepted =
        parsed.data.decision === "accept" &&
        new Set(exactAccepts.map((decision) => decision.actorUserId)).size ===
          2;
      const resolvesDeclined = parsed.data.decision === "decline";
      const resultingVersion =
        resolvesAccepted || resolvesDeclined
          ? item.currentVersion + 1
          : item.currentVersion;

      await transaction.insert(operationReceipts).values({
        id: operationId,
        actorUserId,
        commandType,
        idempotencyKey,
        requestFingerprint,
        targetId: item.id,
        resultingVersion,
        committedAt: changedAt,
        fixtureNamespace: options.fixtureNamespace,
      });
      await transaction
        .insert(livingMemoryRelationshipDecisions)
        .values(currentDecision);

      let resolutionDecisions: readonly Readonly<{
        id: string;
        actorUserId: string;
      }>[] = [];
      if (resolvesAccepted) {
        assertRelationshipSupportPatternActivationPolicy({
          target: {
            scope: "relationship",
            ownerUserId: null,
            subjectUserId: null,
            relationshipId,
          },
          atom,
          dependencies: dependencyViews,
          participantUserIds: activeParticipants.map(
            (participant) => participant.userId,
          ),
          acceptingUserIds: exactAccepts.map(
            (decision) => decision.actorUserId,
          ),
          versionOrigin,
        });
        await appendLivingMemoryPromotionVersionUsing(transaction, {
          fixtureNamespace: options.fixtureNamespace,
          itemId: item.id,
          expectedVersion: item.currentVersion,
          actorUserId,
          operationId,
          changedAt,
        });
        await markTargetLivingMemoryProjectionStaleUsing(transaction, {
          fixtureNamespace: options.fixtureNamespace,
          ownerUserId: null,
          relationshipId,
          operationId,
          changedAt,
        });
        resolutionDecisions = exactAccepts;
      } else if (resolvesDeclined) {
        await appendLivingMemoryLifecycleVersionUsing(transaction, {
          fixtureNamespace: options.fixtureNamespace,
          itemId: item.id,
          actorUserId,
          operationId,
          operation: "reject",
          nextState: "rejected",
          changedAt,
        });
        resolutionDecisions = [currentDecision];
      }

      if (resolvesAccepted || resolvesDeclined) {
        const outcome = resolvesAccepted ? "accepted" : "declined";
        await transaction.insert(livingMemoryRelationshipResolutions).values({
          itemId: item.id,
          proposalVersion: item.currentVersion,
          resultingVersion: item.currentVersion + 1,
          relationshipId,
          outcome,
          operationId,
          resolvedAt: changedAt,
          fixtureNamespace: options.fixtureNamespace,
        });
        await transaction
          .insert(livingMemoryRelationshipResolutionDecisions)
          .values(
            resolutionDecisions.map((decision) => ({
              itemId: item.id,
              proposalVersion: item.currentVersion,
              actorUserId: decision.actorUserId,
              decisionId: decision.id,
              fixtureNamespace: options.fixtureNamespace,
            })),
          );
      }

      const [receipt] = await transaction
        .select()
        .from(operationReceipts)
        .where(eq(operationReceipts.id, operationId))
        .limit(1);
      if (!receipt) throw new ApplicationError("internal_failure");
      return {
        governance: await readGovernanceUsing(
          transaction,
          actorUserId,
          item.id,
        ),
        receipt: livingMemoryReceiptView(receipt, "created"),
      };
    });
  }

  return {
    decide,
    read: readGovernanceUsing.bind(null, options.database),
  };
}
