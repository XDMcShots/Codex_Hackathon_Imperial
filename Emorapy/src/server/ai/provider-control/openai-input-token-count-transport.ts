import type {
  ProviderHandoffEnvelope,
  ProviderResponseMetadata,
  ProviderTransportOutcome,
} from "@/server/ai/provider-control/deterministic-provider-fake-transport";
import type { InputTokenCountProjection } from "@/server/ai/provider-control/input-token-count-projection";
import {
  classifyOpenAIResponsesFailure,
  extractOpenAIResponseMetadata,
} from "@/server/ai/provider-control/openai-responses-transport";
import {
  freezeProviderExecutionProfile,
  ProviderExecutionProfileMismatchError,
  type ProviderExecutionProfile,
} from "@/server/ai/provider-control/provider-execution-profile";
import type { HardenedOpenAIResponsesBoundary } from "@/server/ai/openai/hardened-openai-responses-boundary";

const providerRequestIdPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/;

export type ProviderInputTokenCountOutcome =
  | Readonly<{
      kind: "completed";
      providerRequestId: string;
      responseObject: "response.input_tokens";
      inputTokens: number;
      metadata: ProviderResponseMetadata;
    }>
  | Exclude<ProviderTransportOutcome, { kind: "completed" }>;

export type ProviderInputTokenCountTransport = Readonly<{
  handoff: (
    envelope: ProviderHandoffEnvelope,
  ) => Promise<ProviderInputTokenCountOutcome>;
  handoffCount: () => number;
}>;

function providerRequestId(value: string | null) {
  return value !== null && providerRequestIdPattern.test(value)
    ? value
    : undefined;
}

export function createOpenAIInputTokenCountTransport(
  options: Readonly<{
    boundary: HardenedOpenAIResponsesBoundary;
    providerExecutionProfile: ProviderExecutionProfile;
    projection: InputTokenCountProjection;
    abortSignal?: AbortSignal;
    now?: () => number;
  }>,
): ProviderInputTokenCountTransport {
  let count = 0;
  const now = options.now ?? Date.now;
  const frozenProfile = freezeProviderExecutionProfile(
    options.providerExecutionProfile,
  );
  if (
    options.boundary.version !== frozenProfile.profile.boundaryVersion ||
    options.boundary.sdkVersion !== frozenProfile.profile.sdk.version ||
    options.boundary.credentialProfileKey !==
      frozenProfile.profile.credentialProfileKey ||
    options.boundary.projectKeyDigest !==
      frozenProfile.profile.projectKeyDigest ||
    options.projection.providerExecutionProfileDigest !== frozenProfile.digest
  ) {
    throw new ProviderExecutionProfileMismatchError(
      "input_count_boundary_identity_mismatch",
    );
  }

  return {
    async handoff(envelope) {
      count += 1;
      try {
        const result = await options.boundary.countInputTokens(
          options.projection.request,
          {
            clientRequestId: envelope.clientRequestId,
            ...(options.abortSignal
              ? { abortSignal: options.abortSignal }
              : {}),
          },
        );
        const metadata = extractOpenAIResponseMetadata(
          result.response.status,
          result.response.headers,
          now,
        );
        const requestId = providerRequestId(result.requestId);
        const data = result.data as unknown;
        if (
          !requestId ||
          data === null ||
          typeof data !== "object" ||
          (data as { object?: unknown }).object !== "response.input_tokens" ||
          !Number.isSafeInteger(
            (data as { input_tokens?: unknown }).input_tokens,
          ) ||
          (data as { input_tokens: number }).input_tokens < 0
        ) {
          return {
            kind: "failed",
            failureClass: "provider_invalid_response",
            ...(requestId ? { providerRequestId: requestId } : {}),
            metadata,
          };
        }
        return {
          kind: "completed",
          providerRequestId: requestId,
          responseObject: "response.input_tokens",
          inputTokens: (data as { input_tokens: number }).input_tokens,
          metadata,
        };
      } catch (error) {
        return classifyOpenAIResponsesFailure(error, now);
      }
    },
    handoffCount: () => count,
  };
}
