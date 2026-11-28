import {
  and,
  desc,
  eq,
  gt,
  inArray,
  isNull,
  lt,
  lte,
  ne,
  or,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import type { EmorapyDatabase } from "@/server/data/database";
import {
  activityConfirmations,
  activityPreferences,
  activityRounds,
  repairPlans,
  repairPlanVersions,
} from "@/server/data/schema/activity";
import { caseParticipants, repairCases } from "@/server/data/schema/case";
import { users } from "@/server/data/schema/identity";
import {
  relationshipParticipants,
  relationships,
} from "@/server/data/schema/relationship";
import {
  relationshipRoomPreferences,
  relationshipRooms,
} from "@/server/data/schema/relationship-room";
import {
  activityCatalogVersion,
  findActivityCandidate,
} from "@/server/domain/room/activity-catalog";
import { repairPlanActivityCandidateSchema } from "@/server/domain/room/repair-plan-design-parsers";
import { resolveRoomCapabilities } from "@/server/domain/room/room-capability-resolver";
import {
  decodeRepairPlanHistoryCursor,
  encodeRepairPlanHistoryCursor,
} from "@/server/domain/room/repair-plan-hub-cursor";
import { ApplicationError } from "@/shared/contracts/application-error";
import {
  repairPlanHubCurrentItemCap,
  repairPlanHubHistoryPageSize,
  type RepairPlanHubCurrentPlanItem,
  type RepairPlanHubCurrentReadModel,
  type RepairPlanHubHistoryItem,
  type RepairPlanHubHistoryReadModel,
  type RepairPlanHubPlanningItem,
} from "@/shared/contracts/repair-plan-hub";

type Options = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  cursorSecret: string;
  now?: () => Date;
}>;

const otherRelationshipParticipant = alias(
  relationshipParticipants,
  "repair_plan_hub_other_relationship_participant",
);
const otherParticipant = alias(users, "repair_plan_hub_other_participant");

const currentOrderAt = sql<Date>`case
  when ${repairPlans.id} is not null then greatest(
    ${repairPlans.updatedAt},
    case when ${repairCases.status} = 'paused' then ${repairCases.updatedAt} else ${repairPlans.updatedAt} end,
    case when ${relationships.status} = 'paused' then ${relationships.updatedAt} else ${repairPlans.updatedAt} end
  )
  when ${activityRounds.status} = 'awaiting_confirmation' then greatest(
    ${activityRounds.updatedAt},
    coalesce(${activityConfirmations.createdAt}, ${activityRounds.updatedAt})
  )
  else coalesce(${activityPreferences.createdAt}, ${activityRounds.createdAt})
end`;

const historyTransitionAt = sql<Date>`case
  when ${repairPlans.currentStatus} in ('cancelled', 'superseded_for_replacement') then ${repairPlanVersions.createdAt}
  else coalesce(${repairCases.closedAt}, ${repairCases.updatedAt})
end`;

function navigationFor(row: {
  caseId: string;
  roomId: string;
  relationshipId: string;
  neutralTopic: string;
  otherParticipantDisplayName: string;
  archivedAt: Date | null;
}) {
  return {
    caseId: row.caseId,
    roomId: row.roomId,
    relationshipId: row.relationshipId,
    neutralTopic: row.neutralTopic,
    otherParticipantDisplayName: row.otherParticipantDisplayName,
    roomArchived: row.archivedAt !== null,
    planHref: `/cases/${row.caseId}/repair-plan`,
    roomHref: `/rooms/${row.roomId}`,
  } as const;
}

function capabilitiesFor(row: {
  roomId: string;
  caseId: string;
  relationshipId: string;
  relationshipStatus: "linked" | "paused" | "unlinked";
  actorAccessEndedAt: Date | null;
  caseStatus:
    | "private_draft"
    | "awaiting_partner"
    | "partner_preparing"
    | "room_ready"
    | "room_active"
    | "paused"
    | "safety_hold"
    | "declined"
    | "expired"
    | "withdrawn"
    | "closed";
  actorParticipantStatus:
    | "invited"
    | "joined"
    | "preparing"
    | "ready"
    | "paused"
    | "declined"
    | "withdrawn"
    | "complete";
  messageSequence: number;
  eventSequence: number;
}) {
  return resolveRoomCapabilities({
    roomId: row.roomId,
    caseId: row.caseId,
    relationshipId: row.relationshipId,
    relationshipStatus: row.relationshipStatus,
    actorAccessEnded: row.actorAccessEndedAt !== null,
    caseStatus: row.caseStatus,
    actorParticipantStatus: row.actorParticipantStatus,
    effectiveCharterMode: null,
    pendingCharter: false,
    sharedActivityOccurred: row.messageSequence > 0 || row.eventSequence > 0,
  });
}

function assertKnownCandidate(
  candidateId: string,
  candidateSnapshot?: unknown,
) {
  const parsedSnapshot = candidateSnapshot
    ? repairPlanActivityCandidateSchema.safeParse(candidateSnapshot)
    : null;
  if (parsedSnapshot && !parsedSnapshot.success) {
    throw new ApplicationError("internal_failure");
  }
  const candidate = parsedSnapshot?.data ?? findActivityCandidate(candidateId);
  if (!candidate) throw new ApplicationError("internal_failure");
  return candidate;
}

function toIsoDate(value: string) {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw new ApplicationError("internal_failure");
  }
  return parsed;
}

export function createRepairPlanHubService(options: Options) {
  const now = options.now ?? (() => new Date());

  async function getCurrent(
    actorUserId: string,
  ): Promise<RepairPlanHubCurrentReadModel> {
    return options.database.transaction(async (transaction) => {
      const rows = await transaction
        .select({
          caseId: repairCases.id,
          caseStatus: repairCases.status,
          neutralTopic: repairCases.neutralTopic,
          relationshipId: relationships.id,
          relationshipStatus: relationships.status,
          actorAccessEndedAt: relationshipParticipants.accessEndedAt,
          actorParticipantStatus: caseParticipants.status,
          roomId: relationshipRooms.id,
          messageSequence: relationshipRooms.messageSequence,
          eventSequence: relationshipRooms.eventSequence,
          archivedAt: relationshipRoomPreferences.archivedAt,
          otherParticipantDisplayName: otherParticipant.displayName,
          roundId: activityRounds.id,
          roundVersion: activityRounds.version,
          roundCatalogVersion: activityRounds.catalogVersion,
          roundCandidateIds: activityRounds.candidateIds,
          roundStatus: activityRounds.status,
          matchedCandidateId: activityRounds.matchedCandidateId,
          actorPreferenceId: activityPreferences.id,
          actorConfirmationId: activityConfirmations.id,
          planId: repairPlans.id,
          planVersion: repairPlanVersions.version,
          planStatus: repairPlans.currentStatus,
          planVersionStatus: repairPlanVersions.status,
          planRoundVersion: repairPlanVersions.roundVersion,
          planCatalogVersion: repairPlanVersions.catalogVersion,
          planCandidateId: repairPlanVersions.candidateId,
          planCandidateSnapshot: repairPlanVersions.candidateSnapshot,
          planDesignSessionId: repairPlanVersions.designSessionId,
          planDesignDraftVersion: repairPlanVersions.designDraftVersion,
          sharedTiming: repairPlanVersions.sharedTiming,
          sharedLocationMode: repairPlanVersions.sharedLocationMode,
        })
        .from(caseParticipants)
        .innerJoin(
          repairCases,
          and(
            eq(repairCases.id, caseParticipants.caseId),
            eq(repairCases.fixtureNamespace, options.fixtureNamespace),
          ),
        )
        .innerJoin(
          relationships,
          and(
            eq(relationships.id, repairCases.relationshipId),
            eq(relationships.fixtureNamespace, options.fixtureNamespace),
          ),
        )
        .innerJoin(
          relationshipParticipants,
          and(
            eq(
              relationshipParticipants.relationshipId,
              repairCases.relationshipId,
            ),
            eq(relationshipParticipants.userId, actorUserId),
            eq(
              relationshipParticipants.fixtureNamespace,
              options.fixtureNamespace,
            ),
          ),
        )
        .innerJoin(
          otherRelationshipParticipant,
          and(
            eq(
              otherRelationshipParticipant.relationshipId,
              repairCases.relationshipId,
            ),
            ne(otherRelationshipParticipant.userId, actorUserId),
            eq(
              otherRelationshipParticipant.fixtureNamespace,
              options.fixtureNamespace,
            ),
          ),
        )
        .innerJoin(
          otherParticipant,
          and(
            eq(otherParticipant.id, otherRelationshipParticipant.userId),
            eq(otherParticipant.fixtureNamespace, options.fixtureNamespace),
          ),
        )
        .innerJoin(
          relationshipRooms,
          and(
            eq(relationshipRooms.caseId, repairCases.id),
            eq(relationshipRooms.fixtureNamespace, options.fixtureNamespace),
          ),
        )
        .leftJoin(
          activityRounds,
          and(
            eq(activityRounds.caseId, repairCases.id),
            eq(activityRounds.fixtureNamespace, options.fixtureNamespace),
          ),
        )
        .leftJoin(
          activityPreferences,
          and(
            eq(activityPreferences.roundId, activityRounds.id),
            eq(activityPreferences.participantUserId, actorUserId),
            isNull(activityPreferences.supersededAt),
            eq(activityPreferences.fixtureNamespace, options.fixtureNamespace),
          ),
        )
        .leftJoin(
          activityConfirmations,
          and(
            eq(activityConfirmations.roundId, activityRounds.id),
            eq(activityConfirmations.participantUserId, actorUserId),
            eq(
              activityConfirmations.fixtureNamespace,
              options.fixtureNamespace,
            ),
          ),
        )
        .leftJoin(
          repairPlans,
          and(
            eq(repairPlans.caseId, repairCases.id),
            eq(repairPlans.currentStatus, "active"),
            eq(repairPlans.fixtureNamespace, options.fixtureNamespace),
          ),
        )
        .leftJoin(
          repairPlanVersions,
          and(
            eq(repairPlanVersions.planId, repairPlans.id),
            eq(repairPlanVersions.version, repairPlans.currentVersion),
            eq(repairPlanVersions.caseId, repairCases.id),
            eq(repairPlanVersions.fixtureNamespace, options.fixtureNamespace),
          ),
        )
        .leftJoin(
          relationshipRoomPreferences,
          and(
            eq(relationshipRoomPreferences.roomId, relationshipRooms.id),
            eq(relationshipRoomPreferences.userId, actorUserId),
            eq(
              relationshipRoomPreferences.fixtureNamespace,
              options.fixtureNamespace,
            ),
          ),
        )
        .where(
          and(
            eq(caseParticipants.userId, actorUserId),
            eq(caseParticipants.fixtureNamespace, options.fixtureNamespace),
            inArray(caseParticipants.status, ["ready", "paused"]),
            isNull(relationshipParticipants.accessEndedAt),
            inArray(relationships.status, ["linked", "paused"]),
            inArray(repairCases.status, ["room_active", "paused"]),
            or(
              inArray(activityRounds.status, ["open", "awaiting_confirmation"]),
              eq(repairPlans.currentStatus, "active"),
            ),
          ),
        )
        .orderBy(desc(currentOrderAt), desc(repairCases.id))
        .limit(repairPlanHubCurrentItemCap + 1);

      if (rows.length > repairPlanHubCurrentItemCap) {
        return {
          view: "current",
          status: "unavailable",
          reason: "capacity_exceeded",
        };
      }

      const planning: RepairPlanHubPlanningItem[] = [];
      const plans: RepairPlanHubCurrentPlanItem[] = [];
      const seenCases = new Set<string>();

      for (const row of rows) {
        if (seenCases.has(row.caseId)) {
          throw new ApplicationError("internal_failure");
        }
        seenCases.add(row.caseId);
        const capabilities = capabilitiesFor(row);
        if (
          !capabilities.discover.allowed ||
          capabilities.history.visibility !== "full"
        ) {
          throw new ApplicationError("internal_failure");
        }
        const navigation = navigationFor(row);
        if (row.planId) {
          if (
            !row.planVersion ||
            row.planStatus !== "active" ||
            row.planVersionStatus !== "active" ||
            !row.planCandidateId ||
            (row.planDesignSessionId
              ? !row.planDesignDraftVersion ||
                row.planCatalogVersion !== null ||
                !row.planCandidateSnapshot
              : !row.roundId ||
                row.planRoundVersion !== row.roundVersion ||
                row.planCatalogVersion !== row.roundCatalogVersion ||
                row.matchedCandidateId !== row.planCandidateId ||
                !Array.isArray(row.roundCandidateIds) ||
                !row.roundCandidateIds.includes(row.planCandidateId))
          ) {
            throw new ApplicationError("internal_failure");
          }
          const candidate = assertKnownCandidate(
            row.planCandidateId,
            row.planCandidateSnapshot,
          );
          const paused = !capabilities.writeHumanMessage.allowed;
          plans.push({
            ...navigation,
            kind: "current_plan",
            planId: row.planId,
            planVersion: row.planVersion,
            state: paused ? "paused_read_only" : "active",
            statusLabel: paused ? "Paused — read-only for now" : "Active plan",
            candidateTitle: candidate.title,
            sharedTiming: row.sharedTiming,
            sharedLocationMode: row.sharedLocationMode,
            primaryActionLabel: paused ? "Review Plan" : "Open Repair Plan",
          });
          continue;
        }

        if (row.planId || row.planVersion || row.planStatus) {
          throw new ApplicationError("internal_failure");
        }
        if (
          !row.roundId ||
          !row.roundVersion ||
          row.roundCatalogVersion !== activityCatalogVersion ||
          !Array.isArray(row.roundCandidateIds) ||
          (row.roundStatus !== "open" &&
            row.roundStatus !== "awaiting_confirmation")
        ) {
          throw new ApplicationError("internal_failure");
        }
        const candidate = row.matchedCandidateId
          ? assertKnownCandidate(row.matchedCandidateId)
          : null;
        if (
          row.matchedCandidateId &&
          !row.roundCandidateIds.includes(row.matchedCandidateId)
        ) {
          throw new ApplicationError("internal_failure");
        }
        if (row.roundStatus === "open" && candidate) {
          throw new ApplicationError("internal_failure");
        }
        if (row.roundStatus === "awaiting_confirmation" && !candidate) {
          throw new ApplicationError("internal_failure");
        }
        const state =
          row.roundStatus === "open"
            ? row.actorPreferenceId
              ? "choice_saved"
              : "selecting_privately"
            : row.actorConfirmationId
              ? "confirmation_saved"
              : "match_ready";
        const presentation = {
          selecting_privately: {
            statusLabel: "Choose privately when you are ready",
            primaryActionLabel: "Review options",
          },
          choice_saved: {
            statusLabel: "Your choice is saved",
            primaryActionLabel: "View or change your choice",
          },
          match_ready: {
            statusLabel: "An exact match is ready for your confirmation",
            primaryActionLabel: "Review and confirm",
          },
          confirmation_saved: {
            statusLabel: "Your confirmation is saved",
            primaryActionLabel: "Review your confirmation",
          },
        } as const;
        planning.push({
          ...navigation,
          kind: "planning",
          roundId: row.roundId,
          roundVersion: row.roundVersion,
          state,
          statusLabel: presentation[state].statusLabel,
          candidateTitle: candidate?.title ?? null,
          primaryActionLabel: presentation[state].primaryActionLabel,
        });
      }

      return { view: "current", status: "available", planning, plans };
    });
  }

  function selectHistoryRows(
    database: Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0],
    actorUserId: string,
    asOf: Date,
    boundary: Readonly<{
      transitionAt: Date;
      caseId: string;
      planId: string;
    }> | null,
    exactBoundary: boolean,
  ) {
    const boundaryPredicate = boundary
      ? exactBoundary
        ? and(
            eq(repairCases.id, boundary.caseId),
            eq(repairPlans.id, boundary.planId),
            eq(historyTransitionAt, boundary.transitionAt),
          )
        : or(
            lt(historyTransitionAt, boundary.transitionAt),
            and(
              eq(historyTransitionAt, boundary.transitionAt),
              lt(repairCases.id, boundary.caseId),
            ),
            and(
              eq(historyTransitionAt, boundary.transitionAt),
              eq(repairCases.id, boundary.caseId),
              lt(repairPlans.id, boundary.planId),
            ),
          )
      : undefined;

    return database
      .select({
        caseId: repairCases.id,
        caseStatus: repairCases.status,
        neutralTopic: repairCases.neutralTopic,
        relationshipId: relationships.id,
        relationshipStatus: relationships.status,
        actorAccessEndedAt: relationshipParticipants.accessEndedAt,
        actorParticipantStatus: caseParticipants.status,
        roomId: relationshipRooms.id,
        messageSequence: relationshipRooms.messageSequence,
        eventSequence: relationshipRooms.eventSequence,
        archivedAt: relationshipRoomPreferences.archivedAt,
        otherParticipantDisplayName: otherParticipant.displayName,
        planId: repairPlans.id,
        planVersion: repairPlanVersions.version,
        planStatus: repairPlans.currentStatus,
        planVersionStatus: repairPlanVersions.status,
        planCandidateId: repairPlanVersions.candidateId,
        planCandidateSnapshot: repairPlanVersions.candidateSnapshot,
        sharedTiming: repairPlanVersions.sharedTiming,
        sharedLocationMode: repairPlanVersions.sharedLocationMode,
        transitionAt: sql<string>`${historyTransitionAt}::text`,
      })
      .from(caseParticipants)
      .innerJoin(
        repairCases,
        and(
          eq(repairCases.id, caseParticipants.caseId),
          eq(repairCases.fixtureNamespace, options.fixtureNamespace),
        ),
      )
      .innerJoin(
        relationships,
        and(
          eq(relationships.id, repairCases.relationshipId),
          eq(relationships.fixtureNamespace, options.fixtureNamespace),
        ),
      )
      .innerJoin(
        relationshipParticipants,
        and(
          eq(
            relationshipParticipants.relationshipId,
            repairCases.relationshipId,
          ),
          eq(relationshipParticipants.userId, actorUserId),
          eq(
            relationshipParticipants.fixtureNamespace,
            options.fixtureNamespace,
          ),
        ),
      )
      .innerJoin(
        otherRelationshipParticipant,
        and(
          eq(
            otherRelationshipParticipant.relationshipId,
            repairCases.relationshipId,
          ),
          ne(otherRelationshipParticipant.userId, actorUserId),
          eq(
            otherRelationshipParticipant.fixtureNamespace,
            options.fixtureNamespace,
          ),
        ),
      )
      .innerJoin(
        otherParticipant,
        and(
          eq(otherParticipant.id, otherRelationshipParticipant.userId),
          eq(otherParticipant.fixtureNamespace, options.fixtureNamespace),
        ),
      )
      .innerJoin(
        relationshipRooms,
        and(
          eq(relationshipRooms.caseId, repairCases.id),
          eq(relationshipRooms.fixtureNamespace, options.fixtureNamespace),
        ),
      )
      .innerJoin(
        repairPlans,
        and(
          eq(repairPlans.caseId, repairCases.id),
          eq(repairPlans.fixtureNamespace, options.fixtureNamespace),
        ),
      )
      .innerJoin(
        repairPlanVersions,
        and(
          eq(repairPlanVersions.planId, repairPlans.id),
          eq(repairPlanVersions.version, repairPlans.currentVersion),
          eq(repairPlanVersions.caseId, repairCases.id),
          eq(repairPlanVersions.fixtureNamespace, options.fixtureNamespace),
        ),
      )
      .leftJoin(
        relationshipRoomPreferences,
        and(
          eq(relationshipRoomPreferences.roomId, relationshipRooms.id),
          eq(relationshipRoomPreferences.userId, actorUserId),
          eq(
            relationshipRoomPreferences.fixtureNamespace,
            options.fixtureNamespace,
          ),
        ),
      )
      .where(
        and(
          eq(caseParticipants.userId, actorUserId),
          eq(caseParticipants.fixtureNamespace, options.fixtureNamespace),
          inArray(caseParticipants.status, ["ready", "paused", "complete"]),
          isNull(relationshipParticipants.accessEndedAt),
          inArray(relationships.status, ["linked", "paused"]),
          inArray(repairCases.status, [
            "room_active",
            "paused",
            "withdrawn",
            "closed",
          ]),
          gt(relationshipRooms.eventSequence, 0),
          or(
            inArray(repairPlans.currentStatus, [
              "cancelled",
              "superseded_for_replacement",
            ]),
            and(
              eq(repairPlans.currentStatus, "active"),
              or(
                inArray(repairCases.status, ["withdrawn", "closed"]),
                eq(caseParticipants.status, "complete"),
              ),
            ),
          ),
          lte(historyTransitionAt, asOf),
          boundaryPredicate,
        ),
      )
      .orderBy(
        desc(historyTransitionAt),
        desc(repairCases.id),
        desc(repairPlans.id),
      )
      .limit(exactBoundary ? 1 : repairPlanHubHistoryPageSize + 1);
  }

  async function getHistory(
    actorUserId: string,
    cursor?: string,
  ): Promise<RepairPlanHubHistoryReadModel> {
    return options.database.transaction(async (transaction) => {
      const position = cursor
        ? decodeRepairPlanHistoryCursor(
            options.cursorSecret,
            actorUserId,
            cursor,
          )
        : null;
      const asOf = position ? toIsoDate(position.asOf) : now();
      const boundary = position
        ? {
            transitionAt: toIsoDate(position.boundaryTransitionAt),
            caseId: position.boundaryCaseId,
            planId: position.boundaryPlanId,
          }
        : null;

      if (boundary) {
        const boundaryRows = await selectHistoryRows(
          transaction,
          actorUserId,
          asOf,
          boundary,
          true,
        );
        if (boundaryRows.length !== 1) {
          throw new ApplicationError("conflict");
        }
      }

      const rows = await selectHistoryRows(
        transaction,
        actorUserId,
        asOf,
        boundary,
        false,
      );
      const visible = rows.slice(0, repairPlanHubHistoryPageSize);
      const items: RepairPlanHubHistoryItem[] = [];

      for (const row of visible) {
        const capabilities = capabilitiesFor(row);
        if (
          !capabilities.discover.allowed ||
          capabilities.history.visibility !== "full" ||
          row.planStatus !== row.planVersionStatus
        ) {
          throw new ApplicationError("internal_failure");
        }
        const candidate = assertKnownCandidate(
          row.planCandidateId,
          row.planCandidateSnapshot,
        );
        const cancelled = row.planStatus === "cancelled";
        const superseded = row.planStatus === "superseded_for_replacement";
        items.push({
          ...navigationFor(row),
          kind: "history",
          planId: row.planId,
          planVersion: row.planVersion,
          state: cancelled
            ? "cancelled"
            : superseded
              ? "superseded"
              : "read_only_history",
          statusLabel: cancelled
            ? "Cancelled"
            : superseded
              ? "Replaced by a newer plan"
              : "Read-only history",
          candidateTitle: candidate.title,
          sharedTiming: row.sharedTiming,
          sharedLocationMode: row.sharedLocationMode,
          primaryActionLabel: "Review record",
        });
      }

      const oldest = visible.at(-1);
      return {
        view: "history",
        status: "available",
        items,
        olderCursor:
          rows.length > repairPlanHubHistoryPageSize && oldest
            ? encodeRepairPlanHistoryCursor(options.cursorSecret, {
                actorUserId,
                asOf: asOf.toISOString(),
                boundaryTransitionAt: toIsoDate(
                  oldest.transitionAt,
                ).toISOString(),
                boundaryCaseId: oldest.caseId,
                boundaryPlanId: oldest.planId,
              })
            : null,
      };
    });
  }

  return { getCurrent, getHistory };
}
