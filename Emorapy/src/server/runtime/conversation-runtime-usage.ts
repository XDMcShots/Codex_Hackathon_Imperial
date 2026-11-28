import type { ConversationRuntimeAttemptAdmissionReceipt } from "@/server/ai/conversation-runtime/contracts/attempt-admission";
import type { ConversationRuntimeAttemptResultEventRecord } from "@/server/runtime/conversation-runtime-attempt-service";
import { contentFreeCanonicalDigest } from "@/server/ai/provider-control/provider-execution-profile";
import {
  cost,
  type RateCard,
  type Valuation,
} from "@/server/usage-metering/valuation";
import {
  normalize,
  type Normalized,
  type Observation,
} from "@/server/usage-metering/observation";

type CostPolicyRef = Readonly<{ revision: string; digest: string }>;

export type ConversationRuntimeUsageBinding = Readonly<{
  profileDigest: string;
  modelProfileRevision: string;
  costPolicyRef: CostPolicyRef;
  purpose: string;
  classification: string;
  rateVersion: string;
  rateCard?: RateCard | undefined;
  toolCounts: Readonly<Record<string, number>>;
}>;

export type ConversationRuntimeUsageSourceEventIdentity = Readonly<{
  fixtureNamespace: string;
  operationId: string;
  graphId: string;
  nodeId: string;
  attemptId: string;
  admissionEventDigest: string;
  sequence: number;
  eventDigest: string;
  createdAt: string;
}>;

type ProviderObservation = Extract<
  ConversationRuntimeAttemptResultEventRecord["event"]["payload"],
  { source: "provider" }
>["observation"];
type ProviderUsage = ProviderObservation["usage"];

export type ConversationRuntimeUsageEvidence =
  | Readonly<{
      status: "observed";
      sourceEvent: ConversationRuntimeUsageSourceEventIdentity;
      provider: ProviderObservation["provider"];
      providerRequestId: ProviderObservation["providerRequestId"];
      returnedModel: ProviderObservation["returnedModel"];
      effectiveServiceTier: ProviderObservation["effectiveServiceTier"];
      outcome: ProviderObservation["outcome"];
      purpose: ProviderObservation["purpose"];
      modelProfileRevision: ProviderObservation["modelProfileRevision"];
      observedAt: ProviderObservation["observedAt"];
      usage: Readonly<
        Pick<
          ProviderUsage,
          | "inputTokens"
          | "cachedInputTokens"
          | "outputTokens"
          | "reasoningTokens"
          | "totalTokens"
          | "cacheWriteTokens"
          | "cacheWrite30mTokens"
          | "cacheWrite12hTokens"
          | "final"
        >
      >;
    }>
  | Readonly<{
      status: "pending";
      reason: string;
      sourceEvent: ConversationRuntimeUsageSourceEventIdentity;
    }>
  | Readonly<{
      status: "not_sent";
      reason: string;
      sourceEvent: ConversationRuntimeUsageSourceEventIdentity;
    }>
  | Readonly<{ status: "invalid_scope"; reason: string }>;

export type ConversationRuntimeUsageProjection =
  | Readonly<{
      status: "known";
      sourceEvent: ConversationRuntimeUsageSourceEventIdentity;
      observation: Observation;
      valuation: Extract<Valuation, { status: "known" }>;
    }>
  | Readonly<{
      status: "pending";
      reason: string;
      sourceEvent: ConversationRuntimeUsageSourceEventIdentity;
      observation?: Observation;
    }>
  | Readonly<{
      status: "not_sent";
      reason: string;
      sourceEvent: ConversationRuntimeUsageSourceEventIdentity;
    }>
  | Readonly<{
      status: "invalid_scope";
      reason: string;
    }>;

export type ConversationRuntimeUsageNormalizationResult =
  | Readonly<{
      status: "normalized";
      sourceEvent: ConversationRuntimeUsageSourceEventIdentity;
      normalized: Normalized;
    }>
  | Extract<ConversationRuntimeUsageProjection, { status: "pending" }>;

export type ConversationRuntimeUsageObservationFact = Readonly<{
  provider: string;
  requestId: string;
  model: string;
  tier: string;
  classification: string;
  rateVersion: string;
  input: number;
  cachedRead: number;
  cacheWrites: Readonly<Record<string, number>>;
  output: number;
  reasoning: number;
  total: number;
  tools: Readonly<Record<string, number>>;
}>;

export type ConversationRuntimeUsageSelectionTag =
  | Readonly<{
      kind: "usage";
      providerRequestId: string;
      providerFactDigest: string;
    }>
  | Readonly<{ kind: "not_sent" }>
  | Readonly<{ kind: "pending"; reason: string }>;

export type ConversationRuntimeUsageSlotSelection =
  | Readonly<{ status: "ready"; index: number }>
  | Readonly<{ status: "pending"; reason: string }>
  | Readonly<{ status: "conflict" }>;

export type ConversationRuntimeUsageObservationSelection =
  | Readonly<{
      status: "ready";
      kind: "usage";
      sourceEvent: ConversationRuntimeUsageSourceEventIdentity;
      observation: Observation;
    }>
  | Readonly<{
      status: "ready";
      kind: "not_sent";
      reason: string;
      sourceEvent: ConversationRuntimeUsageSourceEventIdentity;
    }>
  | Readonly<{ status: "pending"; reason: string }>
  | Readonly<{ status: "conflict" }>;

function sourceEventIdentity(
  fixtureNamespace: string,
  receipt: ConversationRuntimeAttemptAdmissionReceipt,
  resultEvent: ConversationRuntimeAttemptResultEventRecord,
): ConversationRuntimeUsageSourceEventIdentity {
  const { event } = resultEvent;
  return {
    fixtureNamespace,
    operationId: receipt.operationId,
    graphId: receipt.graphId,
    nodeId: receipt.nodeId,
    attemptId: receipt.attemptId,
    admissionEventDigest: receipt.eventDigest,
    sequence: event.sequence,
    eventDigest: event.eventDigest,
    createdAt: resultEvent.createdAt,
  };
}

function sameCostPolicyRef(left: CostPolicyRef, right: CostPolicyRef): boolean {
  return left.revision === right.revision && left.digest === right.digest;
}

function invalidScope(
  reason: string,
): Extract<ConversationRuntimeUsageEvidence, { status: "invalid_scope" }> {
  return { status: "invalid_scope", reason };
}

function pendingEvidence(
  reason: string,
  sourceEvent: ConversationRuntimeUsageSourceEventIdentity,
): Extract<ConversationRuntimeUsageEvidence, { status: "pending" }> {
  return { status: "pending", reason, sourceEvent };
}

function pending(
  reason: string,
  sourceEvent: ConversationRuntimeUsageSourceEventIdentity,
  observation?: Observation,
): Extract<ConversationRuntimeUsageProjection, { status: "pending" }> {
  return observation
    ? { status: "pending", reason, sourceEvent, observation }
    : { status: "pending", reason, sourceEvent };
}

function cacheWritesForObservation(
  total: number | null,
  ttl30m: number | null,
  ttl12h: number | null,
): Readonly<
  | { status: "known"; cacheWrites: Readonly<Record<string, number>> }
  | { status: "pending"; reason: string }
> {
  if (total === null) {
    return { status: "pending", reason: "missing_cache_write_total" };
  }
  if (total === 0) {
    if (
      (ttl30m !== null && ttl30m !== 0) ||
      (ttl12h !== null && ttl12h !== 0)
    ) {
      return { status: "pending", reason: "cache_write_ttl_mismatch" };
    }
    return { status: "known", cacheWrites: {} };
  }
  if (ttl30m === null || ttl12h === null) {
    return { status: "pending", reason: "missing_cache_write_ttl" };
  }
  if (BigInt(ttl30m) + BigInt(ttl12h) !== BigInt(total)) {
    return { status: "pending", reason: "cache_write_ttl_mismatch" };
  }
  return {
    status: "known",
    cacheWrites: { "30m": ttl30m, "12h": ttl12h },
  };
}

function hasAnyTokenUsage(
  usage: Readonly<{
    inputTokens: number | null;
    cachedInputTokens: number | null;
    outputTokens: number | null;
    reasoningTokens: number | null;
    totalTokens: number | null;
    cacheWriteTokens: number | null;
    cacheWrite30mTokens: number | null;
    cacheWrite12hTokens: number | null;
  }>,
): boolean {
  return [
    usage.inputTokens,
    usage.cachedInputTokens,
    usage.outputTokens,
    usage.reasoningTokens,
    usage.totalTokens,
    usage.cacheWriteTokens,
    usage.cacheWrite30mTokens,
    usage.cacheWrite12hTokens,
  ].some((value) => value !== null);
}

export function normalizeConversationRuntimeObservedUsage(
  evidence: Extract<ConversationRuntimeUsageEvidence, { status: "observed" }>,
  binding: Readonly<{
    classification: string;
    rateVersion: string | null;
    toolCounts: Readonly<Record<string, number>> | undefined;
  }>,
): ConversationRuntimeUsageNormalizationResult {
  const { sourceEvent } = evidence;
  if (binding.rateVersion === null) {
    return pending("missing_rate_binding", sourceEvent);
  }
  if (binding.toolCounts === undefined) {
    return pending("missing_tool_usage_binding", sourceEvent);
  }

  const cacheWrites = cacheWritesForObservation(
    evidence.usage.cacheWriteTokens,
    evidence.usage.cacheWrite30mTokens,
    evidence.usage.cacheWrite12hTokens,
  );
  if (cacheWrites.status === "pending") {
    return pending(cacheWrites.reason, sourceEvent);
  }

  const observation: Observation = {
    version: "1",
    provider: evidence.provider,
    requestId: evidence.providerRequestId,
    attemptId: sourceEvent.attemptId,
    operationId: sourceEvent.operationId,
    model: evidence.returnedModel,
    tier: evidence.effectiveServiceTier,
    sourceAt: evidence.observedAt,
    sequence: sourceEvent.sequence,
    final: evidence.usage.final,
    classification: binding.classification,
    rateVersion: binding.rateVersion,
    input: evidence.usage.inputTokens,
    cachedRead: evidence.usage.cachedInputTokens,
    cacheWrites: cacheWrites.cacheWrites,
    output: evidence.usage.outputTokens,
    reasoning: evidence.usage.reasoningTokens,
    total: evidence.usage.totalTokens,
    tools: binding.toolCounts,
  };

  try {
    return {
      status: "normalized",
      sourceEvent,
      normalized: normalize(observation),
    };
  } catch {
    return pending("invalid_usage_observation", sourceEvent, observation);
  }
}

export function conversationRuntimeUsageObservationFact(
  observation: Observation,
): ConversationRuntimeUsageObservationFact | null {
  if (
    observation.requestId === null ||
    observation.requestId.trim().length === 0 ||
    observation.model === null ||
    observation.tier === null ||
    observation.input === null ||
    observation.cachedRead === null ||
    observation.cacheWrites === null ||
    observation.output === null ||
    observation.reasoning === null ||
    observation.total === null ||
    observation.tools === null
  ) {
    return null;
  }
  return {
    provider: observation.provider,
    requestId: observation.requestId,
    model: observation.model,
    tier: observation.tier,
    classification: observation.classification,
    rateVersion: observation.rateVersion,
    input: observation.input,
    cachedRead: observation.cachedRead,
    cacheWrites: observation.cacheWrites,
    output: observation.output,
    reasoning: observation.reasoning,
    total: observation.total,
    tools: observation.tools,
  };
}

function isUnknownOrRecoveryBefore(
  record: ConversationRuntimeAttemptResultEventRecord,
  candidate: Exclude<ConversationRuntimeUsageSelectionTag, { kind: "pending" }>,
  candidateSequence: number,
): boolean {
  if (record.event.sequence >= candidateSequence) return false;
  const payload = record.event.payload;
  if (payload.source === "recovery") return true;
  if (
    payload.outcomeKind !== "outcome_unknown" ||
    (payload.observation.sendState !== "sent" &&
      payload.observation.sendState !== "unknown") ||
    candidate.kind !== "usage"
  ) {
    return false;
  }
  const priorRequestId = payload.observation.providerRequestId;
  return (
    priorRequestId === null || priorRequestId === candidate.providerRequestId
  );
}

export function selectConversationRuntimeUsageSlot(
  records: readonly ConversationRuntimeAttemptResultEventRecord[],
  tags: readonly ConversationRuntimeUsageSelectionTag[],
): ConversationRuntimeUsageSlotSelection {
  if (records.length !== tags.length) {
    return { status: "pending", reason: "event_history_unavailable" };
  }

  const candidates: Array<{
    index: number;
    tag: Exclude<ConversationRuntimeUsageSelectionTag, { kind: "pending" }>;
    sequence: number;
  }> = [];
  for (let index = 0; index < tags.length; index += 1) {
    const record = records[index];
    const tag = tags[index];
    if (!record || !tag) {
      return { status: "pending", reason: "event_history_unavailable" };
    }
    if (tag.kind === "pending") continue;
    if (tag.kind === "usage" && tag.providerRequestId.trim().length === 0) {
      return { status: "pending", reason: "usage_evidence_unavailable" };
    }
    candidates.push({ index, tag, sequence: record.event.sequence });
  }
  if (candidates.length === 0) {
    return { status: "pending", reason: "final_evidence_unavailable" };
  }

  const first = candidates[0];
  if (!first) {
    return { status: "pending", reason: "final_evidence_unavailable" };
  }
  for (let index = 1; index < candidates.length; index += 1) {
    const next = candidates[index];
    if (!next) {
      return { status: "pending", reason: "final_evidence_unavailable" };
    }
    if (
      first.tag.kind === "usage" &&
      next.tag.kind === "usage" &&
      first.tag.providerRequestId === next.tag.providerRequestId &&
      first.tag.providerFactDigest === next.tag.providerFactDigest
    ) {
      continue;
    }
    return { status: "conflict" };
  }

  const candidateSequences = new Set(
    candidates.map(({ sequence }) => sequence),
  );
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index];
    const tag = tags[index];
    if (!record || !tag) {
      return { status: "pending", reason: "event_history_unavailable" };
    }
    if (candidateSequences.has(record.event.sequence)) continue;
    if (isUnknownOrRecoveryBefore(record, first.tag, first.sequence)) continue;
    if (record.event.payload.source === "provider") {
      const { outcomeKind, observation } = record.event.payload;
      if (outcomeKind === "outcome_unknown" && first.tag.kind === "not_sent") {
        if (observation.sendState === "sent") {
          return { status: "conflict" };
        }
        return { status: "pending", reason: "provider_outcome_unknown" };
      }
      if (
        (first.tag.kind === "usage" && observation.sendState === "not_sent") ||
        (first.tag.kind === "not_sent" && observation.sendState === "sent") ||
        (first.tag.kind === "usage" &&
          outcomeKind === "outcome_unknown" &&
          observation.sendState === "sent")
      ) {
        return { status: "conflict" };
      }
    }
    return {
      status: "pending",
      reason: tag.kind === "pending" ? tag.reason : "event_history_conflict",
    };
  }

  return { status: "ready", index: first.index };
}

export function readConversationRuntimeUsageEvidence(
  input: Readonly<{
    fixtureNamespace: string;
    receipt: ConversationRuntimeAttemptAdmissionReceipt;
    resultEvent: ConversationRuntimeAttemptResultEventRecord;
  }>,
): ConversationRuntimeUsageEvidence {
  const { fixtureNamespace, receipt, resultEvent } = input;
  const { event } = resultEvent;
  const sourceEvent = sourceEventIdentity(
    fixtureNamespace,
    receipt,
    resultEvent,
  );
  const payload = event.payload;

  if (
    fixtureNamespace !== event.fixtureNamespace ||
    event.attemptId !== receipt.attemptId ||
    payload.operationId !== receipt.operationId ||
    payload.graphId !== receipt.graphId ||
    payload.nodeId !== receipt.nodeId ||
    payload.attemptId !== receipt.attemptId ||
    payload.admissionEventDigest !== receipt.eventDigest ||
    receipt.admission.operationId !== receipt.operationId ||
    receipt.admission.graphId !== receipt.graphId ||
    receipt.admission.nodeId !== receipt.nodeId ||
    receipt.admission.attemptId !== receipt.attemptId
  ) {
    return invalidScope("event_scope_mismatch");
  }

  if (payload.source === "recovery") {
    if (
      event.sequence !== 1 ||
      event.kind !== "result" ||
      receipt.firstTerminal?.eventDigest !== event.eventDigest
    ) {
      return invalidScope("recovery_event_mismatch");
    }
    return pendingEvidence(payload.reason, sourceEvent);
  }

  if (
    (event.sequence === 1 && event.kind !== "result") ||
    (event.sequence > 1 && event.kind !== "observation") ||
    (event.sequence === 1 &&
      receipt.firstTerminal?.eventDigest !== event.eventDigest) ||
    (event.sequence > 1 && receipt.firstTerminal === null)
  ) {
    return invalidScope("result_event_mismatch");
  }

  const native = payload.observation;
  if (
    native.operationId !== receipt.operationId ||
    native.attemptId !== receipt.attemptId ||
    native.snapshotId !== receipt.admission.snapshotId ||
    native.ordinal !== receipt.admission.ordinal ||
    native.purpose !== receipt.admission.purpose
  ) {
    return invalidScope("observation_scope_mismatch");
  }
  const usage = native.usage;
  if (native.sendState === "not_sent" || payload.outcomeKind === "not_sent") {
    if (
      native.sendState !== "not_sent" ||
      payload.outcomeKind !== "not_sent" ||
      native.outcome !== "failed_known"
    ) {
      return pendingEvidence("not_sent_state_conflict", sourceEvent);
    }
    if (hasAnyTokenUsage(usage)) {
      return pendingEvidence("not_sent_with_usage_conflict", sourceEvent);
    }
    return {
      status: "not_sent",
      reason: payload.reason ?? "not_sent",
      sourceEvent,
    };
  }
  if (native.sendState !== "sent") {
    return pendingEvidence("send_state_unresolved", sourceEvent);
  }
  if (native.outcome === "outcome_unknown") {
    return pendingEvidence("provider_outcome_unknown", sourceEvent);
  }
  return {
    status: "observed",
    sourceEvent,
    provider: native.provider,
    providerRequestId: native.providerRequestId,
    returnedModel: native.returnedModel,
    effectiveServiceTier: native.effectiveServiceTier,
    outcome: native.outcome,
    purpose: native.purpose,
    modelProfileRevision: native.modelProfileRevision,
    observedAt: native.observedAt,
    usage: {
      inputTokens: usage.inputTokens,
      cachedInputTokens: usage.cachedInputTokens,
      outputTokens: usage.outputTokens,
      reasoningTokens: usage.reasoningTokens,
      totalTokens: usage.totalTokens,
      cacheWriteTokens: usage.cacheWriteTokens,
      cacheWrite30mTokens: usage.cacheWrite30mTokens,
      cacheWrite12hTokens: usage.cacheWrite12hTokens,
      final: usage.final,
    },
  };
}

export function mapConversationRuntimeUsage(
  input: Readonly<{
    fixtureNamespace: string;
    receipt: ConversationRuntimeAttemptAdmissionReceipt;
    resultEvent: ConversationRuntimeAttemptResultEventRecord;
    binding?: ConversationRuntimeUsageBinding;
  }>,
): ConversationRuntimeUsageProjection {
  const { receipt, binding } = input;
  const evidence = readConversationRuntimeUsageEvidence(input);
  if (evidence.status !== "observed") return evidence;
  const { sourceEvent } = evidence;

  if (!binding) {
    return pending("missing_binding", sourceEvent);
  }
  if (
    binding.profileDigest !== receipt.admission.profileDigest ||
    binding.modelProfileRevision !== evidence.modelProfileRevision ||
    binding.purpose !== evidence.purpose ||
    binding.purpose !== receipt.admission.purpose ||
    !sameCostPolicyRef(binding.costPolicyRef, receipt.admission.costPolicyRef)
  ) {
    return invalidScope("binding_mismatch");
  }
  if (!binding.rateCard) {
    return pending("missing_rate", sourceEvent);
  }
  if (binding.toolCounts === undefined) {
    return pending("missing_tool_usage_binding", sourceEvent);
  }
  let valuation: Valuation;
  const normalization = normalizeConversationRuntimeObservedUsage(evidence, {
    classification: binding.classification,
    rateVersion: binding.rateVersion,
    toolCounts: binding.toolCounts,
  });
  if (normalization.status !== "normalized") return normalization;
  try {
    valuation = cost(normalization.normalized, binding.rateCard);
  } catch {
    return pending(
      "invalid_usage_observation",
      sourceEvent,
      normalization.normalized.observation,
    );
  }
  if (valuation.status !== "known") {
    return pending(
      valuation.reasons.join(",") || "valuation_unresolved",
      sourceEvent,
      normalization.normalized.observation,
    );
  }
  return {
    status: "known",
    sourceEvent,
    observation: normalization.normalized.observation,
    valuation,
  };
}

export function selectConversationRuntimeUsageObservation(
  input: Readonly<{
    fixtureNamespace: string;
    receipt: ConversationRuntimeAttemptAdmissionReceipt;
    resultEvents: readonly ConversationRuntimeAttemptResultEventRecord[];
    binding?: Readonly<{
      classification: string;
      rateVersion: string | null;
      toolCounts: Readonly<Record<string, number>> | undefined;
    }>;
  }>,
): ConversationRuntimeUsageObservationSelection {
  const tags: ConversationRuntimeUsageSelectionTag[] = [];
  const slots: Array<
    | Readonly<{
        kind: "usage";
        sourceEvent: ConversationRuntimeUsageSourceEventIdentity;
        observation: Observation;
      }>
    | Readonly<{
        kind: "not_sent";
        reason: string;
        sourceEvent: ConversationRuntimeUsageSourceEventIdentity;
      }>
    | Readonly<{ kind: "pending" }>
  > = [];

  for (const [index, resultEvent] of input.resultEvents.entries()) {
    if (resultEvent.event.sequence !== index + 1) {
      return { status: "pending", reason: "event_history_unavailable" };
    }
    const evidence = readConversationRuntimeUsageEvidence({
      fixtureNamespace: input.fixtureNamespace,
      receipt: input.receipt,
      resultEvent,
    });
    if (evidence.status === "invalid_scope") {
      return { status: "pending", reason: evidence.reason };
    }
    if (evidence.status === "pending") {
      tags.push({ kind: "pending", reason: evidence.reason });
      slots.push({ kind: "pending" });
      continue;
    }
    if (evidence.status === "not_sent") {
      tags.push({ kind: "not_sent" });
      slots.push({
        kind: "not_sent",
        reason: evidence.reason,
        sourceEvent: evidence.sourceEvent,
      });
      continue;
    }

    if (!input.binding) {
      return { status: "pending", reason: "missing_binding" };
    }
    const normalization = normalizeConversationRuntimeObservedUsage(
      evidence,
      input.binding,
    );
    if (normalization.status !== "normalized") {
      tags.push({ kind: "pending", reason: normalization.reason });
      slots.push({ kind: "pending" });
      continue;
    }
    if (normalization.normalized.status === "unresolved") {
      tags.push({
        kind: "pending",
        reason:
          normalization.normalized.reasons.join(",") || "usage_unresolved",
      });
      slots.push({ kind: "pending" });
      continue;
    }
    if (!normalization.normalized.observation.final) {
      tags.push({ kind: "pending", reason: "nonfinal_usage" });
      slots.push({ kind: "pending" });
      continue;
    }
    const fact = conversationRuntimeUsageObservationFact(
      normalization.normalized.observation,
    );
    if (!fact) {
      tags.push({
        kind: "pending",
        reason: "usage_evidence_unavailable",
      });
      slots.push({ kind: "pending" });
      continue;
    }
    tags.push({
      kind: "usage",
      providerRequestId: fact.requestId,
      providerFactDigest: contentFreeCanonicalDigest(
        "emorapy.ecr_usage_observation_fact.v1",
        fact,
      ),
    });
    slots.push({
      kind: "usage",
      sourceEvent: normalization.sourceEvent,
      observation: normalization.normalized.observation,
    });
  }

  const selected = selectConversationRuntimeUsageSlot(input.resultEvents, tags);
  if (selected.status !== "ready") return selected;
  const slot = slots[selected.index];
  if (!slot || slot.kind === "pending") {
    return { status: "pending", reason: "event_history_unavailable" };
  }
  if (slot.kind === "not_sent") {
    return {
      status: "ready",
      kind: "not_sent",
      reason: slot.reason,
      sourceEvent: slot.sourceEvent,
    };
  }
  return {
    status: "ready",
    kind: "usage",
    sourceEvent: slot.sourceEvent,
    observation: slot.observation,
  };
}
