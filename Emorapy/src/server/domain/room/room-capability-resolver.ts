export type PublicRoomDenialReason =
  | "access_ended"
  | "safety_hold"
  | "relationship_paused"
  | "room_paused"
  | "case_closed"
  | "awaiting_participant"
  | "human_only"
  | "mode_not_authorized"
  | "charter_pending";

export type CapabilityDecision =
  | Readonly<{ allowed: true }>
  | Readonly<{ allowed: false; reason: PublicRoomDenialReason }>;

export type HistoryDecision = Readonly<{
  visibility: "none" | "restricted" | "full";
  reason: PublicRoomDenialReason | null;
}>;

export type RoomAction =
  | "write_human_message"
  | "invoke_mention"
  | "request_guide_clarification"
  | "reduce_capability"
  | "propose_resume";

export type RoomAuthoritySnapshot = Readonly<{
  roomId: string;
  caseId: string;
  relationshipId: string;
  relationshipStatus: "linked" | "paused" | "unlinked";
  actorAccessEnded: boolean;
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
  effectiveCharterMode: "listen" | "mention" | "guide" | null;
  pendingCharter: boolean;
  sharedActivityOccurred: boolean;
}>;

export type RoomCapabilities = Readonly<{
  discover: CapabilityDecision;
  history: HistoryDecision;
  writeHumanMessage: CapabilityDecision;
  invokeMention: CapabilityDecision;
  requestGuideClarification: CapabilityDecision;
  reduceCapability: CapabilityDecision;
  proposeResume: CapabilityDecision;
  availableActions: readonly RoomAction[];
}>;

export function hasCompatibleRoomParticipation(
  progressiveRoom: boolean,
  participantStatus: RoomAuthoritySnapshot["actorParticipantStatus"],
) {
  return progressiveRoom
    ? participantStatus === "joined" ||
        participantStatus === "preparing" ||
        participantStatus === "ready"
    : participantStatus === "ready";
}

const allowed = { allowed: true } as const;

function denied(reason: PublicRoomDenialReason): CapabilityDecision {
  return { allowed: false, reason };
}

function lifecycleDenial(
  snapshot: RoomAuthoritySnapshot,
): PublicRoomDenialReason | null {
  if (
    snapshot.actorAccessEnded ||
    snapshot.relationshipStatus === "unlinked" ||
    snapshot.actorParticipantStatus === "declined" ||
    snapshot.actorParticipantStatus === "withdrawn"
  ) {
    return "access_ended";
  }
  if (snapshot.caseStatus === "safety_hold") return "safety_hold";
  if (
    snapshot.caseStatus === "closed" ||
    snapshot.caseStatus === "declined" ||
    snapshot.caseStatus === "expired" ||
    snapshot.caseStatus === "withdrawn" ||
    snapshot.actorParticipantStatus === "complete"
  ) {
    return "case_closed";
  }
  if (snapshot.relationshipStatus === "paused") {
    return "relationship_paused";
  }
  if (
    snapshot.caseStatus === "paused" ||
    snapshot.actorParticipantStatus === "paused"
  ) {
    return "room_paused";
  }
  if (
    snapshot.caseStatus !== "room_active" ||
    snapshot.actorParticipantStatus === "invited"
  ) {
    return "awaiting_participant";
  }
  return null;
}

function historyFor(
  snapshot: RoomAuthoritySnapshot,
  reason: PublicRoomDenialReason | null,
): HistoryDecision {
  if (reason === null) return { visibility: "full", reason: null };
  if (reason === "safety_hold") {
    return { visibility: "restricted", reason };
  }
  if (
    reason === "case_closed" &&
    (snapshot.caseStatus === "declined" ||
      snapshot.caseStatus === "expired" ||
      !snapshot.sharedActivityOccurred)
  ) {
    return { visibility: "none", reason };
  }
  if (
    reason === "relationship_paused" ||
    reason === "room_paused" ||
    reason === "case_closed"
  ) {
    return { visibility: "full", reason };
  }
  return { visibility: "none", reason };
}

function mentionDecision(snapshot: RoomAuthoritySnapshot): CapabilityDecision {
  if (
    snapshot.effectiveCharterMode === "mention" ||
    snapshot.effectiveCharterMode === "guide"
  ) {
    return allowed;
  }
  if (snapshot.effectiveCharterMode === "listen") {
    return denied("human_only");
  }
  return denied(
    snapshot.pendingCharter ? "charter_pending" : "mode_not_authorized",
  );
}

export function resolveRoomCapabilities(
  snapshot: RoomAuthoritySnapshot,
): RoomCapabilities {
  const lifecycle = lifecycleDenial(snapshot);
  const discover =
    lifecycle === "access_ended" ? denied("access_ended") : allowed;
  const history = historyFor(snapshot, lifecycle);
  const sharedDecision = lifecycle === null ? allowed : denied(lifecycle);
  const writeHumanMessage = sharedDecision;
  const invokeMention =
    lifecycle === null ? mentionDecision(snapshot) : sharedDecision;
  const requestGuideClarification =
    lifecycle !== null
      ? sharedDecision
      : snapshot.effectiveCharterMode === "guide"
        ? allowed
        : denied("mode_not_authorized");
  const reduceCapability =
    lifecycle === null ||
    lifecycle === "safety_hold" ||
    lifecycle === "relationship_paused" ||
    lifecycle === "room_paused"
      ? allowed
      : denied(lifecycle);
  const proposeResume =
    lifecycle === "relationship_paused" || lifecycle === "room_paused"
      ? allowed
      : denied(lifecycle ?? "mode_not_authorized");
  const availableActions: RoomAction[] = [];

  if (writeHumanMessage.allowed) availableActions.push("write_human_message");
  if (invokeMention.allowed) availableActions.push("invoke_mention");
  if (requestGuideClarification.allowed) {
    availableActions.push("request_guide_clarification");
  }
  if (reduceCapability.allowed) availableActions.push("reduce_capability");
  if (proposeResume.allowed) availableActions.push("propose_resume");

  return {
    discover,
    history,
    writeHumanMessage,
    invokeMention,
    requestGuideClarification,
    reduceCapability,
    proposeResume,
    availableActions,
  };
}
