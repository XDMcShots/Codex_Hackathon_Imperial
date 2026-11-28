import type { RoomReadModel } from "@/shared/contracts/room";

/** Preserve a newer owner-private draft against an older read of the same turn.
 * Null means a comparable regression cannot be accepted under current authority.
 * This assumes the current contract: no draft deletion within a proposal/step.
 */
export function preserveExchangeDraft(
  current: RoomReadModel,
  next: RoomReadModel,
  actorUserId: string | null,
  authorityValid: boolean,
): RoomReadModel | null {
  const before = current.perspectiveExchange;
  const after = next.perspectiveExchange;
  const draft = before?.privateDraft;
  if (
    current.interaction !== "active" ||
    next.interaction !== "active" ||
    current.unavailableSupport.includes("perspective_exchange") ||
    next.unavailableSupport.includes("perspective_exchange") ||
    !before ||
    !after ||
    !draft ||
    before.status !== "active" ||
    after.status !== "active" ||
    before.id !== after.id ||
    before.proposalVersion !== after.proposalVersion ||
    before.stateVersion !== after.stateVersion ||
    before.currentStep !== after.currentStep ||
    before.currentTurnUserId !== after.currentTurnUserId ||
    draft.step !== after.currentStep ||
    draft.version <= (after.privateDraft?.version ?? 0)
  ) {
    return next;
  }

  if (
    !authorityValid ||
    !actorUserId ||
    before.currentTurnUserId !== actorUserId ||
    current.participants.find((person) => person.isCurrentUser)?.id !==
      actorUserId ||
    next.participants.find((person) => person.isCurrentUser)?.id !==
      actorUserId ||
    (after.privateDraft && after.privateDraft.step !== after.currentStep)
  ) {
    return null;
  }
  return {
    ...next,
    perspectiveExchange: { ...after, privateDraft: draft },
  };
}
