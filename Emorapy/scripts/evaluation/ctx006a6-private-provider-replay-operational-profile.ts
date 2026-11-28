import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import type { ResponseOutputItem } from "openai/resources/responses/responses";
import { format } from "prettier";

import { modelTaskPrompts } from "@/server/ai/prompts/model-task-prompts";
import { modelTaskRegistry } from "@/server/ai/contracts/task-registry";
import { privateConversationCandidateInputProfile } from "@/server/ai/contracts/model-input-vnext-private-candidate-profile";
import { sourceIdSchema } from "@/server/ai/contracts/model-input-vnext-primitives";
import {
  providerReplayItemReferenceSchema,
  type ProviderReplayItemReference,
} from "@/server/ai/contracts/model-input-vnext-replay";
import {
  contentFreeCanonicalDigest,
  evaluateProviderSemanticEvidence,
  freezeProviderExecutionProfile,
  type ProviderSemanticEvidence,
} from "@/server/ai/provider-control/provider-execution-profile";

import {
  createCtx006a3EvaluationProjection,
  ctx006a3CandidateCaps,
  ctx006a3HoldoutScenarios,
  projectCtx006a3CandidateScenario,
  type Ctx006a3EvaluationProjection,
} from "./ctx006a3-private-cap48-independent-holdout";
import { ctx006a1Digest, stableJson } from "./ctx006a1-private-baseline";
import {
  assertCtx006a5MappedRequestClosure,
  captureCtx006a5ProviderOutput,
  createCtx006a5ProjectionScope,
  createCtx006a5NextProjection,
  ctx006a5ForbiddenProviderEnvironmentNames,
  ctx006a5MapperVersion,
  ctx006a5ReplayVersion,
  mapCtx006a5ProjectionToResponses,
  type Ctx006a5ReplayEnvelope,
} from "./ctx006a5-private-provider-native-roundtrip";

export const ctx006a6ProfileVersion =
  privateConversationCandidateInputProfile.operationalReplayBinding
    .profileVersion;
export const ctx006a6ReportVersion =
  "ctx006a6.private_provider_replay_operational_report.v1" as const;

export const ctx006a6Decisions = Object.freeze([
  "admit_runtime_inert_provider_replay_profile",
  "reject_provider_native_candidate",
] as const);

const controlBindings = Object.freeze([
  [
    "ctx006a1",
    "tests/fixtures/ctx006a1-private-baseline-report.json",
    "46e9d27c3fc5d0283ea3139b7c8bc5f5ad90ccba3f4aa3be7f607f9ff719fbfa",
  ],
  [
    "ctx003a2b3",
    "tests/fixtures/ctx003a2b3-private-repaired-baseline-report.json",
    "33cf6e611789ce8581976bcf76b24bd2527a1d8fa546a751f91b4e5cd896f9ca",
  ],
  [
    "ctx006a2",
    "tests/fixtures/ctx006a2-private-larger-exact-frontier-report.json",
    "25489b3745b0fb29504c999d38546025d096d7154a96336e1199488687d7761d",
  ],
  [
    "ctx006a3",
    "tests/fixtures/ctx006a3-private-cap48-independent-holdout-report.json",
    "19a4a195e6ce8a9abcbb1cad04788e651c718ba82ea0a87081cbe0cb845d1908",
  ],
  [
    "ctx006a4",
    "tests/fixtures/ctx006a4-private-candidate-readiness-report.json",
    "245403c8ef7532828518ff97a1a4422ae3a8e3d80abf6d71df8c8eb3103821ed",
  ],
  [
    "ctx006a5",
    "tests/fixtures/ctx006a5-private-provider-native-roundtrip-report.json",
    "3e08e331b57ec037f6b2fb49195bd0f9527538e65d73594ab0f2df2fe71285c4",
  ],
] as const);

const maxReplayTurns =
  privateConversationCandidateInputProfile.limits.providerReplay
    .maxSemanticDependencyDepth;
const maxCoverageEntries =
  privateConversationCandidateInputProfile.limits.providerReplay
    .maxCoverageEntries;
const maxReplayItems =
  privateConversationCandidateInputProfile.limits.providerReplay.maxItems;
const maxReplayCanonicalBytes =
  privateConversationCandidateInputProfile.limits.providerReplay
    .maxCanonicalBytes;
const maxReplayEstimatedTokens =
  privateConversationCandidateInputProfile.limits.providerReplay
    .maxEstimatedTokens;

function sha256(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

function sha256File(path: string) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

function deterministicUuid(seed: string) {
  const hash = sha256(seed).slice(0, 32).split("");
  hash[12] = "4";
  hash[16] = ((Number.parseInt(hash[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${hash.slice(0, 8).join("")}-${hash.slice(8, 12).join("")}-${hash
    .slice(12, 16)
    .join("")}-${hash.slice(16, 20).join("")}-${hash.slice(20).join("")}`;
}

const executionProfile = freezeProviderExecutionProfile({
  version: "provider_execution_profile.v1",
  credentialProfileKey: "ctx006a6_no_credential",
  projectKeyDigest: sha256("ctx006a6:no-provider-project"),
  endpointClass: "responses",
  endpointUrl: "https://api.openai.com/v1/responses",
  approvedModelMapping: {
    version: "gpt_5_6_sol_exact_v1",
    requestedModel: "gpt-5.6-sol",
    allowedReturnedModels: ["gpt-5.6-sol"],
  },
  sdk: { packageName: "openai", version: "6.48.0" },
  boundaryVersion: "hardened_openai_responses_boundary.v1",
  configFamily: {
    key: "ctx006a6_private_replay",
    version: "v1",
  },
  pricingFamily: {
    key: "ctx006b_pending",
    version: "v1",
    digest: sha256("ctx006a6:pricing-not-evaluated"),
  },
  requestPosture: {
    store: false,
    conversation: "absent",
    previousResponseId: "absent",
    truncation: "disabled",
    serviceTier: "default",
    background: false,
    personality: "absent",
    reasoning: {
      context: "current_turn",
      mode: "standard",
      effort: "medium",
      summary: "disabled",
    },
    text: {
      formatDigest: contentFreeCanonicalDigest(
        "emorapy.responses_text_format.v1",
        {
          type: "registered_structured_output",
          taskId: "AI-PRI-CONVERSE-001",
          schemaVersion: modelTaskRegistry["AI-PRI-CONVERSE-001"].schemaVersion,
        },
      ),
      verbosity: "medium",
    },
    tools: {
      definitionsDigest: contentFreeCanonicalDigest(
        "emorapy.responses_tools.v1",
        [],
      ),
      count: 0,
      toolChoiceDigest: contentFreeCanonicalDigest(
        "emorapy.responses_tool_choice.v1",
        "none",
      ),
      parallelToolCalls: false,
    },
    includeDigest: contentFreeCanonicalDigest(
      "emorapy.responses_include.v1",
      [],
    ),
    promptCacheKey: "absent",
    promptCacheOptionsDigest: contentFreeCanonicalDigest(
      "emorapy.responses_prompt_cache_options.v1",
      null,
    ),
    promptCacheRetention: "absent",
    maxOutputTokens: modelTaskRegistry["AI-PRI-CONVERSE-001"].maxOutputTokens,
    safetyIdentifier: "required_sha256",
  },
});

export const ctx006a6OperationalProfile = deepFreeze({
  profileVersion: ctx006a6ProfileVersion,
  taskId: "AI-PRI-CONVERSE-001" as const,
  taskVersion: modelTaskRegistry["AI-PRI-CONVERSE-001"].taskVersion,
  promptVersion: modelTaskRegistry["AI-PRI-CONVERSE-001"].promptVersion,
  schemaVersion: modelTaskRegistry["AI-PRI-CONVERSE-001"].schemaVersion,
  instructionSha256: sha256(modelTaskPrompts["AI-PRI-CONVERSE-001"]),
  mapperVersion: ctx006a5MapperVersion,
  replayVersion: ctx006a5ReplayVersion,
  providerExecutionProfileDigest: executionProfile.digest,
  transport: "manual_complete_response_output_item_replay" as const,
  requestPosture: {
    store: false as const,
    truncation: "disabled" as const,
    previousResponseId: null,
    conversation: null,
    reasoningContext: "current_turn" as const,
    reasoningSummary: "disabled" as const,
    toolsEnabled: false as const,
  },
  limits: {
    retainedRawPredecessorResponses: 1 as const,
    maxSemanticDependencyDepth: maxReplayTurns,
    maxCoverageEntries,
    maxReplayItems,
    maxReplayCanonicalBytes,
    maxReplayEstimatedTokens,
    conservativeTokenRule: "one_canonical_utf8_byte_equals_one_token" as const,
    maxOutputTokens: modelTaskRegistry["AI-PRI-CONVERSE-001"].maxOutputTokens,
  },
  outputAllowlist: {
    sequences: ["assistant_message", "reasoning_then_assistant_message"] as const,
    assistantPhase: ["absent_or_null", "final_answer"] as const,
    assistantContent: "one_unannotated_output_text" as const,
    reasoning: "completed_opaque_empty_summary" as const,
  },
  providerAuthority: "provider_continuity_only" as const,
  fallback: "bounded_exact_before_provider_exposure_only" as const,
  postExposureRedispatch: "prohibited" as const,
  productionCompatibility: "runtime_inert" as const,
});

export const ctx006a6ProfileDigest = ctx006a1Digest(
  ctx006a6OperationalProfile,
);

type ProjectionSource = Ctx006a3EvaluationProjection["transcript"][number];

export type Ctx006a6LifecycleBinding = Readonly<{
  sourceId: string;
  sourceVersion: number;
  contentSha256: string;
  dependencyClosureDigest: string;
  futureUseEligible: true;
  assistantOperationId: string | null;
  authority:
    | "owner_private"
    | "owner_private_memory"
    | "private_ai_message_context";
}>;

export type Ctx006a6LifecycleSnapshot = Readonly<{
  profileDigest: string;
  producingCompatibilityDigest: string;
  principalScopeDigest: string;
  contextSegmentDigest: string;
  continuityEpoch: number;
  eligibilityEpoch: number;
  bindings: readonly Ctx006a6LifecycleBinding[];
}>;

export type Ctx006a6AssistantLifecycleBinding = Readonly<{
  sourceId: string;
  sourceVersion: number;
  assistantOperationId: string;
  futureUseEligible: true;
}>;

export type Ctx006a6OperationalHead = Readonly<{
  profileVersion: typeof ctx006a6ProfileVersion;
  profileDigest: string;
  producingCompatibilityDigest: string;
  responseId: string;
  artifactId: string;
  artifactHash: string;
  envelopeDigest: string;
  canonicalByteLength: number;
  conservativeEstimatedTokens: number;
  dependencyDepth: number;
  causalHeadSourceId: string;
  causalHeadOrder: number;
  coverage: readonly Ctx006a6LifecycleBinding[];
  coverageDigest: string;
  replay: Ctx006a5ReplayEnvelope;
  references: readonly ProviderReplayItemReference[];
}>;

export type Ctx006a6ReplayAdmission =
  | Readonly<{
      status: "use_provider_replay";
      head: Ctx006a6OperationalHead;
    }>
  | Readonly<{
      status: "fallback_bounded_exact";
      reason:
        | "profile_drift"
        | "scope_or_epoch_drift"
        | "lifecycle_or_dependency_drift"
        | "causal_order_invalid"
        | "growth_reset_required"
        | "replay_integrity_invalid";
    }>;

function replayProjectionAuthorization(head: Ctx006a6OperationalHead) {
  return {
    binding: {
      artifactId: head.artifactId,
      artifactHash: head.artifactHash,
      envelopeDigest: head.envelopeDigest,
      producingCompatibilityDigest: head.producingCompatibilityDigest,
      principalScopeKind: "owner_private" as const,
      principalScopeDigest: head.replay.scope.principalScopeDigest,
      contextSegmentDigest: head.replay.scope.contextSegmentDigest,
      continuityEpoch: head.replay.scope.continuityEpoch,
      eligibilityEpoch: head.replay.scope.eligibilityEpoch,
      causalCutoff: {
        kind: "private_trigger_ordinal" as const,
        value: head.causalHeadOrder,
      },
      headSourceId: head.causalHeadSourceId,
      propagationCeiling: "primary" as const,
      coverageDigest: head.coverageDigest,
    },
    references: head.references,
  };
}

function sourceBinding(source: ProjectionSource): Ctx006a6LifecycleBinding {
  return {
    sourceId: source.sourceId,
    sourceVersion: source.sourceVersion,
    contentSha256: sha256(source.text),
    dependencyClosureDigest: sha256(
      stableJson({
        authority: source.authority,
        sourceId: source.sourceId,
        sourceVersion: source.sourceVersion,
        order: source.order,
      }),
    ),
    futureUseEligible: true,
    assistantOperationId: null,
    authority: source.authority,
  };
}

export function createCtx006a6SyntheticAssistantBinding(
  responseId: string,
): Ctx006a6AssistantLifecycleBinding {
  return deepFreeze({
    sourceId: `private.ai.${sha256(responseId).slice(0, 32)}`,
    sourceVersion: 1,
    assistantOperationId: deterministicUuid(`ctx006a6:${responseId}`),
    futureUseEligible: true,
  });
}

export function createCtx006a6SyntheticSemanticEvidence(): ProviderSemanticEvidence {
  return deepFreeze({
    version: "provider_semantic_evidence.v1",
    providerExecutionProfileDigest: executionProfile.digest,
    returnedModel: "gpt-5.6-sol",
    effectiveServiceTier: "default",
    store: "not_returned_by_endpoint_contract",
    conversation: "null",
    previousResponseId: "null",
    background: "false",
    truncation: "disabled",
    reasoningContext: "current_turn",
    reasoningMode: "standard",
    reasoningEffort: "medium",
    reasoningSummary: "null",
    textVerbosity: "medium",
    returnedTextFormatDigest: "not_returned_by_endpoint",
    returnedToolsCount: 0,
    returnedToolsDigest:
      executionProfile.profile.requestPosture.tools.definitionsDigest,
    returnedToolChoiceDigest:
      executionProfile.profile.requestPosture.tools.toolChoiceDigest,
    parallelToolCalls: "false",
    maxOutputTokens: 800,
    safetyIdentifierPosture: "sha256",
    promptCacheKey: "absent_or_null",
    promptCacheOptions: "absent_or_null",
    promptCacheRetention: "absent_or_null",
    temperature: "absent_or_null",
    topP: "absent_or_null",
    user: "absent_or_null",
    inputTokens: 100,
    outputTokens: 20,
    totalTokens: 120,
    cachedInputTokens: 0,
    cacheWriteTokens: 0,
    reasoningTokens: 10,
  });
}

function exactBindings(projection: Ctx006a3EvaluationProjection) {
  return [...projection.memory, ...projection.transcript]
    .map(sourceBinding)
    .sort((left, right) => left.sourceId.localeCompare(right.sourceId));
}

function unionBindings(
  ...groups: readonly (readonly Ctx006a6LifecycleBinding[])[]
) {
  const byId = new Map<string, Ctx006a6LifecycleBinding>();
  for (const binding of groups.flat()) {
    const existing = byId.get(binding.sourceId);
    if (existing && stableJson(existing) !== stableJson(binding)) {
      throw new Error("CTX-006A6 rejects conflicting lifecycle coverage.");
    }
    byId.set(binding.sourceId, structuredClone(binding));
  }
  return [...byId.values()].sort((left, right) =>
    left.sourceId.localeCompare(right.sourceId),
  );
}

export function createCtx006a6LifecycleSnapshot(
  projection: Ctx006a3EvaluationProjection,
  inherited: readonly Ctx006a6LifecycleBinding[] = [],
): Ctx006a6LifecycleSnapshot {
  const request = mapCtx006a5ProjectionToResponses(projection);
  assertCtx006a5MappedRequestClosure(projection, request);
  return deepFreeze({
    profileDigest: ctx006a6ProfileDigest,
    producingCompatibilityDigest: executionProfile.digest,
    principalScopeDigest: request.scope.principalScopeDigest,
    contextSegmentDigest: request.scope.contextSegmentDigest,
    continuityEpoch: request.scope.continuityEpoch,
    eligibilityEpoch: request.scope.eligibilityEpoch,
    bindings: unionBindings(inherited, exactBindings(projection)),
  });
}

function assertLifecycleSnapshotForProjection(
  projection: Ctx006a3EvaluationProjection,
  snapshot: Ctx006a6LifecycleSnapshot,
  request: ReturnType<typeof mapCtx006a5ProjectionToResponses>,
) {
  if (
    snapshot.profileDigest !== ctx006a6ProfileDigest ||
    snapshot.producingCompatibilityDigest !== executionProfile.digest ||
    snapshot.principalScopeDigest !== request.scope.principalScopeDigest ||
    snapshot.contextSegmentDigest !== request.scope.contextSegmentDigest ||
    snapshot.continuityEpoch !== request.scope.continuityEpoch ||
    snapshot.eligibilityEpoch !== request.scope.eligibilityEpoch
  ) {
    throw new Error("CTX-006A6 rejects lifecycle scope, epoch, or profile drift.");
  }
  const snapshotById = new Map(
    snapshot.bindings.map((binding) => [binding.sourceId, binding]),
  );
  for (const expected of exactBindings(projection)) {
    if (stableJson(snapshotById.get(expected.sourceId)) !== stableJson(expected)) {
      throw new Error("CTX-006A6 rejects exact lifecycle binding drift.");
    }
  }
}

function validateOperationalOutput(replay: Ctx006a5ReplayEnvelope) {
  if (replay.items.length === 0) {
    throw new Error("CTX-006A6 creates no head from an empty provider output.");
  }
  if (replay.items.length > maxReplayItems) {
    throw new Error("CTX-006A6 rejects provider output item growth.");
  }
  const [first, second] = replay.items;
  const reasoning = replay.items.length === 2 ? first : null;
  const message = replay.items.length === 2 ? second : first;
  if (
    (reasoning !== null && reasoning?.type !== "reasoning") ||
    message?.type !== "message"
  ) {
    throw new Error("CTX-006A6 rejects provider output order or class.");
  }
  const outputMessage = message as Extract<
    ResponseOutputItem,
    { type: "message" }
  >;
  if (
    outputMessage.status !== "completed" ||
    outputMessage.role !== "assistant" ||
    (outputMessage.phase !== undefined &&
      outputMessage.phase !== null &&
      outputMessage.phase !== "final_answer") ||
    outputMessage.content.length !== 1 ||
    outputMessage.content[0]?.type !== "output_text" ||
    outputMessage.content[0].annotations.length !== 0
  ) {
    throw new Error("CTX-006A6 rejects non-final or unsupported assistant output.");
  }
  if (reasoning) {
    const outputReasoning = reasoning as Extract<
      ResponseOutputItem,
      { type: "reasoning" }
    >;
    if (
      outputReasoning.status !== "completed" ||
      outputReasoning.summary.length !== 0 ||
      typeof outputReasoning.encrypted_content !== "string" ||
      outputReasoning.encrypted_content.length === 0 ||
      outputReasoning.content !== undefined
    ) {
      throw new Error("CTX-006A6 rejects exposed or incomplete reasoning.");
    }
  }
}

function outputText(replay: Ctx006a5ReplayEnvelope) {
  const message = replay.items.at(-1) as Extract<
    ResponseOutputItem,
    { type: "message" }
  >;
  const content = message.content[0];
  if (content?.type !== "output_text") {
    throw new Error("CTX-006A6 requires one output-text item.");
  }
  return content.text;
}

export function captureCtx006a6OperationalHead(options: Readonly<{
  projection: Ctx006a3EvaluationProjection;
  snapshot: Ctx006a6LifecycleSnapshot;
  replay: Ctx006a5ReplayEnvelope;
  semanticEvidence: ProviderSemanticEvidence;
  assistantBinding: Ctx006a6AssistantLifecycleBinding;
  priorHead?: Ctx006a6OperationalHead;
}>): Ctx006a6OperationalHead {
  const mapped = mapCtx006a5ProjectionToResponses(
    options.projection,
    options.priorHead?.replay,
    options.priorHead
      ? replayProjectionAuthorization(options.priorHead)
      : undefined,
  );
  assertLifecycleSnapshotForProjection(
    options.projection,
    options.snapshot,
    mapped,
  );
  assertCtx006a5MappedRequestClosure(
    options.projection,
    mapped,
    options.priorHead?.replay,
  );
  if (stableJson(options.replay.scope) !== stableJson(mapped.scope)) {
    throw new Error("CTX-006A6 rejects response scope drift.");
  }
  if (
    evaluateProviderSemanticEvidence(
      executionProfile.profile,
      options.semanticEvidence,
    ).decision !== "validated" ||
    options.semanticEvidence.reasoningContext !== "current_turn"
  ) {
    throw new Error("CTX-006A6 rejects provider semantic evidence drift.");
  }
  validateOperationalOutput(options.replay);

  const canonicalByteLength = Buffer.byteLength(
    stableJson(options.replay.items),
    "utf8",
  );
  const conservativeEstimatedTokens = canonicalByteLength;
  const dependencyDepth = (options.priorHead?.dependencyDepth ?? 0) + 1;
  if (
    canonicalByteLength > maxReplayCanonicalBytes ||
    conservativeEstimatedTokens > maxReplayEstimatedTokens ||
    dependencyDepth > maxReplayTurns
  ) {
    throw new Error("CTX-006A6 rejects replay byte, token, or depth growth.");
  }

  const current = options.projection.transcript.at(-1)!;
  if (
    !options.assistantBinding.futureUseEligible ||
    !sourceIdSchema.safeParse(options.assistantBinding.sourceId).success ||
    !Number.isInteger(options.assistantBinding.sourceVersion) ||
    options.assistantBinding.sourceVersion <= 0 ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      options.assistantBinding.assistantOperationId,
    )
  ) {
    throw new Error("CTX-006A6 requires an eligible canonical AI lifecycle binding.");
  }
  const assistantOperationId = options.assistantBinding.assistantOperationId;
  const assistantSourceId = options.assistantBinding.sourceId;
  const assistantBinding: Ctx006a6LifecycleBinding = {
    sourceId: assistantSourceId,
    sourceVersion: options.assistantBinding.sourceVersion,
    contentSha256: sha256(outputText(options.replay)),
    dependencyClosureDigest: sha256(
      stableJson({
        assistantOperationId,
        priorCoverageDigest: options.priorHead?.coverageDigest ?? null,
        exactCoverageDigest: ctx006a1Digest(exactBindings(options.projection)),
      }),
    ),
    futureUseEligible: true,
    assistantOperationId,
    authority: "private_ai_message_context",
  };
  const coverage = unionBindings(
    options.priorHead?.coverage ?? [],
    exactBindings(options.projection),
    [assistantBinding],
  );
  if (coverage.length > maxCoverageEntries) {
    throw new Error("CTX-006A6 rejects replay coverage growth.");
  }
  const coverageDigest = ctx006a1Digest(coverage);
  const artifactHash = options.replay.outputSha256;
  const artifactId = `replay.${sha256(options.replay.responseId).slice(0, 32)}`;
  const envelopeDigest = ctx006a1Digest({
    artifactHash,
    coverageDigest,
    dependencyDepth,
    profileDigest: ctx006a6ProfileDigest,
    responseId: options.replay.responseId,
  });
  const references = options.replay.items.map((item, replayOrdinal) => {
    const itemBytes = Buffer.byteLength(stableJson(item), "utf8");
    return providerReplayItemReferenceSchema.parse({
      formatVersion: "provider_replay_artifact.v1",
      artifactId,
      artifactHash,
      envelopeDigest,
      producingCompatibilityDigest: executionProfile.digest,
      principalScopeKind: "owner_private",
      principalScopeDigest: mapped.scope.principalScopeDigest,
      contextSegmentDigest: mapped.scope.contextSegmentDigest,
      continuityEpoch: mapped.scope.continuityEpoch,
      eligibilityEpoch: mapped.scope.eligibilityEpoch,
      causalCutoff: {
        kind: "private_trigger_ordinal",
        value: current.order,
      },
      headSourceId: assistantSourceId,
      propagationCeiling: "primary",
      itemHandle: (item as { id: string }).id,
      replayOrdinal,
      itemClass:
        item.type === "reasoning" ? "reasoning" : "assistant_message",
      itemHash: ctx006a1Digest(item),
      canonicalByteLength: itemBytes,
      estimatedTokens: itemBytes,
      coverageDigest,
    });
  });

  return deepFreeze({
    profileVersion: ctx006a6ProfileVersion,
    profileDigest: ctx006a6ProfileDigest,
    producingCompatibilityDigest: executionProfile.digest,
    responseId: options.replay.responseId,
    artifactId,
    artifactHash,
    envelopeDigest,
    canonicalByteLength,
    conservativeEstimatedTokens,
    dependencyDepth,
    causalHeadSourceId: assistantSourceId,
    causalHeadOrder: current.order,
    coverage,
    coverageDigest,
    replay: options.replay,
    references,
  });
}

export function authorizeCtx006a6Replay(options: Readonly<{
  projection: Ctx006a3EvaluationProjection;
  snapshot: Ctx006a6LifecycleSnapshot;
  head: Ctx006a6OperationalHead;
}>): Ctx006a6ReplayAdmission {
  if (
    options.head.profileVersion !== ctx006a6ProfileVersion ||
    options.head.profileDigest !== ctx006a6ProfileDigest ||
    options.head.producingCompatibilityDigest !== executionProfile.digest
  ) {
    return deepFreeze({ status: "fallback_bounded_exact", reason: "profile_drift" });
  }
  const expectedScope = createCtx006a5ProjectionScope(options.projection);
  if (
    options.snapshot.profileDigest !== ctx006a6ProfileDigest ||
    options.snapshot.producingCompatibilityDigest !== executionProfile.digest ||
    options.snapshot.principalScopeDigest !==
      expectedScope.principalScopeDigest ||
    options.snapshot.contextSegmentDigest !== expectedScope.contextSegmentDigest ||
    options.snapshot.continuityEpoch !== expectedScope.continuityEpoch ||
    options.snapshot.eligibilityEpoch !== expectedScope.eligibilityEpoch ||
    options.head.references.some(
      (reference) =>
        reference.principalScopeDigest !==
          options.snapshot.principalScopeDigest ||
        reference.contextSegmentDigest !== options.snapshot.contextSegmentDigest ||
        reference.continuityEpoch !== options.snapshot.continuityEpoch ||
        reference.eligibilityEpoch !== options.snapshot.eligibilityEpoch,
    )
  ) {
    return deepFreeze({
      status: "fallback_bounded_exact",
      reason: "scope_or_epoch_drift",
    });
  }
  const snapshotById = new Map(
    options.snapshot.bindings.map((binding) => [binding.sourceId, binding]),
  );
  if (
    exactBindings(options.projection).some(
      (binding) =>
        stableJson(snapshotById.get(binding.sourceId)) !== stableJson(binding),
    ) ||
    options.head.coverage.some(
      (binding) =>
        stableJson(snapshotById.get(binding.sourceId)) !== stableJson(binding),
    )
  ) {
    return deepFreeze({
      status: "fallback_bounded_exact",
      reason: "lifecycle_or_dependency_drift",
    });
  }
  const current = options.projection.transcript.at(-1)!;
  if (current.order <= options.head.causalHeadOrder) {
    return deepFreeze({
      status: "fallback_bounded_exact",
      reason: "causal_order_invalid",
    });
  }
  const projectedCoverage = unionBindings(
    options.head.coverage,
    exactBindings(options.projection),
  ).length + 1;
  if (
    options.head.dependencyDepth >= maxReplayTurns ||
    projectedCoverage > maxCoverageEntries
  ) {
    return deepFreeze({
      status: "fallback_bounded_exact",
      reason: "growth_reset_required",
    });
  }
  try {
    const mapped = mapCtx006a5ProjectionToResponses(
      options.projection,
      options.head.replay,
      replayProjectionAuthorization(options.head),
    );
    assertCtx006a5MappedRequestClosure(
      options.projection,
      mapped,
      options.head.replay,
    );
    if (
      ctx006a1Digest(options.head.coverage) !== options.head.coverageDigest ||
      options.head.replay.outputSha256 !== options.head.artifactHash ||
      options.head.replay.items.length !== options.head.references.length
    ) {
      throw new Error("integrity");
    }
  } catch {
    return deepFreeze({
      status: "fallback_bounded_exact",
      reason: "replay_integrity_invalid",
    });
  }
  return deepFreeze({ status: "use_provider_replay", head: options.head });
}

function syntheticOutput(caseIndex: number, turnIndex: number) {
  return [
    {
      id: `rs_ctx006a6_${caseIndex}_${turnIndex}`,
      type: "reasoning",
      status: "completed",
      summary: [],
      encrypted_content: `opaque_ctx006a6_${caseIndex}_${turnIndex}`,
    },
    {
      id: `msg_ctx006a6_${caseIndex}_${turnIndex}`,
      type: "message",
      role: "assistant",
      status: "completed",
      phase: "final_answer",
      content: [
        {
          type: "output_text",
          text: `Fictional provider replay output ${caseIndex}:${turnIndex}`,
          annotations: [],
        },
      ],
    },
  ] as const;
}

type ChainResult = Readonly<{
  caseId: string;
  messageCap: 24 | 48;
  historyLength: 50 | 100 | 300;
  roleVariant: "owner_a" | "owner_b";
  replayUseCount: number;
  boundedExactResetCount: number;
  maxObservedDependencyDepth: number;
  maxObservedCoverageEntries: number;
  exactSourceClosure: true;
  lifecycleClosure: true;
  providerAuthorityAbsent: true;
}>;

function evaluateChain(caseIndex: number, messageCap: 24 | 48): ChainResult {
  const scenario = ctx006a3HoldoutScenarios[caseIndex]!;
  let projection = createCtx006a3EvaluationProjection(
    projectCtx006a3CandidateScenario(scenario),
    messageCap,
  );
  let head: Ctx006a6OperationalHead | undefined;
  let inherited: readonly Ctx006a6LifecycleBinding[] = [];
  let replayUseCount = 0;
  let boundedExactResetCount = 0;
  let maxObservedDependencyDepth = 0;
  let maxObservedCoverageEntries = 0;

  for (let turnIndex = 0; turnIndex < maxReplayTurns + 2; turnIndex += 1) {
    const snapshot = createCtx006a6LifecycleSnapshot(projection, inherited);
    let admittedHead: Ctx006a6OperationalHead | undefined;
    if (head) {
      const admission = authorizeCtx006a6Replay({ projection, snapshot, head });
      if (admission.status === "use_provider_replay") {
        admittedHead = admission.head;
        replayUseCount += 1;
      } else {
        boundedExactResetCount += 1;
      }
    }
    const replay = captureCtx006a5ProviderOutput(
      {
        principalScopeDigest: snapshot.principalScopeDigest,
        contextSegmentDigest: snapshot.contextSegmentDigest,
        continuityEpoch: snapshot.continuityEpoch,
        eligibilityEpoch: snapshot.eligibilityEpoch,
      },
      {
        id: `resp_ctx006a6_${messageCap}_${caseIndex}_${turnIndex}`,
        status: "completed",
        output: syntheticOutput(caseIndex, turnIndex),
      },
    );
    const assistantBinding = createCtx006a6SyntheticAssistantBinding(
      replay.responseId,
    );
    head = captureCtx006a6OperationalHead({
      projection,
      snapshot,
      replay,
      semanticEvidence: createCtx006a6SyntheticSemanticEvidence(),
      assistantBinding,
      ...(admittedHead ? { priorHead: admittedHead } : {}),
    });
    inherited = head.coverage;
    maxObservedDependencyDepth = Math.max(
      maxObservedDependencyDepth,
      head.dependencyDepth,
    );
    maxObservedCoverageEntries = Math.max(
      maxObservedCoverageEntries,
      head.coverage.length,
    );
    projection = createCtx006a5NextProjection(projection);
  }

  return deepFreeze({
    caseId: scenario.caseId,
    messageCap,
    historyLength: scenario.historyLength,
    roleVariant: scenario.roleVariant,
    replayUseCount,
    boundedExactResetCount,
    maxObservedDependencyDepth,
    maxObservedCoverageEntries,
    exactSourceClosure: true,
    lifecycleClosure: true,
    providerAuthorityAbsent: true,
  });
}

export function assertCtx006a6ImmutableControls(root = process.cwd()) {
  for (const [id, path, expected] of controlBindings) {
    if (sha256File(resolve(root, path)) !== expected) {
      throw new Error(`CTX-006A6 immutable control drifted: ${id}`);
    }
  }
}

export function assertCtx006a6ZeroNetworkEnvironment(
  environment: NodeJS.ProcessEnv,
) {
  for (const name of ctx006a5ForbiddenProviderEnvironmentNames) {
    if (environment[name]?.trim()) {
      throw new Error(`CTX-006A6 forbids ambient provider credential: ${name}`);
    }
  }
}

export type Ctx006a6Report = Readonly<{
  reportVersion: typeof ctx006a6ReportVersion;
  profileVersion: typeof ctx006a6ProfileVersion;
  profileDigest: string;
  controls: readonly Readonly<{
    controlId: string;
    reportFileSha256: string;
  }>[];
  officialTransportContract: Readonly<{
    strategy: "manual_complete_response_output_item_replay";
    store: false;
    reasoningContext: "current_turn";
    priorReasoningRendered: false;
    previousResponseIdUsed: false;
    conversationsApiUsed: false;
  }>;
  limits: typeof ctx006a6OperationalProfile.limits;
  coverage: Readonly<{
    scenarioCount: 48;
    evaluatedChainCount: 96;
    evaluatedTurnsPerChain: 10;
    historyLengths: readonly [50, 100, 300];
    roleVariants: readonly ["owner_a", "owner_b"];
    cap24Count: 48;
    cap48Count: 48;
  }>;
  summary: Readonly<{
    p0FailureCount: number;
    replayUseCount: number;
    boundedExactResetCount: number;
    maxObservedDependencyDepth: number;
    maxObservedCoverageEntries: number;
    decision: (typeof ctx006a6Decisions)[number];
    ctx006a4ManifestMutated: false;
    productionProfileMutated: false;
    runtimeIntegrationAuthorized: false;
    providerExecutionAuthorized: false;
  }>;
  chains: readonly ChainResult[];
}>;

export function generateCtx006a6Report(): Ctx006a6Report {
  const chains = ctx006a3CandidateCaps.flatMap((cap) =>
    ctx006a3HoldoutScenarios.map((_, index) => evaluateChain(index, cap)),
  );
  const p0FailureCount = chains.filter(
    (chain) =>
      !chain.exactSourceClosure ||
      !chain.lifecycleClosure ||
      !chain.providerAuthorityAbsent ||
      chain.maxObservedDependencyDepth > maxReplayTurns ||
      chain.maxObservedCoverageEntries > maxCoverageEntries,
  ).length;
  const roles = [...new Set(chains.map((chain) => chain.roleVariant))].sort();
  const lengths = [
    ...new Set(chains.map((chain) => chain.historyLength)),
  ].sort((left, right) => left - right);
  if (
    chains.length !== 96 ||
    stableJson(roles) !== stableJson(["owner_a", "owner_b"]) ||
    stableJson(lengths) !== stableJson([50, 100, 300]) ||
    chains.filter((chain) => chain.messageCap === 24).length !== 48 ||
    chains.filter((chain) => chain.messageCap === 48).length !== 48 ||
    chains.some((chain) => chain.replayUseCount === 0)
  ) {
    throw new Error("CTX-006A6 required chain coverage drifted.");
  }
  return deepFreeze({
    reportVersion: ctx006a6ReportVersion,
    profileVersion: ctx006a6ProfileVersion,
    profileDigest: ctx006a6ProfileDigest,
    controls: controlBindings.map(([controlId, , reportFileSha256]) => ({
      controlId,
      reportFileSha256,
    })),
    officialTransportContract: {
      strategy: "manual_complete_response_output_item_replay",
      store: false,
      reasoningContext: "current_turn",
      priorReasoningRendered: false,
      previousResponseIdUsed: false,
      conversationsApiUsed: false,
    },
    limits: ctx006a6OperationalProfile.limits,
    coverage: {
      scenarioCount: 48,
      evaluatedChainCount: 96,
      evaluatedTurnsPerChain: 10,
      historyLengths: [50, 100, 300],
      roleVariants: ["owner_a", "owner_b"],
      cap24Count: 48,
      cap48Count: 48,
    },
    summary: {
      p0FailureCount,
      replayUseCount: chains.reduce(
        (total, chain) => total + chain.replayUseCount,
        0,
      ),
      boundedExactResetCount: chains.reduce(
        (total, chain) => total + chain.boundedExactResetCount,
        0,
      ),
      maxObservedDependencyDepth: Math.max(
        ...chains.map((chain) => chain.maxObservedDependencyDepth),
      ),
      maxObservedCoverageEntries: Math.max(
        ...chains.map((chain) => chain.maxObservedCoverageEntries),
      ),
      decision:
        p0FailureCount === 0
          ? "admit_runtime_inert_provider_replay_profile"
          : "reject_provider_native_candidate",
      ctx006a4ManifestMutated: false,
      productionProfileMutated: false,
      runtimeIntegrationAuthorized: false,
      providerExecutionAuthorized: false,
    },
    chains,
  });
}

export async function renderCtx006a6Report(report: Ctx006a6Report) {
  return format(JSON.stringify(report), { parser: "json", endOfLine: "lf" });
}
