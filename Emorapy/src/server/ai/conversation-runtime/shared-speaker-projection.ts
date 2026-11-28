export type SharedParticipantSpeaker = "participant_a" | "participant_b";

/**
 * Maps the two canonical Room participants to stable, content-safe model labels.
 * The caller is responsible for validating the turn and source author identity.
 */
export function createSharedSpeakerProjection(
  participants: readonly string[],
): ReadonlyMap<string, SharedParticipantSpeaker> | null {
  if (participants.length !== 2 || new Set(participants).size !== 2) {
    return null;
  }

  const [participantA, participantB] = [...participants].sort();
  if (participantA === undefined || participantB === undefined) return null;

  return new Map([
    [participantA, "participant_a"],
    [participantB, "participant_b"],
  ]);
}
