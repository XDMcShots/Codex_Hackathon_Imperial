import { randomUUID } from "node:crypto";

import { and, asc, eq, gt, sql } from "drizzle-orm";

import type { EmorapyDatabase } from "@/server/data/database";
import {
  relationshipRooms,
  roomDomainEvents,
  sharedLivingMemoryCadenceIntents,
  sharedLivingMemoryCadenceIntentSources,
  sharedLivingMemoryCadenceIntentStates,
  sharedLivingMemoryCadenceStates,
} from "@/server/data/schema";
import { ApplicationError } from "@/shared/contracts/application-error";

import {
  planSharedLivingMemoryCadence,
  sharedLivingMemoryCadencePolicyVersion,
  type SharedLivingMemoryCadenceSkipReason,
} from "./living-memory-shared-cadence-policy";
import {
  hashSharedLivingMemoryCadenceValue,
  loadSharedLivingMemoryCadenceContextUsing,
} from "./living-memory-shared-cadence-context";

type Transaction = Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];
type Options = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  enabled: boolean;
  now?: () => Date;
  createId?: () => string;
}>;

export type SharedLivingMemoryCadenceDecision =
  | Readonly<{ kind: "idle" }>
  | Readonly<{
      kind: "skipped";
      eventId: string;
      eventSequence: number;
      reason:
        | SharedLivingMemoryCadenceSkipReason
        | "event_not_message"
        | "trigger_not_eligible"
        | "relationship_inactive"
        | "memory_authority_missing";
    }>
  | Readonly<{
      kind: "planned";
      eventId: string;
      eventSequence: number;
      intentId: string;
      sourceCount: number;
    }>;

async function advanceWatermarkUsing(
  transaction: Transaction,
  input: Readonly<{
    fixtureNamespace: string;
    roomId: string;
    eventId: string;
    eventSequence: number;
    decisionReason: string;
    currentVersion: number;
    updatedAt: Date;
  }>,
) {
  await transaction
    .update(sharedLivingMemoryCadenceStates)
    .set({
      lastEvaluatedEventSequence: input.eventSequence,
      lastEvaluatedEventId: input.eventId,
      lastDecisionReason: input.decisionReason,
      version: input.currentVersion + 1,
      updatedAt: input.updatedAt,
    })
    .where(
      and(
        eq(
          sharedLivingMemoryCadenceStates.fixtureNamespace,
          input.fixtureNamespace,
        ),
        eq(sharedLivingMemoryCadenceStates.roomId, input.roomId),
        eq(sharedLivingMemoryCadenceStates.version, input.currentVersion),
      ),
    );
}

export function createLivingMemorySharedCadenceService(options: Options) {
  const now = options.now ?? (() => new Date());
  const createId = options.createId ?? randomUUID;

  async function considerNextRoomEvent(
    roomId: string,
  ): Promise<SharedLivingMemoryCadenceDecision> {
    if (!options.enabled) throw new ApplicationError("forbidden");
    return options.database.transaction(async (transaction) => {
      const [roomIdentity] = await transaction
        .select({
          caseId: relationshipRooms.caseId,
          relationshipId: relationshipRooms.relationshipId,
        })
        .from(relationshipRooms)
        .where(
          and(
            eq(relationshipRooms.fixtureNamespace, options.fixtureNamespace),
            eq(relationshipRooms.id, roomId),
          ),
        )
        .limit(1);
      if (!roomIdentity) throw new ApplicationError("not_found");

      await transaction.execute(sql`
        select id from relationships
        where fixture_namespace = ${options.fixtureNamespace}
          and id = ${roomIdentity.relationshipId}
        for update
      `);
      await transaction
        .insert(sharedLivingMemoryCadenceStates)
        .values({
          roomId,
          caseId: roomIdentity.caseId,
          relationshipId: roomIdentity.relationshipId,
          updatedAt: now(),
          fixtureNamespace: options.fixtureNamespace,
        })
        .onConflictDoNothing();
      await transaction.execute(sql`
        select room_id from shared_living_memory_cadence_states
        where fixture_namespace = ${options.fixtureNamespace}
          and room_id = ${roomId}
        for update
      `);
      const [state] = await transaction
        .select()
        .from(sharedLivingMemoryCadenceStates)
        .where(
          and(
            eq(
              sharedLivingMemoryCadenceStates.fixtureNamespace,
              options.fixtureNamespace,
            ),
            eq(sharedLivingMemoryCadenceStates.roomId, roomId),
          ),
        )
        .limit(1);
      if (!state) throw new ApplicationError("internal_failure");

      const [event] = await transaction
        .select({
          id: roomDomainEvents.id,
          type: roomDomainEvents.eventType,
          sequence: roomDomainEvents.eventSequence,
          messageId: roomDomainEvents.messageId,
        })
        .from(roomDomainEvents)
        .where(
          and(
            eq(roomDomainEvents.fixtureNamespace, options.fixtureNamespace),
            eq(roomDomainEvents.roomId, roomId),
            gt(
              roomDomainEvents.eventSequence,
              state.lastEvaluatedEventSequence,
            ),
          ),
        )
        .orderBy(asc(roomDomainEvents.eventSequence), asc(roomDomainEvents.id))
        .limit(1);
      if (!event?.sequence) return { kind: "idle" };
      const evaluatedAt = now();
      const skip = async (
        reason: Extract<
          SharedLivingMemoryCadenceDecision,
          { kind: "skipped" }
        >["reason"],
      ): Promise<SharedLivingMemoryCadenceDecision> => {
        await advanceWatermarkUsing(transaction, {
          fixtureNamespace: options.fixtureNamespace,
          roomId,
          eventId: event.id,
          eventSequence: event.sequence!,
          decisionReason: reason,
          currentVersion: state.version,
          updatedAt: evaluatedAt,
        });
        return {
          kind: "skipped",
          eventId: event.id,
          eventSequence: event.sequence!,
          reason,
        };
      };
      if (event.type !== "room_message.saved" || !event.messageId) {
        return skip("event_not_message");
      }

      const context = await loadSharedLivingMemoryCadenceContextUsing(
        transaction,
        {
          fixtureNamespace: options.fixtureNamespace,
          roomId,
          caseId: roomIdentity.caseId,
          relationshipId: roomIdentity.relationshipId,
          triggerMessageId: event.messageId,
          evaluatedAt,
        },
      );
      if (context.kind === "skip") return skip(context.reason);
      const plan = planSharedLivingMemoryCadence({
        now: evaluatedAt,
        hasPendingIntent: context.hasLiveIntent,
        hasOpenProposal: context.hasOpenProposal,
        lastAdmittedAt: context.latestIntent?.createdAt ?? null,
        admissionsToday: context.admissionsToday,
        participantUserIds: context.participantUserIds,
        contiguousEligibleSources: context.contiguousEligibleSources,
      });
      if (plan.kind === "skip") return skip(plan.reason);

      const intentId = createId();
      const participantSetDigest = hashSharedLivingMemoryCadenceValue(
        context.participants.map((participant) => ({
          userId: participant.userId,
          version: participant.version,
        })),
      );
      const memoryAuthoritySetDigest = hashSharedLivingMemoryCadenceValue(
        context.participantUserIds.map((participantId) => ({
          userId: participantId,
          version: context.authorityByUser.get(participantId)!.version,
        })),
      );
      const inputManifestHash = hashSharedLivingMemoryCadenceValue({
        policyVersion: sharedLivingMemoryCadencePolicyVersion,
        relationshipId: roomIdentity.relationshipId,
        relationshipVersion: context.relationshipVersion,
        caseId: roomIdentity.caseId,
        roomId,
        triggerEventId: event.id,
        triggerEventSequence: event.sequence,
        sources: plan.sources.map((source) => ({
          id: source.id,
          version: source.version,
          sequence: source.sequence,
          authorUserId: source.authorUserId,
          sourceAuthorFutureUseVersion: source.sourceAuthorFutureUseVersion,
          contentHash: source.contentHash,
        })),
      });
      const checkpoint = plan.sources.at(-1)!;
      await transaction.insert(sharedLivingMemoryCadenceIntents).values({
        id: intentId,
        relationshipId: roomIdentity.relationshipId,
        caseId: roomIdentity.caseId,
        roomId,
        triggerEventId: event.id,
        triggerEventSequence: event.sequence,
        checkpointMessageId: checkpoint.id,
        checkpointMessageVersion: checkpoint.version,
        checkpointMessageSequence: checkpoint.sequence,
        relationshipVersion: context.relationshipVersion,
        participantSetDigest,
        memoryAuthoritySetDigest,
        policyVersion: sharedLivingMemoryCadencePolicyVersion,
        inputManifestHash,
        createdAt: evaluatedAt,
        fixtureNamespace: options.fixtureNamespace,
      });
      await transaction.insert(sharedLivingMemoryCadenceIntentSources).values(
        plan.sources.map((source, ordinal) => ({
          intentId,
          ordinal,
          messageId: source.id,
          messageVersion: source.version,
          messageSequence: source.sequence,
          sourceUserId: source.authorUserId,
          sourceAuthorFutureUseVersion: source.sourceAuthorFutureUseVersion,
          contentHash: source.contentHash,
          fixtureNamespace: options.fixtureNamespace,
        })),
      );
      await transaction.insert(sharedLivingMemoryCadenceIntentStates).values({
        intentId,
        updatedAt: evaluatedAt,
        fixtureNamespace: options.fixtureNamespace,
      });
      await advanceWatermarkUsing(transaction, {
        fixtureNamespace: options.fixtureNamespace,
        roomId,
        eventId: event.id,
        eventSequence: event.sequence,
        decisionReason: "planned",
        currentVersion: state.version,
        updatedAt: evaluatedAt,
      });
      return {
        kind: "planned",
        eventId: event.id,
        eventSequence: event.sequence,
        intentId,
        sourceCount: plan.sources.length,
      };
    });
  }

  return { considerNextRoomEvent };
}
