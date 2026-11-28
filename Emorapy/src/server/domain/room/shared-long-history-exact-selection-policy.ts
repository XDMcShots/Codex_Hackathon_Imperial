import { Buffer } from "node:buffer";

import { sharedExactLongHistoryCandidateLimits } from "@/server/ai/contracts/model-input-vnext-shared-long-history-candidate";

export type SharedExactSelectionMessage = Readonly<{
  messageId: string;
  messageSequence: number;
  authorUserId: string | null;
  exactText: string;
}>;

export type SharedExactSelectionDependency = Readonly<{
  dependencyMessageId: string;
}>;

type ParticipantSlot = "participant_slot_1" | "participant_slot_2";

type Input<TMessage extends SharedExactSelectionMessage> = Readonly<{
  eligibleMessages: readonly TMessage[];
  dependenciesByMessageId: ReadonlyMap<
    string,
    readonly SharedExactSelectionDependency[]
  >;
  participantSlots: ReadonlyMap<string, ParticipantSlot>;
  currentMessageId: string;
  requiredMessageIds: readonly string[];
  deny: (currentState: string) => never;
}>;

export function selectSharedLongHistoryExactEligibleSet<
  TMessage extends SharedExactSelectionMessage,
>(input: Input<TMessage>) {
  const eligibleById = new Map(
    input.eligibleMessages.map((message) => [message.messageId, message]),
  );
  const validity = new Map<string, boolean>();
  const visiting = new Set<string>();
  const sourceIsValid = (messageId: string): boolean => {
    const cached = validity.get(messageId);
    if (cached !== undefined) return cached;
    if (visiting.has(messageId)) input.deny("shared_exact_dependency_cycle");
    visiting.add(messageId);
    const valid = (input.dependenciesByMessageId.get(messageId) ?? []).every(
      (edge) =>
        eligibleById.has(edge.dependencyMessageId) &&
        sourceIsValid(edge.dependencyMessageId),
    );
    visiting.delete(messageId);
    validity.set(messageId, valid);
    return valid;
  };
  const closedEligibleMessages = input.eligibleMessages.filter((message) =>
    sourceIsValid(message.messageId),
  );
  const closedEligibleById = new Map(
    closedEligibleMessages.map((message) => [message.messageId, message]),
  );
  const requiredRootIds = [input.currentMessageId, ...input.requiredMessageIds];
  for (const requiredId of requiredRootIds) {
    if (!closedEligibleById.has(requiredId)) {
      input.deny("shared_exact_required_source_ineligible");
    }
  }

  const requiredIds = new Set<string>();
  const addRequiredClosure = (messageId: string) => {
    if (requiredIds.has(messageId)) return;
    for (const edge of input.dependenciesByMessageId.get(messageId) ?? []) {
      addRequiredClosure(edge.dependencyMessageId);
    }
    requiredIds.add(messageId);
  };
  for (const requiredId of requiredRootIds) addRequiredClosure(requiredId);
  const requiredMessages = [...requiredIds]
    .map((messageId) => closedEligibleById.get(messageId)!)
    .sort(
      (left, right) =>
        left.messageSequence - right.messageSequence ||
        left.messageId.localeCompare(right.messageId),
    );
  const requiredUtf16 = requiredMessages.reduce(
    (total, message) => total + message.exactText.length,
    0,
  );
  const requiredEstimatedTokens = requiredMessages.reduce(
    (total, message) => total + Buffer.byteLength(message.exactText, "utf8"),
    0,
  );
  if (
    requiredMessages.length >
      sharedExactLongHistoryCandidateLimits.exactSources.maxItems ||
    requiredUtf16 >
      sharedExactLongHistoryCandidateLimits.exactSources.maxUtf16CodeUnits ||
    requiredEstimatedTokens > 14_000
  ) {
    input.deny("shared_exact_required_sources_exceed_budget");
  }

  const optionalItemQuotaPerSlot = Math.min(
    7,
    Math.floor(
      (sharedExactLongHistoryCandidateLimits.exactSources.maxItems -
        requiredMessages.length) /
        2,
    ),
  );
  const optionalUtf16CodeUnitQuotaPerSlot = Math.min(
    7_000,
    Math.floor(
      (sharedExactLongHistoryCandidateLimits.exactSources.maxUtf16CodeUnits -
        requiredUtf16) /
        2,
    ),
  );
  const optionalEstimatedTokenQuotaPerSlot = Math.min(
    7_000,
    Math.floor((14_000 - requiredEstimatedTokens) / 2),
  );
  const selectedIds = new Set(requiredIds);
  const optionalSelectedIds = new Set<string>();
  for (const participantSlot of [
    "participant_slot_1",
    "participant_slot_2",
  ] as const) {
    let selectedItems = 0;
    let selectedUtf16 = 0;
    let selectedEstimatedTokens = 0;
    const newest = closedEligibleMessages
      .filter(
        (message) =>
          !selectedIds.has(message.messageId) &&
          input.participantSlots.get(message.authorUserId!) === participantSlot,
      )
      .sort(
        (left, right) =>
          right.messageSequence - left.messageSequence ||
          right.messageId.localeCompare(left.messageId),
      );
    for (const message of newest) {
      const addition = new Map<string, TMessage>();
      const collectSameSlotClosure = (messageId: string): boolean => {
        if (selectedIds.has(messageId) || addition.has(messageId)) return true;
        const dependency = closedEligibleById.get(messageId);
        if (
          !dependency ||
          input.participantSlots.get(dependency.authorUserId!) !==
            participantSlot
        ) {
          return false;
        }
        for (const edge of input.dependenciesByMessageId.get(messageId) ?? []) {
          if (
            !requiredIds.has(edge.dependencyMessageId) &&
            !collectSameSlotClosure(edge.dependencyMessageId)
          ) {
            return false;
          }
        }
        addition.set(messageId, dependency);
        return true;
      };
      if (!collectSameSlotClosure(message.messageId)) continue;
      const addedMessages = [...addition.values()];
      const addedUtf16 = addedMessages.reduce(
        (total, candidate) => total + candidate.exactText.length,
        0,
      );
      const addedEstimatedTokens = addedMessages.reduce(
        (total, candidate) =>
          total + Buffer.byteLength(candidate.exactText, "utf8"),
        0,
      );
      if (
        selectedItems + addedMessages.length > optionalItemQuotaPerSlot ||
        selectedUtf16 + addedUtf16 > optionalUtf16CodeUnitQuotaPerSlot ||
        selectedEstimatedTokens + addedEstimatedTokens >
          optionalEstimatedTokenQuotaPerSlot
      ) {
        continue;
      }
      for (const added of addedMessages) {
        selectedIds.add(added.messageId);
        optionalSelectedIds.add(added.messageId);
      }
      selectedItems += addedMessages.length;
      selectedUtf16 += addedUtf16;
      selectedEstimatedTokens += addedEstimatedTokens;
    }
  }

  const selectedMessages = [...selectedIds]
    .map((messageId) => closedEligibleById.get(messageId)!)
    .sort(
      (left, right) =>
        left.messageSequence - right.messageSequence ||
        left.messageId.localeCompare(right.messageId),
    );
  if (selectedMessages.at(-1)?.messageId !== input.currentMessageId) {
    input.deny("shared_exact_current_trigger_not_final");
  }
  return {
    closedEligibleMessages,
    selectedMessages,
    optionalSelectedIds,
    optionalItemQuotaPerSlot,
    optionalUtf16CodeUnitQuotaPerSlot,
    optionalEstimatedTokenQuotaPerSlot,
  };
}
