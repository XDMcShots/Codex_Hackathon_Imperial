import { isDeepStrictEqual } from "node:util";

import type { ContextSnapshot } from "@/server/ai/conversation-runtime/contracts/context";
import type {
  SourceRef,
  TurnIdentity,
} from "@/server/ai/conversation-runtime/contracts/turn";
import type {
  ConversationContextAssemblerInput,
  ConversationContextAssemblerResult,
} from "@/server/ai/conversation-runtime/conversation-context-assembler";
import type {
  OpenClawSessionEntry,
  OpenClawSessionProjection,
} from "@/server/ai/conversation-runtime/openclaw-session-projection";

type NeedsCompaction = Extract<
  ConversationContextAssemblerResult,
  { status: "needs_compaction" }
>;
type PlannedCompaction = Extract<
  ConversationCompactionPlanResult,
  { status: "planned" }
>;
type CanonicalMessage = ContextSnapshot["messages"][number];
type ProjectedMessageEntry = Extract<OpenClawSessionEntry, { type: "message" }>;
type ProjectedCoreMessage = ProjectedMessageEntry["message"];

export type ConversationCompactionRetention = Readonly<{
  revision: string;
  reserveTokens: number;
  keepRecentTokens: number;
}>;

export type ConversationCompactionPlanResult =
  | Readonly<{
      status: "planned";
      originalInput: ConversationContextAssemblerInput;
      turn: TurnIdentity;
      scopeBinding: Readonly<{
        threadId: string;
        epoch: string;
        scopeDigest: string;
        readThroughSeq: string;
        dependencyRefs: readonly SourceRef[];
      }>;
      retention: ConversationCompactionRetention;
      firstKeptEntryId: string;
      candidate: Readonly<{
        throughSeq: string;
        sourceRefs: readonly SourceRef[];
      }>;
      retainedMessages: readonly CanonicalMessage[];
      messagesToSummarize: readonly ProjectedCoreMessage[];
      turnPrefixMessages: readonly ProjectedCoreMessage[];
      isSplitTurn: boolean;
      previousSummary: string | null;
      tokensBeforeEstimate: number;
    }>
  | Readonly<{ status: "not_applicable"; reason: "no_new_prefix" }>
  | Readonly<{
      status: "blocked";
      reason:
        | "invalid_input"
        | "cancelled"
        | "core_unavailable"
        | "core_error"
        | "source_mismatch";
    }>;

type CoreSettings = Readonly<{
  enabled: true;
  reserveTokens: number;
  keepRecentTokens: number;
}>;
type CoreConstraints = Readonly<{
  requestBoundary: Readonly<{ entryId: string; preserve: true }>;
}>;
type CorePreparation = Readonly<{
  firstKeptEntryId: string;
  messagesToSummarize: readonly unknown[];
  turnPrefixMessages: readonly unknown[];
  isSplitTurn: boolean;
  tokensBefore: number;
  previousSummary?: string;
}>;
type CorePrepareCompaction = (
  pathEntries: OpenClawSessionEntry[],
  settings: CoreSettings,
  requestState: undefined,
  constraints: CoreConstraints,
) => unknown;

type CapturedValidatedInput = NeedsCompaction["validatedInput"];

let corePrepareCompactionPromise: Promise<CorePrepareCompaction> | null = null;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function deepFreeze<T>(value: T): T {
  if (typeof value !== "object" || value === null || Object.isFrozen(value)) {
    return value;
  }
  Object.freeze(value);
  if (Array.isArray(value)) {
    for (const child of value) deepFreeze(child);
  } else {
    for (const child of Object.values(value as Record<string, unknown>)) {
      deepFreeze(child);
    }
  }
  return value;
}

function blocked(
  reason: Extract<
    ConversationCompactionPlanResult,
    { status: "blocked" }
  >["reason"],
): ConversationCompactionPlanResult {
  return deepFreeze({ status: "blocked" as const, reason });
}

function isAborted(signal: AbortSignal | undefined): boolean {
  try {
    return signal?.aborted === true;
  } catch {
    return true;
  }
}

function validRetention(
  value: unknown,
): value is ConversationCompactionRetention {
  if (
    !isRecord(value) ||
    Object.keys(value).length !== 3 ||
    Object.keys(value).some(
      (key) => !["revision", "reserveTokens", "keepRecentTokens"].includes(key),
    ) ||
    typeof value.revision !== "string" ||
    value.revision.length === 0 ||
    !Number.isSafeInteger(value.reserveTokens) ||
    (value.reserveTokens as number) <= 0 ||
    !Number.isSafeInteger(value.keepRecentTokens) ||
    (value.keepRecentTokens as number) < 0
  ) {
    return false;
  }
  return true;
}

function messageEntryId(source: SourceRef): string {
  return `message:${JSON.stringify([
    source.threadId,
    source.sourceId,
    source.revision,
    source.seq,
  ])}`;
}

function projectedBodyMatches(
  entry: ProjectedMessageEntry,
  message: CanonicalMessage,
): boolean {
  if (message.sourceRef === null) return false;
  if (
    message.role === "user" &&
    message.sourceRef.author.kind === "human" &&
    entry.message.role === "user"
  ) {
    return (
      message.speakerId === message.sourceRef.author.actorId &&
      entry.message.content === message.content &&
      entry.message.__openclaw.senderId === message.speakerId
    );
  }
  if (
    message.role === "assistant" &&
    message.sourceRef.author.kind === "assistant" &&
    entry.message.role === "assistant"
  ) {
    return (
      message.speakerId === null &&
      isDeepStrictEqual(entry.message.content, [
        { type: "text", text: message.content },
      ])
    );
  }
  return false;
}

function sameSourceRef(first: SourceRef, second: SourceRef): boolean {
  return isDeepStrictEqual(first, second);
}

function sourceRefsAreOrderedAndUnique(refs: readonly SourceRef[]): boolean {
  const ids = new Set<string>();
  let previousSequence = -1n;
  for (const ref of refs) {
    if (
      ids.has(ref.sourceId) ||
      !/^(0|[1-9][0-9]*)$/.test(ref.seq) ||
      BigInt(ref.seq) <= previousSequence
    ) {
      return false;
    }
    ids.add(ref.sourceId);
    previousSequence = BigInt(ref.seq);
  }
  return true;
}

async function loadCorePrepareCompaction(): Promise<CorePrepareCompaction> {
  if (corePrepareCompactionPromise !== null)
    return corePrepareCompactionPromise;
  corePrepareCompactionPromise = (async () => {
    const moduleValue: unknown =
      await import("@/server/ai/conversation-runtime/upstream-v2/openclaw-core.mjs");
    if (
      !isRecord(moduleValue) ||
      typeof moduleValue.prepareCompaction !== "function"
    ) {
      throw new Error("Pinned core export unavailable.");
    }
    return moduleValue.prepareCompaction as CorePrepareCompaction;
  })();
  return corePrepareCompactionPromise;
}

function captureInput(
  untrustedResult: NeedsCompaction,
  untrustedRetention: ConversationCompactionRetention,
): Readonly<{
  validatedInput: CapturedValidatedInput;
  retention: ConversationCompactionRetention;
}> | null {
  try {
    const pressure = structuredClone(untrustedResult.pressure);
    if (
      !isRecord(untrustedResult) ||
      untrustedResult.status !== "needs_compaction" ||
      !isRecord(pressure) ||
      !Number.isSafeInteger(pressure.inputTokens) ||
      (pressure.inputTokens as number) < 0 ||
      ![
        pressure.exceedsSoftThreshold,
        pressure.exceedsHardInputLimit,
        pressure.exceedsWindow,
      ].some((exceeded) => exceeded === true) ||
      !isDeepStrictEqual(
        pressure.inputTokens,
        untrustedResult.validatedInput.countEvidence.inputTokens,
      ) ||
      !validRetention(untrustedRetention)
    ) {
      return null;
    }
    const validatedInput = structuredClone(untrustedResult.validatedInput);
    const retention = structuredClone(untrustedRetention);
    return {
      validatedInput,
      retention,
    };
  } catch {
    return null;
  }
}

function validateProjectedMessageIdentity(
  input: ConversationContextAssemblerInput,
  projection: OpenClawSessionProjection,
): readonly ProjectedMessageEntry[] | null {
  const entries = projection.entries.filter(
    (entry): entry is ProjectedMessageEntry => entry.type === "message",
  );
  if (entries.length !== input.messages.length) return null;
  for (const [index, message] of input.messages.entries()) {
    if (
      message.sourceRef === null ||
      entries[index]?.id !== messageEntryId(message.sourceRef) ||
      !projectedBodyMatches(entries[index]!, message)
    ) {
      return null;
    }
  }
  return entries;
}

function isCorePreparation(value: unknown): value is CorePreparation {
  return (
    isRecord(value) &&
    typeof value.firstKeptEntryId === "string" &&
    value.firstKeptEntryId.length > 0 &&
    Array.isArray(value.messagesToSummarize) &&
    Array.isArray(value.turnPrefixMessages) &&
    typeof value.isSplitTurn === "boolean" &&
    Number.isSafeInteger(value.tokensBefore) &&
    (value.tokensBefore as number) >= 0 &&
    (value.previousSummary === undefined ||
      typeof value.previousSummary === "string")
  );
}

function plannedResult(
  input: ConversationContextAssemblerInput,
  retention: ConversationCompactionRetention,
  entries: readonly ProjectedMessageEntry[],
  preparation: CorePreparation,
): ConversationCompactionPlanResult {
  const firstKeptEntryIndex = entries.findIndex(
    (entry) => entry.id === preparation.firstKeptEntryId,
  );
  if (firstKeptEntryIndex < 0) return blocked("source_mismatch");

  const expectedPrefix = entries
    .slice(0, firstKeptEntryIndex)
    .map((entry) => entry.message);
  const summarizedMessages = [
    ...preparation.messagesToSummarize,
    ...preparation.turnPrefixMessages,
  ];
  if (!isDeepStrictEqual(summarizedMessages, expectedPrefix)) {
    return blocked("source_mismatch");
  }

  const checkpointSummary = input.checkpoint?.summary;
  if (preparation.previousSummary !== checkpointSummary) {
    return blocked("source_mismatch");
  }
  if (
    (!preparation.isSplitTurn && preparation.turnPrefixMessages.length > 0) ||
    (preparation.isSplitTurn && preparation.turnPrefixMessages.length === 0)
  ) {
    return blocked("source_mismatch");
  }

  const firstKeptEntry = entries[firstKeptEntryIndex];
  if (firstKeptEntry === undefined) return blocked("source_mismatch");
  const firstKeptMessageIndex = input.messages.findIndex(
    (message) =>
      message.sourceRef !== null &&
      messageEntryId(message.sourceRef) === firstKeptEntry.id,
  );
  if (firstKeptMessageIndex !== firstKeptEntryIndex) {
    return blocked("source_mismatch");
  }

  const retainedEntries = entries.slice(firstKeptEntryIndex);
  const retainedMessages = input.messages.slice(firstKeptMessageIndex);
  if (retainedEntries.length !== retainedMessages.length) {
    return blocked("source_mismatch");
  }
  const triggerRefsInInput = input.messages.filter(
    (message) =>
      message.sourceRef !== null &&
      sameSourceRef(message.sourceRef, input.turn.trigger.source),
  );
  const triggerRefsInPrefix =
    retainedMessages.length === input.messages.length
      ? 0
      : input.messages
          .slice(0, firstKeptMessageIndex)
          .filter(
            (message) =>
              message.sourceRef !== null &&
              sameSourceRef(message.sourceRef, input.turn.trigger.source),
          ).length;
  const triggerRefsInTail = retainedMessages.filter(
    (message) =>
      message.sourceRef !== null &&
      sameSourceRef(message.sourceRef, input.turn.trigger.source),
  );
  if (
    triggerRefsInInput.length !== 1 ||
    triggerRefsInPrefix !== 0 ||
    triggerRefsInTail.length !== 1
  ) {
    return blocked("source_mismatch");
  }

  const prefixMessages = input.messages.slice(0, firstKeptMessageIndex);
  const prefixRefs: SourceRef[] = [];
  for (const message of prefixMessages) {
    if (message.sourceRef === null) return blocked("source_mismatch");
    prefixRefs.push(message.sourceRef);
  }
  if (prefixRefs.length === 0) return blocked("source_mismatch");

  const sourceRefs = [...(input.checkpoint?.sourceRefs ?? []), ...prefixRefs];
  if (
    !sourceRefsAreOrderedAndUnique(sourceRefs) ||
    sourceRefs.some((ref) => sameSourceRef(ref, input.turn.trigger.source)) ||
    !isDeepStrictEqual(
      sourceRefs,
      input.scope.dependencyRefs.slice(0, sourceRefs.length),
    )
  ) {
    return blocked("source_mismatch");
  }
  const throughSeq = prefixRefs.at(-1)?.seq;
  if (
    throughSeq === undefined ||
    BigInt(throughSeq) >= BigInt(input.turn.trigger.source.seq) ||
    BigInt(throughSeq) > BigInt(input.turn.readThroughSeq)
  ) {
    return blocked("source_mismatch");
  }

  return deepFreeze({
    status: "planned" as const,
    originalInput: structuredClone(input),
    turn: structuredClone(input.turn),
    scopeBinding: {
      threadId: input.scope.threadId,
      epoch: input.scope.epoch,
      scopeDigest: input.scope.scopeDigest,
      readThroughSeq: input.turn.readThroughSeq,
      dependencyRefs: structuredClone(input.scope.dependencyRefs),
    },
    retention: structuredClone(retention),
    firstKeptEntryId: preparation.firstKeptEntryId,
    candidate: {
      throughSeq,
      sourceRefs: structuredClone(sourceRefs),
    },
    retainedMessages: structuredClone(retainedMessages),
    messagesToSummarize: structuredClone(
      preparation.messagesToSummarize,
    ) as ProjectedCoreMessage[],
    turnPrefixMessages: structuredClone(
      preparation.turnPrefixMessages,
    ) as ProjectedCoreMessage[],
    isSplitTurn: preparation.isSplitTurn,
    previousSummary: preparation.previousSummary ?? null,
    tokensBeforeEstimate: preparation.tokensBefore,
  });
}

export async function planConversationCompaction(
  untrustedResult: NeedsCompaction,
  untrustedRetention: ConversationCompactionRetention,
  signal?: AbortSignal,
): Promise<ConversationCompactionPlanResult> {
  const captured = captureInput(untrustedResult, untrustedRetention);
  if (captured === null) return blocked("invalid_input");
  const capturedSignal = signal;
  if (isAborted(capturedSignal)) return blocked("cancelled");

  const { originalInput, sessionProjection } = captured.validatedInput;
  if (
    !Array.isArray(originalInput.messages) ||
    !Array.isArray(sessionProjection.entries)
  ) {
    return blocked("invalid_input");
  }
  const messageEntries = validateProjectedMessageIdentity(
    originalInput,
    sessionProjection,
  );
  if (messageEntries === null) return blocked("source_mismatch");

  const triggerMessageEntries = messageEntries.filter((entry, index) => {
    const message = originalInput.messages[index];
    return (
      message?.sourceRef !== null &&
      message?.sourceRef !== undefined &&
      sameSourceRef(message.sourceRef, originalInput.turn.trigger.source) &&
      entry.message.role === "user"
    );
  });
  if (triggerMessageEntries.length !== 1) return blocked("invalid_input");
  const triggerEntryId = triggerMessageEntries[0]?.id;
  if (triggerEntryId === undefined) return blocked("invalid_input");
  if (isAborted(capturedSignal)) return blocked("cancelled");

  let prepareCompaction: CorePrepareCompaction;
  try {
    prepareCompaction = await loadCorePrepareCompaction();
  } catch {
    return blocked(
      isAborted(capturedSignal) ? "cancelled" : "core_unavailable",
    );
  }
  if (isAborted(capturedSignal)) return blocked("cancelled");

  let rawResult: unknown;
  try {
    rawResult = prepareCompaction(
      structuredClone([...sessionProjection.entries]),
      {
        enabled: true,
        reserveTokens: captured.retention.reserveTokens,
        keepRecentTokens: captured.retention.keepRecentTokens,
      },
      undefined,
      { requestBoundary: { entryId: triggerEntryId, preserve: true } },
    );
  } catch {
    return blocked(isAborted(capturedSignal) ? "cancelled" : "core_error");
  }
  if (isAborted(capturedSignal)) return blocked("cancelled");
  if (!isRecord(rawResult) || typeof rawResult.ok !== "boolean") {
    return blocked("source_mismatch");
  }
  if (!rawResult.ok) return blocked("core_error");
  if (!("value" in rawResult)) return blocked("source_mismatch");
  if (rawResult.value === undefined) {
    return deepFreeze({
      status: "not_applicable" as const,
      reason: "no_new_prefix" as const,
    });
  }
  if (!isCorePreparation(rawResult.value)) return blocked("source_mismatch");
  if (
    rawResult.value.messagesToSummarize.length === 0 &&
    rawResult.value.turnPrefixMessages.length === 0
  ) {
    return blocked("source_mismatch");
  }
  return plannedResult(
    originalInput,
    captured.retention,
    messageEntries,
    rawResult.value,
  );
}

type CapturedEarlierPlanInput = Readonly<{
  needsCompaction: NeedsCompaction;
  previousPlan: PlannedCompaction;
}>;

function captureEarlierPlanInput(
  untrustedResult: NeedsCompaction,
  untrustedPreviousPlan: PlannedCompaction,
): CapturedEarlierPlanInput | null {
  try {
    const needsCompaction = structuredClone(untrustedResult);
    const previousPlan = structuredClone(untrustedPreviousPlan);
    if (
      !isRecord(needsCompaction) ||
      needsCompaction.status !== "needs_compaction" ||
      !isRecord(previousPlan) ||
      previousPlan.status !== "planned" ||
      !validRetention(previousPlan.retention) ||
      captureInput(
        needsCompaction as NeedsCompaction,
        previousPlan.retention,
      ) === null
    ) {
      return null;
    }
    return {
      needsCompaction: deepFreeze(needsCompaction as NeedsCompaction),
      previousPlan: deepFreeze(previousPlan as unknown as PlannedCompaction),
    };
  } catch {
    return null;
  }
}

type CutRelation = "same" | "earlier" | "invalid";

function compareCutToPrevious(
  previous: PlannedCompaction,
  candidate: PlannedCompaction,
  expectedRetention: ConversationCompactionRetention,
): CutRelation {
  if (
    !isDeepStrictEqual(candidate.originalInput, previous.originalInput) ||
    !isDeepStrictEqual(candidate.turn, previous.turn) ||
    !isDeepStrictEqual(candidate.scopeBinding, previous.scopeBinding) ||
    candidate.previousSummary !== previous.previousSummary ||
    candidate.tokensBeforeEstimate !== previous.tokensBeforeEstimate ||
    candidate.retention.revision !== expectedRetention.revision ||
    candidate.retention.reserveTokens !== expectedRetention.reserveTokens ||
    candidate.retention.keepRecentTokens !== expectedRetention.keepRecentTokens
  ) {
    return "invalid";
  }

  const previousRefs = previous.candidate.sourceRefs;
  const candidateRefs = candidate.candidate.sourceRefs;
  if (
    candidateRefs.length === 0 ||
    candidateRefs.length > previousRefs.length ||
    candidate.candidate.throughSeq !== candidateRefs.at(-1)?.seq
  ) {
    return "invalid";
  }
  for (const [index, ref] of candidateRefs.entries()) {
    if (!sameSourceRef(ref, previousRefs[index]!)) return "invalid";
  }

  const previousTail = previous.retainedMessages;
  const candidateTail = candidate.retainedMessages;
  if (
    previousTail.length === 0 ||
    candidateTail.length < previousTail.length ||
    !isDeepStrictEqual(
      candidateTail.slice(candidateTail.length - previousTail.length),
      previousTail,
    )
  ) {
    return "invalid";
  }
  const firstRetained = candidateTail[0];
  if (
    firstRetained === undefined ||
    firstRetained.sourceRef === null ||
    messageEntryId(firstRetained.sourceRef) !== candidate.firstKeptEntryId
  ) {
    return "invalid";
  }

  if (candidateRefs.length === previousRefs.length) {
    return candidate.candidate.throughSeq === previous.candidate.throughSeq &&
      candidate.firstKeptEntryId === previous.firstKeptEntryId &&
      isDeepStrictEqual(
        candidate.retainedMessages,
        previous.retainedMessages,
      ) &&
      isDeepStrictEqual(
        candidate.messagesToSummarize,
        previous.messagesToSummarize,
      ) &&
      isDeepStrictEqual(
        candidate.turnPrefixMessages,
        previous.turnPrefixMessages,
      ) &&
      candidate.isSplitTurn === previous.isSplitTurn
      ? "same"
      : "invalid";
  }

  if (
    BigInt(candidate.candidate.throughSeq) >=
    BigInt(previous.candidate.throughSeq)
  ) {
    return "invalid";
  }
  return "earlier";
}

function nextKeepRecentTarget(target: number): number | null {
  if (target >= Number.MAX_SAFE_INTEGER) return null;
  return target > Math.floor(Number.MAX_SAFE_INTEGER / 2)
    ? Number.MAX_SAFE_INTEGER
    : target * 2;
}

export async function planEarlierConversationCompaction(
  untrustedResult: NeedsCompaction,
  untrustedPreviousPlan: PlannedCompaction,
  signal?: AbortSignal,
): Promise<ConversationCompactionPlanResult> {
  const captured = captureEarlierPlanInput(
    untrustedResult,
    untrustedPreviousPlan,
  );
  if (captured === null) return blocked("invalid_input");
  const capturedSignal = signal;
  if (isAborted(capturedSignal)) return blocked("cancelled");

  const { needsCompaction, previousPlan } = captured;
  const baseRetention = previousPlan.retention;
  const runPlan = async (
    retention: ConversationCompactionRetention,
  ): Promise<ConversationCompactionPlanResult> => {
    try {
      const result = await planConversationCompaction(
        needsCompaction,
        retention,
        capturedSignal,
      );
      return isAborted(capturedSignal) ? blocked("cancelled") : result;
    } catch {
      return blocked(isAborted(capturedSignal) ? "cancelled" : "core_error");
    }
  };

  const verifiedPrevious = await runPlan(baseRetention);
  if (verifiedPrevious.status === "blocked") return verifiedPrevious;
  if (
    verifiedPrevious.status !== "planned" ||
    !isDeepStrictEqual(verifiedPrevious, previousPlan)
  ) {
    return blocked("source_mismatch");
  }

  const baseKeepRecentTokens = baseRetention.keepRecentTokens;
  if (baseKeepRecentTokens >= Number.MAX_SAFE_INTEGER) {
    return blocked("core_error");
  }

  let lowerTarget = baseKeepRecentTokens;
  let upperTarget: number | null = null;
  let upperResult: ConversationCompactionPlanResult | null = null;
  let bracketProbes = 0;
  let target = Math.max(1, baseKeepRecentTokens + 1);

  while (bracketProbes < 54) {
    const result = await runPlan({
      ...baseRetention,
      keepRecentTokens: target,
    });
    bracketProbes += 1;
    if (result.status === "blocked") return result;
    if (result.status === "not_applicable") {
      upperTarget = target;
      upperResult = result;
      break;
    }
    const relation = compareCutToPrevious(previousPlan, result, {
      ...baseRetention,
      keepRecentTokens: target,
    });
    if (relation === "invalid") return blocked("source_mismatch");
    if (relation === "earlier") {
      upperTarget = target;
      upperResult = result;
      break;
    }

    lowerTarget = target;
    const nextTarget = nextKeepRecentTarget(target);
    if (nextTarget === null) return blocked("core_error");
    target = nextTarget;
  }
  if (upperTarget === null || upperResult === null) {
    return blocked("core_error");
  }

  let binaryUpperTarget: number = upperTarget;
  let binaryProbes = 0;
  while (binaryUpperTarget - lowerTarget > 1 && binaryProbes < 54) {
    const middleTarget =
      lowerTarget + Math.floor((binaryUpperTarget - lowerTarget) / 2);
    if (
      !Number.isSafeInteger(middleTarget) ||
      middleTarget <= lowerTarget ||
      middleTarget >= binaryUpperTarget
    ) {
      return blocked("core_error");
    }
    const result = await runPlan({
      ...baseRetention,
      keepRecentTokens: middleTarget,
    });
    binaryProbes += 1;
    if (result.status === "blocked") return result;
    if (result.status === "not_applicable") {
      binaryUpperTarget = middleTarget;
      upperResult = result;
      continue;
    }
    const relation = compareCutToPrevious(previousPlan, result, {
      ...baseRetention,
      keepRecentTokens: middleTarget,
    });
    if (relation === "invalid") return blocked("source_mismatch");
    if (relation === "same") {
      lowerTarget = middleTarget;
    } else {
      binaryUpperTarget = middleTarget;
      upperResult = result;
    }
  }
  if (binaryUpperTarget - lowerTarget > 1 || upperResult === null) {
    return blocked("core_error");
  }
  return upperResult;
}
