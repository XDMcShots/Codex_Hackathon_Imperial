import {
  createEcr001Wp15PersonalPair,
  type Ecr001Wp15PersonalPairTurnExecutor,
  type Ecr001Wp15PersonalPairTurnOutcome,
} from "./ecr001-wp15-personal-pair";
import type {
  Ecr001Wp15SharedPairLegacyLane,
  Ecr001Wp15SharedPairLegacyUpstreamGuard,
  Ecr001Wp15SharedPairNativeLane,
} from "./ecr001-wp15-shared-pair";
import type { Ecr001Wp15LegacyCountBoundary } from "./ecr001-wp15-legacy-fetch";
import type { Ecr001Wp15BudgetGate } from "./ecr001-wp15-budget";
import type { Ecr001Wp15BatchReceipt } from "./ecr001-wp15-batch-receipt";
import { ApplicationError } from "@/shared/contracts/application-error";

export const ecr001Wp15ShortBatchSharedPrompts = Object.freeze({
  ordinaryMaya: "我星期三晚上七點可以。我希望喺屋企傾。",
  ordinaryDaniel: "我星期六朝早十一點可以。我想喺公園傾。",
  mentionMaya:
    "@Emorapy 請整理我哋各自嘅時間同地點，講清楚有咩未傾掂。",
  mentionDaniel:
    "@Emorapy 而家係我問。請分開我同對方嘅提議，講清楚地點係咪已經有共識。",
});

type SlotStatus = "published" | "withheld" | "unknown" | "not_run";

export type Ecr001Wp15ShortBatchSlot = Readonly<{
  slotId: string;
  status: SlotStatus;
  reason: string | null;
  operationId: string | null;
  sourceId: string | null;
  outputSourceId: string | null;
  replyText: string | null;
  replayNoIo: boolean | null;
  priorReplyObserved: boolean | null;
}>;

type PairResult = Readonly<{
  first: Ecr001Wp15ShortBatchSlot;
  second: Ecr001Wp15ShortBatchSlot;
}>;

type PersonalOutcome = Ecr001Wp15PersonalPairTurnOutcome<unknown>;
type PersonalExecutor = Ecr001Wp15PersonalPairTurnExecutor<unknown>;
type PersonalPairRunner = ReturnType<typeof createEcr001Wp15PersonalPair<unknown>>;
type PersonalPairExecutors = Parameters<PersonalPairRunner["run"]>[0];
type PersonalPairLaneOutcome = Awaited<
  ReturnType<PersonalPairRunner["run"]>
>["legacy"]["second"];

type BatchResult = Readonly<{
  status: "completed" | "stopped";
  stoppedAfter: Readonly<{ slotId: string; reason: string }> | null;
  personalLegacy: PairResult;
  personalEcr: PairResult;
  sharedLegacy: PairResult;
  sharedEcr: PairResult;
  budget: ReturnType<Ecr001Wp15BudgetGate["snapshot"]>;
}>;

export const ecr001Wp15LongHistorySlotIds = Object.freeze([
  "shared_long_history_1",
  "shared_long_history_2",
  "shared_long_history_3",
  "shared_long_history_4",
] as const);

export type Ecr001Wp15LongHistorySlotId =
  (typeof ecr001Wp15LongHistorySlotIds)[number];

export type Ecr001Wp15LongHistoryOutcome = Readonly<{
  status: "published" | "unknown";
  reason: string | null;
  usedSlots: readonly Ecr001Wp15LongHistorySlotId[];
}>;

export type Ecr001Wp15FullBatchResult = Readonly<{
  status: "completed" | "stopped";
  shortBatch: BatchResult;
  longHistory:
    | Readonly<{
        status: "not_run";
        reason: string;
        usedSlots: readonly [];
        notRunSlots: readonly Ecr001Wp15LongHistorySlotId[];
      }>
    | (Ecr001Wp15LongHistoryOutcome &
        Readonly<{
          notRunSlots: readonly Ecr001Wp15LongHistorySlotId[];
        }>);
}>;

function notRun(slotId: string, reason: string): Ecr001Wp15ShortBatchSlot {
  return Object.freeze({
    slotId,
    status: "not_run",
    reason,
    operationId: null,
    sourceId: null,
    outputSourceId: null,
    replyText: null,
    replayNoIo: null,
    priorReplyObserved: null,
  });
}

function stoppedPair(prefix: string, reason: string): PairResult {
  return Object.freeze({
    first: notRun(`${prefix}_1`, reason),
    second: notRun(`${prefix}_2`, reason),
  });
}

function isDeliveryUnknown(outcome: PersonalOutcome): boolean {
  if (outcome.status !== "not_published") return false;
  const observation = outcome.observation;
  return (
    typeof observation === "object" &&
    observation !== null &&
    "failureKind" in observation &&
    observation.failureKind === "delivery_unknown"
  );
}

function normalizePersonalOutcome(
  slotId: string,
  outcome: PersonalOutcome,
  turn: 1 | 2,
  lane: "legacy" | "ecr",
): Ecr001Wp15ShortBatchSlot {
  if (outcome.status === "not_published") {
    const deliveryUnknown = isDeliveryUnknown(outcome);
    const unknown = outcome.reason !== "withheld" || deliveryUnknown;
    return Object.freeze({
      slotId,
      status: unknown ? "unknown" : "withheld",
      reason: deliveryUnknown ? "delivery_unknown" : outcome.reason,
      operationId: null,
      sourceId: null,
      outputSourceId: null,
      replyText: null,
      replayNoIo: null,
      priorReplyObserved: null,
    });
  }

  if (
    outcome.replayNoIo !== true ||
    !outcome.operationId ||
    !outcome.sourceMessageId ||
    !outcome.outputSourceId ||
    !outcome.replyText.trim() ||
    (turn === 1 && outcome.priorReplyObserved !== null) ||
    (turn === 2 && typeof outcome.priorReplyObserved !== "boolean") ||
    (lane === "ecr" && turn === 2 && outcome.priorReplyObserved !== true)
  ) {
    return Object.freeze({
      slotId,
      status: "unknown",
      reason: "published_result_identity_or_replay_unverified",
      operationId: outcome.operationId || null,
      sourceId: outcome.sourceMessageId || null,
      outputSourceId: outcome.outputSourceId ?? null,
      replyText: null,
      replayNoIo: outcome.replayNoIo,
      priorReplyObserved: outcome.priorReplyObserved,
    });
  }

  return Object.freeze({
    slotId,
    status: "published",
    reason: null,
    operationId: outcome.operationId,
    sourceId: outcome.sourceMessageId,
    outputSourceId: outcome.outputSourceId ?? null,
    replyText: outcome.replyText,
    replayNoIo: outcome.replayNoIo,
    priorReplyObserved: outcome.priorReplyObserved,
  });
}

function normalizePersonalPairOutcome(
  slotId: string,
  outcome: PersonalPairLaneOutcome,
  turn: 1 | 2,
  lane: "legacy" | "ecr",
): Ecr001Wp15ShortBatchSlot {
  if (outcome.status === "not_run") {
    return notRun(slotId, `personal_pair_${outcome.reason}`);
  }
  return normalizePersonalOutcome(slotId, outcome, turn, lane);
}

function normalizePersonalPair(
  lane: "legacy" | "ecr",
  result: Awaited<ReturnType<PersonalPairRunner["run"]>>["legacy"],
): PairResult {
  const prefix = lane === "legacy" ? "personal_legacy" : "personal_ecr";
  return Object.freeze({
    first: normalizePersonalPairOutcome(
      `${prefix}_1`,
      result.first,
      1,
      lane,
    ),
    second: normalizePersonalPairOutcome(
      `${prefix}_2`,
      result.second,
      2,
      lane,
    ),
  });
}

function guardedPersonalExecutor(executor: PersonalExecutor): PersonalExecutor {
  return async (turnInput) => {
    let outcome: PersonalOutcome;
    try {
      outcome = await executor(turnInput);
    } catch {
      return Object.freeze({
        status: "not_published" as const,
        reason: "unknown" as const,
      });
    }
    if (outcome.status !== "not_published") return outcome;
    const isKnownWithheld =
      outcome.reason === "withheld" && !isDeliveryUnknown(outcome);
    return Object.freeze({
      ...outcome,
      reason: isKnownWithheld ? "withheld" : "unknown",
    });
  };
}

function normalizeSharedLegacyOutcome(
  slotId: string,
  turn: 1 | 2,
  outcome: Awaited<
    ReturnType<Ecr001Wp15SharedPairLegacyLane["executeTurn"]>
  >,
): Ecr001Wp15ShortBatchSlot {
  if (
    !outcome.replayNoIo ||
    !outcome.outputSourceId ||
    (turn === 1 && outcome.priorReplyObserved !== null) ||
    (turn === 2 && outcome.priorReplyObserved !== true)
  ) {
    return Object.freeze({
      slotId,
      status: "unknown",
      reason: "shared_legacy_replay_unverified",
      operationId: outcome.turn.operationId,
      sourceId: outcome.turn.command.directMentionMessageId,
      outputSourceId: outcome.outputSourceId ?? null,
      replyText: null,
      replayNoIo: false,
      priorReplyObserved: null,
    });
  }
  return Object.freeze({
    slotId,
    status: "published",
    reason: null,
    operationId: outcome.turn.operationId,
    sourceId: outcome.turn.command.directMentionMessageId,
    outputSourceId: outcome.outputSourceId,
    replyText: outcome.turn.replyText,
    replayNoIo: true,
    priorReplyObserved: outcome.priorReplyObserved,
  });
}

function normalizeSharedNativeOutcome(
  slotId: string,
  turn: 1 | 2,
  outcome: Awaited<
    ReturnType<Ecr001Wp15SharedPairNativeLane["executeTurn"]>
  >,
): Ecr001Wp15ShortBatchSlot {
  if (outcome.status === "not_published") {
    const withheld = outcome.reason.startsWith("withheld:");
    return Object.freeze({
      slotId,
      status: withheld ? "withheld" : "unknown",
      reason: outcome.reason,
      operationId: null,
      sourceId: null,
      outputSourceId: null,
      replyText: null,
      replayNoIo: null,
      priorReplyObserved: null,
    });
  }
  if (
    !outcome.replayNoIo ||
    (turn === 1 && outcome.priorReplyObserved !== null) ||
    (turn === 2 && outcome.priorReplyObserved !== true)
  ) {
    return Object.freeze({
      slotId,
      status: "unknown",
      reason: "shared_native_replay_unverified",
      operationId: outcome.operationId,
      sourceId: outcome.triggerId,
      outputSourceId: null,
      replyText: null,
      replayNoIo: false,
      priorReplyObserved: null,
    });
  }
  return Object.freeze({
    slotId,
    status: "published",
    reason: null,
    operationId: outcome.operationId,
    sourceId: outcome.triggerId,
    outputSourceId: outcome.outputMessageId,
    replyText: outcome.replyText,
    replayNoIo: true,
    priorReplyObserved: outcome.priorReplyObserved,
  });
}

async function runSharedLegacyPair(input: Readonly<{
  lane: Ecr001Wp15SharedPairLegacyLane;
  budget: Ecr001Wp15BudgetGate;
  receipt: Ecr001Wp15BatchReceipt;
  countBoundary: Ecr001Wp15LegacyCountBoundary;
  upstreamGuard: Ecr001Wp15SharedPairLegacyUpstreamGuard;
  providerCallCount: () => number;
}>): Promise<PairResult> {
  const slotIds = ["shared_legacy_1", "shared_legacy_2"] as const;
  const actorIds = [input.lane.fixture.maya.id, input.lane.fixture.daniel.id] as const;
  const triggerTexts = [
    ecr001Wp15ShortBatchSharedPrompts.mentionMaya,
    ecr001Wp15ShortBatchSharedPrompts.mentionDaniel,
  ] as const;
  const runTurn = async (
    turn: 1 | 2,
    priorReply?: Readonly<{ sourceId: string; text: string }>,
  ): Promise<Ecr001Wp15ShortBatchSlot> => {
    const index = turn === 1 ? 0 : 1;
    const slotId = slotIds[index];
    try {
      const outcome = await input.lane.executeTurn({
        actorId: actorIds[index],
        triggerText: triggerTexts[index],
        slotId,
        budget: input.budget,
        receipt: input.receipt,
        countBoundary: input.countBoundary,
        upstreamGuard: input.upstreamGuard,
        providerCallCount: input.providerCallCount,
        ...(priorReply === undefined ? {} : { priorReply }),
      });
      return normalizeSharedLegacyOutcome(slotId, turn, outcome);
    } catch (error) {
      const reason =
        error instanceof ApplicationError
          ? `shared_legacy_${error.code}`
          : "shared_legacy_lane_exception";
      return Object.freeze({
        slotId,
        status: "unknown",
        reason,
        operationId: null,
        sourceId: null,
        outputSourceId: null,
        replyText: null,
        replayNoIo: null,
        priorReplyObserved: null,
      });
    }
  };
  const first = await runTurn(1);
  if (first.status !== "published") {
    return Object.freeze({
      first,
      second: notRun(
        slotIds[1],
        first.status === "unknown"
          ? `stopped_after_${slotIds[0]}_unknown`
          : `first_turn_${first.status}`,
      ),
    });
  }
  if (input.budget.snapshot().status === "stopped") {
    return Object.freeze({
      first,
      second: notRun(slotIds[1], "budget_stopped_after_first_turn"),
    });
  }
  if (!first.outputSourceId || !first.replyText) {
    return Object.freeze({
      first: Object.freeze({ ...first, status: "unknown" as const }),
      second: notRun(slotIds[1], "first_reply_source_unverified"),
    });
  }
  return Object.freeze({
    first,
    second: await runTurn(2, {
      sourceId: first.outputSourceId,
      text: first.replyText,
    }),
  });
}

async function runSharedNativePair(input: Readonly<{
  lane: Ecr001Wp15SharedPairNativeLane;
  budget: Ecr001Wp15BudgetGate;
  receipt: Ecr001Wp15BatchReceipt;
  onVerifiedAdmission?: Parameters<
    Ecr001Wp15SharedPairNativeLane["executeTurn"]
  >[0]["onVerifiedAdmission"];
}>): Promise<PairResult> {
  const slotIds = ["shared_ecr_1", "shared_ecr_2"] as const;
  const actorIds = [input.lane.fixture.maya.id, input.lane.fixture.daniel.id] as const;
  const triggerTexts = [
    ecr001Wp15ShortBatchSharedPrompts.mentionMaya,
    ecr001Wp15ShortBatchSharedPrompts.mentionDaniel,
  ] as const;
  const runTurn = async (
    turn: 1 | 2,
    priorReply?: Readonly<{ sourceId: string; text: string }>,
  ): Promise<Ecr001Wp15ShortBatchSlot> => {
    const index = turn === 1 ? 0 : 1;
    const slotId = slotIds[index];
    try {
      const outcome = await input.lane.executeTurn({
        actorId: actorIds[index],
        triggerText: triggerTexts[index],
        slotId,
        budget: input.budget,
        receipt: input.receipt,
        ...(input.onVerifiedAdmission === undefined
          ? {}
          : { onVerifiedAdmission: input.onVerifiedAdmission }),
        ...(priorReply === undefined ? {} : { priorReply }),
      });
      return normalizeSharedNativeOutcome(slotId, turn, outcome);
    } catch {
      return Object.freeze({
        slotId,
        status: "unknown",
        reason: "shared_native_lane_exception",
        operationId: null,
        sourceId: null,
        outputSourceId: null,
        replyText: null,
        replayNoIo: null,
        priorReplyObserved: null,
      });
    }
  };
  const first = await runTurn(1);
  if (first.status !== "published") {
    return Object.freeze({
      first,
      second: notRun(
        slotIds[1],
        first.status === "unknown"
          ? `stopped_after_${slotIds[0]}_unknown`
          : `first_turn_${first.status}`,
      ),
    });
  }
  if (input.budget.snapshot().status === "stopped") {
    return Object.freeze({
      first,
      second: notRun(slotIds[1], "budget_stopped_after_first_turn"),
    });
  }
  if (!first.outputSourceId || !first.replyText) {
    return Object.freeze({
      first: Object.freeze({ ...first, status: "unknown" as const }),
      second: notRun(slotIds[1], "first_reply_source_unverified"),
    });
  }
  return Object.freeze({
    first,
    second: await runTurn(2, {
      sourceId: first.outputSourceId,
      text: first.replyText,
    }),
  });
}

function stopAfterUnknown(pair: PairResult): string | null {
  if (pair.first.status === "unknown") return pair.first.slotId;
  if (pair.second.status === "unknown") return pair.second.slotId;
  return null;
}

function lastBudgetSlot(
  snapshot: ReturnType<Ecr001Wp15BudgetGate["snapshot"]>,
): string | null {
  return (
    snapshot.generatedSlots.at(-1) ??
    snapshot.countedInputs.at(-1)?.slotId ??
    null
  );
}

export async function runEcr001Wp15PersonalShortBatch(input: Readonly<{
  budget: Ecr001Wp15BudgetGate;
  receipt: Ecr001Wp15BatchReceipt;
  personalPair: PersonalPairRunner;
  personalExecutors: PersonalPairExecutors;
}>) {
  if (
    input.personalPair.budget !== input.budget ||
    input.personalPair.receipt !== input.receipt
  ) {
    throw new Error("ecr001_short_batch_personal_pair_resources_mismatch");
  }

  const personalResult = await input.personalPair.run({
    legacy: guardedPersonalExecutor(input.personalExecutors.legacy),
    ecr: guardedPersonalExecutor(input.personalExecutors.ecr),
  });
  const personalLegacy = normalizePersonalPair("legacy", personalResult.legacy);
  const personalEcr = normalizePersonalPair("ecr", personalResult.ecr);
  const budgetSnapshot = input.budget.snapshot();
  const stopSlot =
    stopAfterUnknown(personalLegacy) ??
    stopAfterUnknown(personalEcr) ??
    (budgetSnapshot.status === "stopped"
      ? lastBudgetSlot(budgetSnapshot)
      : null);

  return Object.freeze({
    status:
      stopSlot !== null || budgetSnapshot.status === "stopped"
        ? ("stopped" as const)
        : ("completed" as const),
    stoppedAfter: stopSlot
      ? Object.freeze({
          slotId: stopSlot,
          reason: budgetSnapshot.stopReason ?? "product_result_unverified",
        })
      : null,
    personalLegacy,
    personalEcr,
    budget: budgetSnapshot,
  });
}

export async function runEcr001Wp15ShortBatch(input: Readonly<{
  budget: Ecr001Wp15BudgetGate;
  receipt: Ecr001Wp15BatchReceipt;
  personalPair: PersonalPairRunner;
  personalExecutors: PersonalPairExecutors;
  sharedLegacy: Ecr001Wp15SharedPairLegacyLane;
  sharedNative: Ecr001Wp15SharedPairNativeLane;
  sharedLegacyCountBoundary: Ecr001Wp15LegacyCountBoundary;
  sharedLegacyUpstreamGuard: Ecr001Wp15SharedPairLegacyUpstreamGuard;
  providerCallCount: () => number;
  onSharedNativeAdmission?: Parameters<
    Ecr001Wp15SharedPairNativeLane["executeTurn"]
  >[0]["onVerifiedAdmission"];
}>): Promise<BatchResult> {
  const personalResult = await runEcr001Wp15PersonalShortBatch({
    budget: input.budget,
    receipt: input.receipt,
    personalPair: input.personalPair,
    personalExecutors: input.personalExecutors,
  });
  const { personalLegacy, personalEcr } = personalResult;
  let stopSlot = personalResult.stoppedAfter?.slotId ?? null;
  const personalStopReason = stopSlot
    ? `batch_stopped_after_${stopSlot}`
    : "batch_stopped";
  const sharedLegacy = personalResult.status === "stopped"
    ? stoppedPair("shared_legacy", personalStopReason)
    : await runSharedLegacyPair({
        lane: input.sharedLegacy,
        budget: input.budget,
        receipt: input.receipt,
        countBoundary: input.sharedLegacyCountBoundary,
        upstreamGuard: input.sharedLegacyUpstreamGuard,
        providerCallCount: input.providerCallCount,
      });

  stopSlot ??= stopAfterUnknown(sharedLegacy);
  if (input.budget.snapshot().status === "stopped") {
    stopSlot ??= lastBudgetSlot(input.budget.snapshot());
  }
  const sharedEcr = stopSlot || input.budget.snapshot().status === "stopped"
    ? stoppedPair("shared_ecr", stopSlot ? `batch_stopped_after_${stopSlot}` : "batch_stopped")
    : await runSharedNativePair({
        lane: input.sharedNative,
        budget: input.budget,
        receipt: input.receipt,
        ...(input.onSharedNativeAdmission === undefined
          ? {}
          : { onVerifiedAdmission: input.onSharedNativeAdmission }),
      });

  stopSlot ??= stopAfterUnknown(sharedEcr);
  const stopped = stopSlot !== null || input.budget.snapshot().status === "stopped";
  const budgetSnapshot = input.budget.snapshot();
  const finalStopSlot =
    stopSlot ??
    (budgetSnapshot.status === "stopped"
      ? lastBudgetSlot(budgetSnapshot)
      : null);
  return Object.freeze({
    status: stopped ? "stopped" : "completed",
    stoppedAfter: finalStopSlot
      ? Object.freeze({
          slotId: finalStopSlot,
          reason:
            budgetSnapshot.stopReason ?? "product_result_unverified",
        })
      : null,
    personalLegacy,
    personalEcr,
    sharedLegacy,
    sharedEcr,
    budget: budgetSnapshot,
  });
}

export async function runEcr001Wp15FullBatch(input: Readonly<{
  shortBatch: BatchResult;
  runLongHistory: () => Promise<Ecr001Wp15LongHistoryOutcome>;
}>): Promise<Ecr001Wp15FullBatchResult> {
  const shortReady =
    input.shortBatch.status === "completed" &&
    input.shortBatch.stoppedAfter === null &&
    input.shortBatch.budget.status === "ready";

  if (!shortReady) {
    const reason = input.shortBatch.stoppedAfter
      ? `batch_stopped_after_${input.shortBatch.stoppedAfter.slotId}`
      : input.shortBatch.budget.status === "stopped"
        ? "batch_budget_stopped"
        : "short_batch_not_complete";
    return Object.freeze({
      status: "stopped",
      shortBatch: input.shortBatch,
      longHistory: Object.freeze({
        status: "not_run",
        reason,
        usedSlots: Object.freeze([] as const),
        notRunSlots: ecr001Wp15LongHistorySlotIds,
      }),
    });
  }

  const outcome = await input.runLongHistory();
  const validSlotPrefix =
    outcome.usedSlots.length <= ecr001Wp15LongHistorySlotIds.length &&
    outcome.usedSlots.every(
      (slotId, index) => ecr001Wp15LongHistorySlotIds[index] === slotId,
    );
  const publishedEvidence =
    outcome.status === "published" &&
    validSlotPrefix &&
    outcome.usedSlots.length >= 2;
  const status =
    publishedEvidence ? "published" : "unknown";
  const reason =
    status === "published"
      ? null
      : outcome.reason ??
        (validSlotPrefix
          ? "long_history_slot_evidence_incomplete"
          : "long_history_slot_evidence_invalid");
  const usedSlots = Object.freeze(
    validSlotPrefix ? [...outcome.usedSlots] : [],
  );
  const notRunSlots = Object.freeze(
    ecr001Wp15LongHistorySlotIds.filter(
      (slotId) => !usedSlots.includes(slotId),
    ),
  );
  const longHistory = Object.freeze({
    status,
    reason,
    usedSlots,
    notRunSlots,
  });

  return Object.freeze({
    status: status === "published" ? "completed" : "stopped",
    shortBatch: input.shortBatch,
    longHistory,
  });
}
