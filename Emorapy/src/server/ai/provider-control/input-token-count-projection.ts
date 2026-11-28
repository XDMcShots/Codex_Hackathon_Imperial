import { zodTextFormat } from "openai/helpers/zod";
import type { InputTokenCountParams } from "openai/resources/responses/input-tokens";

import {
  canonicalJson,
  type ResolvedContractCandidateModelInputVNext,
} from "@/server/ai/contracts/model-input-vnext";
import { modelInputVNextTaskProfiles } from "@/server/ai/contracts/model-input-vnext-task-profiles";
import { openAIModelTaskOutputSchemas } from "@/server/ai/openai/openai-output-schemas";
import { modelTaskPrompts } from "@/server/ai/prompts/model-task-prompts";
import {
  contentFreeCanonicalDigest,
  freezeProviderExecutionProfile,
  ProviderExecutionProfileMismatchError,
  type ProviderExecutionProfile,
} from "@/server/ai/provider-control/provider-execution-profile";

export const inputTokenCountProjectionVersion =
  "input_token_count_projection.v1" as const;

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const nested of Object.values(value)) deepFreeze(nested);
    Object.freeze(value);
  }
  return value;
}

function schemaName(taskId: string) {
  return taskId.toLowerCase().replaceAll("-", "_");
}

function fail(code: string): never {
  throw new ProviderExecutionProfileMismatchError(code);
}

function exactModelInputPayload(
  input: ResolvedContractCandidateModelInputVNext,
) {
  const manifest = new Map(
    input.exactSources.manifest.map((source) => [source.sourceId, source]),
  );
  const profile = modelInputVNextTaskProfiles[input.inputProfileId];
  return {
    taskId: input.taskId,
    purpose: input.purpose,
    locale: input.locale,
    sources: input.exactSources.content.map((content) => {
      const source = manifest.get(content.sourceId);
      if (!source) fail("input_count_source_manifest_mismatch");
      return {
        sourceId: content.sourceId,
        sourceVersion: source.sourceVersion,
        authority: source.authority,
        speaker: source.speaker,
        origin: source.origin,
        text: content.text,
      };
    }),
    taskState: input.protectedCurrentState.taskState,
    constraints: {
      id: profile.constraintPolicy.id,
      allowedProposedActions: profile.constraintPolicy.allowedProposedActions,
      prohibitedEffects: profile.constraintPolicy.prohibitedEffects,
    },
  };
}

export type InputTokenCountProjection = Readonly<{
  version: typeof inputTokenCountProjectionVersion;
  providerProjectionHash: string;
  authorityInputHash: string;
  sourceManifestDigest: string;
  providerExecutionProfileDigest: string;
  requestDigest: string;
  projectionDigest: string;
  request: Readonly<InputTokenCountParams>;
}>;

export function buildInputTokenCountProjection(
  input: ResolvedContractCandidateModelInputVNext,
  providerExecutionProfile: ProviderExecutionProfile,
): InputTokenCountProjection {
  const frozenProfile = freezeProviderExecutionProfile(
    providerExecutionProfile,
  );
  const profile = frozenProfile.profile;
  if (
    input.executionDisposition !== "resolved_contract_candidate" ||
    input.executionContinuityDisposition !== "requires_operation_admission" ||
    input.protectedCurrentState.authorityFence.continuityEligibility.ceiling !==
      "exact_only" ||
    input.providerReplayItems.length !== 0 ||
    input.budget.usage.exactInputTokens.status !== "unavailable"
  ) {
    fail("input_count_source_not_fresh_self_contained_text");
  }
  if (
    input.compatibility.providerExecutionProfile.status !== "resolved" ||
    input.compatibility.providerExecutionProfile.profileDigest !==
      frozenProfile.digest
  ) {
    fail("input_count_provider_profile_mismatch");
  }
  if (
    profile.endpointClass !== "responses" ||
    profile.endpointUrl !== "https://api.openai.com/v1/responses" ||
    profile.requestPosture.conversation !== "absent" ||
    profile.requestPosture.previousResponseId !== "absent" ||
    profile.requestPosture.personality !== "absent" ||
    profile.requestPosture.truncation !== "disabled" ||
    profile.requestPosture.reasoning.summary !== "disabled" ||
    profile.requestPosture.tools.count !== 0 ||
    profile.requestPosture.tools.parallelToolCalls !== false ||
    profile.requestPosture.promptCacheKey !== "absent" ||
    profile.requestPosture.promptCacheRetention !== "absent" ||
    ![null, "auto", "current_turn", "all_turns"].includes(
      profile.requestPosture.reasoning.context,
    ) ||
    ![
      null,
      "none",
      "minimal",
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ].includes(profile.requestPosture.reasoning.effort)
  ) {
    fail("input_count_profile_not_supported");
  }

  const textFormat = zodTextFormat(
    openAIModelTaskOutputSchemas[input.taskId],
    schemaName(input.taskId),
  );
  if (
    contentFreeCanonicalDigest(
      "emorapy.responses_text_format.v1",
      textFormat,
    ) !== profile.requestPosture.text.formatDigest ||
    contentFreeCanonicalDigest("emorapy.responses_tools.v1", []) !==
      profile.requestPosture.tools.definitionsDigest ||
    contentFreeCanonicalDigest("emorapy.responses_tool_choice.v1", "none") !==
      profile.requestPosture.tools.toolChoiceDigest
  ) {
    fail("input_count_request_structure_mismatch");
  }

  const reasoning: NonNullable<InputTokenCountParams["reasoning"]> = {
    ...(profile.requestPosture.reasoning.context === null
      ? {}
      : {
          context: profile.requestPosture.reasoning.context as Exclude<
            NonNullable<InputTokenCountParams["reasoning"]>["context"],
            undefined
          >,
        }),
    ...(profile.requestPosture.reasoning.mode === null
      ? {}
      : { mode: profile.requestPosture.reasoning.mode }),
    ...(profile.requestPosture.reasoning.effort === null
      ? {}
      : {
          effort: profile.requestPosture.reasoning.effort as Exclude<
            NonNullable<InputTokenCountParams["reasoning"]>["effort"],
            undefined
          >,
        }),
    summary: null,
  };
  const request: InputTokenCountParams = deepFreeze({
    model: profile.approvedModelMapping.requestedModel,
    instructions: modelTaskPrompts[input.taskId],
    input: canonicalJson(exactModelInputPayload(input)),
    reasoning,
    text: {
      format: textFormat,
      verbosity: profile.requestPosture.text.verbosity,
    },
    tools: [],
    tool_choice: "none" as const,
    parallel_tool_calls: false,
    truncation: "disabled" as const,
  });
  const sourceManifestDigest = contentFreeCanonicalDigest(
    "emorapy.input_token_count_source_manifest.v1",
    input.exactSources.manifest,
  );
  const requestDigest = contentFreeCanonicalDigest(
    "emorapy.input_token_count_request.v1",
    request,
  );
  const identity = {
    version: inputTokenCountProjectionVersion,
    providerProjectionHash: input.providerProjectionHash,
    authorityInputHash: input.authorityInputHash,
    sourceManifestDigest,
    protectedStateDigest: input.protectedCurrentState.stateDigest,
    compatibilityDigest: input.compatibility.compatibilityDigest,
    providerExecutionProfileDigest: frozenProfile.digest,
    endpoint: "https://api.openai.com/v1/responses/input_tokens",
    requestDigest,
  } as const;
  return deepFreeze({
    version: inputTokenCountProjectionVersion,
    providerProjectionHash: input.providerProjectionHash,
    authorityInputHash: input.authorityInputHash,
    sourceManifestDigest,
    providerExecutionProfileDigest: frozenProfile.digest,
    requestDigest,
    projectionDigest: contentFreeCanonicalDigest(
      "emorapy.input_token_count_projection.v1",
      identity,
    ),
    request,
  });
}
