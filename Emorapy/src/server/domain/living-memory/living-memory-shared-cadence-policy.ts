export const sharedLivingMemoryCadencePolicyVersion =
  "room_event_watermark_cadence_v1" as const;

export const sharedLivingMemoryCadenceLimits = {
  minimumMessageCount: 6,
  minimumMessagesPerParticipant: 2,
  maximumMessageCount: 8,
  maximumCharacterCount: 16_000,
  cooldownMs: 30 * 60 * 1000,
  maximumDailyAdmissions: 3,
} as const;

export type SharedLivingMemoryCadenceSource = Readonly<{
  id: string;
  version: number;
  sequence: number;
  authorUserId: string;
  sourceAuthorFutureUseVersion: number;
  content: string;
  contentHash: string;
}>;

export type SharedLivingMemoryCadenceSkipReason =
  | "pending_intent"
  | "open_proposal"
  | "cooldown_active"
  | "daily_limit_reached"
  | "insufficient_balanced_context";

export function planSharedLivingMemoryCadence(
  input: Readonly<{
    now: Date;
    hasPendingIntent: boolean;
    hasOpenProposal: boolean;
    lastAdmittedAt: Date | null;
    admissionsToday: number;
    participantUserIds: readonly [string, string];
    contiguousEligibleSources: readonly SharedLivingMemoryCadenceSource[];
  }>,
):
  | Readonly<{ kind: "skip"; reason: SharedLivingMemoryCadenceSkipReason }>
  | Readonly<{
      kind: "admit";
      sources: readonly SharedLivingMemoryCadenceSource[];
    }> {
  if (input.hasPendingIntent) {
    return { kind: "skip", reason: "pending_intent" };
  }
  if (input.hasOpenProposal) {
    return { kind: "skip", reason: "open_proposal" };
  }
  if (
    input.lastAdmittedAt &&
    input.now.getTime() - input.lastAdmittedAt.getTime() <
      sharedLivingMemoryCadenceLimits.cooldownMs
  ) {
    return { kind: "skip", reason: "cooldown_active" };
  }
  if (
    input.admissionsToday >=
    sharedLivingMemoryCadenceLimits.maximumDailyAdmissions
  ) {
    return { kind: "skip", reason: "daily_limit_reached" };
  }

  const selected: SharedLivingMemoryCadenceSource[] = [];
  let characterCount = 0;
  for (
    let index = input.contiguousEligibleSources.length - 1;
    index >= 0 &&
    selected.length < sharedLivingMemoryCadenceLimits.maximumMessageCount;
    index -= 1
  ) {
    const source = input.contiguousEligibleSources[index]!;
    if (
      characterCount + source.content.length >
      sharedLivingMemoryCadenceLimits.maximumCharacterCount
    ) {
      break;
    }
    selected.unshift(source);
    characterCount += source.content.length;
  }

  const participantCounts = new Map(
    input.participantUserIds.map((participantId) => [participantId, 0]),
  );
  for (const source of selected) {
    if (!participantCounts.has(source.authorUserId)) {
      return { kind: "skip", reason: "insufficient_balanced_context" };
    }
    participantCounts.set(
      source.authorUserId,
      participantCounts.get(source.authorUserId)! + 1,
    );
  }
  if (
    selected.length < sharedLivingMemoryCadenceLimits.minimumMessageCount ||
    [...participantCounts.values()].some(
      (count) =>
        count < sharedLivingMemoryCadenceLimits.minimumMessagesPerParticipant,
    )
  ) {
    return { kind: "skip", reason: "insufficient_balanced_context" };
  }
  return { kind: "admit", sources: selected };
}
