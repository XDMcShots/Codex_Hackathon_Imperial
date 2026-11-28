import {
  APIConnectionError,
  APIConnectionTimeoutError,
  APIError,
  APIUserAbortError,
  AuthenticationError,
  BadRequestError,
  ConflictError,
  InternalServerError,
  NotFoundError,
  PermissionDeniedError,
  RateLimitError,
  UnprocessableEntityError,
} from "openai";
import type { ResponseCreateParamsNonStreaming } from "openai/resources/responses/responses";

import {
  HardenedOpenAIResponseBoundaryError,
  type HardenedOpenAIResponsesBoundary,
} from "@/server/ai/openai/hardened-openai-responses-boundary";
import type {
  ProviderHandoffEnvelope,
  ProviderBoundTransport,
  ProviderResponseMetadata,
  ProviderTransportOutcome,
  ProviderTransportUsage,
} from "@/server/ai/provider-control/deterministic-provider-fake-transport";
import {
  assertResponsesRequestMatchesProviderExecutionProfile,
  extractProviderSemanticEvidence,
  freezeProviderExecutionProfile,
  ProviderExecutionProfileMismatchError,
  type ProviderExecutionProfile,
} from "@/server/ai/provider-control/provider-execution-profile";

const billingOrSpendCodes = new Set([
  "credit_balance_exhausted",
  "organization_spend_limit_exceeded",
  "project_spend_limit_exceeded",
  "organization_usage_limit_exceeded",
]);
const maximumMetadataDurationMs = 7 * 24 * 60 * 60 * 1_000;
const providerRequestIdPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/;

type FailureClass =
  | "provider_configuration"
  | "provider_authentication"
  | "provider_permission"
  | "provider_credit_or_spend"
  | "provider_rate_limit"
  | "provider_overload"
  | "provider_refusal"
  | "provider_incomplete"
  | "provider_invalid_response"
  | "provider_abort"
  | "provider_deadline"
  | "provider_transport"
  | "provider_delivery_unknown";

type ClassifiedFailure = Extract<
  ProviderTransportOutcome,
  { kind: "failed" | "delivery_unknown" }
> & { failureClass: FailureClass };

function boundedNonnegativeInteger(value: string | null) {
  if (value === null || !/^\d+$/.test(value)) return undefined;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : undefined;
}

function durationMs(value: string | null) {
  if (value === null || value.length === 0 || value.length > 64) {
    return undefined;
  }
  let total = 0;
  let consumed = "";
  const matcher = /(\d+(?:\.\d+)?)(ms|s|m|h|d)/g;
  for (const match of value.matchAll(matcher)) {
    if (match.index !== consumed.length) return undefined;
    consumed += match[0];
    const amount = Number(match[1]);
    const multiplier =
      match[2] === "ms"
        ? 1
        : match[2] === "s"
          ? 1_000
          : match[2] === "m"
            ? 60_000
            : match[2] === "h"
              ? 3_600_000
              : 86_400_000;
    total += amount * multiplier;
  }
  if (
    consumed !== value ||
    !Number.isSafeInteger(total) ||
    total < 0 ||
    total > maximumMetadataDurationMs
  ) {
    return undefined;
  }
  return total;
}

function retryAfterMs(value: string | null, now: () => number) {
  const seconds = boundedNonnegativeInteger(value);
  if (seconds !== undefined) {
    return Math.min(seconds * 1_000, maximumMetadataDurationMs);
  }
  if (value === null || value.length > 128) return undefined;
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return undefined;
  return Math.min(Math.max(0, timestamp - now()), maximumMetadataDurationMs);
}

function providerRequestId(value: string | null | undefined) {
  return value && providerRequestIdPattern.test(value) ? value : undefined;
}

export function extractOpenAIResponseMetadata(
  status: number,
  headers: Headers,
  now: () => number = Date.now,
): ProviderResponseMetadata {
  const candidates = {
    retryAfterMs: retryAfterMs(headers.get("retry-after"), now),
    rateLimitLimitRequests: boundedNonnegativeInteger(
      headers.get("x-ratelimit-limit-requests"),
    ),
    rateLimitRemainingRequests: boundedNonnegativeInteger(
      headers.get("x-ratelimit-remaining-requests"),
    ),
    rateLimitLimitTokens: boundedNonnegativeInteger(
      headers.get("x-ratelimit-limit-tokens"),
    ),
    rateLimitRemainingTokens: boundedNonnegativeInteger(
      headers.get("x-ratelimit-remaining-tokens"),
    ),
    rateLimitResetRequestsMs: durationMs(
      headers.get("x-ratelimit-reset-requests"),
    ),
    rateLimitResetTokensMs: durationMs(headers.get("x-ratelimit-reset-tokens")),
    rateLimitLimitProjectTokens: boundedNonnegativeInteger(
      headers.get("x-ratelimit-limit-project-tokens"),
    ),
    rateLimitRemainingProjectTokens: boundedNonnegativeInteger(
      headers.get("x-ratelimit-remaining-project-tokens"),
    ),
    rateLimitResetProjectTokensMs: durationMs(
      headers.get("x-ratelimit-reset-project-tokens"),
    ),
  } as const;
  return Object.fromEntries([
    ["httpStatus", status],
    ...Object.entries(candidates).filter(([, value]) => value !== undefined),
  ]) as ProviderResponseMetadata;
}

function findBoundaryError(error: unknown) {
  let current = error;
  const seen = new Set<unknown>();
  while (current && !seen.has(current)) {
    if (current instanceof HardenedOpenAIResponseBoundaryError) return current;
    seen.add(current);
    current =
      typeof current === "object" && "cause" in current
        ? (current as { cause?: unknown }).cause
        : undefined;
  }
  return undefined;
}

function failureFromHTTPError(
  error: APIError,
  failureClass: FailureClass,
  now: () => number,
): ClassifiedFailure {
  const requestId = providerRequestId(error.requestID);
  return {
    kind: "failed",
    failureClass,
    ...(requestId ? { providerRequestId: requestId } : {}),
    ...(error.status !== undefined && error.headers
      ? {
          metadata: extractOpenAIResponseMetadata(
            error.status,
            error.headers,
            now,
          ),
        }
      : {}),
  };
}

export function classifyOpenAIResponsesFailure(
  error: unknown,
  now: () => number = Date.now,
): ClassifiedFailure {
  const boundaryError = findBoundaryError(error);
  if (boundaryError) {
    const requestId = providerRequestId(boundaryError.providerRequestId);
    return {
      kind: "failed",
      failureClass: "provider_configuration",
      ...(requestId ? { providerRequestId: requestId } : {}),
      ...(boundaryError.httpStatus !== null && boundaryError.responseHeaders
        ? {
            metadata: extractOpenAIResponseMetadata(
              boundaryError.httpStatus,
              boundaryError.responseHeaders,
              now,
            ),
          }
        : {}),
    };
  }
  if (error instanceof APIUserAbortError) {
    return { kind: "delivery_unknown", failureClass: "provider_abort" };
  }
  if (error instanceof APIConnectionTimeoutError) {
    return { kind: "delivery_unknown", failureClass: "provider_deadline" };
  }
  if (error instanceof AuthenticationError) {
    return failureFromHTTPError(error, "provider_authentication", now);
  }
  if (
    error instanceof PermissionDeniedError ||
    error instanceof NotFoundError
  ) {
    return failureFromHTTPError(error, "provider_permission", now);
  }
  if (error instanceof RateLimitError) {
    return failureFromHTTPError(
      error,
      billingOrSpendCodes.has(error.code ?? "")
        ? "provider_credit_or_spend"
        : "provider_rate_limit",
      now,
    );
  }
  if (error instanceof InternalServerError) {
    return failureFromHTTPError(error, "provider_overload", now);
  }
  if (
    error instanceof BadRequestError ||
    error instanceof ConflictError ||
    error instanceof UnprocessableEntityError
  ) {
    return failureFromHTTPError(error, "provider_configuration", now);
  }
  if (error instanceof APIError && error.status !== undefined) {
    return failureFromHTTPError(error, "provider_configuration", now);
  }
  if (error instanceof APIConnectionError) {
    return { kind: "delivery_unknown", failureClass: "provider_transport" };
  }
  return {
    kind: "delivery_unknown",
    failureClass: "provider_delivery_unknown",
  };
}

function containsRefusal(
  output: ReadonlyArray<
    Readonly<{
      type: string;
      content?: ReadonlyArray<Readonly<{ type: string }>>;
    }>
  >,
) {
  return output.some(
    (item) =>
      item.type === "message" &&
      item.content?.some((content) => content.type === "refusal"),
  );
}

function usageFromResponse(
  usage:
    | Readonly<{
        input_tokens: number;
        output_tokens: number;
      }>
    | null
    | undefined,
  calculateNanoUsd: (usage: Omit<ProviderTransportUsage, "nanoUsd">) => number,
) {
  if (
    !usage ||
    ![usage.input_tokens, usage.output_tokens].every(
      (value) => Number.isSafeInteger(value) && value >= 0,
    )
  ) {
    return undefined;
  }
  const base = {
    inputTokens: usage.input_tokens,
    outputTokens: usage.output_tokens,
  };
  const nanoUsd = calculateNanoUsd(base);
  return Number.isSafeInteger(nanoUsd) && nanoUsd >= 0
    ? { ...base, nanoUsd }
    : undefined;
}

export function createOpenAIResponsesTransport(
  options: Readonly<{
    boundary: HardenedOpenAIResponsesBoundary;
    providerExecutionProfile: ProviderExecutionProfile;
    request: ResponseCreateParamsNonStreaming;
    abortSignal?: AbortSignal;
    calculateNanoUsd: (
      usage: Omit<ProviderTransportUsage, "nanoUsd">,
    ) => number;
    now?: () => number;
  }>,
): ProviderBoundTransport {
  let count = 0;
  const now = options.now ?? Date.now;
  const frozenProfile = freezeProviderExecutionProfile(
    options.providerExecutionProfile,
  );
  if (
    options.boundary.version !==
      options.providerExecutionProfile.boundaryVersion ||
    options.boundary.sdkVersion !==
      options.providerExecutionProfile.sdk.version ||
    options.boundary.credentialProfileKey !==
      options.providerExecutionProfile.credentialProfileKey ||
    options.boundary.projectKeyDigest !==
      options.providerExecutionProfile.projectKeyDigest
  ) {
    throw new ProviderExecutionProfileMismatchError(
      "provider_profile_boundary_identity_mismatch",
    );
  }
  assertResponsesRequestMatchesProviderExecutionProfile(
    options.providerExecutionProfile,
    options.request,
  );

  return {
    async providerHandoff(envelope: ProviderHandoffEnvelope) {
      count += 1;
      try {
        const result = await options.boundary.execute(options.request, {
          clientRequestId: envelope.clientRequestId,
          ...(options.abortSignal ? { abortSignal: options.abortSignal } : {}),
        });
        const metadata = extractOpenAIResponseMetadata(
          result.response.status,
          result.response.headers,
          now,
        );
        const requestId = providerRequestId(result.requestId);
        if (!requestId) {
          return {
            kind: "failed",
            failureClass: "provider_invalid_response",
            metadata,
          };
        }
        if (containsRefusal(result.data.output)) {
          return {
            kind: "failed",
            failureClass: "provider_refusal",
            providerRequestId: requestId,
            metadata,
          };
        }
        if (result.data.status === "incomplete") {
          return {
            kind: "failed",
            failureClass: "provider_incomplete",
            providerRequestId: requestId,
            metadata,
          };
        }
        const usage = usageFromResponse(
          result.data.usage,
          options.calculateNanoUsd,
        );
        if (result.data.status !== "completed" || !usage) {
          return {
            kind: "failed",
            failureClass: "provider_invalid_response",
            providerRequestId: requestId,
            metadata,
          };
        }
        const semanticEvidence = extractProviderSemanticEvidence(
          result.data,
          frozenProfile.digest,
          frozenProfile.profile.responseCompatibility,
        );
        if (!semanticEvidence) {
          return {
            kind: "failed",
            failureClass: "provider_invalid_response",
            providerRequestId: requestId,
            metadata,
          };
        }
        return {
          kind: "completed",
          providerRequestId: requestId,
          usage,
          semanticEvidence,
          metadata,
        };
      } catch (error) {
        return classifyOpenAIResponsesFailure(error, now);
      }
    },
    handoffCount: () => count,
  };
}
