import type { ConversationContextCountResult } from "@/server/ai/conversation-runtime/conversation-context-assembler";

export type Ecr001Wp15BudgetLane =
  | "personal_legacy"
  | "personal_ecr"
  | "shared_legacy"
  | "shared_ecr"
  | "shared_long_history";

export type Ecr001Wp15BudgetModel = "gpt-5.6-luna" | "gpt-5.6-sol";

export type Ecr001Wp15BudgetSlot = Readonly<{
  id: string;
  lane: Ecr001Wp15BudgetLane;
  model: Ecr001Wp15BudgetModel;
}>;

export const ecr001Wp15BudgetSlots = Object.freeze([
  Object.freeze({
    id: "personal_legacy_1",
    lane: "personal_legacy",
    model: "gpt-5.6-luna",
  }),
  Object.freeze({
    id: "personal_legacy_2",
    lane: "personal_legacy",
    model: "gpt-5.6-luna",
  }),
  Object.freeze({
    id: "personal_ecr_1",
    lane: "personal_ecr",
    model: "gpt-5.6-luna",
  }),
  Object.freeze({
    id: "personal_ecr_2",
    lane: "personal_ecr",
    model: "gpt-5.6-luna",
  }),
  Object.freeze({ id: "shared_legacy_1", lane: "shared_legacy", model: "gpt-5.6-sol" }),
  Object.freeze({ id: "shared_legacy_2", lane: "shared_legacy", model: "gpt-5.6-sol" }),
  Object.freeze({ id: "shared_ecr_1", lane: "shared_ecr", model: "gpt-5.6-sol" }),
  Object.freeze({ id: "shared_ecr_2", lane: "shared_ecr", model: "gpt-5.6-sol" }),
  Object.freeze({
    id: "shared_long_history_1",
    lane: "shared_long_history",
    model: "gpt-5.6-sol",
  }),
  Object.freeze({
    id: "shared_long_history_2",
    lane: "shared_long_history",
    model: "gpt-5.6-sol",
  }),
  Object.freeze({
    id: "shared_long_history_3",
    lane: "shared_long_history",
    model: "gpt-5.6-sol",
  }),
  Object.freeze({
    id: "shared_long_history_4",
    lane: "shared_long_history",
    model: "gpt-5.6-sol",
  }),
] as const satisfies readonly Ecr001Wp15BudgetSlot[]);

export const ecr001Wp15BudgetLimits = Object.freeze({
  maxCountCalls: 24,
  maxInputTokens: 12_000,
  maxOutputTokens: 800,
  maxBudgetNanoUsd: 1_250_000_000,
  inputNanoUsdPerToken: Object.freeze({
    "gpt-5.6-luna": 550,
    "gpt-5.6-sol": 11_000,
  }),
  outputNanoUsdPerToken: Object.freeze({
    "gpt-5.6-luna": 1_320,
    "gpt-5.6-sol": 22_000,
  }),
});

export const ecr001Wp15SharedLongSummaryOutputTokenLimit = 2_400 as const;

type BudgetReason =
  | "batch_stopped"
  | "admission_mismatch"
  | "admission_required"
  | "busy"
  | "count_cap"
  | "count_id_reused"
  | "count_ticket_mismatch"
  | "count_unavailable"
  | "invalid_count_evidence"
  | "invalid_count_request"
  | "generation_unknown"
  | "input_cap"
  | "model_mismatch"
  | "output_cap"
  | "request_digest_mismatch"
  | "slot_mismatch"
  | "slot_replayed"
  | "projection_digest_mismatch"
  | "reservation_cap";

type Blocked = Readonly<{ status: "blocked"; reason: BudgetReason }>;

export type Ecr001Wp15BudgetCountInput = Readonly<{
  lane: Ecr001Wp15BudgetLane;
  slotId: string;
  countId: string;
  model: Ecr001Wp15BudgetModel;
  expectedRequestDigest: string;
  expectedProjectionDigest: string;
  outputTokenLimit: number;
}>;

export type Ecr001Wp15BudgetCountTicket = Readonly<{
  schemaVersion: "ecr001_wp15_budget_count_ticket/1";
  sequence: number;
}>;

export type Ecr001Wp15BudgetProjectedCountInput = Readonly<{
  lane: Ecr001Wp15BudgetLane;
  slotId: string;
  countId: string;
  model: Ecr001Wp15BudgetModel;
  operationId: string;
  projectionDigest: string;
}>;

export type Ecr001Wp15BudgetProjectedCountResult =
  | Readonly<{
      status: "counted";
      projectionDigest: string;
      inputTokens: number;
      method: "provider_input_tokens";
    }>
  | Readonly<{ status: "unavailable" }>;

export type Ecr001Wp15BudgetVerifiedAdmissionEvidence = Readonly<{
  schemaVersion: "ecr001_wp15_native_admission_evidence/1";
  countId: string;
  lane: Ecr001Wp15BudgetLane;
  slotId: string;
  model: Ecr001Wp15BudgetModel;
  operationId: string;
  requestDigest: string;
  projectionDigest: string;
  inputTokens: number;
  outputTokenLimit: number;
}>;

type PreboundCountIntent = Ecr001Wp15BudgetCountInput &
  Readonly<{ kind: "prebound" }>;
type ProjectedCountIntent = Ecr001Wp15BudgetProjectedCountInput &
  Readonly<{ kind: "projected" }>;
type CountIntent = PreboundCountIntent | ProjectedCountIntent;
type StoredCountRecord = CountIntent & Readonly<{ inputTokens: number }>;

export type Ecr001Wp15BudgetSnapshot = Readonly<{
  status: "ready" | "stopped";
  stopReason: BudgetReason | null;
  countCallsStarted: number;
  countedInputs: readonly Readonly<{
    countId: string;
    lane: Ecr001Wp15BudgetLane;
    slotId: string;
    model: Ecr001Wp15BudgetModel;
    requestDigest: string | null;
    projectionDigest: string;
    inputTokens: number;
  }>[];
  generatedSlots: readonly string[];
  reservedNanoUsd: number;
  maxBudgetNanoUsd: number;
}>;

type GenerationOutcome<Value> =
  | Readonly<{ status: "completed"; value: Value }>
  | Readonly<{ status: "unknown" }>;

export type Ecr001Wp15BudgetGenerationReservation = Readonly<{
  reservedNanoUsd: number;
}>;

export type Ecr001Wp15BudgetGate = Readonly<{
  beginCount: (
    input: Ecr001Wp15BudgetCountInput,
  ) =>
    | Readonly<{
        status: "authorized";
        ticket: Ecr001Wp15BudgetCountTicket;
      }>
    | Blocked;
  completeCount: (
    ticket: Ecr001Wp15BudgetCountTicket,
    result: ConversationContextCountResult,
  ) =>
    | Readonly<{ status: "recorded"; countId: string; inputTokens: number }>
    | Blocked;
  beginProjectedCount: (
    input: Ecr001Wp15BudgetProjectedCountInput,
  ) =>
    | Readonly<{
        status: "authorized";
        ticket: Ecr001Wp15BudgetCountTicket;
      }>
    | Blocked;
  completeProjectedCount: (
    ticket: Ecr001Wp15BudgetCountTicket,
    result: Ecr001Wp15BudgetProjectedCountResult,
  ) =>
    | Readonly<{ status: "recorded"; countId: string; inputTokens: number }>
    | Blocked;
  runGeneration: <Value>(
    input: Readonly<{
      lane: Ecr001Wp15BudgetLane;
      slotId: string;
      countId: string;
      model: Ecr001Wp15BudgetModel;
      requestDigest: string;
      projectionDigest: string;
      outputTokenLimit: number;
    }>,
    generate: (
      reservation: Ecr001Wp15BudgetGenerationReservation,
    ) => Promise<GenerationOutcome<Value>>,
    admissionEvidence?: Ecr001Wp15BudgetVerifiedAdmissionEvidence,
  ) => Promise<
    | Readonly<{
        status: "generated";
        value: Value;
        reservedNanoUsd: number;
      }>
    | Readonly<{ status: "unknown"; reservedNanoUsd: number }>
    | Blocked
  >;
  snapshot: () => Ecr001Wp15BudgetSnapshot;
}>;

export type Ecr001Wp15BudgetGateOptions = Readonly<{
  summaryReservationPolicy?: Readonly<{
    slotId: "shared_long_history_1";
    outputTokenLimit: number;
    maxSpendNanoUsd: number;
  }>;
}>;

const slotsById = new Map<string, Ecr001Wp15BudgetSlot>(
  ecr001Wp15BudgetSlots.map((slot) => [slot.id, slot]),
);
const digestPattern = /^[a-f0-9]{64}$/;

function isSafeNonnegativeInteger(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

function isSafePositiveInteger(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0;
}

export function calculateEcr001Wp15GenerationReservationNanoUsd(
  model: Ecr001Wp15BudgetModel,
  outputTokenLimit: number,
): number {
  if (!isSafePositiveInteger(outputTokenLimit)) {
    throw new TypeError("invalid_ecr001_wp15_budget_output_limit");
  }
  const inputCost =
    ecr001Wp15BudgetLimits.maxInputTokens *
    ecr001Wp15BudgetLimits.inputNanoUsdPerToken[model];
  const outputCost =
    outputTokenLimit *
    ecr001Wp15BudgetLimits.outputNanoUsdPerToken[model];
  const reservation = inputCost + outputCost;
  if (!Number.isSafeInteger(reservation)) {
    throw new TypeError("invalid_ecr001_wp15_budget_reservation");
  }
  return reservation;
}

export function createEcr001Wp15BudgetGate(
  options: Ecr001Wp15BudgetGateOptions = {},
): Ecr001Wp15BudgetGate {
  const summaryReservationPolicy = options.summaryReservationPolicy;
  const maxBudgetNanoUsd =
    summaryReservationPolicy?.maxSpendNanoUsd ??
    ecr001Wp15BudgetLimits.maxBudgetNanoUsd;
  if (
    !isSafePositiveInteger(maxBudgetNanoUsd) ||
    maxBudgetNanoUsd > ecr001Wp15BudgetLimits.maxBudgetNanoUsd
  ) {
    throw new TypeError("invalid_ecr001_wp15_budget_cap");
  }
  if (summaryReservationPolicy) {
    const longHistorySlots = ecr001Wp15BudgetSlots.filter(
      (slot) => slot.lane === "shared_long_history",
    );
    const expectedMaxSpend =
      calculateEcr001Wp15GenerationReservationNanoUsd(
        longHistorySlots[0]!.model,
        ecr001Wp15SharedLongSummaryOutputTokenLimit,
      ) +
      longHistorySlots
        .slice(1)
        .reduce(
          (total, slot) =>
            total +
            calculateEcr001Wp15GenerationReservationNanoUsd(
              slot.model,
              ecr001Wp15BudgetLimits.maxOutputTokens,
            ),
          0,
        );
    if (
      summaryReservationPolicy.slotId !== "shared_long_history_1" ||
      summaryReservationPolicy.outputTokenLimit !==
        ecr001Wp15SharedLongSummaryOutputTokenLimit ||
      maxBudgetNanoUsd !== expectedMaxSpend
    ) {
      throw new TypeError("invalid_ecr001_wp15_summary_reservation_policy");
    }
  }
  const counts = new Map<string, StoredCountRecord>();
  const generatedSlots = new Set<string>();
  const consumedCounts = new Set<string>();
  let countCallsStarted = 0;
  let activeTicket: Ecr001Wp15BudgetCountTicket | null = null;
  let activeIntent: CountIntent | null = null;
  let busy = false;
  let stopReason: BudgetReason | null = null;
  let reservedNanoUsd = 0;

  function blocked(reason: BudgetReason): Blocked {
    return Object.freeze({ status: "blocked", reason });
  }

  function stop(reason: BudgetReason): Blocked {
    stopReason = reason;
    activeTicket = null;
    activeIntent = null;
    busy = false;
    return blocked(reason);
  }

  function validateIntent(input: CountIntent): BudgetReason | null {
    const slot = slotsById.get(input.slotId);
    if (!slot || slot.lane !== input.lane) return "slot_mismatch";
    if (slot.model !== input.model) return "model_mismatch";
    if (typeof input.countId !== "string" || input.countId.trim().length === 0) {
      return "invalid_count_request";
    }
    if (input.kind === "prebound") {
      if (
        !digestPattern.test(input.expectedRequestDigest) ||
        !digestPattern.test(input.expectedProjectionDigest) ||
        !isSafePositiveInteger(input.outputTokenLimit)
      ) {
        return "invalid_count_request";
      }
    } else if (
      (input.lane !== "personal_ecr" &&
        input.lane !== "shared_ecr" &&
        input.lane !== "shared_long_history") ||
      typeof input.operationId !== "string" ||
      input.operationId.trim().length === 0 ||
      !digestPattern.test(input.projectionDigest)
    ) {
      return "invalid_count_request";
    }
    if (counts.has(input.countId)) return "count_id_reused";
    return null;
  }

  function beginCountIntent(input: CountIntent) {
    if (stopReason !== null) return blocked("batch_stopped");
    if (busy) return blocked("busy");
    if (countCallsStarted >= ecr001Wp15BudgetLimits.maxCountCalls) {
      return blocked("count_cap");
    }
    const reason = validateIntent(input);
    if (reason !== null) return blocked(reason);
    if (generatedSlots.has(input.slotId)) return blocked("slot_replayed");

    const intent = Object.freeze({ ...input });
    const ticket = Object.freeze({
      schemaVersion: "ecr001_wp15_budget_count_ticket/1" as const,
      sequence: countCallsStarted + 1,
    });
    activeTicket = ticket;
    activeIntent = intent;
    busy = true;
    countCallsStarted += 1;
    return Object.freeze({ status: "authorized", ticket });
  }

  function beginCount(
    input: Ecr001Wp15BudgetCountInput,
  ): ReturnType<Ecr001Wp15BudgetGate["beginCount"]> {
    // Retained for legacy and existing A0 fixtures with a prebound generation.
    return beginCountIntent({ ...input, kind: "prebound" });
  }

  function beginProjectedCount(
    input: Ecr001Wp15BudgetProjectedCountInput,
  ): ReturnType<Ecr001Wp15BudgetGate["beginProjectedCount"]> {
    // Native wrappers use this projection-only path and later provide verified admission to generation.
    return beginCountIntent({ ...input, kind: "projected" });
  }

  function completeCountIntent(
    ticket: Ecr001Wp15BudgetCountTicket,
    result: ConversationContextCountResult | Ecr001Wp15BudgetProjectedCountResult,
    expectedKind: CountIntent["kind"],
  ) {
    if (stopReason !== null) return blocked("batch_stopped");
    const intent = activeIntent;
    if (!busy || activeTicket !== ticket || intent === null) {
      return stop("count_ticket_mismatch");
    }
    if (intent.kind !== expectedKind) return stop("count_ticket_mismatch");
    if (result.status === "unavailable") return stop("count_unavailable");
    if (
      result.method !== "provider_input_tokens" ||
      !isSafeNonnegativeInteger(result.inputTokens)
    ) {
      return stop("invalid_count_evidence");
    }
    if (intent.kind === "prebound") {
      if (!("requestDigest" in result)) {
        return stop("invalid_count_evidence");
      }
      if (result.requestDigest !== intent.expectedRequestDigest) {
        return stop("request_digest_mismatch");
      }
      if (result.projectionDigest !== intent.expectedProjectionDigest) {
        return stop("projection_digest_mismatch");
      }
    } else {
      if ("requestDigest" in result) {
        return stop("invalid_count_evidence");
      }
      if (result.projectionDigest !== intent.projectionDigest) {
        return stop("projection_digest_mismatch");
      }
    }

    counts.set(intent.countId, Object.freeze({ ...intent, inputTokens: result.inputTokens }));
    activeTicket = null;
    activeIntent = null;
    busy = false;
    return Object.freeze({
      status: "recorded",
      countId: intent.countId,
      inputTokens: result.inputTokens,
    });
  }

  function completeCount(
    ticket: Ecr001Wp15BudgetCountTicket,
    result: ConversationContextCountResult,
  ): ReturnType<Ecr001Wp15BudgetGate["completeCount"]> {
    return completeCountIntent(ticket, result, "prebound");
  }

  function completeProjectedCount(
    ticket: Ecr001Wp15BudgetCountTicket,
    result: Ecr001Wp15BudgetProjectedCountResult,
  ): ReturnType<Ecr001Wp15BudgetGate["completeProjectedCount"]> {
    return completeCountIntent(ticket, result, "projected");
  }

  async function runGeneration<Value>(
    input: Readonly<{
      lane: Ecr001Wp15BudgetLane;
      slotId: string;
      countId: string;
      model: Ecr001Wp15BudgetModel;
      requestDigest: string;
      projectionDigest: string;
      outputTokenLimit: number;
    }>,
    generate: (
      reservation: Ecr001Wp15BudgetGenerationReservation,
    ) => Promise<GenerationOutcome<Value>>,
    admissionEvidence?: Ecr001Wp15BudgetVerifiedAdmissionEvidence,
  ): Promise<
    | Readonly<{ status: "generated"; value: Value; reservedNanoUsd: number }>
    | Readonly<{ status: "unknown"; reservedNanoUsd: number }>
    | Blocked
  > {
    if (stopReason !== null) return blocked("batch_stopped");
    if (busy) return blocked("busy");
    const slot = slotsById.get(input.slotId);
    if (!slot || slot.lane !== input.lane) return blocked("slot_mismatch");
    if (slot.model !== input.model) return blocked("model_mismatch");
    if (generatedSlots.has(slot.id)) {
      return blocked("slot_replayed");
    }

    const count = counts.get(input.countId);
    if (
      count === undefined ||
      consumedCounts.has(input.countId) ||
      count.slotId !== slot.id ||
      count.lane !== slot.lane ||
      count.model !== slot.model
    ) {
      return blocked("slot_mismatch");
    }
    if (count.kind === "prebound") {
      if (input.requestDigest !== count.expectedRequestDigest) {
        return blocked("request_digest_mismatch");
      }
      if (input.projectionDigest !== count.expectedProjectionDigest) {
        return blocked("projection_digest_mismatch");
      }
      if (input.outputTokenLimit !== count.outputTokenLimit) {
        return blocked("invalid_count_request");
      }
    } else {
      if (!admissionEvidence) return blocked("admission_required");
      if (
        admissionEvidence.schemaVersion !==
          "ecr001_wp15_native_admission_evidence/1" ||
        admissionEvidence.countId !== count.countId ||
        admissionEvidence.operationId !== count.operationId
      ) {
        return blocked("admission_mismatch");
      }
      if (
        admissionEvidence.lane !== count.lane ||
        admissionEvidence.slotId !== count.slotId
      ) {
        return blocked("slot_mismatch");
      }
      if (
        admissionEvidence.model !== count.model
      ) {
        return blocked("model_mismatch");
      }
      if (
        !digestPattern.test(input.requestDigest) ||
        admissionEvidence.requestDigest !== input.requestDigest
      ) {
        return blocked("request_digest_mismatch");
      }
      if (
        admissionEvidence.projectionDigest !== count.projectionDigest ||
        input.projectionDigest !== count.projectionDigest
      ) {
        return blocked("projection_digest_mismatch");
      }
      if (admissionEvidence.inputTokens !== count.inputTokens) {
        return blocked("invalid_count_evidence");
      }
      if (admissionEvidence.outputTokenLimit !== input.outputTokenLimit) {
        return blocked("invalid_count_request");
      }
    }
    if (count.inputTokens > ecr001Wp15BudgetLimits.maxInputTokens) {
      return blocked("input_cap");
    }
    if (!isSafePositiveInteger(input.outputTokenLimit)) {
      return blocked("output_cap");
    }
    if (summaryReservationPolicy) {
      if (slot.lane !== "shared_long_history") return blocked("slot_mismatch");
      const expectedOutputLimit =
        slot.id === summaryReservationPolicy.slotId
          ? summaryReservationPolicy.outputTokenLimit
          : ecr001Wp15BudgetLimits.maxOutputTokens;
      if (input.outputTokenLimit !== expectedOutputLimit) {
        return blocked("output_cap");
      }
    } else if (
      input.outputTokenLimit > ecr001Wp15BudgetLimits.maxOutputTokens
    ) {
      return blocked("output_cap");
    }

    const reservation = calculateEcr001Wp15GenerationReservationNanoUsd(
      slot.model,
      summaryReservationPolicy
        ? input.outputTokenLimit
        : ecr001Wp15BudgetLimits.maxOutputTokens,
    );
    const nextReservation = reservedNanoUsd + reservation;
    if (
      !Number.isSafeInteger(nextReservation) ||
      nextReservation > maxBudgetNanoUsd
    ) {
      return stop("reservation_cap");
    }

    consumedCounts.add(count.countId);
    generatedSlots.add(slot.id);
    reservedNanoUsd = nextReservation;
    busy = true;
    let outcome: GenerationOutcome<Value>;
    try {
      outcome = await generate(
        Object.freeze({ reservedNanoUsd: reservation }),
      );
    } catch {
      outcome = { status: "unknown" };
    } finally {
      busy = false;
    }
    if (outcome.status !== "completed") {
      stopReason = "generation_unknown";
      return Object.freeze({ status: "unknown", reservedNanoUsd });
    }
    return Object.freeze({
      status: "generated",
      value: outcome.value,
      reservedNanoUsd,
    });
  }

  function snapshot(): Ecr001Wp15BudgetSnapshot {
    return Object.freeze({
      status: stopReason === null ? "ready" : "stopped",
      stopReason,
      countCallsStarted,
      countedInputs: Object.freeze(
        [...counts.values()].map((count) =>
          Object.freeze({
            countId: count.countId,
            lane: count.lane,
            slotId: count.slotId,
            model: count.model,
            requestDigest:
              count.kind === "prebound" ? count.expectedRequestDigest : null,
            projectionDigest:
              count.kind === "prebound"
                ? count.expectedProjectionDigest
                : count.projectionDigest,
            inputTokens: count.inputTokens,
          }),
        ),
      ),
      generatedSlots: Object.freeze([...generatedSlots]),
      reservedNanoUsd,
      maxBudgetNanoUsd,
    });
  }

  return Object.freeze({
    beginCount,
    completeCount,
    beginProjectedCount,
    completeProjectedCount,
    runGeneration,
    snapshot,
  });
}
