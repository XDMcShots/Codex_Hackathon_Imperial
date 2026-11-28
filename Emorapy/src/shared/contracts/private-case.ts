export type PrivateCaseReadiness = "drafting" | "ready_for_structure";

export type PrivateCaseReadModel = Readonly<{
  id: string;
  relationshipId: string;
  caseRole: "creator" | "partner";
  version: number;
  status:
    | "private_draft"
    | "awaiting_partner"
    | "partner_preparing"
    | "room_ready"
    | "room_active"
    | "discarded";
  privateTitle: string;
  neutralTopic: string;
  incidentPrompt: string;
  desiredOutcome: string;
  readiness: PrivateCaseReadiness;
  updatedAt: string;
  availableActions: readonly ("edit" | "discard" | "continue_privately")[];
}>;

export type PrivateCaseSummary = Readonly<{
  participantNames?: readonly string[];
  id: string;
  roomId: string | null;
  version: number;
  archiveVersion: number;
  archivedAt: string | null;
  neutralTopic: string;
  publicStage:
    | "Private draft"
    | "Awaiting partner"
    | "Partner preparing"
    | "Room ready"
    | "Room active"
    | "Shared activity paused"
    | "Room paused"
    | "Shared space unavailable"
    | "Room closed";
  nextAction: "Continue private preparation" | "Review readiness" | "Open Room";
  updatedAt: string;
}>;
