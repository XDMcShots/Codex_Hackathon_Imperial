import type { ResponseCreateParamsNonStreaming } from "openai/resources/responses/responses";

import type { ResolvedContractCandidateModelInputVNext } from "@/server/ai/contracts/model-input-vnext";
import {
  buildInputTokenCountProjection,
  type InputTokenCountProjection,
} from "@/server/ai/provider-control/input-token-count-projection";
import {
  assertResponsesRequestMatchesProviderExecutionProfile,
  contentFreeCanonicalDigest,
  freezeProviderExecutionProfile,
  ProviderExecutionProfileMismatchError,
  type ProviderExecutionProfile,
} from "@/server/ai/provider-control/provider-execution-profile";

export const countedOpenAIResponsesGenerationProjectionVersion =
  "counted_openai_responses_generation_projection.v1" as const;
export const countedOpenAIResponsesRequestBundleVersion =
  "counted_openai_responses_request_bundle.v1" as const;
export const countedOpenAIResponsesReconciliationProfileVersion =
  "counted_openai_responses_reconciliation_profile.v1" as const;

const safetyIdentifierPattern = /^[a-f0-9]{64}$/;

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const nested of Object.values(value)) deepFreeze(nested);
    Object.freeze(value);
  }
  return value;
}

function fail(code: string): never {
  throw new ProviderExecutionProfileMismatchError(code);
}

export type CountedOpenAIResponsesGenerationProjection = Readonly<{
  version: typeof countedOpenAIResponsesGenerationProjectionVersion;
  providerProjectionHash: string;
  authorityInputHash: string;
  sourceManifestDigest: string;
  providerExecutionProfileDigest: string;
  countedProjectionDigest: string;
  requestDigest: string;
  projectionDigest: string;
  request: Readonly<ResponseCreateParamsNonStreaming>;
}>;

export type CountedOpenAIResponsesRequestBundle = Readonly<{
  version: typeof countedOpenAIResponsesRequestBundleVersion;
  providerProjectionHash: string;
  authorityInputHash: string;
  sourceManifestDigest: string;
  providerExecutionProfileDigest: string;
  reconciliationProfileDigest: string;
  countedProjectionDigest: string;
  generationProjectionDigest: string;
  safetyIdentifierDigest: string;
  bundleDigest: string;
  count: InputTokenCountProjection;
  generation: CountedOpenAIResponsesGenerationProjection;
}>;

export function countedOpenAIResponsesReconciliationProfileDigest(
  providerExecutionProfileDigest: string,
): string {
  if (!/^[a-f0-9]{64}$/.test(providerExecutionProfileDigest)) {
    fail("counted_generation_provider_profile_digest_invalid");
  }
  return contentFreeCanonicalDigest(
    "emorapy.counted_openai_responses_reconciliation_profile.v1",
    {
      version: countedOpenAIResponsesReconciliationProfileVersion,
      providerExecutionProfileDigest,
      toleranceInputTokens: 0,
      countReuse: "prohibited",
      statefulInput: "prohibited",
      multimodalInput: "prohibited",
    },
  );
}

function buildGenerationRequest(
  countProjection: InputTokenCountProjection,
  profile: ProviderExecutionProfile,
  safetyIdentifier: string,
): ResponseCreateParamsNonStreaming {
  const countRequest = countProjection.request;
  if (
    typeof countRequest.model !== "string" ||
    typeof countRequest.instructions !== "string" ||
    typeof countRequest.input !== "string" ||
    countRequest.reasoning === undefined ||
    countRequest.reasoning === null ||
    countRequest.text === undefined ||
    countRequest.text === null ||
    countRequest.tools === undefined ||
    countRequest.tools === null ||
    countRequest.tool_choice === undefined ||
    countRequest.tool_choice === null ||
    typeof countRequest.parallel_tool_calls !== "boolean" ||
    countRequest.truncation !== "disabled" ||
    "conversation" in countRequest ||
    "previous_response_id" in countRequest ||
    "personality" in countRequest
  ) {
    fail("counted_generation_count_projection_not_exact_text");
  }

  return deepFreeze({
    model: countRequest.model,
    instructions: countRequest.instructions,
    input: countRequest.input,
    reasoning: countRequest.reasoning,
    text: countRequest.text,
    tools: countRequest.tools,
    tool_choice: countRequest.tool_choice,
    parallel_tool_calls: countRequest.parallel_tool_calls,
    truncation: countRequest.truncation,
    store: false,
    service_tier: profile.requestPosture.serviceTier,
    background: false,
    include: [],
    max_output_tokens: profile.requestPosture.maxOutputTokens,
    safety_identifier: safetyIdentifier,
  });
}

export function buildCountedOpenAIResponsesRequestBundle(
  input: ResolvedContractCandidateModelInputVNext,
  providerExecutionProfile: ProviderExecutionProfile,
  safetyIdentifier: string,
): CountedOpenAIResponsesRequestBundle {
  if (!safetyIdentifierPattern.test(safetyIdentifier)) {
    fail("counted_generation_safety_identifier_invalid");
  }
  const frozenProfile = freezeProviderExecutionProfile(
    providerExecutionProfile,
  );
  const count = buildInputTokenCountProjection(input, frozenProfile.profile);
  const request = buildGenerationRequest(
    count,
    frozenProfile.profile,
    safetyIdentifier,
  );
  assertResponsesRequestMatchesProviderExecutionProfile(
    frozenProfile.profile,
    request,
  );

  const requestDigest = contentFreeCanonicalDigest(
    "emorapy.counted_openai_responses_generation_request.v1",
    request,
  );
  const generationIdentity = {
    version: countedOpenAIResponsesGenerationProjectionVersion,
    providerProjectionHash: count.providerProjectionHash,
    authorityInputHash: count.authorityInputHash,
    sourceManifestDigest: count.sourceManifestDigest,
    providerExecutionProfileDigest: count.providerExecutionProfileDigest,
    countedProjectionDigest: count.projectionDigest,
    endpoint: "https://api.openai.com/v1/responses",
    requestDigest,
  } as const;
  const generation = deepFreeze({
    version: countedOpenAIResponsesGenerationProjectionVersion,
    providerProjectionHash: count.providerProjectionHash,
    authorityInputHash: count.authorityInputHash,
    sourceManifestDigest: count.sourceManifestDigest,
    providerExecutionProfileDigest: count.providerExecutionProfileDigest,
    countedProjectionDigest: count.projectionDigest,
    requestDigest,
    projectionDigest: contentFreeCanonicalDigest(
      "emorapy.counted_openai_responses_generation_projection.v1",
      generationIdentity,
    ),
    request,
  });
  const safetyIdentifierDigest = contentFreeCanonicalDigest(
    "emorapy.openai_safety_identifier_binding.v1",
    safetyIdentifier,
  );
  const reconciliationProfileDigest =
    countedOpenAIResponsesReconciliationProfileDigest(frozenProfile.digest);
  const bundleIdentity = {
    version: countedOpenAIResponsesRequestBundleVersion,
    providerProjectionHash: count.providerProjectionHash,
    authorityInputHash: count.authorityInputHash,
    sourceManifestDigest: count.sourceManifestDigest,
    providerExecutionProfileDigest: count.providerExecutionProfileDigest,
    reconciliationProfileDigest,
    countedProjectionDigest: count.projectionDigest,
    generationProjectionDigest: generation.projectionDigest,
    safetyIdentifierDigest,
  } as const;

  return deepFreeze({
    ...bundleIdentity,
    bundleDigest: contentFreeCanonicalDigest(
      "emorapy.counted_openai_responses_request_bundle.v1",
      bundleIdentity,
    ),
    count,
    generation,
  });
}
