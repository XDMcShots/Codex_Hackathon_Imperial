export type SharedLongHistoryCharterReadModel = Readonly<{
  caseId: string;
  roomId: string;
  sourceBoundary: Readonly<{
    included: "human_room_messages";
    privateSourcesIncluded: false;
    historicalFacilitatorMessagesIncluded: false;
    opaqueContinuityIncluded: false;
  }>;
  currentCharter: Readonly<{
    id: string;
    version: number;
    status: "pending" | "effective" | "rejected" | "expired" | "withdrawn";
    authorityState:
      "current" | "stale_participant_set" | "stale_retrospective_grant";
    proposalHash: string;
    prospectiveStartSequence: number | null;
    retrospectiveRange: Readonly<{
      fromSequence: number;
      throughSequence: number;
      sourceCount: number;
    }> | null;
    capabilityRevision: number;
    expiresAt: string;
    reviewAt: string | null;
    reviewDue: boolean;
    createdAt: string;
    effectiveAt: string | null;
    endedAt: string | null;
    participants: readonly Readonly<{
      userId: string;
      displayName: string;
      isCurrentUser: boolean;
      participantSlot: "participant_slot_1" | "participant_slot_2";
      decision: "approve" | "reject" | null;
      decidedAt: string | null;
    }>[];
  }> | null;
  availableActions: readonly ("propose" | "approve" | "reject" | "withdraw")[];
}>;
