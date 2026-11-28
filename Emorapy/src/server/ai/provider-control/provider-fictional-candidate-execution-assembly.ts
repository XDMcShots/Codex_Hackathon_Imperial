import { zodTextFormat } from "openai/helpers/zod";
import type {
  Response as OpenAIResponse,
  ResponseCreateParamsNonStreaming,
} from "openai/resources/responses/responses";
import { z } from "zod";

import {
  buildPrivateConversationCandidateInput,
  privateConversationCandidateInputProfile,
  type PrivateConversationCandidateInput,
  type PrivateConversationCandidateInputOptions,
} from "@/server/ai/contracts/model-input-vnext-private-candidate-profile";
import {
  assertPrivateCandidateResponsesProjectionClosure,
  capturePrivateCandidateRawReplayEnvelope,
  projectPrivateCandidateToResponses,
  type PrivateCandidateProviderReplayMaterial,
  type PrivateCandidateResponsesProjection,
  type PrivateCandidateResponsesScope,
} from "@/server/ai/contracts/private-candidate-responses-projection";
import {
  canonicalDigest,
  canonicalJson,
  sha256Utf8,
} from "@/server/ai/contracts/model-input-vnext-primitives";
import { providerReplayItemReferenceSchema } from "@/server/ai/contracts/model-input-vnext-replay";
import { openAIModelTaskOutputSchemas } from "@/server/ai/openai/openai-output-schemas";
import {
  freezeProviderBatchManifest,
  frozenProviderBatchReconciliationProfile,
  providerBatchReconciliationProfileDigest,
  type ProviderBatchManifest,
} from "@/server/ai/provider-control/provider-batch-reconciliation-profile";
import {
  buildProviderBatchResultPartition,
  parseProviderBatchResultEnvelopes,
} from "@/server/ai/provider-control/provider-batch-result-partition";
import {
  evaluateProviderContinuityEvidence,
  freezeProviderContinuityCompatibilityProfile,
  freezeProviderContinuityLifecycleEvidence,
  providerContinuityEvidenceDigest,
  providerContinuityEvidenceVersion,
  providerContinuityLifecycleEvidenceVersion,
  type ProviderContinuityCompatibilityProfile,
} from "@/server/ai/provider-control/provider-continuity-compatibility-profile";
import {
  assertResponsesRequestMatchesProviderExecutionProfile,
  contentFreeCanonicalDigest,
  evaluateProviderSemanticEvidence,
  extractProviderSemanticEvidence,
  freezeProviderExecutionProfile,
  type ProviderExecutionProfile,
  type ProviderSemanticEvidence,
} from "@/server/ai/provider-control/provider-execution-profile";

export const providerFictionalCandidateWaveVersion =
  "provider_fictional_candidate_wave.v1" as const;
export const providerFictionalCandidateWaveAssemblyVersion =
  "provider_fictional_candidate_wave_assembly.v1" as const;
export const providerFictionalCandidateWaveResultVersion =
  "provider_fictional_candidate_wave_result.v1" as const;

const fictionalCandidateTextFormat = zodTextFormat(
  openAIModelTaskOutputSchemas["AI-PRI-CONVERSE-001"],
  "ai_pri_converse_001",
);

export const frozenProviderFictionalCandidateExecutionProfile =
  freezeProviderExecutionProfile({
    version: "provider_execution_profile.v1",
    credentialProfileKey: "openai_primary_v1",
    projectKeyDigest:
      "9e86ac9f30a76c6aa7ec85b731cf4fde7b69cb45ba6da1484a55bf0f3d3e7c0a",
    endpointClass: "responses",
    endpointUrl: "https://api.openai.com/v1/responses",
    approvedModelMapping: {
      version: "gpt_5_6_sol_fictional_candidate_v1",
      requestedModel: "gpt-5.6-sol",
      allowedReturnedModels: ["gpt-5.6-sol"],
    },
    sdk: { packageName: "openai", version: "6.48.0" },
    boundaryVersion: "hardened_openai_responses_boundary.v1",
    configFamily: {
      key: "ctxfnd002e5_fictional_candidate",
      version: "v1",
    },
    pricingFamily: {
      key: "ctx006b_pending",
      version: "v1",
      digest: sha256Utf8("ctxfnd002e5:pricing-not-evaluated"),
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
          fictionalCandidateTextFormat,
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
        { mode: "explicit" },
      ),
      promptCacheRetention: "absent",
      maxOutputTokens: 800,
      safetyIdentifier: "required_sha256",
    },
  });

export const providerFictionalCandidateIds = Object.freeze([
  "repaired_exact_cap24_control",
  "admitted_exact_cap48",
  "provider_native_item_transport",
] as const);

export const providerFictionalCandidateForbiddenEnvironmentNames =
  Object.freeze([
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
    "AZURE_OPENAI_API_KEY",
    "AZURE_OPENAI_ENDPOINT",
    "AZURE_OPENAI_API_VERSION",
    "AZURE_OPENAI_DEPLOYMENT",
  ] as const);

const rootCustomIds = Object.freeze({
  repaired_exact_cap24_control: "private_cap24_root",
  admitted_exact_cap48: "private_cap48_root",
} as const);

const futureProviderEvidence = Object.freeze([
  "provider_input_count_truth",
  "cost_truth",
  "latency_truth",
  "retention_and_deletion_truth",
  "provider_availability_truth",
] as const);

const digestSchema = z.string().regex(/^[a-f0-9]{64}$/);
const safetyIdentifierSchema = digestSchema;
const providerResponseSchema = z
  .object({
    id: z.string().min(1).max(256),
    object: z.literal("response"),
    status: z.literal("completed"),
    model: z.string().min(1).max(128),
    output: z.array(z.unknown()).max(64),
    usage: z
      .object({
        input_tokens: z.number().int().nonnegative(),
        input_tokens_details: z
          .object({
            cached_tokens: z.number().int().nonnegative(),
            cache_write_tokens: z.number().int().nonnegative().optional(),
          })
          .passthrough(),
        output_tokens: z.number().int().nonnegative(),
        output_tokens_details: z
          .object({ reasoning_tokens: z.number().int().nonnegative() })
          .passthrough(),
        total_tokens: z.number().int().nonnegative(),
      })
      .passthrough(),
  })
  .passthrough();

const batchInputLineSchema = z
  .object({
    custom_id: z.enum([
      rootCustomIds.repaired_exact_cap24_control,
      rootCustomIds.admitted_exact_cap48,
    ]),
    method: z.literal("POST"),
    url: z.literal("/v1/responses"),
    body: z.record(z.string(), z.unknown()),
  })
  .strict();

export type ProviderFictionalCandidateWaveProfile = Readonly<{
  version: typeof providerFictionalCandidateWaveVersion;
  candidateManifestDigest: string;
  compactDecision: "reject_compact_before_ctx006b_as_unproven_scope";
  activeCandidateIds: typeof providerFictionalCandidateIds;
  candidateInputProfileDigest: string;
  operationalProfileDigest: string;
  providerExecutionProfileDigest: string;
  continuityProfileDigest: string;
  filesLifecycleProfileDigest: string;
  batchProfileDigest: string;
  requestedModel: string;
  routes: Readonly<{
    exactRoots: "one_official_batch_jsonl";
    providerNative: "dependent_responses_after_validated_cap48_parent";
  }>;
  dataAuthority: "repository_owned_fictional_only";
  publication: "withheld";
  runtimeReachability: "none";
  futureProviderEvidenceRequired: typeof futureProviderEvidence;
}>;

export type FrozenProviderFictionalCandidateWaveProfile = Readonly<{
  profile: ProviderFictionalCandidateWaveProfile;
  digest: string;
  continuityProfile: ProviderContinuityCompatibilityProfile;
}>;

type RootCandidateId = keyof typeof rootCustomIds;

export type ProviderFictionalCandidateRoot = Readonly<{
  candidateId: RootCandidateId;
  customId: (typeof rootCustomIds)[RootCandidateId];
  candidateDigest: string;
  requestDigest: string;
  projection: PrivateCandidateResponsesProjection;
  request: Readonly<ResponseCreateParamsNonStreaming>;
}>;

export type ProviderFictionalCandidateWaveAssembly = Readonly<{
  version: typeof providerFictionalCandidateWaveAssemblyVersion;
  waveProfileDigest: string;
  waveDigest: string;
  roots: readonly ProviderFictionalCandidateRoot[];
  batchInputContent: string;
  batchInputByteLength: number;
  batchInputLineCount: 2;
  batchManifest: ProviderBatchManifest;
  batchManifestDigest: string;
  dependentLane: Readonly<{
    candidateId: "provider_native_item_transport";
    parentCustomId: "private_cap48_root";
    transport: "responses";
    state: "awaiting_validated_parent_output";
  }>;
  publication: "withheld";
}>;

export type ProviderFictionalRootReconciliation = Readonly<{
  decision: "validated" | "rejected";
  outcomeCode: string;
  resultItems: readonly Readonly<{
    candidateId: RootCandidateId;
    customId: string;
    category: "output" | "error" | "blocked";
    resultDigest: string;
    providerRequestId: string | null;
    semanticEvidence: ProviderSemanticEvidence | null;
  }>[];
  partitionDigest: string;
  transientCap48Parent: OpenAIResponse | null;
  publication: "withheld";
}>;

export type ProviderFictionalDependentAssembly = Readonly<{
  candidateId: "provider_native_item_transport";
  parentCustomId: "private_cap48_root";
  candidateDigest: string;
  requestDigest: string;
  projection: PrivateCandidateResponsesProjection;
  request: Readonly<ResponseCreateParamsNonStreaming>;
  replayMaterial: PrivateCandidateProviderReplayMaterial;
  publication: "withheld";
}>;

export class ProviderFictionalCandidateWaveError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.name = "ProviderFictionalCandidateWaveError";
    this.code = code;
  }
}

function fail(code: string): never {
  throw new ProviderFictionalCandidateWaveError(code);
}

export function assertProviderFictionalCandidateWaveZeroNetworkEnvironment(
  environment: Readonly<Record<string, string | undefined>>,
) {
  for (const name of providerFictionalCandidateForbiddenEnvironmentNames) {
    if (environment[name]?.trim()) {
      fail("fictional_wave_ambient_provider_credential_forbidden");
    }
  }
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

function parseProviderResponse(body: unknown): OpenAIResponse {
  const parsed = providerResponseSchema.safeParse(body);
  if (!parsed.success) fail("fictional_wave_provider_response_invalid");
  return structuredClone(parsed.data) as unknown as OpenAIResponse;
}

function buildResponseRequest(
  projection: PrivateCandidateResponsesProjection,
  executionProfile: ProviderExecutionProfile,
  safetyIdentifier: string,
): Readonly<ResponseCreateParamsNonStreaming> {
  if (!safetyIdentifierSchema.safeParse(safetyIdentifier).success) {
    fail("fictional_wave_safety_identifier_invalid");
  }
  const textFormat = fictionalCandidateTextFormat;
  const posture = executionProfile.requestPosture;
  const reasoning: NonNullable<ResponseCreateParamsNonStreaming["reasoning"]> =
    {
      ...(posture.reasoning.context === null
        ? {}
        : {
            context: posture.reasoning.context as Exclude<
              NonNullable<
                ResponseCreateParamsNonStreaming["reasoning"]
              >["context"],
              undefined
            >,
          }),
      ...(posture.reasoning.mode === null
        ? {}
        : {
            mode: posture.reasoning.mode as Exclude<
              NonNullable<
                ResponseCreateParamsNonStreaming["reasoning"]
              >["mode"],
              undefined
            >,
          }),
      ...(posture.reasoning.effort === null
        ? {}
        : {
            effort: posture.reasoning.effort as Exclude<
              NonNullable<
                ResponseCreateParamsNonStreaming["reasoning"]
              >["effort"],
              undefined
            >,
          }),
      summary: null,
    };
  const request = deepFreeze({
    model: executionProfile.approvedModelMapping.requestedModel,
    instructions: projection.instructions,
    input: structuredClone([...projection.input]),
    reasoning,
    text: { format: textFormat, verbosity: posture.text.verbosity },
    tools: [],
    tool_choice: "none" as const,
    parallel_tool_calls: false,
    truncation: "disabled" as const,
    store: false,
    service_tier: posture.serviceTier,
    background: false,
    include: [],
    prompt_cache_options: { mode: "explicit" },
    max_output_tokens: posture.maxOutputTokens,
    safety_identifier: safetyIdentifier,
  }) satisfies ResponseCreateParamsNonStreaming;
  assertResponsesRequestMatchesProviderExecutionProfile(
    executionProfile,
    request,
  );
  return request;
}

export function freezeProviderFictionalCandidateWaveProfile(
  input: Readonly<{
    candidateManifestDigest: string;
    operationalProfileDigest: string;
    providerExecutionProfile: ProviderExecutionProfile;
    filesLifecycleProfileDigest: string;
    batchProfileDigest: string;
  }>,
): FrozenProviderFictionalCandidateWaveProfile {
  for (const digest of [
    input.candidateManifestDigest,
    input.operationalProfileDigest,
    input.filesLifecycleProfileDigest,
    input.batchProfileDigest,
  ]) {
    if (!digestSchema.safeParse(digest).success) {
      fail("fictional_wave_dependency_digest_invalid");
    }
  }
  if (input.batchProfileDigest !== providerBatchReconciliationProfileDigest) {
    fail("fictional_wave_batch_profile_mismatch");
  }
  const execution = freezeProviderExecutionProfile(
    input.providerExecutionProfile,
  );
  if (
    execution.digest !== frozenProviderFictionalCandidateExecutionProfile.digest
  ) {
    fail("fictional_wave_execution_profile_mismatch");
  }
  const continuity = freezeProviderContinuityCompatibilityProfile({
    providerExecutionProfile: execution.profile,
    operationalProfileDigest: input.operationalProfileDigest,
  });
  const profile = deepFreeze({
    version: providerFictionalCandidateWaveVersion,
    candidateManifestDigest: input.candidateManifestDigest,
    compactDecision: "reject_compact_before_ctx006b_as_unproven_scope" as const,
    activeCandidateIds: providerFictionalCandidateIds,
    candidateInputProfileDigest:
      privateConversationCandidateInputProfile.profileDigest,
    operationalProfileDigest: input.operationalProfileDigest,
    providerExecutionProfileDigest: execution.digest,
    continuityProfileDigest: continuity.digest,
    filesLifecycleProfileDigest: input.filesLifecycleProfileDigest,
    batchProfileDigest: input.batchProfileDigest,
    requestedModel: execution.profile.approvedModelMapping.requestedModel,
    routes: {
      exactRoots: "one_official_batch_jsonl" as const,
      providerNative:
        "dependent_responses_after_validated_cap48_parent" as const,
    },
    dataAuthority: "repository_owned_fictional_only" as const,
    publication: "withheld" as const,
    runtimeReachability: "none" as const,
    futureProviderEvidenceRequired: futureProviderEvidence,
  });
  return deepFreeze({
    profile,
    digest: contentFreeCanonicalDigest(
      "emorapy.provider_fictional_candidate_wave.v1",
      profile,
    ),
    continuityProfile: continuity.profile,
  });
}

function assertFrozenWaveProfile(
  candidate: FrozenProviderFictionalCandidateWaveProfile,
  providerExecutionProfile: ProviderExecutionProfile,
) {
  const expected = freezeProviderFictionalCandidateWaveProfile({
    candidateManifestDigest: candidate.profile.candidateManifestDigest,
    operationalProfileDigest: candidate.profile.operationalProfileDigest,
    providerExecutionProfile,
    filesLifecycleProfileDigest: candidate.profile.filesLifecycleProfileDigest,
    batchProfileDigest: candidate.profile.batchProfileDigest,
  });
  if (
    candidate.digest !== expected.digest ||
    canonicalJson(candidate.profile) !== canonicalJson(expected.profile) ||
    canonicalJson(candidate.continuityProfile) !==
      canonicalJson(expected.continuityProfile)
  ) {
    fail("fictional_wave_profile_identity_invalid");
  }
  return expected;
}

function buildRoot(
  candidateId: RootCandidateId,
  candidate: PrivateConversationCandidateInput,
  scope: PrivateCandidateResponsesScope,
  executionProfile: ProviderExecutionProfile,
  safetyIdentifier: string,
): ProviderFictionalCandidateRoot {
  const expectedCap = candidateId === "repaired_exact_cap24_control" ? 24 : 48;
  if (
    candidate.messageCap !== expectedCap ||
    candidate.providerReplayItems.length !== 0
  ) {
    fail("fictional_wave_exact_root_candidate_invalid");
  }
  const projection = projectPrivateCandidateToResponses({ candidate, scope });
  assertPrivateCandidateResponsesProjectionClosure(candidate, projection);
  const request = buildResponseRequest(
    projection,
    executionProfile,
    safetyIdentifier,
  );
  return deepFreeze({
    candidateId,
    customId: rootCustomIds[candidateId],
    candidateDigest: candidate.candidateDigest,
    requestDigest: canonicalDigest(request),
    projection,
    request,
  });
}

export function parseProviderBatchInputContent(content: string) {
  if (content.length === 0) fail("fictional_wave_batch_input_invalid");
  const lines = content.split("\n");
  if (lines.at(-1) === "") lines.pop();
  if (lines.length !== 2 || lines.some((line) => line.length === 0)) {
    fail("fictional_wave_batch_input_invalid");
  }
  try {
    return lines.map((line) => batchInputLineSchema.parse(JSON.parse(line)));
  } catch {
    fail("fictional_wave_batch_input_invalid");
  }
}

export function assembleProviderFictionalCandidateWaveRoots(
  input: Readonly<{
    waveProfile: FrozenProviderFictionalCandidateWaveProfile;
    providerExecutionProfile: ProviderExecutionProfile;
    cap24: Readonly<{
      candidate: PrivateConversationCandidateInput;
      scope: PrivateCandidateResponsesScope;
      safetyIdentifier: string;
    }>;
    cap48: Readonly<{
      candidate: PrivateConversationCandidateInput;
      scope: PrivateCandidateResponsesScope;
      safetyIdentifier: string;
    }>;
    budget: Readonly<{
      worstCaseInputTokens: number;
      worstCaseOutputTokens: number;
      worstCaseNanoUsd: number;
    }>;
  }>,
): ProviderFictionalCandidateWaveAssembly {
  const execution = freezeProviderExecutionProfile(
    input.providerExecutionProfile,
  );
  const waveProfile = assertFrozenWaveProfile(
    input.waveProfile,
    execution.profile,
  );
  if (
    execution.digest !== waveProfile.profile.providerExecutionProfileDigest ||
    waveProfile.profile.batchProfileDigest !==
      providerBatchReconciliationProfileDigest ||
    input.budget.worstCaseOutputTokens <
      execution.profile.requestPosture.maxOutputTokens * 2
  ) {
    fail("fictional_wave_profile_or_budget_mismatch");
  }
  const roots = [
    buildRoot(
      "repaired_exact_cap24_control",
      input.cap24.candidate,
      input.cap24.scope,
      execution.profile,
      input.cap24.safetyIdentifier,
    ),
    buildRoot(
      "admitted_exact_cap48",
      input.cap48.candidate,
      input.cap48.scope,
      execution.profile,
      input.cap48.safetyIdentifier,
    ),
  ] as const;
  const batchInputContent =
    roots
      .map((root) =>
        JSON.stringify({
          custom_id: root.customId,
          method: "POST",
          url: "/v1/responses",
          body: root.request,
        }),
      )
      .join("\n") + "\n";
  const parsedLines = parseProviderBatchInputContent(batchInputContent);
  if (
    parsedLines.some(
      (line, index) =>
        canonicalJson(line.body) !== canonicalJson(roots[index]!.request),
    )
  ) {
    fail("fictional_wave_batch_request_roundtrip_invalid");
  }
  const batchInputByteLength = Buffer.byteLength(batchInputContent, "utf8");
  if (
    batchInputByteLength >
    frozenProviderBatchReconciliationProfile.maximumInputFileBytes
  ) {
    fail("fictional_wave_batch_input_too_large");
  }
  const waveDigest = contentFreeCanonicalDigest(
    "emorapy.provider_fictional_candidate_wave_identity.v1",
    {
      waveProfileDigest: waveProfile.digest,
      roots: roots.map((root) => ({
        candidateId: root.candidateId,
        customId: root.customId,
        candidateDigest: root.candidateDigest,
        requestDigest: root.requestDigest,
      })),
      dependentCandidateId: "provider_native_item_transport",
    },
  );
  const batchManifest = freezeProviderBatchManifest({
    version: "provider_batch_manifest.v1",
    providerExecutionProfileDigest: execution.digest,
    modelMappingDigest: contentFreeCanonicalDigest(
      "emorapy.approved_model_mapping.v1",
      execution.profile.approvedModelMapping,
    ),
    requestedModel: execution.profile.approvedModelMapping.requestedModel,
    endpoint: "/v1/responses",
    completionWindow: "24h",
    outputExpiresAfter:
      frozenProviderBatchReconciliationProfile.outputExpiresAfter,
    inputArtifactDigest: sha256Utf8(batchInputContent),
    candidateManifestDigest: waveProfile.profile.candidateManifestDigest,
    waveDigest,
    customIds: roots.map((root) => root.customId).sort(),
    budget: input.budget,
  });
  return deepFreeze({
    version: providerFictionalCandidateWaveAssemblyVersion,
    waveProfileDigest: waveProfile.digest,
    waveDigest,
    roots,
    batchInputContent,
    batchInputByteLength,
    batchInputLineCount: 2 as const,
    batchManifest: batchManifest.manifest,
    batchManifestDigest: batchManifest.digest,
    dependentLane: {
      candidateId: "provider_native_item_transport" as const,
      parentCustomId: rootCustomIds.admitted_exact_cap48,
      transport: "responses" as const,
      state: "awaiting_validated_parent_output" as const,
    },
    publication: "withheld" as const,
  });
}

export function reconcileProviderFictionalCandidateWaveRoots(
  input: Readonly<{
    assembly: ProviderFictionalCandidateWaveAssembly;
    providerExecutionProfile: ProviderExecutionProfile;
    status: "failed" | "completed" | "expired" | "cancelled";
    completedCount: number;
    failedCount: number;
    outputContent: string;
    errorContent: string;
  }>,
): ProviderFictionalRootReconciliation {
  const execution = freezeProviderExecutionProfile(
    input.providerExecutionProfile,
  );
  if (
    input.assembly.batchManifest.providerExecutionProfileDigest !==
    execution.digest
  ) {
    fail("fictional_wave_execution_profile_mismatch");
  }
  const expectedCustomIds = input.assembly.roots.map((root) => root.customId);
  const partition = buildProviderBatchResultPartition({
    expectedCustomIds,
    status: input.status,
    completedCount: input.completedCount,
    failedCount: input.failedCount,
    outputContent: input.outputContent,
    errorContent: input.errorContent,
  });
  const envelopes = parseProviderBatchResultEnvelopes({
    outputContent: input.outputContent,
    errorContent: input.errorContent,
  });
  const outputs = new Map(
    envelopes.outputs.map((item) => [item.custom_id, item] as const),
  );
  const rootsByCustomId = new Map(
    input.assembly.roots.map((root) => [root.customId, root] as const),
  );
  let rejected = input.status !== "completed";
  let cap48Parent: OpenAIResponse | null = null;
  const resultItems = partition.resultItems.map((item) => {
    const root = rootsByCustomId.get(
      item.customId as (typeof expectedCustomIds)[number],
    );
    if (!root) fail("fictional_wave_result_identity_invalid");
    const envelope = outputs.get(item.customId);
    let providerRequestId: string | null = null;
    let semanticEvidence: ProviderSemanticEvidence | null = null;
    if (item.category === "output" && envelope) {
      providerRequestId = envelope.response.request_id;
      const response = parseProviderResponse(envelope.response.body);
      semanticEvidence =
        extractProviderSemanticEvidence(response, execution.digest) ?? null;
      if (
        !semanticEvidence ||
        evaluateProviderSemanticEvidence(execution.profile, semanticEvidence)
          .decision !== "validated"
      ) {
        rejected = true;
      } else if (item.customId === rootCustomIds.admitted_exact_cap48) {
        cap48Parent = response;
      }
    } else {
      rejected = true;
    }
    return deepFreeze({
      candidateId: root.candidateId,
      customId: item.customId,
      category: item.category,
      resultDigest: item.resultDigest,
      providerRequestId,
      semanticEvidence,
    });
  });
  if (rejected) cap48Parent = null;
  return {
    decision: rejected ? "rejected" : "validated",
    outcomeCode: rejected
      ? "fictional_wave_root_reconciliation_rejected"
      : "fictional_wave_roots_validated",
    resultItems,
    partitionDigest: partition.partitionDigest,
    transientCap48Parent: cap48Parent,
    publication: "withheld",
  };
}

function assembleProviderFictionalDependentCandidate(
  input: Readonly<{
    roots: ProviderFictionalRootReconciliation;
    providerExecutionProfile: ProviderExecutionProfile;
    candidate: PrivateConversationCandidateInput;
    scope: PrivateCandidateResponsesScope;
    replayMaterial: PrivateCandidateProviderReplayMaterial;
    safetyIdentifier: string;
  }>,
): ProviderFictionalDependentAssembly {
  if (
    input.roots.decision !== "validated" ||
    !input.roots.transientCap48Parent ||
    input.candidate.messageCap !== 48 ||
    input.candidate.providerReplayItems.length === 0
  ) {
    fail("fictional_wave_dependent_parent_or_candidate_invalid");
  }
  const capturedParent = capturePrivateCandidateRawReplayEnvelope(input.scope, {
    id: input.roots.transientCap48Parent.id,
    status: "completed",
    output: input.roots.transientCap48Parent.output,
  });
  if (
    canonicalJson(capturedParent) !==
    canonicalJson(input.replayMaterial.envelope)
  ) {
    fail("fictional_wave_dependent_replay_not_from_parent");
  }
  const projection = projectPrivateCandidateToResponses({
    candidate: input.candidate,
    scope: input.scope,
    replayMaterial: input.replayMaterial,
  });
  assertPrivateCandidateResponsesProjectionClosure(
    input.candidate,
    projection,
    input.replayMaterial,
  );
  const execution = freezeProviderExecutionProfile(
    input.providerExecutionProfile,
  );
  const request = buildResponseRequest(
    projection,
    execution.profile,
    input.safetyIdentifier,
  );
  return deepFreeze({
    candidateId: "provider_native_item_transport" as const,
    parentCustomId: rootCustomIds.admitted_exact_cap48,
    candidateDigest: input.candidate.candidateDigest,
    requestDigest: canonicalDigest(request),
    projection,
    request,
    replayMaterial: input.replayMaterial,
    publication: "withheld" as const,
  });
}

export function deriveProviderFictionalDependentCandidate(
  input: Readonly<{
    assembly: ProviderFictionalCandidateWaveAssembly;
    roots: ProviderFictionalRootReconciliation;
    providerExecutionProfile: ProviderExecutionProfile;
    nextCandidate: Omit<
      PrivateConversationCandidateInputOptions,
      "providerReplayItems"
    >;
    scope: PrivateCandidateResponsesScope;
    safetyIdentifier: string;
  }>,
): ProviderFictionalDependentAssembly {
  if (
    input.roots.decision !== "validated" ||
    !input.roots.transientCap48Parent
  ) {
    fail("fictional_wave_dependent_parent_or_candidate_invalid");
  }
  const parentRoot = input.assembly.roots.find(
    (root) => root.candidateId === "admitted_exact_cap48",
  );
  if (!parentRoot || input.nextCandidate.messageCap !== 48) {
    fail("fictional_wave_dependent_parent_or_candidate_invalid");
  }
  const parentResponse = input.roots.transientCap48Parent;
  const envelope = capturePrivateCandidateRawReplayEnvelope(input.scope, {
    id: parentResponse.id,
    status: "completed",
    output: parentResponse.output,
  });
  const execution = freezeProviderExecutionProfile(
    input.providerExecutionProfile,
  );
  if (
    execution.digest !== frozenProviderFictionalCandidateExecutionProfile.digest
  ) {
    fail("fictional_wave_execution_profile_mismatch");
  }
  const parentCurrent = parentRoot.projection.sourceManifest.find(
    (source) => source.isCurrent,
  );
  const nextCurrent = input.nextCandidate.transcript.at(-1);
  if (
    !parentCurrent ||
    !nextCurrent ||
    nextCurrent.sourceId !== input.nextCandidate.currentSourceId ||
    nextCurrent.order <= parentCurrent.sourceOrder
  ) {
    fail("fictional_wave_dependent_chronology_invalid");
  }
  const coverageDigest = contentFreeCanonicalDigest(
    "emorapy.fictional_wave_parent_coverage.v1",
    {
      parentCandidateDigest: parentRoot.candidateDigest,
      sourceManifest: parentRoot.projection.sourceManifest,
      replayManifest: envelope.manifest,
    },
  );
  const artifactId = `replay.${sha256Utf8(parentResponse.id).slice(0, 32)}`;
  const headSourceId = `private.ai.${sha256Utf8(
    `${parentResponse.id}:${parentRoot.candidateDigest}`,
  ).slice(0, 32)}`;
  const binding = {
    artifactId,
    artifactHash: envelope.outputSha256,
    envelopeDigest: contentFreeCanonicalDigest(
      "emorapy.fictional_wave_replay_envelope.v1",
      {
        artifactId,
        artifactHash: envelope.outputSha256,
        coverageDigest,
        responseId: envelope.responseId,
      },
    ),
    producingCompatibilityDigest: execution.digest,
    principalScopeKind: "owner_private" as const,
    principalScopeDigest: input.scope.principalScopeDigest,
    contextSegmentDigest: input.scope.contextSegmentDigest,
    continuityEpoch: input.scope.continuityEpoch,
    eligibilityEpoch: input.scope.eligibilityEpoch,
    causalCutoff: {
      kind: "private_trigger_ordinal" as const,
      value: parentCurrent.sourceOrder,
    },
    headSourceId,
    propagationCeiling: "primary" as const,
    coverageDigest,
  };
  const references = envelope.items.map((item, replayOrdinal) => {
    const canonicalByteLength = Buffer.byteLength(canonicalJson(item), "utf8");
    return providerReplayItemReferenceSchema.parse({
      formatVersion: "provider_replay_artifact.v1",
      ...binding,
      itemHandle: (item as { id: string }).id,
      replayOrdinal,
      itemClass: item.type === "reasoning" ? "reasoning" : "assistant_message",
      itemHash: canonicalDigest(item),
      canonicalByteLength,
      estimatedTokens: canonicalByteLength,
    });
  });
  const candidate = buildPrivateConversationCandidateInput({
    ...input.nextCandidate,
    providerReplayItems: references,
  });
  return assembleProviderFictionalDependentCandidate({
    roots: input.roots,
    providerExecutionProfile: execution.profile,
    candidate,
    scope: input.scope,
    replayMaterial: { envelope, binding },
    safetyIdentifier: input.safetyIdentifier,
  });
}

export function reconcileProviderFictionalDependentCandidate(
  input: Readonly<{
    waveProfile: FrozenProviderFictionalCandidateWaveProfile;
    providerExecutionProfile: ProviderExecutionProfile;
    dependent: ProviderFictionalDependentAssembly;
    responseBody: unknown;
    dependencyDepth: number;
  }>,
): Readonly<{
  version: typeof providerFictionalCandidateWaveResultVersion;
  decision:
    "fictional_wave_validated_publication_withheld" | "fictional_wave_rejected";
  outcomeCode: string;
  responseDigest: string;
  continuityEvidenceDigest: string | null;
  usage: Readonly<{
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    costTruth: "future_provider_evidence_required";
  }>;
  futureProviderEvidenceRequired: typeof futureProviderEvidence;
  publication: "withheld";
}> {
  const execution = freezeProviderExecutionProfile(
    input.providerExecutionProfile,
  );
  const waveProfile = assertFrozenWaveProfile(
    input.waveProfile,
    execution.profile,
  );
  const response = parseProviderResponse(input.responseBody);
  const semantic = extractProviderSemanticEvidence(response, execution.digest);
  const baseValidated =
    semantic !== undefined &&
    evaluateProviderSemanticEvidence(execution.profile, semantic).decision ===
      "validated";
  const rawReplayEnvelope = capturePrivateCandidateRawReplayEnvelope(
    input.dependent.projection.scope,
    { id: response.id, status: "completed", output: response.output },
  );
  const lifecycleEvidence = freezeProviderContinuityLifecycleEvidence({
    version: providerContinuityLifecycleEvidenceVersion,
    continuityProfileDigest: waveProfile.profile.continuityProfileDigest,
    providerExecutionProfileDigest: execution.digest,
    operationalProfileDigest: waveProfile.profile.operationalProfileDigest,
    principalScopeDigest: input.dependent.projection.scope.principalScopeDigest,
    contextSegmentDigest: input.dependent.projection.scope.contextSegmentDigest,
    continuityEpoch: input.dependent.projection.scope.continuityEpoch,
    eligibilityEpoch: input.dependent.projection.scope.eligibilityEpoch,
    sourceVersionClosureDigest: contentFreeCanonicalDigest(
      "emorapy.fictional_wave_source_version_closure.v1",
      input.dependent.projection.sourceManifest.map((source) => ({
        sourceId: source.sourceId,
        sourceVersion: source.sourceVersion,
        contentSha256: source.contentSha256,
      })),
    ),
    dependencyClosureDigest: contentFreeCanonicalDigest(
      "emorapy.fictional_wave_dependency_closure.v1",
      {
        sourceManifest: input.dependent.projection.sourceManifest,
        replayManifest: input.dependent.projection.replayManifest,
        parentArtifactHash: input.dependent.replayMaterial.binding.artifactHash,
      },
    ),
    chronologyClosureDigest: contentFreeCanonicalDigest(
      "emorapy.fictional_wave_chronology_closure.v1",
      {
        sourceOrdinals: input.dependent.projection.sourceManifest.map(
          (source) => source.ordinal,
        ),
        replayOrdinals: input.dependent.projection.replayManifest.map(
          (item) => item.ordinal,
        ),
        currentSourceId: input.dependent.projection.currentSourceId,
      },
    ),
    invalidationDecision: "validated",
  });
  const continuityEvidence = semantic
    ? {
        version: providerContinuityEvidenceVersion,
        continuityProfileDigest: waveProfile.profile.continuityProfileDigest,
        providerExecutionProfileDigest: execution.digest,
        operationalProfileDigest: waveProfile.profile.operationalProfileDigest,
        semanticEvidence: semantic,
        rawReplayEnvelope,
        lifecycleEvidence,
        dependencyDepth: input.dependencyDepth,
        coverageEntries:
          input.dependent.projection.sourceManifest.length +
          input.dependent.projection.replayManifest.length,
      }
    : null;
  const continuityValidated =
    continuityEvidence !== null &&
    evaluateProviderContinuityEvidence(
      execution.profile,
      waveProfile.continuityProfile,
      continuityEvidence,
    ).decision === "validated";
  const validated = baseValidated && continuityValidated;
  return deepFreeze({
    version: providerFictionalCandidateWaveResultVersion,
    decision: validated
      ? "fictional_wave_validated_publication_withheld"
      : "fictional_wave_rejected",
    outcomeCode: validated
      ? "fictional_wave_semantic_and_continuity_validated"
      : "fictional_wave_semantic_or_continuity_rejected",
    responseDigest: canonicalDigest(response),
    continuityEvidenceDigest: continuityEvidence
      ? providerContinuityEvidenceDigest(continuityEvidence)
      : null,
    usage: {
      inputTokens: response.usage!.input_tokens,
      outputTokens: response.usage!.output_tokens,
      totalTokens: response.usage!.total_tokens,
      costTruth: "future_provider_evidence_required" as const,
    },
    futureProviderEvidenceRequired: futureProviderEvidence,
    publication: "withheld" as const,
  });
}
