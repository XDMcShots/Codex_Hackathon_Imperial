import { createHash } from "node:crypto";

export const privateContextAuthorityContractVersion =
  "private_context_authority.v2" as const;

export const privateContextModes = [
  "ordinary",
  "current_segment_only",
] as const;

export type PrivateContextMode = (typeof privateContextModes)[number];

const privateContextSegmentDigestDomain =
  "emorapy.private_context_segment.v1" as const;
const privateContextSegmentDigestAuthorityVersion =
  "private_context_authority.v1" as const;

export type PrivateContextAuthorityProvenance =
  "legacy_backfill" | "legacy_writer" | "new_write";

export type PrivateMessageFutureModelUseState =
  "eligible" | "withdrawn" | "deleted_or_ineligible" | "legacy_unknown";

export type PrivateContextSegmentAuthority = Readonly<{
  id: string;
  threadId: string;
  ownerUserId: string;
  segmentOrdinal: number;
  provenance: PrivateContextAuthorityProvenance;
  fixtureNamespace: string;
  createdAt: string;
}>;

export type PrivateThreadContextAuthority = Readonly<{
  threadId: string;
  ownerUserId: string;
  currentContextSegmentId: string;
  continuityEpoch: number;
  eligibilityEpoch: number;
  lastTriggerOrdinal: number;
  authorityVersion: number;
  lifecycleVersion: number;
  correctionVersion: number;
  safetyVersion: number;
  contextMode: PrivateContextMode;
  contextModeVersion: number;
  provenance: PrivateContextAuthorityProvenance;
  fixtureNamespace: string;
  createdAt: string;
  updatedAt: string;
}>;

export type PrivateMessageContextAuthority = Readonly<{
  id: string;
  threadId: string;
  ownerUserId: string;
  authorType: "human" | "private_ai";
  status: "committed" | "invalidated";
  version: number;
  threadSequence: number;
  modelRunId: string | null;
  contextSegmentId: string;
  continuityEpoch: number;
  triggerOrdinal: number | null;
  replyToTriggerOrdinal: number | null;
  futureModelUseState: PrivateMessageFutureModelUseState;
  futureModelUseVersion: number;
  contextAuthorityProvenance: PrivateContextAuthorityProvenance;
  contextAuthorityRecordedAt: string;
  fixtureNamespace: string;
}>;

export type PrivateModelRunSourceBinding = Readonly<{
  runId: string;
  threadId: string;
  ownerUserId: string;
  sourceMessageId: string;
  status: "validated" | "withheld";
  fixtureNamespace: string;
}>;

export type PrivateMessageEffectiveFutureUse = Readonly<{
  eligible: boolean;
  reason:
    | "eligible"
    | "thread_inactive"
    | "message_not_committed"
    | "future_model_use_not_eligible"
    | "outside_current_continuity_epoch"
    | "outside_current_context_segment";
}>;

export type PrivateContextAuthorityReadModel = Readonly<{
  contractVersion: typeof privateContextAuthorityContractVersion;
  thread: Readonly<{
    id: string;
    ownerUserId: string;
    status: "active" | "archived";
    version: number;
    fixtureNamespace: string;
  }>;
  authority: PrivateThreadContextAuthority;
  currentSegment: PrivateContextSegmentAuthority &
    Readonly<{ contextSegmentDigest: string }>;
  segments: readonly (PrivateContextSegmentAuthority &
    Readonly<{ contextSegmentDigest: string }>)[];
  messages: readonly (PrivateMessageContextAuthority &
    Readonly<{
      effectiveFutureUse: PrivateMessageEffectiveFutureUse;
    }>)[];
  modelRunSourceBindings: readonly PrivateModelRunSourceBinding[];
}>;

export const privateContextAuthorityReconciliationIssueCodes = [
  "thread_identity_invalid",
  "scope_mismatch",
  "authority_revision_invalid",
  "context_mode_invalid",
  "segment_identity_invalid",
  "current_segment_missing",
  "message_identity_invalid",
  "message_segment_epoch_mismatch",
  "message_epoch_order_invalid",
  "human_trigger_shape_invalid",
  "human_trigger_order_invalid",
  "ai_reply_shape_invalid",
  "ai_run_source_invalid",
  "future_use_shape_invalid",
  "last_trigger_ordinal_mismatch",
] as const;

export type PrivateContextAuthorityReconciliationIssueCode =
  (typeof privateContextAuthorityReconciliationIssueCodes)[number];

export class PrivateContextAuthorityReconciliationError extends Error {
  readonly code: PrivateContextAuthorityReconciliationIssueCode;

  constructor(code: PrivateContextAuthorityReconciliationIssueCode) {
    super(`Private context authority reconciliation failed: ${code}.`);
    this.name = "PrivateContextAuthorityReconciliationError";
    this.code = code;
  }
}

function isSafeNonnegativeInteger(value: number) {
  return Number.isSafeInteger(value) && value >= 0;
}

function isSafePositiveInteger(value: number) {
  return Number.isSafeInteger(value) && value > 0;
}

function isCanonicalIsoTimestamp(value: string) {
  const date = new Date(value);
  return !Number.isNaN(date.getTime()) && date.toISOString() === value;
}

function fail(code: PrivateContextAuthorityReconciliationIssueCode): never {
  throw new PrivateContextAuthorityReconciliationError(code);
}

export function privateContextSegmentDigest(
  segment: PrivateContextSegmentAuthority,
) {
  const persistedIdentityTuple = [
    privateContextSegmentDigestDomain,
    privateContextSegmentDigestAuthorityVersion,
    segment.fixtureNamespace,
    segment.ownerUserId,
    segment.threadId,
    segment.id,
    segment.segmentOrdinal,
  ] as const;

  return createHash("sha256")
    .update(JSON.stringify(persistedIdentityTuple), "utf8")
    .digest("hex");
}

export function effectivePrivateMessageFutureUse(
  thread: Pick<PrivateContextAuthorityReadModel["thread"], "status">,
  authority: Pick<
    PrivateThreadContextAuthority,
    "currentContextSegmentId" | "continuityEpoch"
  >,
  message: Pick<
    PrivateMessageContextAuthority,
    "status" | "futureModelUseState" | "continuityEpoch" | "contextSegmentId"
  >,
): PrivateMessageEffectiveFutureUse {
  if (thread.status !== "active") {
    return { eligible: false, reason: "thread_inactive" };
  }
  if (message.status !== "committed") {
    return { eligible: false, reason: "message_not_committed" };
  }
  if (message.futureModelUseState !== "eligible") {
    return { eligible: false, reason: "future_model_use_not_eligible" };
  }
  if (message.continuityEpoch !== authority.continuityEpoch) {
    return {
      eligible: false,
      reason: "outside_current_continuity_epoch",
    };
  }
  if (message.contextSegmentId !== authority.currentContextSegmentId) {
    return {
      eligible: false,
      reason: "outside_current_context_segment",
    };
  }
  return { eligible: true, reason: "eligible" };
}

function assertScopeIsConsistent(model: PrivateContextAuthorityReadModel) {
  if (
    !model.thread.id ||
    !model.thread.ownerUserId ||
    !model.thread.fixtureNamespace ||
    !isSafePositiveInteger(model.thread.version)
  ) {
    fail("thread_identity_invalid");
  }
  const scope = {
    threadId: model.thread.id,
    ownerUserId: model.thread.ownerUserId,
    fixtureNamespace: model.thread.fixtureNamespace,
  };
  const matchesScope = (candidate: typeof scope) =>
    candidate.threadId === scope.threadId &&
    candidate.ownerUserId === scope.ownerUserId &&
    candidate.fixtureNamespace === scope.fixtureNamespace;

  if (model.contractVersion !== privateContextAuthorityContractVersion) {
    fail("authority_revision_invalid");
  }
  if (!matchesScope(model.authority)) fail("scope_mismatch");
  if (!matchesScope(model.currentSegment)) fail("scope_mismatch");
  if (model.segments.some((segment) => !matchesScope(segment))) {
    fail("scope_mismatch");
  }
  if (model.messages.some((message) => !matchesScope(message))) {
    fail("scope_mismatch");
  }
  if (model.modelRunSourceBindings.some((run) => !matchesScope(run))) {
    fail("scope_mismatch");
  }
}

function assertAuthorityFieldsAreValid(
  authority: PrivateThreadContextAuthority,
) {
  if (
    !isSafePositiveInteger(authority.continuityEpoch) ||
    !isSafePositiveInteger(authority.eligibilityEpoch) ||
    !isSafeNonnegativeInteger(authority.lastTriggerOrdinal) ||
    !isSafePositiveInteger(authority.authorityVersion) ||
    !isSafePositiveInteger(authority.lifecycleVersion) ||
    !isSafeNonnegativeInteger(authority.correctionVersion) ||
    !isSafeNonnegativeInteger(authority.safetyVersion) ||
    !privateContextModes.includes(authority.contextMode) ||
    !isSafePositiveInteger(authority.contextModeVersion) ||
    !isCanonicalIsoTimestamp(authority.createdAt) ||
    !isCanonicalIsoTimestamp(authority.updatedAt) ||
    authority.updatedAt < authority.createdAt
  ) {
    if (
      !privateContextModes.includes(authority.contextMode) ||
      !isSafePositiveInteger(authority.contextModeVersion)
    ) {
      fail("context_mode_invalid");
    }
    fail("authority_revision_invalid");
  }
}

function assertSegmentsAreValid(model: PrivateContextAuthorityReadModel) {
  const segmentIds = new Set<string>();
  const segmentOrdinals = new Set<number>();
  for (const segment of model.segments) {
    if (
      !segment.id ||
      !isSafePositiveInteger(segment.segmentOrdinal) ||
      !isCanonicalIsoTimestamp(segment.createdAt) ||
      segment.contextSegmentDigest !== privateContextSegmentDigest(segment) ||
      segmentIds.has(segment.id) ||
      segmentOrdinals.has(segment.segmentOrdinal)
    ) {
      fail("segment_identity_invalid");
    }
    segmentIds.add(segment.id);
    segmentOrdinals.add(segment.segmentOrdinal);
  }
  const orderedSegments = [...model.segments].sort(
    (left, right) =>
      left.segmentOrdinal - right.segmentOrdinal ||
      left.id.localeCompare(right.id),
  );
  if (
    orderedSegments.some(
      (segment, index) => segment.segmentOrdinal !== index + 1,
    )
  ) {
    fail("segment_identity_invalid");
  }
  const persistedCurrentSegment = model.segments.find(
    (segment) => segment.id === model.authority.currentContextSegmentId,
  );
  if (
    !persistedCurrentSegment ||
    model.currentSegment.id !== model.authority.currentContextSegmentId ||
    model.currentSegment.contextSegmentDigest !==
      privateContextSegmentDigest(model.currentSegment) ||
    model.currentSegment.contextSegmentDigest !==
      persistedCurrentSegment.contextSegmentDigest ||
    model.currentSegment.segmentOrdinal !== orderedSegments.length ||
    model.currentSegment.provenance !== persistedCurrentSegment.provenance ||
    model.currentSegment.createdAt !== persistedCurrentSegment.createdAt
  ) {
    fail("current_segment_missing");
  }
}

function assertMessageIdentityAndFutureUse(
  model: PrivateContextAuthorityReadModel,
) {
  const segmentIds = new Set(model.segments.map((segment) => segment.id));
  const messageIds = new Set<string>();
  const threadSequences = new Set<number>();
  let priorContinuityEpoch = 0;
  for (const message of model.messages) {
    if (
      !message.id ||
      !isSafePositiveInteger(message.version) ||
      !isSafePositiveInteger(message.threadSequence) ||
      !isSafePositiveInteger(message.continuityEpoch) ||
      !isSafeNonnegativeInteger(message.futureModelUseVersion) ||
      !isCanonicalIsoTimestamp(message.contextAuthorityRecordedAt) ||
      !segmentIds.has(message.contextSegmentId) ||
      messageIds.has(message.id) ||
      threadSequences.has(message.threadSequence)
    ) {
      fail("message_identity_invalid");
    }
    messageIds.add(message.id);
    threadSequences.add(message.threadSequence);
    if (message.continuityEpoch > model.authority.continuityEpoch) {
      fail("message_segment_epoch_mismatch");
    }
    if (message.continuityEpoch < priorContinuityEpoch) {
      fail("message_epoch_order_invalid");
    }
    priorContinuityEpoch = message.continuityEpoch;

    if (
      message.status === "invalidated" &&
      message.futureModelUseState !== "deleted_or_ineligible"
    ) {
      fail("future_use_shape_invalid");
    }
    if (
      (message.futureModelUseState === "legacy_unknown" &&
        message.futureModelUseVersion !== 0) ||
      (message.futureModelUseState !== "legacy_unknown" &&
        !isSafePositiveInteger(message.futureModelUseVersion))
    ) {
      fail("future_use_shape_invalid");
    }
    if (
      (message.contextAuthorityProvenance === "legacy_backfill" ||
        message.contextAuthorityProvenance === "legacy_writer") &&
      message.futureModelUseState !== "legacy_unknown" &&
      message.futureModelUseState !== "deleted_or_ineligible"
    ) {
      fail("future_use_shape_invalid");
    }
    if (message.contextAuthorityProvenance === "new_write") {
      if (
        (message.authorType === "human" &&
          message.futureModelUseState === "legacy_unknown") ||
        (message.authorType === "private_ai" &&
          message.futureModelUseState === "eligible")
      ) {
        fail("future_use_shape_invalid");
      }
    }
    const expectedEffectiveFutureUse = effectivePrivateMessageFutureUse(
      model.thread,
      model.authority,
      message,
    );
    if (
      message.effectiveFutureUse.eligible !==
        expectedEffectiveFutureUse.eligible ||
      message.effectiveFutureUse.reason !== expectedEffectiveFutureUse.reason
    ) {
      fail("future_use_shape_invalid");
    }
  }
}

function assertCausalBindings(model: PrivateContextAuthorityReadModel) {
  const messageById = new Map(
    model.messages.map((message) => [message.id, message]),
  );
  const runById = new Map<string, PrivateModelRunSourceBinding>();
  for (const run of model.modelRunSourceBindings) {
    const source = messageById.get(run.sourceMessageId);
    if (
      !run.runId ||
      !run.sourceMessageId ||
      runById.has(run.runId) ||
      !source ||
      source.authorType !== "human"
    ) {
      fail("ai_run_source_invalid");
    }
    runById.set(run.runId, run);
  }
  const humanMessagesByEpoch = new Map<
    number,
    PrivateContextAuthorityReadModel["messages"][number][]
  >();
  const materializedRunIds = new Set<string>();

  for (const message of model.messages) {
    if (message.authorType === "human") {
      if (
        !isSafePositiveInteger(message.triggerOrdinal ?? 0) ||
        message.replyToTriggerOrdinal !== null ||
        message.modelRunId !== null
      ) {
        fail("human_trigger_shape_invalid");
      }
      const humanMessages =
        humanMessagesByEpoch.get(message.continuityEpoch) ?? [];
      humanMessages.push(message);
      humanMessagesByEpoch.set(message.continuityEpoch, humanMessages);
      continue;
    }

    if (
      message.triggerOrdinal !== null ||
      !isSafePositiveInteger(message.replyToTriggerOrdinal ?? 0) ||
      message.modelRunId === null
    ) {
      fail("ai_reply_shape_invalid");
    }
    const run = runById.get(message.modelRunId);
    const source = run ? messageById.get(run.sourceMessageId) : undefined;
    if (
      !run ||
      run.status !== "validated" ||
      !source ||
      source.authorType !== "human" ||
      source.threadSequence >= message.threadSequence ||
      source.triggerOrdinal !== message.replyToTriggerOrdinal ||
      source.continuityEpoch !== message.continuityEpoch ||
      source.contextSegmentId !== message.contextSegmentId ||
      materializedRunIds.has(message.modelRunId)
    ) {
      fail("ai_run_source_invalid");
    }
    materializedRunIds.add(message.modelRunId);
  }

  for (const [epoch, humanMessages] of humanMessagesByEpoch) {
    const sorted = [...humanMessages].sort(
      (left, right) =>
        left.threadSequence - right.threadSequence ||
        left.id.localeCompare(right.id),
    );
    if (sorted.some((message, index) => message.triggerOrdinal !== index + 1)) {
      fail("human_trigger_order_invalid");
    }
    if (
      epoch === model.authority.continuityEpoch &&
      sorted.length !== model.authority.lastTriggerOrdinal
    ) {
      fail("last_trigger_ordinal_mismatch");
    }
  }

  if (
    !humanMessagesByEpoch.has(model.authority.continuityEpoch) &&
    model.authority.lastTriggerOrdinal !== 0
  ) {
    fail("last_trigger_ordinal_mismatch");
  }
}

export type PrivateContextAuthorityReconciliationResult = Readonly<{
  status: "reconciled";
  contractVersion: typeof privateContextAuthorityContractVersion;
  threadId: string;
  currentContextSegmentDigest: string;
  continuityEpoch: number;
  eligibilityEpoch: number;
  lastTriggerOrdinal: number;
  checkedSegmentCount: number;
  checkedMessageCount: number;
  checkedHumanTriggerCount: number;
  checkedAiReplyCount: number;
}>;

export function reconcilePrivateContextAuthority(
  model: PrivateContextAuthorityReadModel,
): PrivateContextAuthorityReconciliationResult {
  assertScopeIsConsistent(model);
  assertAuthorityFieldsAreValid(model.authority);
  assertSegmentsAreValid(model);
  assertMessageIdentityAndFutureUse(model);
  assertCausalBindings(model);

  return {
    status: "reconciled",
    contractVersion: privateContextAuthorityContractVersion,
    threadId: model.thread.id,
    currentContextSegmentDigest: model.currentSegment.contextSegmentDigest,
    continuityEpoch: model.authority.continuityEpoch,
    eligibilityEpoch: model.authority.eligibilityEpoch,
    lastTriggerOrdinal: model.authority.lastTriggerOrdinal,
    checkedSegmentCount: model.segments.length,
    checkedMessageCount: model.messages.length,
    checkedHumanTriggerCount: model.messages.filter(
      (message) => message.authorType === "human",
    ).length,
    checkedAiReplyCount: model.messages.filter(
      (message) => message.authorType === "private_ai",
    ).length,
  };
}
