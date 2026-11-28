import type { EmorapyDatabase } from "@/server/data/database";
import { readActivityUsing } from "@/server/domain/room/activity-read-model";
import { readCurrentActivityAgreementSourceUsing } from "@/server/domain/room/activity-source-policy";
import type {
  ActivityRoundReadModel,
  ActivitySourceBasisReadModel,
  RepairPlanSurfaceReadModel,
  RepairPlanSurfaceState,
  RoomParticipantReadModel,
  RoomReadModel,
} from "@/shared/contracts/room";

type RepairPlanDatabase =
  | EmorapyDatabase
  | Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];

type AuthorizedRoomContext = Readonly<{
  caseId: string;
  roomId: string;
  relationshipId: string;
  neutralTopic: string;
  roomVersion: number;
  interaction: "active" | "read_only";
  readOnlyReason: RoomReadModel["readOnlyReason"];
  participants: readonly RoomParticipantReadModel[];
}>;

export function deriveRepairPlanSurfaceState(
  activity: ActivityRoundReadModel | null,
  interaction: AuthorizedRoomContext["interaction"],
): RepairPlanSurfaceState {
  if (interaction === "read_only") return "read_only";
  if (!activity) return "not_started";
  switch (activity.status) {
    case "open":
      return activity.actorPreference
        ? "awaiting_private_resolution"
        : "selecting_privately";
    case "awaiting_confirmation":
      return "awaiting_confirmation";
    case "no_plan":
      return "no_plan";
    case "plan_active":
      return "active";
    case "cancelled":
      return "cancelled";
    case "superseded_for_replacement":
      return "superseded";
  }
}

export async function readRepairPlanSurfaceUsing(
  database: RepairPlanDatabase,
  fixtureNamespace: string,
  actorUserId: string,
  room: AuthorizedRoomContext,
): Promise<RepairPlanSurfaceReadModel> {
  const activity = await readActivityUsing(
    database,
    fixtureNamespace,
    actorUserId,
    room.caseId,
  );
  const availableSource = activity
    ? null
    : await readCurrentActivityAgreementSourceUsing(
        database,
        fixtureNamespace,
        room.caseId,
      );
  const sourceBasis: ActivitySourceBasisReadModel | null = activity
    ? activity.sourceBasis
    : availableSource?.activeAgreementVersion
      ? {
          kind: "active_agreement",
          latestAgreementVersion: availableSource.latestAgreementVersion,
          activeAgreementVersion: availableSource.activeAgreementVersion,
        }
      : availableSource
        ? {
            kind: "unresolved",
            latestAgreementVersion: availableSource.latestAgreementVersion,
          }
        : null;
  const visibleActivity =
    activity && room.interaction === "read_only"
      ? { ...activity, availableActions: [] }
      : activity;

  return {
    ...room,
    state: deriveRepairPlanSurfaceState(visibleActivity, room.interaction),
    activity: visibleActivity,
    sourceBasis,
    startContext:
      room.interaction === "active" && !activity && availableSource
        ? {
            expectedRoomVersion: room.roomVersion,
            expectedCatalogVersion: "activity_catalog_v1",
            expectedLatestAgreementVersion:
              availableSource.latestAgreementVersion,
            expectedActiveAgreementVersion:
              availableSource.activeAgreementVersion,
            expectedUnresolvedId: availableSource.unresolvedId,
          }
        : null,
    roomHref: `/rooms/${room.roomId}#room-composer`,
  };
}
