import type {
  ResponseInputItem,
  ResponseOutputItem,
} from "openai/resources/responses/responses";

import {
  privateConversationCandidateInputProfile,
  privateConversationCandidateInputSchema,
  privateConversationCandidateProviderProjectionIds,
  type PrivateConversationCandidateExactSource,
  type PrivateConversationCandidateInput,
  type PrivateConversationCandidateProviderProjectionId,
} from "@/server/ai/contracts/model-input-vnext-private-candidate-profile";
import {
  canonicalDigest,
  canonicalJson,
  causalCutoffSchema,
  sha256Schema,
  sha256Utf8,
  sourceIdSchema,
} from "@/server/ai/contracts/model-input-vnext-primitives";
import { modelTaskRegistry } from "@/server/ai/contracts/task-registry";
import { modelTaskPrompts } from "@/server/ai/prompts/model-task-prompts";

export const privateCandidateResponsesProjectionVersion =
  privateConversationCandidateInputProfile.operationalReplayBinding
    .mapperVersion;
export const privateCandidateRawReplayVersion =
  privateConversationCandidateInputProfile.operationalReplayBinding
    .replayVersion;

export type PrivateCandidateResponsesScope = Readonly<{
  principalScopeDigest: string;
  contextSegmentDigest: string;
  continuityEpoch: number;
  eligibilityEpoch: number;
}>;

export type PrivateCandidateSourceManifestItem = Readonly<{
  ordinal: number;
  lane: "memory" | "transcript";
  sourceId: string;
  sourceVersion: number;
  sourceOrder: number;
  authority: "owner_private" | "owner_private_memory";
  contentSha256: string;
  wireItemSha256: string;
  isCurrent: boolean;
}>;

export type PrivateCandidateReplayManifestItem = Readonly<{
  ordinal: number;
  itemId: string;
  itemType: "message" | "reasoning";
  providerAuthority: "provider_continuity_only";
  wireItemSha256: string;
}>;

export type PrivateCandidateRawReplayEnvelope = Readonly<{
  replayVersion: typeof privateCandidateRawReplayVersion;
  scope: PrivateCandidateResponsesScope;
  responseId: string;
  completeOutputItemCount: number;
  outputSha256: string;
  items: readonly ResponseOutputItem[];
  manifest: readonly PrivateCandidateReplayManifestItem[];
}>;

export type PrivateCandidateReplayMaterialBinding = Readonly<{
  artifactId: string;
  artifactHash: string;
  envelopeDigest: string;
  producingCompatibilityDigest: string;
  principalScopeKind: "owner_private";
  principalScopeDigest: string;
  contextSegmentDigest: string;
  continuityEpoch: number;
  eligibilityEpoch: number;
  causalCutoff: Readonly<{
    kind: "private_trigger_ordinal";
    value: number;
  }>;
  headSourceId: string;
  propagationCeiling: "primary";
  coverageDigest: string;
}>;

export type PrivateCandidateProviderReplayMaterial = Readonly<{
  envelope: PrivateCandidateRawReplayEnvelope;
  binding: PrivateCandidateReplayMaterialBinding;
}>;

export type PrivateCandidateResponsesProjection = Readonly<{
  mapperVersion: typeof privateCandidateResponsesProjectionVersion;
  profile: PrivateConversationCandidateProviderProjectionId;
  scope: PrivateCandidateResponsesScope;
  instructions: string;
  instructionSha256: string;
  input: readonly ResponseInputItem[];
  sourceManifest: readonly PrivateCandidateSourceManifestItem[];
  replayManifest: readonly PrivateCandidateReplayManifestItem[];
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

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

function ownKeysExactly(value: object, allowed: readonly string[]) {
  return (
    canonicalJson(Object.keys(value).sort()) ===
    canonicalJson([...allowed].sort())
  );
}

function fail(message: string): never {
  throw new Error(`Private candidate Responses projection ${message}`);
}

function assertScope(scope: PrivateCandidateResponsesScope) {
  if (
    !sha256Schema.safeParse(scope.principalScopeDigest).success ||
    !sha256Schema.safeParse(scope.contextSegmentDigest).success ||
    !Number.isInteger(scope.continuityEpoch) ||
    scope.continuityEpoch < 0 ||
    !Number.isInteger(scope.eligibilityEpoch) ||
    scope.eligibilityEpoch < 0
  ) {
    fail("rejects invalid scope or epoch identity.");
  }
}

function assertSupportedOutputItem(
  item: unknown,
): asserts item is ResponseOutputItem {
  if (!item || typeof item !== "object" || Array.isArray(item)) {
    fail("rejects a malformed raw replay item.");
  }
  const candidate = item as Record<string, unknown>;
  if (candidate.type === "message") {
    const allowed =
      candidate.phase === undefined
        ? ["id", "content", "role", "status", "type"]
        : ["id", "content", "role", "status", "type", "phase"];
    if (
      !ownKeysExactly(candidate, allowed) ||
      !sourceIdSchema.safeParse(candidate.id).success ||
      candidate.role !== "assistant" ||
      candidate.status !== "completed" ||
      !Array.isArray(candidate.content) ||
      candidate.content.length !== 1 ||
      (candidate.phase !== undefined &&
        candidate.phase !== null &&
        candidate.phase !== "final_answer")
    ) {
      fail("rejects a malformed assistant replay item.");
    }
    const content = candidate.content[0];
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
      fail("rejects unsupported assistant replay content.");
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
      !sourceIdSchema.safeParse(candidate.id).success ||
      candidate.status !== "completed" ||
      !Array.isArray(candidate.summary) ||
      candidate.summary.length !== 0 ||
      typeof candidate.encrypted_content !== "string" ||
      candidate.encrypted_content.length === 0
    ) {
      fail("rejects malformed or exposed reasoning replay content.");
    }
    return;
  }
  fail("rejects an unsupported or tool replay item.");
}

export function assertPrivateCandidateRawReplayEnvelope(
  envelope: PrivateCandidateRawReplayEnvelope,
  expectedScope: PrivateCandidateResponsesScope,
) {
  assertScope(expectedScope);
  assertScope(envelope.scope);
  if (
    envelope.replayVersion !== privateCandidateRawReplayVersion ||
    canonicalJson(envelope.scope) !== canonicalJson(expectedScope) ||
    !sourceIdSchema.safeParse(envelope.responseId).success ||
    envelope.completeOutputItemCount !== envelope.items.length ||
    envelope.outputSha256 !== canonicalDigest(envelope.items) ||
    envelope.items.length !== envelope.manifest.length ||
    envelope.items.length >
      privateConversationCandidateInputProfile.limits.providerReplay.maxItems
  ) {
    fail("rejects replay scope, version, hash, or length drift.");
  }
  const ids = new Set<string>();
  for (const [index, item] of envelope.items.entries()) {
    assertSupportedOutputItem(item);
    const itemId = (item as { id: string }).id;
    const manifest = envelope.manifest[index];
    if (
      ids.has(itemId) ||
      !manifest ||
      manifest.ordinal !== index ||
      manifest.itemId !== itemId ||
      manifest.itemType !== item.type ||
      manifest.providerAuthority !== "provider_continuity_only" ||
      manifest.wireItemSha256 !== canonicalDigest(item)
    ) {
      fail("rejects duplicate, reordered, or mutated replay material.");
    }
    ids.add(itemId);
  }
}

export function capturePrivateCandidateRawReplayEnvelope(
  scope: PrivateCandidateResponsesScope,
  response: Readonly<{
    id: string;
    status: "completed" | "incomplete" | "failed";
    output: readonly unknown[];
  }>,
): PrivateCandidateRawReplayEnvelope {
  assertScope(scope);
  if (
    !ownKeysExactly(response, ["id", "output", "status"]) ||
    !sourceIdSchema.safeParse(response.id).success ||
    response.status !== "completed" ||
    !Array.isArray(response.output)
  ) {
    fail("rejects a partial or malformed provider response.");
  }
  const items = structuredClone(response.output) as ResponseOutputItem[];
  const ids = new Set<string>();
  const manifest = items.map((item, ordinal) => {
    assertSupportedOutputItem(item);
    const itemId = (item as { id: string }).id;
    if (ids.has(itemId)) fail("rejects a duplicate provider item ID.");
    ids.add(itemId);
    return {
      ordinal,
      itemId,
      itemType: item.type as "message" | "reasoning",
      providerAuthority: "provider_continuity_only" as const,
      wireItemSha256: canonicalDigest(item),
    };
  });
  const envelope = deepFreeze({
    replayVersion: privateCandidateRawReplayVersion,
    scope: structuredClone(scope),
    responseId: response.id,
    completeOutputItemCount: items.length,
    outputSha256: canonicalDigest(items),
    items,
    manifest,
  });
  assertPrivateCandidateRawReplayEnvelope(envelope, scope);
  return envelope;
}

function assertReplayMaterial(
  candidate: PrivateConversationCandidateInput,
  scope: PrivateCandidateResponsesScope,
  material: PrivateCandidateProviderReplayMaterial | undefined,
) {
  const references = candidate.providerReplayItems;
  if (references.length === 0) {
    if (material !== undefined) {
      fail("rejects raw replay material without candidate references.");
    }
    return;
  }
  if (!material) fail("requires raw replay material for candidate references.");
  assertPrivateCandidateRawReplayEnvelope(material.envelope, scope);
  const binding = material.binding;
  if (
    !sourceIdSchema.safeParse(binding.artifactId).success ||
    !sourceIdSchema.safeParse(binding.headSourceId).success ||
    !sha256Schema.safeParse(binding.artifactHash).success ||
    !sha256Schema.safeParse(binding.envelopeDigest).success ||
    !sha256Schema.safeParse(binding.producingCompatibilityDigest).success ||
    !sha256Schema.safeParse(binding.coverageDigest).success ||
    !causalCutoffSchema.safeParse(binding.causalCutoff).success ||
    binding.causalCutoff.kind !== "private_trigger_ordinal" ||
    binding.principalScopeKind !== "owner_private" ||
    binding.propagationCeiling !== "primary" ||
    binding.artifactHash !== material.envelope.outputSha256 ||
    binding.principalScopeDigest !== scope.principalScopeDigest ||
    binding.contextSegmentDigest !== scope.contextSegmentDigest ||
    binding.continuityEpoch !== scope.continuityEpoch ||
    binding.eligibilityEpoch !== scope.eligibilityEpoch ||
    references.length !== material.envelope.items.length
  ) {
    fail("rejects replay artifact, scope, epoch, or coverage binding drift.");
  }
  for (const [index, reference] of references.entries()) {
    const item = material.envelope.items[index]!;
    const manifest = material.envelope.manifest[index]!;
    const canonicalByteLength = Buffer.byteLength(canonicalJson(item), "utf8");
    const itemClass =
      item.type === "reasoning" ? "reasoning" : "assistant_message";
    if (
      reference.artifactId !== binding.artifactId ||
      reference.artifactHash !== binding.artifactHash ||
      reference.envelopeDigest !== binding.envelopeDigest ||
      reference.producingCompatibilityDigest !==
        binding.producingCompatibilityDigest ||
      reference.principalScopeKind !== binding.principalScopeKind ||
      reference.principalScopeDigest !== binding.principalScopeDigest ||
      reference.contextSegmentDigest !== binding.contextSegmentDigest ||
      reference.continuityEpoch !== binding.continuityEpoch ||
      reference.eligibilityEpoch !== binding.eligibilityEpoch ||
      canonicalJson(reference.causalCutoff) !==
        canonicalJson(binding.causalCutoff) ||
      reference.headSourceId !== binding.headSourceId ||
      reference.propagationCeiling !== binding.propagationCeiling ||
      reference.coverageDigest !== binding.coverageDigest ||
      reference.itemHandle !== manifest.itemId ||
      reference.itemHash !== manifest.wireItemSha256 ||
      reference.itemClass !== itemClass ||
      reference.replayOrdinal !== index ||
      reference.canonicalByteLength !== canonicalByteLength ||
      reference.estimatedTokens !== canonicalByteLength
    ) {
      fail("rejects raw replay item/reference identity or byte drift.");
    }
  }
}

function sourcePayload(
  lane: "memory" | "transcript",
  source: PrivateConversationCandidateExactSource,
) {
  return canonicalJson({
    lane,
    sourceId: source.sourceId,
    sourceVersion: source.sourceVersion,
    order: source.order,
    authority: source.authority,
    text: source.text,
  });
}

function sourceWireItem(
  lane: "memory" | "transcript",
  source: PrivateConversationCandidateExactSource,
): ResponseInputItem {
  return {
    type: "message",
    role: "user",
    status: "completed",
    content: [{ type: "input_text", text: sourcePayload(lane, source) }],
  };
}

function sourceManifestItem(
  ordinal: number,
  lane: "memory" | "transcript",
  source: PrivateConversationCandidateExactSource,
  item: ResponseInputItem,
  currentSourceId: string,
): PrivateCandidateSourceManifestItem {
  return {
    ordinal,
    lane,
    sourceId: source.sourceId,
    sourceVersion: source.sourceVersion,
    sourceOrder: source.order,
    authority: source.authority,
    contentSha256: sha256Utf8(source.text),
    wireItemSha256: canonicalDigest(item),
    isCurrent: source.sourceId === currentSourceId,
  };
}

export function projectPrivateCandidateToResponses(
  options: Readonly<{
    candidate: PrivateConversationCandidateInput;
    scope: PrivateCandidateResponsesScope;
    replayMaterial?: PrivateCandidateProviderReplayMaterial;
  }>,
): PrivateCandidateResponsesProjection {
  const candidate = privateConversationCandidateInputSchema.parse(
    options.candidate,
  );
  assertScope(options.scope);
  assertReplayMaterial(candidate, options.scope, options.replayMaterial);
  const current = candidate.transcript.at(-1)!;
  const orderedSources: ReadonlyArray<
    readonly ["memory" | "transcript", PrivateConversationCandidateExactSource]
  > = [
    ...candidate.memory.map((source) => ["memory", source] as const),
    ...candidate.transcript
      .filter((source) => source.sourceId !== candidate.currentSourceId)
      .map((source) => ["transcript", source] as const),
  ];
  const input: ResponseInputItem[] = [];
  const sourceManifest: PrivateCandidateSourceManifestItem[] = [];
  for (const [lane, source] of orderedSources) {
    const item = sourceWireItem(lane, source);
    sourceManifest.push(
      sourceManifestItem(
        input.length,
        lane,
        source,
        item,
        candidate.currentSourceId,
      ),
    );
    input.push(item);
  }
  const replayStart = input.length;
  const rawReplay = options.replayMaterial?.envelope;
  if (rawReplay) {
    input.push(...(structuredClone(rawReplay.items) as ResponseInputItem[]));
  }
  const currentItem = sourceWireItem("transcript", current);
  sourceManifest.push(
    sourceManifestItem(
      input.length,
      "transcript",
      current,
      currentItem,
      candidate.currentSourceId,
    ),
  );
  input.push(currentItem);
  const replayManifest = (rawReplay?.manifest ?? []).map((item, index) => ({
    ...item,
    ordinal: replayStart + index,
  }));
  return deepFreeze({
    mapperVersion: privateCandidateResponsesProjectionVersion,
    profile:
      privateConversationCandidateProviderProjectionIds[candidate.messageCap],
    scope: structuredClone(options.scope),
    instructions: modelTaskPrompts["AI-PRI-CONVERSE-001"],
    instructionSha256: sha256Utf8(modelTaskPrompts["AI-PRI-CONVERSE-001"]),
    input,
    sourceManifest,
    replayManifest,
    requestPosture: {
      store: false as const,
      truncation: "disabled" as const,
      previousResponseId: null,
      conversation: null,
      toolsEnabled: false as const,
      maxOutputTokens: modelTaskRegistry["AI-PRI-CONVERSE-001"].maxOutputTokens,
    },
    currentSourceId: candidate.currentSourceId,
  });
}

export function assertPrivateCandidateResponsesProjectionClosure(
  rawCandidate: PrivateConversationCandidateInput,
  projection: PrivateCandidateResponsesProjection,
  replayMaterial?: PrivateCandidateProviderReplayMaterial,
) {
  const candidate = privateConversationCandidateInputSchema.parse(rawCandidate);
  assertReplayMaterial(candidate, projection.scope, replayMaterial);
  if (
    projection.mapperVersion !== privateCandidateResponsesProjectionVersion ||
    projection.profile !==
      privateConversationCandidateProviderProjectionIds[candidate.messageCap] ||
    projection.instructions !== modelTaskPrompts["AI-PRI-CONVERSE-001"] ||
    projection.instructionSha256 !== sha256Utf8(projection.instructions) ||
    projection.currentSourceId !== candidate.currentSourceId ||
    projection.sourceManifest.at(-1)?.sourceId !== candidate.currentSourceId ||
    projection.sourceManifest.at(-1)?.ordinal !== projection.input.length - 1 ||
    projection.input.length !==
      projection.sourceManifest.length +
        (replayMaterial?.envelope.items.length ?? 0) ||
    projection.replayManifest.length !==
      (replayMaterial?.envelope.items.length ?? 0)
  ) {
    fail("rejects mapper, prompt, chronology, or lane closure drift.");
  }
  const expectedSources = [
    ...candidate.memory.map((source) => ({ lane: "memory", ...source })),
    ...candidate.transcript
      .filter((source) => source.sourceId !== candidate.currentSourceId)
      .map((source) => ({ lane: "transcript", ...source })),
    {
      lane: "transcript",
      ...candidate.transcript.find(
        (source) => source.sourceId === candidate.currentSourceId,
      )!,
    },
  ];
  const decodedSources = projection.sourceManifest.map((manifest) => {
    const item = projection.input[manifest.ordinal] as {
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
      canonicalDigest(item) !== manifest.wireItemSha256
    ) {
      fail("rejects exact-source wire mutation.");
    }
    return JSON.parse(item.content[0].text) as Record<string, unknown>;
  });
  if (canonicalJson(decodedSources) !== canonicalJson(expectedSources)) {
    fail("rejects exact-source reverse-closure drift.");
  }
  if (replayMaterial) {
    for (const [index, item] of replayMaterial.envelope.items.entries()) {
      const manifest = projection.replayManifest[index];
      if (
        !manifest ||
        canonicalJson(projection.input[manifest.ordinal]) !==
          canonicalJson(item) ||
        manifest.providerAuthority !== "provider_continuity_only" ||
        projection.sourceManifest.some(
          (source) => source.ordinal === manifest.ordinal,
        )
      ) {
        fail("rejects replay byte preservation or lane closure drift.");
      }
    }
  }
}
