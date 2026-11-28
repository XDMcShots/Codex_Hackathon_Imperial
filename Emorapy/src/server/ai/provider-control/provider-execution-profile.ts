import { createHash } from "node:crypto";

import type {
  Response as OpenAIResponse,
  ResponseCreateParamsNonStreaming,
} from "openai/resources/responses/responses";
import { z } from "zod";

const digestSchema = z.string().regex(/^[a-f0-9]{64}$/);
const contentSafeCodeSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9]+(?:_[a-z0-9]+)*$/);
const providerValueSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);
const evidenceValueSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9]+(?:_[a-z0-9]+)*$/);
const safeNonnegativeInteger = z
  .number()
  .int()
  .min(0)
  .max(Number.MAX_SAFE_INTEGER);

const reasoningValueSchema = z.enum([
  "auto",
  "current_turn",
  "all_turns",
  "standard",
  "pro",
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]);

export const providerExecutionProfileSchema = z
  .object({
    version: z.literal("provider_execution_profile.v1"),
    credentialProfileKey: contentSafeCodeSchema,
    projectKeyDigest: digestSchema,
    endpointClass: z.literal("responses"),
    endpointUrl: z.literal("https://api.openai.com/v1/responses"),
    approvedModelMapping: z
      .object({
        version: contentSafeCodeSchema,
        requestedModel: providerValueSchema,
        allowedReturnedModels: z.array(providerValueSchema).min(1).max(8),
      })
      .strict(),
    sdk: z
      .object({
        packageName: z.literal("openai"),
        version: providerValueSchema,
      })
      .strict(),
    boundaryVersion: z.literal("hardened_openai_responses_boundary.v1"),
    configFamily: z
      .object({
        key: contentSafeCodeSchema,
        version: contentSafeCodeSchema,
      })
      .strict(),
    pricingFamily: z
      .object({
        key: contentSafeCodeSchema,
        version: contentSafeCodeSchema,
        digest: digestSchema,
      })
      .strict(),
    responseCompatibility: z
      .object({
        version: z.enum([
          "shared_direct_mention_response_v3",
          "shared_direct_mention_response_v4",
        ]),
        textFormatDigest: digestSchema,
      })
      .strict()
      .optional(),
    requestPosture: z
      .object({
        store: z.literal(false),
        conversation: z.literal("absent"),
        previousResponseId: z.literal("absent"),
        truncation: z.literal("disabled"),
        serviceTier: z.enum(["default", "flex", "priority"]),
        background: z.literal(false),
        personality: z.literal("absent"),
        reasoning: z
          .object({
            context: reasoningValueSchema.nullable(),
            mode: reasoningValueSchema.nullable(),
            effort: reasoningValueSchema.nullable(),
            summary: z.literal("disabled"),
          })
          .strict(),
        text: z
          .object({
            formatDigest: digestSchema,
            verbosity: z.enum(["low", "medium", "high"]),
          })
          .strict(),
        tools: z
          .object({
            definitionsDigest: digestSchema,
            count: z.number().int().min(0).max(64),
            toolChoiceDigest: digestSchema,
            parallelToolCalls: z.boolean(),
          })
          .strict(),
        includeDigest: digestSchema,
        promptCacheKey: z.literal("absent"),
        promptCacheOptionsDigest: digestSchema,
        promptCacheRetention: z.literal("absent"),
        maxOutputTokens: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
        safetyIdentifier: z.literal("required_sha256"),
      })
      .strict(),
  })
  .strict()
  .superRefine((profile, context) => {
    if (
      profile.responseCompatibility &&
      (profile.configFamily.key !== "shared_direct_mention_v1" ||
        !(
          profile.responseCompatibility.version ===
          "shared_direct_mention_response_v4"
            ? ["v4", "v5"]
            : ["v3"]
        ).includes(profile.configFamily.version) ||
        profile.approvedModelMapping.requestedModel !== "gpt-5.6-sol")
    ) {
      context.addIssue({
        code: "custom",
        message: "Unregistered response compatibility policy.",
      });
    }
    const sorted = [
      ...profile.approvedModelMapping.allowedReturnedModels,
    ].sort();
    if (
      new Set(sorted).size !== sorted.length ||
      sorted.some(
        (value, index) =>
          value !== profile.approvedModelMapping.allowedReturnedModels[index],
      )
    ) {
      context.addIssue({
        code: "custom",
        message: "Allowed returned models must be unique and sorted.",
      });
    }
  });

export type ProviderExecutionProfile = Readonly<
  z.infer<typeof providerExecutionProfileSchema>
>;

const markerSchema = z.enum([
  "absent_or_null",
  "present",
  "not_returned_by_endpoint",
  "not_returned_by_endpoint_contract",
  "true",
  "false",
  "null",
]);
const samplingParameterEvidenceSchema = z.union([
  markerSchema,
  z.literal("endpoint_default_1"),
  z.number().finite(),
]);
const digestOrUnavailableSchema = z.union([
  digestSchema,
  z.enum(["not_returned_by_endpoint", "null"]),
]);
const integerOrUnavailableSchema = z.union([
  safeNonnegativeInteger,
  z.enum(["not_returned_by_endpoint", "null", "invalid"]),
]);

export const providerSemanticEvidenceSchema = z
  .object({
    version: z.literal("provider_semantic_evidence.v1"),
    providerExecutionProfileDigest: digestSchema,
    returnedModel: providerValueSchema,
    effectiveServiceTier: evidenceValueSchema,
    store: markerSchema,
    conversation: markerSchema,
    previousResponseId: markerSchema,
    background: markerSchema,
    truncation: evidenceValueSchema,
    reasoningContext: evidenceValueSchema,
    reasoningMode: evidenceValueSchema,
    reasoningEffort: evidenceValueSchema,
    reasoningSummary: evidenceValueSchema,
    textVerbosity: evidenceValueSchema,
    returnedTextFormatDigest: digestOrUnavailableSchema,
    returnedToolsCount: safeNonnegativeInteger,
    returnedToolsDigest: digestOrUnavailableSchema,
    returnedToolChoiceDigest: digestOrUnavailableSchema,
    parallelToolCalls: evidenceValueSchema,
    maxOutputTokens: integerOrUnavailableSchema,
    safetyIdentifierPosture: evidenceValueSchema,
    promptCacheKey: markerSchema,
    promptCacheOptions: z.union([markerSchema, digestSchema]),
    promptCacheRetention: z.union([
      markerSchema,
      z.literal("endpoint_default_24h"),
    ]),
    temperature: samplingParameterEvidenceSchema,
    topP: samplingParameterEvidenceSchema,
    user: markerSchema,
    inputTokens: safeNonnegativeInteger,
    outputTokens: safeNonnegativeInteger,
    totalTokens: safeNonnegativeInteger,
    cachedInputTokens: safeNonnegativeInteger,
    cacheWriteTokens: safeNonnegativeInteger,
    reasoningTokens: safeNonnegativeInteger,
  })
  .strict();

export type ProviderSemanticEvidence = Readonly<
  z.infer<typeof providerSemanticEvidenceSchema>
>;

function canonicalValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([, entry]) => entry !== undefined)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, entry]) => [key, canonicalValue(entry)]),
    );
  }
  return value;
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const nested of Object.values(value as Record<string, unknown>)) {
      deepFreeze(nested);
    }
    Object.freeze(value);
  }
  return value;
}

export function contentFreeCanonicalDigest(
  domain: string,
  value: unknown,
): string {
  return createHash("sha256")
    .update(domain)
    .update("\0")
    .update(JSON.stringify(canonicalValue(value)))
    .digest("hex");
}

export function freezeProviderExecutionProfile(
  input: z.input<typeof providerExecutionProfileSchema>,
): Readonly<{ profile: ProviderExecutionProfile; digest: string }> {
  const profile = providerExecutionProfileSchema.parse(input);
  return Object.freeze({
    profile: deepFreeze(profile),
    digest: contentFreeCanonicalDigest(
      "emorapy.provider_execution_profile.v1",
      profile,
    ),
  });
}

export function approvedModelMappingDigest(profile: ProviderExecutionProfile) {
  return contentFreeCanonicalDigest(
    "emorapy.approved_model_mapping.v1",
    profile.approvedModelMapping,
  );
}

function exactDigest(domain: string, value: unknown, expected: string) {
  return contentFreeCanonicalDigest(domain, value) === expected;
}

export class ProviderExecutionProfileMismatchError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.name = "ProviderExecutionProfileMismatchError";
    this.code = code;
  }
}

function profileMismatch(code: string): never {
  throw new ProviderExecutionProfileMismatchError(code);
}

export function assertResponsesRequestMatchesProviderExecutionProfile(
  profile: ProviderExecutionProfile,
  request: ResponseCreateParamsNonStreaming,
): void {
  const raw = request as ResponseCreateParamsNonStreaming &
    Record<string, unknown>;
  if (request.model !== profile.approvedModelMapping.requestedModel) {
    profileMismatch("provider_profile_requested_model_mismatch");
  }
  if (request.store !== false)
    profileMismatch("provider_profile_store_mismatch");
  if (raw.conversation !== undefined) {
    profileMismatch("provider_profile_conversation_mismatch");
  }
  if (request.previous_response_id !== undefined) {
    profileMismatch("provider_profile_previous_response_mismatch");
  }
  if (request.truncation !== "disabled") {
    profileMismatch("provider_profile_truncation_mismatch");
  }
  if (request.service_tier !== profile.requestPosture.serviceTier) {
    profileMismatch("provider_profile_service_tier_mismatch");
  }
  if (request.background !== false) {
    profileMismatch("provider_profile_background_mismatch");
  }
  if (raw.personality !== undefined) {
    profileMismatch("provider_profile_personality_mismatch");
  }
  const reasoning = request.reasoning;
  if (
    !reasoning ||
    (reasoning.context ?? null) !== profile.requestPosture.reasoning.context ||
    (reasoning.mode ?? null) !== profile.requestPosture.reasoning.mode ||
    (reasoning.effort ?? null) !== profile.requestPosture.reasoning.effort ||
    reasoning.summary !== null
  ) {
    profileMismatch("provider_profile_reasoning_mismatch");
  }
  if (
    request.text?.verbosity !== profile.requestPosture.text.verbosity ||
    !exactDigest(
      "emorapy.responses_text_format.v1",
      request.text?.format ?? null,
      profile.requestPosture.text.formatDigest,
    ) ||
    (profile.responseCompatibility &&
      sharedDirectMentionResponseFormatDigest(request.text?.format) !==
        profile.responseCompatibility.textFormatDigest)
  ) {
    profileMismatch("provider_profile_text_mismatch");
  }
  const tools = request.tools ?? [];
  if (
    tools.length !== profile.requestPosture.tools.count ||
    request.parallel_tool_calls !==
      profile.requestPosture.tools.parallelToolCalls ||
    !exactDigest(
      "emorapy.responses_tools.v1",
      tools,
      profile.requestPosture.tools.definitionsDigest,
    ) ||
    !exactDigest(
      "emorapy.responses_tool_choice.v1",
      request.tool_choice ?? null,
      profile.requestPosture.tools.toolChoiceDigest,
    )
  ) {
    profileMismatch("provider_profile_tools_mismatch");
  }
  if (
    !exactDigest(
      "emorapy.responses_include.v1",
      request.include ?? [],
      profile.requestPosture.includeDigest,
    )
  ) {
    profileMismatch("provider_profile_include_mismatch");
  }
  if (
    request.prompt_cache_key !== undefined ||
    request.prompt_cache_retention !== undefined
  ) {
    profileMismatch("provider_profile_cache_mismatch");
  }
  if (
    !exactDigest(
      "emorapy.responses_prompt_cache_options.v1",
      request.prompt_cache_options ?? null,
      profile.requestPosture.promptCacheOptionsDigest,
    )
  ) {
    profileMismatch("provider_profile_cache_digest_mismatch");
  }
  if (request.max_output_tokens !== profile.requestPosture.maxOutputTokens) {
    profileMismatch("provider_profile_output_limit_mismatch");
  }
  if (
    typeof request.safety_identifier !== "string" ||
    !/^[a-f0-9]{64}$/.test(request.safety_identifier)
  ) {
    profileMismatch("provider_profile_safety_identifier_mismatch");
  }
  for (const forbidden of [
    "context_management",
    "prompt",
    "metadata",
    "moderation",
    "max_tool_calls",
    "temperature",
    "top_p",
    "top_logprobs",
    "user",
  ]) {
    if (raw[forbidden] !== undefined && raw[forbidden] !== null) {
      profileMismatch("provider_profile_unregistered_field");
    }
  }
}

function hasOwn(value: object, key: PropertyKey) {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function optionalMarker(
  object: object,
  key: PropertyKey,
  value: unknown,
): string {
  if (!hasOwn(object, key)) return "not_returned_by_endpoint";
  if (value === null) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (
    typeof value === "string" &&
    evidenceValueSchema.safeParse(value).success
  ) {
    return value;
  }
  return "invalid";
}

function bindingMarker(object: object, key: PropertyKey, value: unknown) {
  if (!hasOwn(object, key)) return "not_returned_by_endpoint";
  return value === null ? "absent_or_null" : "present";
}

function samplingParameterMarker(
  object: object,
  key: PropertyKey,
  value: unknown,
  compatibility?: ProviderExecutionProfile["responseCompatibility"],
) {
  if (!hasOwn(object, key)) return "not_returned_by_endpoint";
  if (value === null) return "absent_or_null";
  // The v4 request omits sampling controls. Retain the provider-selected
  // scalar as evidence; validation checks its field-specific range below.
  if (compatibility?.version === "shared_direct_mention_response_v4") {
    return typeof value === "number" && Number.isFinite(value)
      ? value
      : "present";
  }
  // Historical v3 receipts keep their original exact-1 interpretation.
  return compatibility && typeof value === "number" && value === 1
    ? "endpoint_default_1"
    : "present";
}

function samplingParameterMatchesPolicy(
  value: ProviderSemanticEvidence["temperature"],
  compatibility: ProviderExecutionProfile["responseCompatibility"],
  maximum: number,
) {
  if (value === "absent_or_null") return true;
  if (compatibility?.version === "shared_direct_mention_response_v4") {
    return (
      typeof value === "number" &&
      Number.isFinite(value) &&
      value >= 0 &&
      value <= maximum
    );
  }
  return compatibility !== undefined && value === "endpoint_default_1";
}

function promptCacheOptionsEvidence(
  object: object,
  key: PropertyKey,
  value: unknown,
) {
  if (!hasOwn(object, key)) return "not_returned_by_endpoint";
  if (value === null) return "absent_or_null";
  return contentFreeCanonicalDigest(
    "emorapy.responses_prompt_cache_options.v1",
    value,
  );
}

function optionalDigestMarker(
  object: object,
  key: PropertyKey,
  value: unknown,
  domain: string,
) {
  if (!hasOwn(object, key)) return "not_returned_by_endpoint";
  if (value === null) return "null";
  return contentFreeCanonicalDigest(domain, value);
}

// Responses omits the SDK's root dialect annotation and adds a null
// description. Preserve every other schema/format field, including unknowns.
export function sharedDirectMentionResponseFormatDigest(value: unknown) {
  let format = value;
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const { description, schema, ...rest } = value as Record<string, unknown>;
    let responseSchema = schema;
    if (schema && typeof schema === "object" && !Array.isArray(schema)) {
      const { $schema: dialect, ...schemaFields } = schema as Record<
        string,
        unknown
      >;
      if (dialect === "http://json-schema.org/draft-07/schema#") {
        responseSchema = schemaFields;
      }
    }
    format = {
      ...rest,
      ...(description === null ? {} : { description }),
      schema: responseSchema,
    };
  }
  return contentFreeCanonicalDigest(
    "emorapy.shared_response_text_format.v2",
    format,
  );
}

function optionalIntegerMarker(
  object: object,
  key: PropertyKey,
  value: unknown,
) {
  if (!hasOwn(object, key)) return "not_returned_by_endpoint";
  if (value === null) return "null";
  return Number.isSafeInteger(value) && Number(value) >= 0
    ? Number(value)
    : "invalid";
}

function safetyIdentifierPosture(
  object: object,
  key: PropertyKey,
  value: unknown,
) {
  if (!hasOwn(object, key)) return "not_returned_by_endpoint";
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value)
    ? "sha256"
    : "invalid";
}

export function extractProviderSemanticEvidence(
  response: OpenAIResponse,
  providerExecutionProfileDigest: string,
  compatibility?: ProviderExecutionProfile["responseCompatibility"],
): ProviderSemanticEvidence | undefined {
  const usage = response.usage;
  if (!usage) return undefined;
  const raw = response as OpenAIResponse & Record<string, unknown>;
  const reasoning = response.reasoning;
  const text = response.text;
  const candidate = {
    version: "provider_semantic_evidence.v1" as const,
    providerExecutionProfileDigest,
    returnedModel: response.model,
    effectiveServiceTier: optionalMarker(
      raw,
      "service_tier",
      response.service_tier,
    ),
    store: "not_returned_by_endpoint_contract" as const,
    conversation: bindingMarker(raw, "conversation", response.conversation),
    previousResponseId: bindingMarker(
      raw,
      "previous_response_id",
      response.previous_response_id,
    ),
    background: optionalMarker(raw, "background", response.background),
    truncation: optionalMarker(raw, "truncation", response.truncation),
    reasoningContext: reasoning
      ? optionalMarker(reasoning, "context", reasoning.context)
      : "not_returned_by_endpoint",
    reasoningMode: reasoning
      ? optionalMarker(reasoning, "mode", reasoning.mode)
      : "not_returned_by_endpoint",
    reasoningEffort: reasoning
      ? optionalMarker(reasoning, "effort", reasoning.effort)
      : "not_returned_by_endpoint",
    reasoningSummary: reasoning
      ? optionalMarker(reasoning, "summary", reasoning.summary)
      : "not_returned_by_endpoint",
    textVerbosity: text
      ? optionalMarker(text, "verbosity", text.verbosity)
      : "not_returned_by_endpoint",
    returnedTextFormatDigest:
      compatibility && text?.format
        ? sharedDirectMentionResponseFormatDigest(text.format)
        : text
          ? optionalDigestMarker(
              text,
              "format",
              text.format,
              "emorapy.responses_text_format.v1",
            )
          : "not_returned_by_endpoint",
    returnedToolsCount: Array.isArray(response.tools)
      ? response.tools.length
      : Number.NaN,
    returnedToolsDigest: optionalDigestMarker(
      raw,
      "tools",
      response.tools,
      "emorapy.responses_tools.v1",
    ),
    returnedToolChoiceDigest: optionalDigestMarker(
      raw,
      "tool_choice",
      response.tool_choice,
      "emorapy.responses_tool_choice.v1",
    ),
    parallelToolCalls: optionalMarker(
      raw,
      "parallel_tool_calls",
      response.parallel_tool_calls,
    ),
    maxOutputTokens: optionalIntegerMarker(
      raw,
      "max_output_tokens",
      response.max_output_tokens,
    ),
    safetyIdentifierPosture: safetyIdentifierPosture(
      raw,
      "safety_identifier",
      response.safety_identifier,
    ),
    promptCacheKey: bindingMarker(
      raw,
      "prompt_cache_key",
      response.prompt_cache_key,
    ),
    promptCacheOptions: promptCacheOptionsEvidence(
      raw,
      "prompt_cache_options",
      compatibility &&
        response.prompt_cache_options?.mode === "explicit" &&
        response.prompt_cache_options.ttl === "30m"
        ? Object.fromEntries(
            Object.entries(response.prompt_cache_options).filter(
              ([key]) => key !== "ttl",
            ),
          )
        : response.prompt_cache_options,
    ),
    promptCacheRetention:
      compatibility && response.prompt_cache_retention === "24h"
        ? "endpoint_default_24h"
        : bindingMarker(
            raw,
            "prompt_cache_retention",
            response.prompt_cache_retention,
          ),
    temperature: samplingParameterMarker(
      raw,
      "temperature",
      response.temperature,
      compatibility,
    ),
    topP: samplingParameterMarker(raw, "top_p", response.top_p, compatibility),
    user: bindingMarker(raw, "user", response.user),
    inputTokens: usage.input_tokens,
    outputTokens: usage.output_tokens,
    totalTokens: usage.total_tokens,
    cachedInputTokens: usage.input_tokens_details?.cached_tokens,
    cacheWriteTokens: usage.input_tokens_details?.cache_write_tokens,
    reasoningTokens: usage.output_tokens_details?.reasoning_tokens,
  };
  const parsed = providerSemanticEvidenceSchema.safeParse(candidate);
  if (!parsed.success) return undefined;
  if (
    [
      parsed.data.returnedToolsDigest,
      parsed.data.returnedToolChoiceDigest,
      parsed.data.parallelToolCalls,
      parsed.data.temperature,
      parsed.data.topP,
    ].includes("not_returned_by_endpoint")
  ) {
    return undefined;
  }
  return parsed.data;
}

export type ProviderSemanticValidationResult = Readonly<{
  decision: "validated" | "rejected";
  outcomeCode: string;
}>;

function rejected(outcomeCode: string): ProviderSemanticValidationResult {
  return { decision: "rejected", outcomeCode };
}

function expectedEvidenceValue(value: string | null) {
  return value === null ? "null" : value;
}

function optionalEvidenceMatches(actual: string, expected: string | null) {
  return (
    actual === "not_returned_by_endpoint" ||
    actual === expectedEvidenceValue(expected)
  );
}

function evaluateProviderSemanticEvidenceWithPolicy(
  profile: ProviderExecutionProfile,
  evidence: ProviderSemanticEvidence,
  delegateContinuitySpecificEvidence: boolean,
): ProviderSemanticValidationResult {
  const frozen = freezeProviderExecutionProfile(profile);
  if (evidence.providerExecutionProfileDigest !== frozen.digest) {
    return rejected("semantic_profile_digest_mismatch");
  }
  if (
    !profile.approvedModelMapping.allowedReturnedModels.includes(
      evidence.returnedModel,
    )
  ) {
    return rejected("semantic_returned_model_mismatch");
  }
  if (evidence.effectiveServiceTier !== profile.requestPosture.serviceTier) {
    return rejected("semantic_service_tier_mismatch");
  }
  if (evidence.store !== "not_returned_by_endpoint_contract") {
    return rejected("semantic_store_evidence_mismatch");
  }
  if (evidence.conversation === "present") {
    return rejected("semantic_conversation_binding_mismatch");
  }
  if (evidence.previousResponseId === "present") {
    return rejected("semantic_previous_response_binding_mismatch");
  }
  if (
    evidence.background !== "not_returned_by_endpoint" &&
    evidence.background !== "false"
  ) {
    return rejected("semantic_background_mismatch");
  }
  if (
    evidence.truncation !== "not_returned_by_endpoint" &&
    evidence.truncation !== "disabled"
  ) {
    return rejected("semantic_truncation_mismatch");
  }
  if (
    !delegateContinuitySpecificEvidence &&
    !optionalEvidenceMatches(
      evidence.reasoningContext,
      profile.requestPosture.reasoning.context,
    )
  ) {
    return rejected("semantic_reasoning_context_mismatch");
  }
  if (
    !delegateContinuitySpecificEvidence &&
    !optionalEvidenceMatches(
      evidence.reasoningMode,
      profile.requestPosture.reasoning.mode,
    )
  ) {
    return rejected("semantic_reasoning_mode_mismatch");
  }
  if (
    !delegateContinuitySpecificEvidence &&
    !optionalEvidenceMatches(
      evidence.reasoningEffort,
      profile.requestPosture.reasoning.effort,
    )
  ) {
    return rejected("semantic_reasoning_effort_mismatch");
  }
  if (
    !delegateContinuitySpecificEvidence &&
    evidence.reasoningSummary !== "not_returned_by_endpoint" &&
    evidence.reasoningSummary !== "null"
  ) {
    return rejected("semantic_reasoning_summary_mismatch");
  }
  if (
    !delegateContinuitySpecificEvidence &&
    evidence.textVerbosity !== "not_returned_by_endpoint" &&
    evidence.textVerbosity !== profile.requestPosture.text.verbosity
  ) {
    return rejected("semantic_text_verbosity_mismatch");
  }
  if (
    !["not_returned_by_endpoint", "null"].includes(
      evidence.returnedTextFormatDigest,
    ) &&
    evidence.returnedTextFormatDigest !==
      (profile.responseCompatibility?.textFormatDigest ??
        profile.requestPosture.text.formatDigest)
  ) {
    return rejected("semantic_text_format_mismatch");
  }
  if (evidence.returnedToolsCount !== profile.requestPosture.tools.count) {
    return rejected("semantic_tools_mismatch");
  }
  if (
    evidence.returnedToolsDigest !==
    profile.requestPosture.tools.definitionsDigest
  ) {
    return rejected("semantic_tools_mismatch");
  }
  if (
    evidence.returnedToolChoiceDigest !==
    profile.requestPosture.tools.toolChoiceDigest
  ) {
    return rejected("semantic_tool_choice_mismatch");
  }
  if (
    evidence.parallelToolCalls !==
    (profile.requestPosture.tools.parallelToolCalls ? "true" : "false")
  ) {
    return rejected("semantic_parallel_tools_mismatch");
  }
  if (
    typeof evidence.maxOutputTokens === "number" &&
    evidence.maxOutputTokens !== profile.requestPosture.maxOutputTokens
  ) {
    return rejected("semantic_output_limit_mismatch");
  }
  if (
    evidence.maxOutputTokens === "invalid" ||
    !["not_returned_by_endpoint", "sha256"].includes(
      evidence.safetyIdentifierPosture,
    )
  ) {
    return rejected("semantic_safety_or_output_posture_mismatch");
  }
  if (
    (evidence.promptCacheRetention === "endpoint_default_24h" &&
      (!profile.responseCompatibility ||
        evidence.promptCacheOptions !==
          contentFreeCanonicalDigest(
            "emorapy.responses_prompt_cache_options.v1",
            { mode: "explicit" },
          ))) ||
    [evidence.promptCacheKey, evidence.promptCacheRetention].some(
      (value) => value === "present",
    )
  ) {
    return rejected("semantic_cache_posture_mismatch");
  }
  const absentCacheOptionsDigest = contentFreeCanonicalDigest(
    "emorapy.responses_prompt_cache_options.v1",
    null,
  );
  if (
    profile.requestPosture.promptCacheOptionsDigest === absentCacheOptionsDigest
  ) {
    if (
      !["not_returned_by_endpoint", "absent_or_null", "null"].includes(
        evidence.promptCacheOptions,
      )
    ) {
      return rejected("semantic_cache_posture_mismatch");
    }
  } else if (
    evidence.promptCacheOptions !== "not_returned_by_endpoint" &&
    evidence.promptCacheOptions !==
      profile.requestPosture.promptCacheOptionsDigest
  ) {
    return rejected("semantic_cache_posture_mismatch");
  }
  if (
    !samplingParameterMatchesPolicy(
      evidence.temperature,
      profile.responseCompatibility,
      2,
    ) ||
    !samplingParameterMatchesPolicy(
      evidence.topP,
      profile.responseCompatibility,
      1,
    ) ||
    evidence.user === "present"
  ) {
    return rejected("semantic_unregistered_wire_field");
  }
  if (
    evidence.totalTokens !== evidence.inputTokens + evidence.outputTokens ||
    evidence.cachedInputTokens > evidence.inputTokens ||
    evidence.cacheWriteTokens > evidence.inputTokens ||
    evidence.reasoningTokens > evidence.outputTokens
  ) {
    return rejected("semantic_usage_schema_mismatch");
  }
  if (evidence.cachedInputTokens !== 0 || evidence.cacheWriteTokens !== 0) {
    return rejected("semantic_cache_usage_mismatch");
  }
  return { decision: "validated", outcomeCode: "semantic_profile_validated" };
}

export function evaluateProviderSemanticEvidence(
  profile: ProviderExecutionProfile,
  evidence: ProviderSemanticEvidence,
): ProviderSemanticValidationResult {
  return evaluateProviderSemanticEvidenceWithPolicy(profile, evidence, false);
}

export function evaluateProviderCommonSemanticEvidenceForContinuity(
  profile: ProviderExecutionProfile,
  evidence: ProviderSemanticEvidence,
): ProviderSemanticValidationResult {
  return evaluateProviderSemanticEvidenceWithPolicy(profile, evidence, true);
}
