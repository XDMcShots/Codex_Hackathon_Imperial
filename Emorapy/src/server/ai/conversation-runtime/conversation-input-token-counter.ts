import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import type {
  ConversationContextCountInput,
  ConversationContextCountResult,
} from "@/server/ai/conversation-runtime/conversation-context-assembler";
import {
  captureConversationInputCountProjection,
  type ConversationInputCountProjection,
} from "@/server/ai/conversation-runtime/conversation-request-preflight";
import type { FrozenConversationRuntimeProviderProfile } from "@/server/ai/conversation-runtime/provider-request-binding";
import {
  hardenedOpenAISDKVersion,
  type HardenedOpenAIInputTokenCountBoundary,
} from "@/server/ai/openai/hardened-openai-responses-boundary";

const digestPattern = /^[a-f0-9]{64}$/;

function unavailable(): ConversationContextCountResult {
  return { status: "unavailable" };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function captureModelIds(
  untrustedModelIds: readonly string[],
): ReadonlySet<string> {
  let captured: unknown;
  try {
    captured = structuredClone(untrustedModelIds);
  } catch {
    throw new TypeError("invalid_conversation_input_count_models");
  }
  if (
    !Array.isArray(captured) ||
    captured.length === 0 ||
    !captured.every(
      (modelId) => typeof modelId === "string" && modelId.trim().length > 0,
    )
  ) {
    throw new TypeError("invalid_conversation_input_count_models");
  }
  return new Set(captured);
}

type ConversationCountProfiles = Readonly<{
  reply: FrozenConversationRuntimeProviderProfile;
  summary: FrozenConversationRuntimeProviderProfile;
}>;

function profileForCountProjection(
  projection: ConversationInputCountProjection,
  profiles: ConversationCountProfiles,
  replyOutputFormat: unknown,
): FrozenConversationRuntimeProviderProfile | null {
  const request = projection.request;
  const format = request.text?.format;
  let profile: FrozenConversationRuntimeProviderProfile | null = null;

  if (
    request.model === profiles.reply.profile.modelProfile.requestedModel &&
    isDeepStrictEqual(format, replyOutputFormat)
  ) {
    profile = profiles.reply;
  } else if (
    request.model === profiles.summary.profile.modelProfile.requestedModel &&
    isRecord(format) &&
    Object.keys(format).length === 1 &&
    format.type === "text"
  ) {
    profile = profiles.summary;
  }

  if (
    profile === null ||
    !isRecord(request.reasoning) ||
    request.reasoning.effort !== profile.profile.modelProfile.reasoningEffort
  ) {
    return null;
  }

  return profile;
}

export function createProfileQualifiedConversationInputTokenCounter(
  options: Readonly<{
    countInput: ConversationContextCountInput;
    providerProfiles: ConversationCountProfiles;
    replyOutputFormat: unknown;
    isProfileReady: (
      profile: FrozenConversationRuntimeProviderProfile,
      signal: AbortSignal | undefined,
    ) => Promise<boolean>;
  }>,
): ConversationContextCountInput {
  return async (untrustedProjection, signal) => {
    if (signal?.aborted) return unavailable();

    const projection =
      captureConversationInputCountProjection(untrustedProjection);
    if (projection === null) return unavailable();

    const profile = profileForCountProjection(
      projection,
      options.providerProfiles,
      options.replyOutputFormat,
    );
    if (profile === null) return unavailable();

    let ready = false;
    try {
      ready = await options.isProfileReady(profile, signal);
    } catch {
      return unavailable();
    }
    if (!ready || signal?.aborted) return unavailable();

    return options.countInput(projection, signal);
  };
}

export function createConversationInputTokenCounter(
  options: Readonly<{
    boundary: HardenedOpenAIInputTokenCountBoundary;
    modelIds: readonly string[];
  }>,
): ConversationContextCountInput {
  const boundary = options.boundary;
  if (
    boundary.version !== "hardened_openai_input_token_count_boundary.v1" ||
    boundary.sdkVersion !== hardenedOpenAISDKVersion ||
    typeof boundary.credentialProfileKey !== "string" ||
    boundary.credentialProfileKey.trim().length === 0 ||
    typeof boundary.projectKeyDigest !== "string" ||
    !digestPattern.test(boundary.projectKeyDigest) ||
    typeof boundary.countInputTokens !== "function"
  ) {
    throw new TypeError("invalid_hardened_input_token_count_boundary");
  }

  const countInputTokens = boundary.countInputTokens.bind(boundary);
  const allowedModelIds = captureModelIds(options.modelIds);

  return async (
    untrustedProjection,
    signal,
  ): Promise<ConversationContextCountResult> => {
    if (signal?.aborted) return unavailable();

    const projection =
      captureConversationInputCountProjection(untrustedProjection);
    if (projection === null) {
      return unavailable();
    }
    const modelId = projection.request.model;
    if (typeof modelId !== "string" || !allowedModelIds.has(modelId)) {
      return unavailable();
    }

    let execution: unknown;
    try {
      execution = await countInputTokens(projection.request, {
        clientRequestId: randomUUID(),
        ...(signal === undefined ? {} : { abortSignal: signal }),
      });
    } catch {
      return unavailable();
    }
    if (signal?.aborted || !isRecord(execution)) return unavailable();

    const response = execution.response;
    const data = execution.data;
    if (
      !(response instanceof Response) ||
      !response.ok ||
      !isRecord(data) ||
      data.object !== "response.input_tokens" ||
      !Number.isSafeInteger(data.input_tokens) ||
      (data.input_tokens as number) < 0
    ) {
      return unavailable();
    }

    return {
      status: "counted",
      requestDigest: projection.requestDigest,
      projectionDigest: projection.projectionDigest,
      inputTokens: data.input_tokens as number,
      method: "provider_input_tokens",
    };
  };
}
