import { zodTextFormat } from "openai/helpers/zod";
import type { ResponseCreateParamsNonStreaming } from "openai/resources/responses/responses";

import type { ModelTaskRequest } from "@/server/ai/contracts/model-task-request";
import { modelTaskRegistry } from "@/server/ai/contracts/task-registry";
import type { ModelInvocationOptions } from "@/server/ai/contracts/model-invocation";
import { modelTaskRequestSchema } from "@/server/ai/contracts/model-task-request";
import { buildOpenAIResponseRequest } from "@/server/ai/openai/openai-model-adapter";
import {
  hardenedOpenAISDKVersion,
  type HardenedOpenAIResponsesBoundary,
} from "@/server/ai/openai/hardened-openai-responses-boundary";
import { deriveOpenAIProjectKeyDigest } from "@/server/ai/openai/openai-provider-identity-binding";
import { openAIModelTaskOutputSchemas } from "@/server/ai/openai/openai-output-schemas";
import {
  contentFreeCanonicalDigest,
  freezeProviderExecutionProfile,
  sharedDirectMentionResponseFormatDigest,
  ProviderExecutionProfileMismatchError,
  type ProviderExecutionProfile,
} from "@/server/ai/provider-control/provider-execution-profile";
import {
  openAISharedConversationReasoningEffort,
  type OpenAIEnvironment,
} from "@/server/config/openai-environment";
import type { ActiveRuntimeBudgetProfile } from "@/server/runtime-budget/budget-profiles";

const directMentionTask = modelTaskRegistry["AI-SHR-CONVERSE-001"];
const directMentionTaskId = "AI-SHR-CONVERSE-001" as const;
const directMentionOutputSchema =
  openAIModelTaskOutputSchemas[directMentionTaskId];
const directMentionTextFormat = zodTextFormat(
  directMentionOutputSchema,
  directMentionTaskId.toLowerCase().replaceAll("-", "_"),
);

const maxDirectMentionMessages = 16;
const maxDirectMentionCharacters = 16_000;
const maxDirectMentionMessageCharacters = 4_000;

type DirectMentionTaskRequest = ModelTaskRequest & {
  taskId: typeof directMentionTaskId;
  taskVersion: typeof directMentionTask.taskVersion;
  promptVersion: "p1";
  schemaVersion: typeof directMentionTask.schemaVersion;
  purpose: typeof directMentionTask.purpose;
  requestedIntervention: NonNullable<ModelTaskRequest["requestedIntervention"]>;
  currentState: ModelTaskRequest["currentState"] & {
    charterMode: "mention" | "guide";
  };
};

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const nested of Object.values(value as Record<string, unknown>)) {
      deepFreeze(nested);
    }
    Object.freeze(value);
  }
  return value;
}

function rejectRequest(): never {
  throw new Error("Shared direct-mention request is not registered.");
}

function assertDirectMentionRequest(
  request: ModelTaskRequest,
): asserts request is DirectMentionTaskRequest {
  const intervention = request.requestedIntervention;
  const task = directMentionTask;
  if (
    request.taskId !== directMentionTaskId ||
    request.taskVersion !== task.taskVersion ||
    request.promptVersion !== "p1" ||
    request.schemaVersion !== task.schemaVersion ||
    request.purpose !== task.purpose ||
    request.locale !== "en" ||
    request.conversationContext === undefined ||
    (request.currentState.charterMode !== "mention" &&
      request.currentState.charterMode !== "guide") ||
    request.deliveryPolicy !== undefined ||
    request.personalSupportContext !== undefined ||
    request.relationshipSupportContext !== undefined ||
    request.requestedEffect !== undefined ||
    request.requestedLearningEffect !== undefined ||
    request.requestedLivingMemoryEffect !== undefined ||
    !intervention ||
    intervention.triggerId !== "explicit_mention" ||
    intervention.charterRuleId !== "direct_mention_v1" ||
    intervention.timing !== "direct_request" ||
    intervention.allowedModuleOffer !== null ||
    request.sourceManifest.length < 1 ||
    request.sourceManifest.length > maxDirectMentionMessages ||
    request.content.length !== request.sourceManifest.length ||
    request.content.length > maxDirectMentionMessages
  ) {
    rejectRequest();
  }

  const manifestIds = new Set(
    request.sourceManifest.map((source) => source.sourceId),
  );
  if (manifestIds.size !== request.sourceManifest.length) rejectRequest();

  for (const [index, source] of request.sourceManifest.entries()) {
    if (
      source.authority !== "shared_human_message" &&
      source.authority !== "shared_ai_message_context"
    ) {
      rejectRequest();
    }
    if (
      request.content[index]?.sourceId !== source.sourceId ||
      request.content[index]!.text.length < 1 ||
      request.content[index]!.text.length > maxDirectMentionMessageCharacters
    ) {
      rejectRequest();
    }
  }

  const characters = request.content.reduce(
    (total, item) => total + item.text.length,
    0,
  );
  if (characters > maxDirectMentionCharacters) rejectRequest();

  const expectedEvidenceIds = request.sourceManifest
    .filter((source) => source.authority === "shared_human_message")
    .map((source) => source.sourceId);
  if (
    expectedEvidenceIds.length === 0 ||
    expectedEvidenceIds.length !== intervention.evidenceSourceIds.length ||
    expectedEvidenceIds.some(
      (sourceId, index) => sourceId !== intervention.evidenceSourceIds[index],
    )
  ) {
    rejectRequest();
  }

  const expectedProhibitedEffects = [
    "authorize",
    "consent",
    "share",
    "diagnose",
    "transition_state",
    "notify",
  ] as const;
  if (
    request.constraints.allowedProposedActions.length !== 1 ||
    request.constraints.allowedProposedActions[0] !== "continue_without_ai" ||
    request.constraints.prohibitedEffects.length !==
      expectedProhibitedEffects.length ||
    expectedProhibitedEffects.some(
      (effect, index) =>
        request.constraints.prohibitedEffects[index] !== effect,
    )
  ) {
    rejectRequest();
  }
}

export function buildSharedDirectMentionProviderRequest(
  request: ModelTaskRequest,
  configuration: OpenAIEnvironment,
  invocationOptions?: ModelInvocationOptions,
): ResponseCreateParamsNonStreaming {
  const validatedRequest = modelTaskRequestSchema.parse(request);
  assertDirectMentionRequest(validatedRequest);
  const baseRequest = buildOpenAIResponseRequest(
    validatedRequest,
    configuration,
    invocationOptions,
  );
  const reasoningEffort = openAISharedConversationReasoningEffort(
    configuration,
    "medium",
  );

  const responseRequest = {
    ...baseRequest,
    reasoning: {
      context: "current_turn",
      mode: "standard",
      effort: reasoningEffort,
      summary: null,
    },
    store: false,
    truncation: "disabled",
    service_tier: "default",
    background: false,
    text: {
      ...baseRequest.text,
      verbosity: "medium",
    },
    tools: [],
    tool_choice: "none",
    parallel_tool_calls: false,
    include: [],
    prompt_cache_options: { mode: "explicit" },
  } satisfies ResponseCreateParamsNonStreaming;

  return deepFreeze(responseRequest);
}

export function createSharedDirectMentionProviderProfile(options: {
  configuration: OpenAIEnvironment;
  boundary: Pick<
    HardenedOpenAIResponsesBoundary,
    "version" | "sdkVersion" | "credentialProfileKey" | "projectKeyDigest"
  >;
  pricing: ActiveRuntimeBudgetProfile["model"]["pricing"];
}): Readonly<{ profile: ProviderExecutionProfile; digest: string }> {
  const projectKeyDigest = deriveOpenAIProjectKeyDigest({
    organizationId: options.configuration.OPENAI_ATTESTED_ORGANIZATION,
    projectId: options.configuration.OPENAI_ATTESTED_PROJECT,
  });
  if (
    options.boundary.version !== "hardened_openai_responses_boundary.v1" ||
    options.boundary.sdkVersion !== hardenedOpenAISDKVersion ||
    options.boundary.credentialProfileKey !==
      options.configuration.OPENAI_CREDENTIAL_PROFILE_KEY ||
    options.boundary.projectKeyDigest !== projectKeyDigest
  ) {
    throw new ProviderExecutionProfileMismatchError(
      "shared_direct_mention_boundary_identity_mismatch",
    );
  }

  const reasoningEffort = openAISharedConversationReasoningEffort(
    options.configuration,
    "medium",
  );

  const requestPosture: ProviderExecutionProfile["requestPosture"] = {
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
      effort: reasoningEffort,
      summary: "disabled",
    },
    text: {
      formatDigest: contentFreeCanonicalDigest(
        "emorapy.responses_text_format.v1",
        directMentionTextFormat,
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
    maxOutputTokens: directMentionTask.maxOutputTokens,
    safetyIdentifier: "required_sha256",
  };

  return freezeProviderExecutionProfile({
    version: "provider_execution_profile.v1",
    credentialProfileKey: options.configuration.OPENAI_CREDENTIAL_PROFILE_KEY,
    projectKeyDigest,
    endpointClass: "responses",
    endpointUrl: "https://api.openai.com/v1/responses",
    approvedModelMapping: {
      version: "shared_direct_mention_gpt_5_6_sol_v1",
      requestedModel: options.configuration.OPENAI_MODEL_SHARED,
      allowedReturnedModels: [options.configuration.OPENAI_MODEL_SHARED],
    },
    sdk: { packageName: "openai", version: hardenedOpenAISDKVersion },
    boundaryVersion: "hardened_openai_responses_boundary.v1",
    configFamily: {
      key: "shared_direct_mention_v1",
      version: "v5",
    },
    responseCompatibility: {
      version: "shared_direct_mention_response_v4",
      textFormatDigest: sharedDirectMentionResponseFormatDigest(
        directMentionTextFormat,
      ),
    },
    pricingFamily: {
      key: "shared_direct_mention_runtime_budget_pricing",
      version: "v1",
      digest: contentFreeCanonicalDigest(
        "emorapy.shared_direct_mention_pricing.v1",
        options.pricing,
      ),
    },
    requestPosture,
  });
}
