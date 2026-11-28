import type { RoomReadModel } from "@/shared/contracts/room";

/** Keep an observed private acceptance only within the same offered proposal. */
export function preserveExchangeDecision(
  current: RoomReadModel,
  next: RoomReadModel,
  actorUserId: string | null,
  authorityValid: boolean,
): RoomReadModel | null {
  const before = current.perspectiveExchange;
  const after = next.perspectiveExchange;
  if (
    current.interaction !== "active" ||
    next.interaction !== "active" ||
    current.roomId !== next.roomId ||
    current.caseId !== next.caseId ||
    current.unavailableSupport.includes("perspective_exchange") ||
    next.unavailableSupport.includes("perspective_exchange") ||
    !before ||
    !after ||
    before.status !== "offered" ||
    after.status !== "offered" ||
    before.id !== after.id ||
    before.proposalVersion !== after.proposalVersion ||
    before.stateVersion !== after.stateVersion ||
    before.actorDecision !== "accept" ||
    after.actorDecision !== null
  ) {
    return next;
  }
  if (
    !authorityValid ||
    !actorUserId ||
    current.participants.find((person) => person.isCurrentUser)?.id !==
      actorUserId ||
    next.participants.find((person) => person.isCurrentUser)?.id !== actorUserId
  ) {
    return null;
  }
  return {
    ...next,
    perspectiveExchange: {
      ...after,
      actorDecision: "accept",
      availableActions: after.availableActions.filter(
        (action) =>
          action !== "accept_perspective_exchange" &&
          action !== "decline_perspective_exchange",
      ),
    },
  };
}
