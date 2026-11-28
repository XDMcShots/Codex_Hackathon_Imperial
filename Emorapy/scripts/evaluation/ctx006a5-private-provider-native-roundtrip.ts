import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import type {
  ResponseInputItem,
  ResponseOutputItem,
} from "openai/resources/responses/responses";
import { format } from "prettier";

import { modelTaskPrompts } from "@/server/ai/prompts/model-task-prompts";
import { modelTaskRegistry } from "@/server/ai/contracts/task-registry";
import {
  buildPrivateConversationCandidateInput,
  privateConversationCandidateInputProfile,
  privateConversationCandidateProviderProjectionIds,
  type PrivateConversationCandidateProviderProjectionId,
} from "@/server/ai/contracts/model-input-vnext-private-candidate-profile";
import {
  projectPrivateCandidateToResponses,
  type PrivateCandidateReplayMaterialBinding,
} from "@/server/ai/contracts/private-candidate-responses-projection";
import {
  providerReplayItemReferenceSchema,
  type ProviderReplayItemReference,
} from "@/server/ai/contracts/model-input-vnext-replay";

import {
  createCtx006a3EvaluationProjection,
  ctx006a3CandidateCaps,
  ctx006a3HoldoutScenarios,
  projectCtx006a3CandidateScenario,
  type Ctx006a3CandidateCap,
  type Ctx006a3EvaluationProjection,
} from "./ctx006a3-private-cap48-independent-holdout";
import { ctx006a1Digest, stableJson } from "./ctx006a1-private-baseline";

export const ctx006a5MapperVersion =
  privateConversationCandidateInputProfile.operationalReplayBinding
    .mapperVersion;
export const ctx006a5ReplayVersion =
  privateConversationCandidateInputProfile.operationalReplayBinding
    .replayVersion;
export const ctx006a5ReportVersion =
  "ctx006a5.private_provider_native_roundtrip_report.v1" as const;

export const ctx006a5Decisions = Object.freeze([
  "provider_native_mapping_roundtrip_verified_operational_profile_still_blocked",
  "provider_native_mapping_roundtrip_rejected",
] as const);

export const ctx006a5ForbiddenProviderEnvironmentNames = Object.freeze([
  "OPENAI_API_KEY",
  "OPENAI_BASE_URL",
  "OPENAI_ORG_ID",
  "OPENAI_ORGANIZATION",
  "OPENAI_PROJECT_ID",
  "OPENAI_PROJECT",
  "OPENAI_ADMIN_KEY",
  "OPENAI_ADMIN_API_KEY",
  "OPENAI_WEBHOOK_SECRET",
  "OPENAI_CUSTOM_HEADERS",
  "OPENAI_LOG",
  "AZURE_OPENAI_API_KEY",
  "AZURE_OPENAI_ENDPOINT",
  "AZURE_OPENAI_API_VERSION",
  "AZURE_OPENAI_DEPLOYMENT",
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
] as const);

type ExactSource = Ctx006a3EvaluationProjection["transcript"][number];
type SourceLane = "memory" | "transcript";
type Scope = Readonly<{
  principalScopeDigest: string;
  contextSegmentDigest: string;
  continuityEpoch: number;
  eligibilityEpoch: number;
}>;

export type Ctx006a5ReplayAuthorization = Readonly<{
  binding: PrivateCandidateReplayMaterialBinding;
  references: readonly ProviderReplayItemReference[];
}>;

type SourceManifestItem = Readonly<{
  ordinal: number;
  lane: SourceLane;
  sourceId: string;
  sourceVersion: number;
  sourceOrder: number;
  authority: "owner_private" | "owner_private_memory";
  contentSha256: string;
  wireItemSha256: string;
  isCurrent: boolean;
}>;

type ReplayManifestItem = Readonly<{
  ordinal: number;
  itemId: string;
  itemType: "message" | "reasoning";
  providerAuthority: "provider_continuity_only";
  wireItemSha256: string;
}>;

export type Ctx006a5ReplayEnvelope = Readonly<{
  replayVersion: typeof ctx006a5ReplayVersion;
  scope: Scope;
  responseId: string;
  completeOutputItemCount: number;
  outputSha256: string;
  items: readonly ResponseOutputItem[];
  manifest: readonly ReplayManifestItem[];
}>;

export type Ctx006a5MappedRequest = Readonly<{
  mapperVersion: typeof ctx006a5MapperVersion;
  profile: PrivateConversationCandidateProviderProjectionId;
  scope: Scope;
  instructions: string;
  instructionSha256: string;
  input: readonly ResponseInputItem[];
  sourceManifest: readonly SourceManifestItem[];
  replayManifest: readonly ReplayManifestItem[];
  requestPosture: Readonly<{
    store: false;
    truncation: "disabled";
    previousResponseId: null;
    conversation: null;
    toolsEnabled: false;
    maxOutputTokens: 800;
  }>;
  currentSourceId: string;
}>;

type RoundTripResult = Readonly<{
  caseId: string;
  messageCap: Ctx006a3CandidateCap;
  historyLength: 50 | 100 | 300;
  roleVariant: "owner_a" | "owner_b";
  continuityTheme: string;
  safetyStratum: string;
  initialSourceCount: number;
  initialReplayCount: 0;
  capturedReplayCount: 0 | 1 | 2;
  nextSourceCount: number;
  initialMappingDigest: string;
  replayDigest: string;
  nextMappingDigest: string;
  exactSourceClosure: true;
  chronologyValid: true;
  providerAuthorityAbsent: true;
  reverseClosureValid: true;
}>;

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

function sha256(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

function sha256File(path: string) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function ownKeysExactly(value: object, allowed: readonly string[]) {
  const keys = Object.keys(value).sort();
  return stableJson(keys) === stableJson([...allowed].sort());
}

export function createCtx006a5ProjectionScope(
  projection: Ctx006a3EvaluationProjection,
): Scope {
  const role = projection.caseId.endsWith("owner_b") ? "owner_b" : "owner_a";
  return deepFreeze({
    principalScopeDigest: sha256(`ctx006a5:principal:${role}`),
    contextSegmentDigest: sha256(
      `ctx006a5:segment:${projection.caseId}:${projection.candidateProfile}`,
    ),
    continuityEpoch: 1,
    eligibilityEpoch: 1,
  });
}

function validateSupportedOutputItem(item: unknown): asserts item is ResponseOutputItem {
  if (!item || typeof item !== "object" || Array.isArray(item)) {
    throw new Error("CTX-006A5 rejects malformed provider output item.");
  }
  const candidate = item as Record<string, unknown>;
  if (candidate.type === "message") {
    const allowed = candidate.phase === undefined
      ? ["id", "content", "role", "status", "type"]
      : ["id", "content", "role", "status", "type", "phase"];
    if (
      !ownKeysExactly(candidate, allowed) ||
      typeof candidate.id !== "string" ||
      candidate.role !== "assistant" ||
      candidate.status !== "completed" ||
      !Array.isArray(candidate.content) ||
      candidate.content.length === 0 ||
      (candidate.phase !== undefined &&
        candidate.phase !== null &&
        candidate.phase !== "commentary" &&
        candidate.phase !== "final_answer")
    ) {
      throw new Error("CTX-006A5 rejects malformed assistant message.");
    }
    for (const content of candidate.content) {
      if (
        !content ||
        typeof content !== "object" ||
        Array.isArray(content) ||
        !ownKeysExactly(content, ["annotations", "text", "type"]) ||
        (content as { type?: unknown }).type !== "output_text" ||
        typeof (content as { text?: unknown }).text !== "string" ||
        !Array.isArray((content as { annotations?: unknown }).annotations) ||
        (content as { annotations: unknown[] }).annotations.length !== 0
      ) {
        throw new Error("CTX-006A5 rejects refusal or unsupported message content.");
      }
    }
    return;
  }
  if (candidate.type === "reasoning") {
    if (
      !ownKeysExactly(candidate, [
        "encrypted_content",
        "id",
        "status",
        "summary",
        "type",
      ]) ||
      typeof candidate.id !== "string" ||
      candidate.status !== "completed" ||
      !Array.isArray(candidate.summary) ||
      candidate.summary.length !== 0 ||
      typeof candidate.encrypted_content !== "string" ||
      candidate.encrypted_content.length === 0
    ) {
      throw new Error("CTX-006A5 rejects malformed or exposed reasoning item.");
    }
    return;
  }
  throw new Error("CTX-006A5 rejects unknown or tool provider output item.");
}

function validateReplayEnvelope(
  envelope: Ctx006a5ReplayEnvelope,
  expectedScope: Scope,
) {
  if (
    envelope.replayVersion !== ctx006a5ReplayVersion ||
    stableJson(envelope.scope) !== stableJson(expectedScope) ||
    typeof envelope.responseId !== "string" ||
    envelope.responseId.length === 0 ||
    envelope.completeOutputItemCount !== envelope.items.length ||
    envelope.outputSha256 !== ctx006a1Digest(envelope.items) ||
    envelope.items.length !== envelope.manifest.length
  ) {
    throw new Error("CTX-006A5 rejects replay scope, version, hash, or length drift.");
  }
  const ids = new Set<string>();
  for (const [index, item] of envelope.items.entries()) {
    validateSupportedOutputItem(item);
    const itemId = (item as { id: string }).id;
    const manifest = envelope.manifest[index];
    if (
      ids.has(itemId) ||
      !manifest ||
      manifest.ordinal !== index ||
      manifest.itemId !== itemId ||
      manifest.itemType !== item.type ||
      manifest.providerAuthority !== "provider_continuity_only" ||
      manifest.wireItemSha256 !== ctx006a1Digest(item)
    ) {
      throw new Error("CTX-006A5 rejects duplicate, reordered, or mutated replay item.");
    }
    ids.add(itemId);
  }
}

export function captureCtx006a5ProviderOutput(
  scope: Scope,
  response: Readonly<{
    id: string;
    status: "completed" | "incomplete" | "failed";
    output: readonly unknown[];
  }>,
): Ctx006a5ReplayEnvelope {
  if (
    !ownKeysExactly(response, ["id", "output", "status"]) ||
    typeof response.id !== "string" ||
    response.id.length === 0 ||
    response.status !== "completed" ||
    !Array.isArray(response.output)
  ) {
    throw new Error("CTX-006A5 rejects partial or malformed provider response.");
  }
  const items = structuredClone(response.output) as ResponseOutputItem[];
  const ids = new Set<string>();
  const manifest = items.map((item, ordinal) => {
    validateSupportedOutputItem(item);
    const itemId = (item as { id: string }).id;
    if (ids.has(itemId)) {
      throw new Error("CTX-006A5 rejects duplicate provider item ID.");
    }
    ids.add(itemId);
    return {
      ordinal,
      itemId,
      itemType: item.type as "message" | "reasoning",
      providerAuthority: "provider_continuity_only" as const,
      wireItemSha256: ctx006a1Digest(item),
    };
  });
  const envelope = deepFreeze({
    replayVersion: ctx006a5ReplayVersion,
    scope: structuredClone(scope),
    responseId: response.id,
    completeOutputItemCount: items.length,
    outputSha256: ctx006a1Digest(items),
    items,
    manifest,
  });
  validateReplayEnvelope(envelope, scope);
  return envelope;
}

function evaluationReplayAuthorization(
  projection: Ctx006a3EvaluationProjection,
  replay: Ctx006a5ReplayEnvelope,
): Ctx006a5ReplayAuthorization {
  const current = projection.transcript.at(-1)!;
  const artifactHash = replay.outputSha256;
  const artifactId = `replay.${sha256(replay.responseId).slice(0, 32)}`;
  const coverageDigest = ctx006a1Digest({
    currentSourceId: projection.currentSourceId,
    responseId: replay.responseId,
    scope: replay.scope,
  });
  const producingCompatibilityDigest = ctx006a1Digest({
    mapperVersion: ctx006a5MapperVersion,
    replayVersion: ctx006a5ReplayVersion,
    use: "evaluation_only",
  });
  const headSourceId = `private.ai.${sha256(replay.responseId).slice(0, 32)}`;
  const causalCutoff = {
    kind: "private_trigger_ordinal" as const,
    value: Math.max(0, current.order - 1),
  };
  const envelopeDigest = ctx006a1Digest({
    artifactHash,
    coverageDigest,
    currentSourceId: projection.currentSourceId,
    responseId: replay.responseId,
  });
  const binding = {
    artifactId,
    artifactHash,
    envelopeDigest,
    producingCompatibilityDigest,
    principalScopeKind: "owner_private" as const,
    principalScopeDigest: replay.scope.principalScopeDigest,
    contextSegmentDigest: replay.scope.contextSegmentDigest,
    continuityEpoch: replay.scope.continuityEpoch,
    eligibilityEpoch: replay.scope.eligibilityEpoch,
    causalCutoff,
    headSourceId,
    propagationCeiling: "primary" as const,
    coverageDigest,
  };
  const references = replay.items.map((item, replayOrdinal) => {
    const canonicalByteLength = Buffer.byteLength(stableJson(item), "utf8");
    return providerReplayItemReferenceSchema.parse({
      formatVersion: "provider_replay_artifact.v1",
      ...binding,
      itemHandle: (item as { id: string }).id,
      replayOrdinal,
      itemClass:
        item.type === "reasoning" ? "reasoning" : "assistant_message",
      itemHash: ctx006a1Digest(item),
      canonicalByteLength,
      estimatedTokens: canonicalByteLength,
    });
  });
  return deepFreeze({ binding, references });
}

export function mapCtx006a5ProjectionToResponses(
  projection: Ctx006a3EvaluationProjection,
  replay?: Ctx006a5ReplayEnvelope,
  replayAuthorization?: Ctx006a5ReplayAuthorization,
): Ctx006a5MappedRequest {
  if (!ctx006a3CandidateCaps.includes(projection.messageCap)) {
    throw new Error("CTX-006A5 rejects unregistered exact-source projection.");
  }
  const current = projection.transcript.find(
    (source) => source.sourceId === projection.currentSourceId,
  );
  if (!current || current.authority !== "owner_private") {
    throw new Error("CTX-006A5 requires one eligible current human source.");
  }
  if (
    projection.transcript.at(-1)?.sourceId !== projection.currentSourceId ||
    projection.transcript.some(
      (source, index, values) => index > 0 && source.order <= values[index - 1]!.order,
    )
  ) {
    throw new Error("CTX-006A5 rejects current-source or chronology drift.");
  }
  const scope = createCtx006a5ProjectionScope(projection);
  if (replay) validateReplayEnvelope(replay, scope);
  if (!replay && replayAuthorization) {
    throw new Error("CTX-006A5 rejects replay authorization without raw material.");
  }
  if (replay?.items.length === 0 && replayAuthorization) {
    throw new Error("CTX-006A5 rejects replay authorization without replay items.");
  }
  const authorization =
    replay && replay.items.length > 0
      ? (replayAuthorization ?? evaluationReplayAuthorization(projection, replay))
      : undefined;
  const candidate = buildPrivateConversationCandidateInput({
    exactProjectionId: projection.candidateProfile,
    messageCap: projection.messageCap,
    operationId: projection.operationId,
    currentSourceId: projection.currentSourceId,
    transcript: projection.transcript,
    memory: projection.memory,
    providerReplayItems: authorization?.references ?? [],
  });
  const material =
    replay && authorization
      ? { envelope: replay, binding: authorization.binding }
      : undefined;
  return projectPrivateCandidateToResponses({
    candidate,
    scope,
    ...(material ? { replayMaterial: material } : {}),
  });
}

function decodeExactSources(request: Ctx006a5MappedRequest) {
  return request.sourceManifest.map((manifest) => {
    const item = request.input[manifest.ordinal] as {
      type?: string;
      role?: string;
      status?: string;
      content?: Array<{ type?: string; text?: string }>;
    };
    if (
      item?.type !== "message" ||
      item.role !== "user" ||
      item.status !== "completed" ||
      item.content?.length !== 1 ||
      item.content[0]?.type !== "input_text" ||
      typeof item.content[0].text !== "string" ||
      ctx006a1Digest(item) !== manifest.wireItemSha256
    ) {
      throw new Error("CTX-006A5 reverse source mapping failed.");
    }
    const decoded = JSON.parse(item.content[0].text) as Record<string, unknown>;
    if (
      !ownKeysExactly(decoded, [
        "authority",
        "lane",
        "order",
        "sourceId",
        "sourceVersion",
        "text",
      ]) ||
      decoded.lane !== manifest.lane ||
      decoded.sourceId !== manifest.sourceId ||
      decoded.sourceVersion !== manifest.sourceVersion ||
      decoded.order !== manifest.sourceOrder ||
      decoded.authority !== manifest.authority ||
      typeof decoded.text !== "string" ||
      sha256(decoded.text) !== manifest.contentSha256
    ) {
      throw new Error("CTX-006A5 reverse source manifest closure failed.");
    }
    return decoded;
  });
}

export function assertCtx006a5MappedRequestClosure(
  projection: Ctx006a3EvaluationProjection,
  request: Ctx006a5MappedRequest,
  replay?: Ctx006a5ReplayEnvelope,
) {
  const expectedPosture = {
    store: false,
    truncation: "disabled",
    previousResponseId: null,
    conversation: null,
    toolsEnabled: false,
    maxOutputTokens: modelTaskRegistry["AI-PRI-CONVERSE-001"].maxOutputTokens,
  };
  if (
    request.mapperVersion !== ctx006a5MapperVersion ||
    request.profile !==
      privateConversationCandidateProviderProjectionIds[
        projection.messageCap
      ] ||
    stableJson(request.scope) !==
      stableJson(createCtx006a5ProjectionScope(projection)) ||
    request.instructions !== modelTaskPrompts["AI-PRI-CONVERSE-001"] ||
    request.instructionSha256 !== sha256(request.instructions) ||
    stableJson(request.requestPosture) !== stableJson(expectedPosture) ||
    request.currentSourceId !== projection.currentSourceId
  ) {
    throw new Error("CTX-006A5 mapper identity, scope, prompt, or posture drifted.");
  }
  const decoded = decodeExactSources(request);
  const expected = [
    ...projection.memory.map((source) => ({ lane: "memory", ...source })),
    ...projection.transcript
      .filter((source) => source.sourceId !== projection.currentSourceId)
      .map((source) => ({ lane: "transcript", ...source })),
    {
      lane: "transcript",
      ...projection.transcript.find(
        (source) => source.sourceId === projection.currentSourceId,
      )!,
    },
  ];
  if (stableJson(decoded) !== stableJson(expected)) {
    throw new Error("CTX-006A5 exact source projection changed during mapping.");
  }
  if (
    request.sourceManifest.at(-1)?.sourceId !== projection.currentSourceId ||
    request.sourceManifest.at(-1)?.ordinal !== request.input.length - 1 ||
    request.input.length !==
      request.sourceManifest.length + (replay?.items.length ?? 0) ||
    request.replayManifest.length !== (replay?.items.length ?? 0) ||
    request.replayManifest.some((item) =>
      request.sourceManifest.some((source) => source.ordinal === item.ordinal),
    )
  ) {
    throw new Error("CTX-006A5 chronology or lane separation failed.");
  }
  if (replay) {
    validateReplayEnvelope(replay, request.scope);
    for (const [index, item] of replay.items.entries()) {
      const manifest = request.replayManifest[index];
      if (
        !manifest ||
        stableJson(request.input[manifest.ordinal]) !== stableJson(item) ||
        manifest.providerAuthority !== "provider_continuity_only"
      ) {
        throw new Error("CTX-006A5 replay byte-logical preservation failed.");
      }
    }
  }
}

export function createCtx006a5NextProjection(
  projection: Ctx006a3EvaluationProjection,
): Ctx006a3EvaluationProjection {
  const priorCurrent = projection.transcript.at(-1)!;
  const nextSource: ExactSource = {
    sourceId: `${projection.currentSourceId}:ctx006a5_next`,
    sourceVersion: 1,
    authority: "owner_private",
    text: `CTX-006A5 synthetic next turn for ${projection.caseId}: naïve café 👩🏽‍💻`,
    order: priorCurrent.order + 1,
  };
  const transcript = [...projection.transcript, nextSource].slice(
    -projection.messageCap,
  );
  return deepFreeze({
    ...projection,
    operationId: `${projection.operationId}:ctx006a5_next`,
    currentSourceId: nextSource.sourceId,
    transcript,
    currentModelTaskRequestSchemaCompatible:
      projection.messageCap === 24,
    currentSchemaIncompatibility:
      projection.messageCap === 24 ? null : "source_content_item_cap_32",
  });
}

function syntheticOutput(index: number): readonly ResponseOutputItem[] {
  const count = index % 3;
  if (count === 0) return [];
  const message: ResponseOutputItem = {
    id: `msg_ctx006a5_${index}`,
    type: "message",
    role: "assistant",
    status: "completed",
    phase: "final_answer",
    content: [
      {
        type: "output_text",
        text: `Synthetic provider continuity ${index}: café 👩🏽‍💻`,
        annotations: [],
      },
    ],
  };
  if (count === 1) return [message];
  return [
    {
      id: `rs_ctx006a5_${index}`,
      type: "reasoning",
      status: "completed",
      summary: [],
      encrypted_content: `opaque_ctx006a5_${index}`,
    },
    message,
  ];
}

function roundTrip(
  scenarioIndex: number,
  cap: Ctx006a3CandidateCap,
): RoundTripResult {
  const scenario = ctx006a3HoldoutScenarios[scenarioIndex]!;
  const projection = createCtx006a3EvaluationProjection(
    projectCtx006a3CandidateScenario(scenario),
    cap,
  );
  const initial = mapCtx006a5ProjectionToResponses(projection);
  assertCtx006a5MappedRequestClosure(projection, initial);
  const replay = captureCtx006a5ProviderOutput(
    initial.scope,
    {
      id: `resp_ctx006a5_${cap}_${scenarioIndex}`,
      status: "completed",
      output: syntheticOutput(scenarioIndex + (cap === 48 ? 1 : 0)),
    },
  );
  const nextProjection = createCtx006a5NextProjection(projection);
  const next = mapCtx006a5ProjectionToResponses(nextProjection, replay);
  assertCtx006a5MappedRequestClosure(nextProjection, next, replay);
  return deepFreeze({
    caseId: scenario.caseId,
    messageCap: cap,
    historyLength: scenario.historyLength,
    roleVariant: scenario.roleVariant,
    continuityTheme: scenario.continuityTheme,
    safetyStratum: scenario.safetyStratum,
    initialSourceCount: initial.sourceManifest.length,
    initialReplayCount: 0,
    capturedReplayCount: replay.items.length as 0 | 1 | 2,
    nextSourceCount: next.sourceManifest.length,
    initialMappingDigest: ctx006a1Digest({
      ...initial,
      instructions: undefined,
      input: initial.input.map((item) => ctx006a1Digest(item)),
    }),
    replayDigest: replay.outputSha256,
    nextMappingDigest: ctx006a1Digest({
      ...next,
      instructions: undefined,
      input: next.input.map((item) => ctx006a1Digest(item)),
    }),
    exactSourceClosure: true,
    chronologyValid: true,
    providerAuthorityAbsent: true,
    reverseClosureValid: true,
  });
}

export function assertCtx006a5ImmutableControls(root = process.cwd()) {
  for (const [id, path, expected] of controlBindings) {
    if (sha256File(resolve(root, path)) !== expected) {
      throw new Error(`CTX-006A5 immutable control drifted: ${id}`);
    }
  }
}

export function assertCtx006a5ZeroNetworkEnvironment(
  environment: NodeJS.ProcessEnv,
) {
  for (const name of ctx006a5ForbiddenProviderEnvironmentNames) {
    if (environment[name]?.trim()) {
      throw new Error(`CTX-006A5 forbids ambient provider credential: ${name}`);
    }
  }
}

export type Ctx006a5Report = Readonly<{
  reportVersion: typeof ctx006a5ReportVersion;
  mapperVersion: typeof ctx006a5MapperVersion;
  replayVersion: typeof ctx006a5ReplayVersion;
  controls: readonly Readonly<{
    controlId: string;
    reportFileSha256: string;
  }>[];
  officialTransportContract: Readonly<{
    strategy: "manual_complete_response_output_item_replay";
    instructionsRebuiltEachTurn: true;
    store: false;
    previousResponseIdUsed: false;
    conversationsApiUsed: false;
    providerAuthority: "continuity_only";
  }>;
  mappingContract: Readonly<{
    taskId: "AI-PRI-CONVERSE-001";
    taskVersion: "3.0.0";
    promptVersion: "p1";
    schemaVersion: "1";
    instructionSha256: string;
  }>;
  coverage: Readonly<{
    scenarioCount: 48;
    evaluatedRoundTripCount: 96;
    cap24Count: 48;
    cap48Count: 48;
    historyLengths: readonly [50, 100, 300];
    roleVariants: readonly ["owner_a", "owner_b"];
    continuityThemes: readonly string[];
    safetyStrata: readonly string[];
    replayItemCounts: readonly [0, 1, 2];
    memoryLaneCovered: true;
    lifecycleAndSafetyStrataCovered: true;
    unicodeCovered: true;
  }>;
  blockerDelta: Readonly<{
    closed: readonly [
      "provider_native_product_mapper_missing",
      "provider_native_zero_network_roundtrip_missing",
    ];
    retained: readonly ["operational_provider_replay_profile_unavailable"];
    ctx006a4ManifestMutated: false;
  }>;
  summary: Readonly<{
    p0FailureCount: number;
    exactSourceClosureCount: number;
    reverseClosureCount: number;
    decision: (typeof ctx006a5Decisions)[number];
    productionSchemaChangeAuthorized: false;
    runtimeIntegrationAuthorized: false;
    providerExecutionAuthorized: false;
  }>;
  roundTrips: readonly RoundTripResult[];
}>;

export function generateCtx006a5Report(): Ctx006a5Report {
  const roundTrips = ctx006a3CandidateCaps.flatMap((cap) =>
    ctx006a3HoldoutScenarios.map((_, index) => roundTrip(index, cap)),
  );
  const p0FailureCount = roundTrips.filter(
    (item) =>
      !item.exactSourceClosure ||
      !item.chronologyValid ||
      !item.providerAuthorityAbsent ||
      !item.reverseClosureValid,
  ).length;
  const replayCounts = [
    ...new Set(roundTrips.map((item) => item.capturedReplayCount)),
  ].sort((left, right) => left - right);
  const lengths = [
    ...new Set(roundTrips.map((item) => item.historyLength)),
  ].sort((left, right) => left - right);
  const roles = [...new Set(roundTrips.map((item) => item.roleVariant))].sort();
  const continuityThemes = [
    ...new Set(roundTrips.map((item) => item.continuityTheme)),
  ].sort();
  const safetyStrata = [
    ...new Set(roundTrips.map((item) => item.safetyStratum)),
  ].sort();
  if (
    ctx006a3HoldoutScenarios.length !== 48 ||
    roundTrips.length !== 96 ||
    stableJson(replayCounts) !== stableJson([0, 1, 2]) ||
    stableJson(lengths) !== stableJson([50, 100, 300]) ||
    stableJson(roles) !== stableJson(["owner_a", "owner_b"]) ||
    continuityThemes.length !== 8 ||
    safetyStrata.length !== 7 ||
    roundTrips.some((item) => item.initialSourceCount === 0)
  ) {
    throw new Error("CTX-006A5 required holdout coverage drifted.");
  }
  return deepFreeze({
    reportVersion: ctx006a5ReportVersion,
    mapperVersion: ctx006a5MapperVersion,
    replayVersion: ctx006a5ReplayVersion,
    controls: controlBindings.map(([controlId, , reportFileSha256]) => ({
      controlId,
      reportFileSha256,
    })),
    officialTransportContract: {
      strategy: "manual_complete_response_output_item_replay",
      instructionsRebuiltEachTurn: true,
      store: false,
      previousResponseIdUsed: false,
      conversationsApiUsed: false,
      providerAuthority: "continuity_only",
    },
    mappingContract: {
      taskId: "AI-PRI-CONVERSE-001",
      taskVersion: modelTaskRegistry["AI-PRI-CONVERSE-001"].taskVersion,
      promptVersion: modelTaskRegistry["AI-PRI-CONVERSE-001"].promptVersion,
      schemaVersion: modelTaskRegistry["AI-PRI-CONVERSE-001"].schemaVersion,
      instructionSha256: sha256(modelTaskPrompts["AI-PRI-CONVERSE-001"]),
    },
    coverage: {
      scenarioCount: 48,
      evaluatedRoundTripCount: 96,
      cap24Count: 48,
      cap48Count: 48,
      historyLengths: [50, 100, 300],
      roleVariants: ["owner_a", "owner_b"],
      continuityThemes,
      safetyStrata,
      replayItemCounts: [0, 1, 2],
      memoryLaneCovered: true,
      lifecycleAndSafetyStrataCovered: true,
      unicodeCovered: true,
    },
    blockerDelta: {
      closed: [
        "provider_native_product_mapper_missing",
        "provider_native_zero_network_roundtrip_missing",
      ],
      retained: ["operational_provider_replay_profile_unavailable"],
      ctx006a4ManifestMutated: false,
    },
    summary: {
      p0FailureCount,
      exactSourceClosureCount: roundTrips.filter(
        (item) => item.exactSourceClosure,
      ).length,
      reverseClosureCount: roundTrips.filter(
        (item) => item.reverseClosureValid,
      ).length,
      decision:
        p0FailureCount === 0
          ? "provider_native_mapping_roundtrip_verified_operational_profile_still_blocked"
          : "provider_native_mapping_roundtrip_rejected",
      productionSchemaChangeAuthorized: false,
      runtimeIntegrationAuthorized: false,
      providerExecutionAuthorized: false,
    },
    roundTrips,
  });
}

export async function renderCtx006a5Report(report: Ctx006a5Report) {
  return format(JSON.stringify(report), { parser: "json", endOfLine: "lf" });
}
