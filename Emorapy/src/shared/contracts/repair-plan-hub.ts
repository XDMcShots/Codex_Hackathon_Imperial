export const repairPlanHubCurrentItemCap = 48;
export const repairPlanHubHistoryPageSize = 24;

export type RepairPlanHubView = "current" | "history";

export type RepairPlanHubNavigation = Readonly<{
  caseId: string;
  roomId: string;
  relationshipId: string;
  neutralTopic: string;
  otherParticipantDisplayName: string;
  roomArchived: boolean;
  planHref: `/cases/${string}/repair-plan`;
  roomHref: `/rooms/${string}`;
}>;

export type RepairPlanHubPlanningState =
  "selecting_privately" | "choice_saved" | "match_ready" | "confirmation_saved";

export type RepairPlanHubPlanningItem = RepairPlanHubNavigation &
  Readonly<{
    kind: "planning";
    roundId: string;
    roundVersion: number;
    state: RepairPlanHubPlanningState;
    statusLabel: string;
    candidateTitle: string | null;
    primaryActionLabel: string;
  }>;

export type RepairPlanHubCurrentPlanState = "active" | "paused_read_only";

export type RepairPlanHubCurrentPlanItem = RepairPlanHubNavigation &
  Readonly<{
    kind: "current_plan";
    planId: string;
    planVersion: number;
    state: RepairPlanHubCurrentPlanState;
    statusLabel: string;
    candidateTitle: string;
    sharedTiming: string | null;
    sharedLocationMode: string | null;
    primaryActionLabel: string;
  }>;

export type RepairPlanHubHistoryState =
  "cancelled" | "superseded" | "read_only_history";

export type RepairPlanHubHistoryItem = RepairPlanHubNavigation &
  Readonly<{
    kind: "history";
    planId: string;
    planVersion: number;
    state: RepairPlanHubHistoryState;
    statusLabel: string;
    candidateTitle: string;
    sharedTiming: string | null;
    sharedLocationMode: string | null;
    primaryActionLabel: "Review record";
  }>;

export type RepairPlanHubCurrentReadModel =
  | Readonly<{
      view: "current";
      status: "available";
      planning: readonly RepairPlanHubPlanningItem[];
      plans: readonly RepairPlanHubCurrentPlanItem[];
    }>
  | Readonly<{
      view: "current";
      status: "unavailable";
      reason: "capacity_exceeded";
    }>;

export type RepairPlanHubHistoryReadModel = Readonly<{
  view: "history";
  status: "available";
  items: readonly RepairPlanHubHistoryItem[];
  olderCursor: string | null;
}>;

export type RepairPlanHubReadModel =
  RepairPlanHubCurrentReadModel | RepairPlanHubHistoryReadModel;
