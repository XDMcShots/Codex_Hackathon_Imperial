import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";

import {
  contextSnapshotSchema,
  conversationModelProfileSchema,
  conversationPolicySchema,
  scopeProjectionSchema,
  type ContextSnapshot,
} from "@/server/ai/conversation-runtime/contracts/context";
import {
  turnIdentitySchema,
  type SourceRef,
} from "@/server/ai/conversation-runtime/contracts/turn";
import {
  buildConversationInputCountProjection,
  type ConversationInputCountProjection as EcrConversationInputCountProjection,
} from "@/server/ai/conversation-runtime/conversation-request-preflight";
import {
  projectOpenClawSession,
  type OpenClawSessionProjection,
} from "@/server/ai/conversation-runtime/openclaw-session-projection";
import {
  createCompactedConversationRequestPreview,
  createInitialConversationRequestPreview,
  type CompletedToolFrame,
  type ProviderRequestPreview,
} from "@/server/ai/conversation-runtime/openai-conversation-replay";
import {
  buildConversationResponseRequest,
  type ConversationRequestInput,
} from "@/server/ai/conversation-runtime/openai-wire";

const idSchema = z.string().min(1);
const decimalStringSchema = z.string().regex(/^(0|[1-9][0-9]*)$/);
const digestSchema = z.string().regex(/^[a-f0-9]{64}$/);
const safeNonnegativeIntegerSchema = z
  .number()
  .int()
  .nonnegative()
  .refine(Number.isSafeInteger);
const positiveSafeIntegerSchema = z
  .number()
  .int()
  .positive()
  .refine(Number.isSafeInteger);

const budgetProfileSchema = z
  .object({
    revision: idSchema,
    modelProfileRevision: idSchema,
    window: positiveSafeIntegerSchema,
    maxInputTokens: positiveSafeIntegerSchema,
    outputReserve: safeNonnegativeIntegerSchema,
    safetyMargin: safeNonnegativeIntegerSchema,
    compactionTriggerTokens: positiveSafeIntegerSchema,
  })
  .strict();

const readStampSchema = z
  .object({
    viewDigest: digestSchema,
    readThroughSeq: decimalStringSchema,
  })
  .strict();

const assemblerInputSchema = z
  .object({
    turn: turnIdentitySchema,
    scope: scopeProjectionSchema,
    checkpoint: contextSnapshotSchema.shape.checkpoint,
    messages: contextSnapshotSchema.shape.messages,
    caseBrief: contextSnapshotSchema.shape.blocks.shape.caseBrief.optional(),
    completedToolFrame: z
      .custom<CompletedToolFrame>(
        (value) =>
          typeof value === "object" && value !== null && !Array.isArray(value),
      )
      .optional(),
    readStamp: readStampSchema,
    policy: conversationPolicySchema,
    profile: conversationModelProfileSchema,
    safetyIdentifier: idSchema,
    snapshotId: idSchema,
    assembledAt: z.string().datetime({ offset: false }),
    budgetProfile: budgetProfileSchema,
  })
  .strict();

const countResultSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("unavailable") }).strict(),
  z
    .object({
      status: z.literal("counted"),
      requestDigest: digestSchema,
      projectionDigest: digestSchema,
      inputTokens: safeNonnegativeIntegerSchema,
      method: z.enum([
        "provider_input_tokens",
        "conservative_estimate",
        "test_fixture",
      ]),
    })
    .strict(),
]);

export const conversationRuntimeCountResultSchema = countResultSchema;

export type ConversationContextAssemblerInput = z.infer<
  typeof assemblerInputSchema
>;

export type ConversationInputCountProjection =
  EcrConversationInputCountProjection;

export type ConversationContextCountResult = z.infer<typeof countResultSchema>;

export type ConversationContextCountInput = (
  projection: ConversationInputCountProjection,
  signal?: AbortSignal,
) => Promise<ConversationContextCountResult>;

export type ConversationContextAssemblerBlockReason =
  | "invalid_input"
  | "unsupported_blocks"
  | "projection_failed"
  | "count_unavailable"
  | "invalid_count"
  | "cancelled";

export type ConversationContextCountEvidence = Readonly<{
  requestDigest: string;
  projectionDigest: string;
  inputTokens: number;
  method: "provider_input_tokens" | "conservative_estimate" | "test_fixture";
}>;

export type ConversationContextPressure = Readonly<{
  inputTokens: number;
  softThreshold: number;
  hardInputLimit: number;
  window: number;
  reserveAndMargin: number;
  exceedsSoftThreshold: boolean;
  exceedsHardInputLimit: boolean;
  exceedsWindow: boolean;
}>;

type BlockedResult = Readonly<{
  status: "blocked";
  reason: ConversationContextAssemblerBlockReason;
}>;

type CountedEvidence = ConversationContextCountEvidence;

type ValidatedInput = Readonly<{
  originalInput: ConversationContextAssemblerInput;
  sessionProjection: OpenClawSessionProjection;
  actualPreview: ProviderRequestPreview;
  countProjection: ConversationInputCountProjection;
  countEvidence: CountedEvidence;
}>;

export type ConversationContextAssemblerResult =
  | Readonly<{
      status: "ready";
      snapshot: ContextSnapshot;
      conversation: ConversationRequestInput;
      actualPreview: ProviderRequestPreview;
      countProjection: ConversationInputCountProjection;
      countEvidence: CountedEvidence;
    }>
  | Readonly<{
      status: "needs_compaction";
      pressure: ConversationContextPressure;
      validatedInput: ValidatedInput;
    }>
  | BlockedResult;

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
  reason: ConversationContextAssemblerBlockReason,
): BlockedResult {
  return deepFreeze({ status: "blocked" as const, reason });
}

function sha256Utf8(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function refsForInput(input: ConversationContextAssemblerInput): SourceRef[] {
  return [
    ...(input.checkpoint?.sourceRefs ?? []),
    ...input.messages.map((message) => message.sourceRef!).filter(Boolean),
  ];
}

function validateSourceMessages(
  input: ConversationContextAssemblerInput,
): boolean {
  if (input.messages.length === 0) return false;
  const participantIds = new Set(input.turn.participants);
  for (const message of input.messages) {
    const sourceRef = message.sourceRef;
    if (
      sourceRef === null ||
      message.id !== sourceRef.sourceId ||
      message.toolCalls.length !== 0 ||
      message.toolCallId !== null
    ) {
      return false;
    }
    if (message.role === "user") {
      if (
        sourceRef.author.kind !== "human" ||
        sourceRef.author.actorId !== message.speakerId ||
        message.speakerId === null ||
        !participantIds.has(message.speakerId)
      ) {
        return false;
      }
    } else if (
      message.role !== "assistant" ||
      sourceRef.author.kind !== "assistant" ||
      sourceRef.author.actorId !== null ||
      message.speakerId !== null
    ) {
      return false;
    }
  }
  return true;
}

function validateSourceDependencies(
  input: ConversationContextAssemblerInput,
): boolean {
  const refs = refsForInput(input);
  const seenSourceIds = new Set<string>();
  let previousSequence = -1n;
  const checkpointCount = input.checkpoint?.sourceRefs.length ?? 0;
  const checkpointThrough =
    input.checkpoint === null ? null : BigInt(input.checkpoint.throughSeq);
  const watermark = BigInt(input.turn.readThroughSeq);
  const threadId = input.turn.threadId;

  for (const [index, sourceRef] of refs.entries()) {
    const sequence = BigInt(sourceRef.seq);
    if (
      sourceRef.threadId !== threadId ||
      sourceRef.author.kind === "tool" ||
      seenSourceIds.has(sourceRef.sourceId) ||
      sequence <= previousSequence ||
      sequence > watermark ||
      (index < checkpointCount &&
        checkpointThrough !== null &&
        sequence > checkpointThrough) ||
      (index >= checkpointCount &&
        checkpointThrough !== null &&
        sequence <= checkpointThrough)
    ) {
      return false;
    }
    seenSourceIds.add(sourceRef.sourceId);
    previousSequence = sequence;
  }

  if (
    !isDeepStrictEqual(refs, input.scope.dependencyRefs) ||
    refs.some((ref) => ref.threadId !== threadId)
  ) {
    return false;
  }
  const triggerRefs = input.messages.filter((message) =>
    isDeepStrictEqual(message.sourceRef, input.turn.trigger.source),
  );
  return (
    triggerRefs.length === 1 &&
    triggerRefs[0]?.role === "user" &&
    !(
      input.checkpoint?.sourceRefs.some((ref) =>
        isDeepStrictEqual(ref, input.turn.trigger.source),
      ) ?? false
    )
  );
}

function validateBudgetProfile(
  budget: ConversationContextAssemblerInput["budgetProfile"],
  profile: ConversationContextAssemblerInput["profile"],
): boolean {
  const availableInput =
    BigInt(budget.window) -
    BigInt(budget.outputReserve) -
    BigInt(budget.safetyMargin);
  return (
    budget.outputReserve >= profile.maxOutputTokens &&
    availableInput >= 0n &&
    BigInt(budget.compactionTriggerTokens) <= BigInt(budget.maxInputTokens) &&
    BigInt(budget.compactionTriggerTokens) <= availableInput
  );
}

function validateInput(
  input: ConversationContextAssemblerInput,
): ConversationContextAssemblerBlockReason | null {
  const profilePolicies = new Map(
    input.scope.authorityRevisions.profilePolicies.map((policy) => [
      policy.ownerId,
      policy.revision,
    ]),
  );
  if (
    profilePolicies.size !== input.scope.profileProjections.length ||
    input.scope.profileProjections.some(
      (projection) =>
        !input.turn.participants.includes(projection.ownerId) ||
        profilePolicies.get(projection.ownerId) !== projection.policyRevision,
    )
  ) {
    return "invalid_input";
  }
  if (
    input.readStamp.viewDigest !== input.scope.scopeDigest ||
    input.readStamp.readThroughSeq !== input.turn.readThroughSeq ||
    input.scope.threadId !== input.turn.threadId ||
    input.scope.epoch !== input.turn.epoch ||
    input.scope.result !== "allowed" ||
    input.scope.purpose !== "conversation" ||
    input.scope.authorityRevisions.membership !==
      input.turn.authority.membershipRevision ||
    input.scope.authorityRevisions.eligibility !==
      input.turn.authority.eligibilityRevision ||
    input.scope.audience.length !== input.turn.participants.length ||
    input.scope.audience.some(
      (participantId) => !input.turn.participants.includes(participantId),
    ) ||
    (input.turn.mode === "shared" && input.scope.relationshipId === null) ||
    input.policy.revision !== input.turn.policyRevision ||
    input.profile.revision !== input.budgetProfile.modelProfileRevision ||
    !validateSourceMessages(input)
  ) {
    return "invalid_input";
  }

  const memoryProjections = input.scope.memoryProjections ?? [];
  if (
    memoryProjections.length > 0 &&
    (input.turn.mode !== "personal" ||
      input.turn.actorId === null ||
      input.turn.participants.length !== 1 ||
      input.turn.participants[0] !== input.turn.actorId ||
      memoryProjections.some(
        (memory) =>
          memory.ownerId !== input.turn.actorId ||
          sha256Utf8(memory.exactText) !== memory.contentHash,
      ))
  ) {
    return "invalid_input";
  }

  const sharedCaseMemory = input.scope.sharedCaseMemory ?? [];
  if (
    input.policy.sharedCaseMemoryProjection !== undefined &&
    (input.turn.mode !== "shared" ||
      input.policy.sharedSpeakerProjection !== "room_participant_v1")
  ) {
    return "invalid_input";
  }
  const hasCaseBrief = input.caseBrief != null;
  if (
    (input.policy.sharedCaseBriefProjection !== undefined &&
      (input.turn.mode !== "shared" ||
        input.policy.sharedSpeakerProjection !== "room_participant_v1")) ||
    (hasCaseBrief &&
      (input.turn.mode !== "shared" ||
        input.policy.sharedSpeakerProjection !== "room_participant_v1" ||
        input.policy.sharedCaseBriefProjection !==
          "case_brief_room_participants_v1"))
  ) {
    return "invalid_input";
  }
  if (
    sharedCaseMemory.length > 0 &&
    (input.turn.mode !== "shared" ||
      input.policy.sharedSpeakerProjection !== "room_participant_v1" ||
      input.policy.sharedCaseMemoryProjection !==
        "case_approved_perspectives_v1" ||
      sharedCaseMemory.some(
        (memory) =>
          Date.parse(memory.expiresAt) <= Date.parse(input.assembledAt),
      ))
  ) {
    return "invalid_input";
  }

  if (
    input.checkpoint !== null &&
    (input.checkpoint.quality !== "complete" ||
      input.checkpoint.gaps.length > 0 ||
      input.checkpoint.sourceRefs.length === 0 ||
      BigInt(input.checkpoint.throughSeq) >=
        BigInt(input.turn.trigger.source.seq))
  ) {
    return "invalid_input";
  }
  if (!validateSourceDependencies(input)) return "invalid_input";

  if (!validateBudgetProfile(input.budgetProfile, input.profile)) {
    return "invalid_input";
  }
  return null;
}

function makeSnapshot(
  input: ConversationContextAssemblerInput,
  budget: ContextSnapshot["budget"],
  manifestDigest: string,
): ContextSnapshot {
  const parsed = contextSnapshotSchema.safeParse({
    schemaVersion: "context/1",
    snapshotId: input.snapshotId,
    operationId: input.turn.operationId,
    threadId: input.turn.threadId,
    epoch: input.turn.epoch,
    scopeDigest: input.scope.scopeDigest,
    readThroughSeq: input.turn.readThroughSeq,
    policy: {
      revision: input.policy.revision,
      mode: input.policy.mode,
      instructionsRef: input.policy.instructionsRef,
    },
    checkpoint: structuredClone(input.checkpoint),
    messages: structuredClone([
      ...input.messages,
      ...(input.completedToolFrame?.messages ?? []),
    ]),
    currentTriggerId: input.turn.trigger.source.sourceId,
    blocks: {
      profiles: structuredClone(input.scope.profileProjections),
      caseBrief: structuredClone(input.caseBrief ?? null),
      memories: structuredClone(input.scope.memoryProjections ?? []),
      ...(input.scope.personalProfileNote === undefined
        ? {}
        : {
            personalProfileNote: structuredClone(
              input.scope.personalProfileNote,
            ),
          }),
      ...(input.scope.personalWorkspaceExcerpt === undefined
        ? {}
        : {
            personalWorkspaceExcerpt: structuredClone(
              input.scope.personalWorkspaceExcerpt,
            ),
          }),
      ...(input.scope.sharedCaseMemory === undefined
        ? {}
        : {
            sharedCaseMemory: structuredClone(input.scope.sharedCaseMemory),
          }),
      ...(input.scope.relationshipSupportPolicy === undefined
        ? {}
        : {
            relationshipSupportPolicy: structuredClone(
              input.scope.relationshipSupportPolicy,
            ),
          }),
    },
    budget,
    availability: "complete",
    gaps: [],
    dependencies: structuredClone(input.scope.dependencyRefs),
    manifestDigest,
  });
  if (!parsed.success) throw new Error("invalid_c3_snapshot");
  return parsed.data;
}

function budgetForDraft(
  input: ConversationContextAssemblerInput,
): ContextSnapshot["budget"] {
  return {
    modelProfileRevision: input.profile.revision,
    inputEstimate: 0,
    outputReserve: input.budgetProfile.outputReserve,
    safetyMargin: input.budgetProfile.safetyMargin,
    window: input.budgetProfile.window,
    estimateMethod: "serialization_draft",
    segments: [],
  };
}

function budgetForCount(
  input: ConversationContextAssemblerInput,
  count: CountedEvidence,
): ContextSnapshot["budget"] {
  return budgetForCountValues(
    input.profile.revision,
    input.budgetProfile,
    count,
  );
}

function budgetForCountValues(
  modelProfileRevision: string,
  profile: ConversationContextAssemblerInput["budgetProfile"],
  count: CountedEvidence,
): ContextSnapshot["budget"] {
  return {
    modelProfileRevision,
    inputEstimate: count.inputTokens,
    outputReserve: profile.outputReserve,
    safetyMargin: profile.safetyMargin,
    window: profile.window,
    estimateMethod: count.method,
    segments: [{ name: "complete_model_input", tokens: count.inputTokens }],
  };
}

function conversationFor(
  input: ConversationContextAssemblerInput,
  snapshot: ContextSnapshot,
): ConversationRequestInput {
  return {
    turn: structuredClone(input.turn),
    scope: structuredClone(input.scope),
    snapshot,
    policy: structuredClone(input.policy),
    profile: structuredClone(input.profile),
    safetyIdentifier: input.safetyIdentifier,
  };
}

function actualPreviewFor(
  conversation: ConversationRequestInput,
  completedToolFrame: CompletedToolFrame | undefined,
  toolChoice?: "auto" | "none",
): ProviderRequestPreview {
  return completedToolFrame === undefined
    ? createInitialConversationRequestPreview(
        buildConversationResponseRequest(conversation),
        toolChoice,
      )
    : createCompactedConversationRequestPreview(
        conversation,
        completedToolFrame,
        toolChoice,
      );
}

function snapshotForManifest(snapshot: ContextSnapshot) {
  return {
    schemaVersion: snapshot.schemaVersion,
    snapshotId: snapshot.snapshotId,
    operationId: snapshot.operationId,
    threadId: snapshot.threadId,
    epoch: snapshot.epoch,
    scopeDigest: snapshot.scopeDigest,
    readThroughSeq: snapshot.readThroughSeq,
    policy: snapshot.policy,
    checkpoint: snapshot.checkpoint,
    messages: snapshot.messages,
    currentTriggerId: snapshot.currentTriggerId,
    blocks: snapshot.blocks,
    budget: snapshot.budget,
    availability: snapshot.availability,
    gaps: snapshot.gaps,
    dependencies: snapshot.dependencies,
  };
}

function finalManifestDigest(
  snapshot: ContextSnapshot,
  readStamp: ConversationContextAssemblerInput["readStamp"],
  budgetProfile: ConversationContextAssemblerInput["budgetProfile"],
  count: CountedEvidence,
): string {
  const manifest = {
    schemaVersion: "ecr_context_assembler_manifest/1",
    snapshot: snapshotForManifest(snapshot),
    readStamp,
    budgetProfile,
    requestDigest: count.requestDigest,
    projectionDigest: count.projectionDigest,
  };
  return sha256Utf8(JSON.stringify(manifest));
}

function isAborted(signal: AbortSignal | undefined): boolean {
  try {
    return signal?.aborted === true;
  } catch {
    return true;
  }
}

function pressureFor(
  inputTokens: number,
  profile: ConversationContextAssemblerInput["budgetProfile"],
): ConversationContextPressure {
  const reserveAndMargin =
    BigInt(profile.outputReserve) + BigInt(profile.safetyMargin);
  return {
    inputTokens,
    softThreshold: profile.compactionTriggerTokens,
    hardInputLimit: profile.maxInputTokens,
    window: profile.window,
    reserveAndMargin: Number(reserveAndMargin),
    exceedsSoftThreshold: inputTokens > profile.compactionTriggerTokens,
    exceedsHardInputLimit: inputTokens > profile.maxInputTokens,
    exceedsWindow:
      BigInt(inputTokens) + reserveAndMargin > BigInt(profile.window),
  };
}

function hasPressure(pressure: ConversationContextPressure): boolean {
  return (
    pressure.exceedsSoftThreshold ||
    pressure.exceedsHardInputLimit ||
    pressure.exceedsWindow
  );
}

export async function assembleConversationContext(
  untrustedInput: ConversationContextAssemblerInput,
  options: Readonly<{
    countInput: ConversationContextCountInput;
    signal?: AbortSignal;
    toolChoice?: "auto" | "none";
  }>,
): Promise<ConversationContextAssemblerResult> {
  let countInput: ConversationContextCountInput;
  let signal: AbortSignal | undefined;
  let toolChoice: "auto" | "none" | undefined;
  try {
    countInput = options.countInput;
    signal = options.signal;
    toolChoice = options.toolChoice;
  } catch {
    return blocked("invalid_input");
  }
  if (
    typeof countInput !== "function" ||
    (toolChoice !== undefined && toolChoice !== "auto" && toolChoice !== "none")
  ) {
    return blocked("invalid_input");
  }
  if (isAborted(signal)) return blocked("cancelled");

  let capturedInput: unknown;
  try {
    capturedInput = structuredClone(untrustedInput);
  } catch {
    return blocked("invalid_input");
  }
  let parsed: ReturnType<typeof assemblerInputSchema.safeParse>;
  try {
    parsed = assemblerInputSchema.safeParse(capturedInput);
  } catch {
    return blocked("invalid_input");
  }
  if (!parsed.success) return blocked("invalid_input");
  const input = deepFreeze(parsed.data);

  const inputFailure = validateInput(input);
  if (inputFailure !== null) return blocked(inputFailure);
  if (isAborted(signal)) return blocked("cancelled");

  let sessionProjection: OpenClawSessionProjection;
  try {
    sessionProjection = await projectOpenClawSession({
      checkpoint: input.checkpoint,
      messages: input.messages,
      assembledAt: input.assembledAt,
    });
  } catch {
    return blocked(isAborted(signal) ? "cancelled" : "projection_failed");
  }
  if (isAborted(signal)) return blocked("cancelled");

  let initialPreview: ProviderRequestPreview;
  let initialProjection: ConversationInputCountProjection;
  try {
    const draftSnapshot = makeSnapshot(
      input,
      budgetForDraft(input),
      "0".repeat(64),
    );
    const draftConversation = conversationFor(input, draftSnapshot);
    initialPreview = actualPreviewFor(
      draftConversation,
      input.completedToolFrame,
      toolChoice,
    );
    initialProjection = buildConversationInputCountProjection(initialPreview);
  } catch {
    return blocked("projection_failed");
  }
  if (isAborted(signal)) return blocked("cancelled");

  let rawCountResult: unknown;
  try {
    rawCountResult = await countInput(initialProjection, signal);
  } catch {
    return blocked(isAborted(signal) ? "cancelled" : "count_unavailable");
  }
  if (isAborted(signal)) return blocked("cancelled");

  let parsedCountResult: ReturnType<typeof countResultSchema.safeParse>;
  try {
    parsedCountResult = countResultSchema.safeParse(rawCountResult);
  } catch {
    return blocked("invalid_count");
  }
  if (!parsedCountResult.success) return blocked("invalid_count");
  if (parsedCountResult.data.status === "unavailable") {
    return blocked("count_unavailable");
  }
  const count = parsedCountResult.data;
  if (
    count.requestDigest !== initialProjection.requestDigest ||
    count.projectionDigest !== initialProjection.projectionDigest
  ) {
    return blocked("invalid_count");
  }
  const countEvidence: CountedEvidence = deepFreeze({
    requestDigest: count.requestDigest,
    projectionDigest: count.projectionDigest,
    inputTokens: count.inputTokens,
    method: count.method,
  });
  const pressure = pressureFor(count.inputTokens, input.budgetProfile);
  if (hasPressure(pressure)) {
    const validatedInput: ValidatedInput = deepFreeze(
      structuredClone({
        originalInput: input,
        sessionProjection,
        actualPreview: initialPreview,
        countProjection: initialProjection,
        countEvidence,
      }),
    );
    return deepFreeze({
      status: "needs_compaction" as const,
      pressure,
      validatedInput,
    });
  }
  if (isAborted(signal)) return blocked("cancelled");

  let snapshot: ContextSnapshot;
  let conversation: ConversationRequestInput;
  let finalPreview: ProviderRequestPreview;
  let finalProjection: ConversationInputCountProjection;
  try {
    const countSnapshot = makeSnapshot(
      input,
      budgetForCount(input, countEvidence),
      "0".repeat(64),
    );
    const manifestDigest = finalManifestDigest(
      countSnapshot,
      input.readStamp,
      input.budgetProfile,
      countEvidence,
    );
    snapshot = makeSnapshot(
      input,
      budgetForCount(input, countEvidence),
      manifestDigest,
    );
    conversation = conversationFor(input, snapshot);
    finalPreview = actualPreviewFor(
      conversation,
      input.completedToolFrame,
      toolChoice,
    );
    finalProjection = buildConversationInputCountProjection(finalPreview);
  } catch {
    return blocked("projection_failed");
  }
  if (
    finalPreview.serializedRequest !== initialPreview.serializedRequest ||
    finalProjection.requestDigest !== countEvidence.requestDigest ||
    finalProjection.projectionDigest !== countEvidence.projectionDigest
  ) {
    return blocked("projection_failed");
  }
  if (isAborted(signal)) return blocked("cancelled");

  return deepFreeze({
    status: "ready" as const,
    snapshot,
    conversation,
    actualPreview: finalPreview,
    countProjection: finalProjection,
    countEvidence,
  });
}

export type ConversationContextContinuationInput = Readonly<{
  proposal: ContextSnapshot;
  preview: ProviderRequestPreview;
  readStamp: ConversationContextAssemblerInput["readStamp"];
  budgetProfile: ConversationContextAssemblerInput["budgetProfile"];
  profile: ConversationContextAssemblerInput["profile"];
  snapshotId: string;
}>;

export type ConversationContextContinuationResult =
  | Readonly<{
      status: "ready";
      snapshot: ContextSnapshot;
      actualPreview: ProviderRequestPreview;
      countProjection: ConversationInputCountProjection;
      countEvidence: CountedEvidence;
    }>
  | Readonly<{
      status: "needs_compaction";
      pressure: ConversationContextPressure;
    }>
  | BlockedResult;

const continuationInputSchema = z
  .object({
    proposal: contextSnapshotSchema,
    preview: z.unknown(),
    readStamp: readStampSchema,
    budgetProfile: budgetProfileSchema,
    profile: conversationModelProfileSchema,
    snapshotId: idSchema,
  })
  .strict();

export async function prepareConversationContinuation(
  untrustedInput: ConversationContextContinuationInput,
  options: Readonly<{
    countInput: ConversationContextCountInput;
    signal?: AbortSignal;
  }>,
): Promise<ConversationContextContinuationResult> {
  let countInput: ConversationContextCountInput;
  let signal: AbortSignal | undefined;
  let capturedInput: unknown;
  try {
    countInput = options.countInput;
    signal = options.signal;
    capturedInput = structuredClone(untrustedInput);
  } catch {
    return blocked("invalid_input");
  }
  if (typeof countInput !== "function") return blocked("invalid_input");
  if (isAborted(signal)) return blocked("cancelled");

  let parsed: ReturnType<typeof continuationInputSchema.safeParse>;
  try {
    parsed = continuationInputSchema.safeParse(capturedInput);
  } catch {
    return blocked("invalid_input");
  }
  if (!parsed.success) return blocked("invalid_input");
  const input = deepFreeze(parsed.data);
  const proposal = input.proposal;
  if (
    input.snapshotId.trim().length === 0 ||
    input.snapshotId === proposal.snapshotId ||
    input.profile.revision !== input.budgetProfile.modelProfileRevision ||
    proposal.budget.modelProfileRevision !== input.profile.revision ||
    input.readStamp.viewDigest !== proposal.scopeDigest ||
    input.readStamp.readThroughSeq !== proposal.readThroughSeq ||
    proposal.availability !== "complete" ||
    proposal.gaps.length !== 0 ||
    !validateBudgetProfile(input.budgetProfile, input.profile)
  ) {
    return blocked("invalid_input");
  }

  let countProjection: ConversationInputCountProjection;
  let actualPreview: ProviderRequestPreview;
  try {
    actualPreview = deepFreeze(
      structuredClone(input.preview),
    ) as ProviderRequestPreview;
    countProjection = buildConversationInputCountProjection(actualPreview);
  } catch {
    return blocked(isAborted(signal) ? "cancelled" : "projection_failed");
  }
  if (isAborted(signal)) return blocked("cancelled");

  let rawCountResult: unknown;
  try {
    rawCountResult = await countInput(countProjection, signal);
  } catch {
    return blocked(isAborted(signal) ? "cancelled" : "count_unavailable");
  }
  if (isAborted(signal)) return blocked("cancelled");

  let parsedCountResult: ReturnType<typeof countResultSchema.safeParse>;
  try {
    parsedCountResult = countResultSchema.safeParse(rawCountResult);
  } catch {
    return blocked("invalid_count");
  }
  if (!parsedCountResult.success) return blocked("invalid_count");
  if (parsedCountResult.data.status === "unavailable") {
    return blocked("count_unavailable");
  }
  const count = parsedCountResult.data;
  if (
    count.requestDigest !== countProjection.requestDigest ||
    count.projectionDigest !== countProjection.projectionDigest
  ) {
    return blocked("invalid_count");
  }
  const countEvidence: CountedEvidence = deepFreeze({
    requestDigest: count.requestDigest,
    projectionDigest: count.projectionDigest,
    inputTokens: count.inputTokens,
    method: count.method,
  });
  const pressure = pressureFor(count.inputTokens, input.budgetProfile);
  if (hasPressure(pressure)) {
    return deepFreeze({ status: "needs_compaction" as const, pressure });
  }
  if (isAborted(signal)) return blocked("cancelled");

  let snapshot: ContextSnapshot;
  try {
    const refreshed = {
      ...proposal,
      snapshotId: input.snapshotId,
      budget: budgetForCountValues(
        input.profile.revision,
        input.budgetProfile,
        countEvidence,
      ),
      manifestDigest: "0".repeat(64),
    };
    const manifestSnapshot = contextSnapshotSchema.parse(refreshed);
    const manifestDigest = finalManifestDigest(
      manifestSnapshot,
      input.readStamp,
      input.budgetProfile,
      countEvidence,
    );
    snapshot = contextSnapshotSchema.parse({
      ...refreshed,
      manifestDigest,
    });
  } catch {
    return blocked("projection_failed");
  }
  if (isAborted(signal)) return blocked("cancelled");

  return deepFreeze({
    status: "ready" as const,
    snapshot,
    actualPreview,
    countProjection,
    countEvidence,
  });
}
