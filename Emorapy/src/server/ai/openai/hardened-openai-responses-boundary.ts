import OpenAI, { APIError } from "openai";
import type {
  InputTokenCountParams,
  InputTokenCountResponse,
} from "openai/resources/responses/input-tokens";
import type {
  Response as OpenAIResponse,
  ResponseCreateParamsNonStreaming,
} from "openai/resources/responses/responses";
import { z } from "zod";

import { deriveOpenAIProjectKeyDigest } from "@/server/ai/openai/openai-provider-identity-binding";

const approvedResponsesURL = "https://api.openai.com/v1/responses";
const approvedInputTokensURL =
  "https://api.openai.com/v1/responses/input_tokens";
export const hardenedOpenAISDKVersion = "6.48.0" as const;
const ambientVariableNames = [
  "OPENAI_BASE_URL",
  "OPENAI_ORG_ID",
  "OPENAI_PROJECT_ID",
  "OPENAI_ADMIN_KEY",
  "OPENAI_WEBHOOK_SECRET",
  "OPENAI_CUSTOM_HEADERS",
  "OPENAI_LOG",
] as const;

const safeProviderValue = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);
const providerProfileSchema = z
  .object({
    credentialProfileKey: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[a-z0-9]+(?:_[a-z0-9]+)*$/),
    apiKey: z.string().min(1).max(512),
    organization: safeProviderValue.nullable(),
    project: safeProviderValue.nullable(),
    timeoutMs: z.number().int().min(5_000).max(120_000),
  })
  .strict()
  .readonly();

type EnvironmentSource = Readonly<Record<string, string | undefined>>;
export type HardenedOpenAIProviderProfile = z.infer<
  typeof providerProfileSchema
>;

export class HardenedOpenAIProviderConfigurationError extends Error {
  readonly code = "unsafe_openai_ambient_configuration" as const;
  readonly variables: readonly string[];

  constructor(variables: readonly string[]) {
    const names = [...new Set(variables)].sort();
    super(`Unsafe OpenAI ambient configuration: ${names.join(", ")}`);
    this.name = "HardenedOpenAIProviderConfigurationError";
    this.variables = names;
  }
}

export class HardenedOpenAIProviderProfileError extends Error {
  readonly code = "invalid_openai_attested_profile" as const;
  readonly fields: readonly string[];

  constructor(fields: readonly string[]) {
    const names = [...new Set(fields)].sort();
    super(`Invalid attested OpenAI profile: ${names.join(", ")}`);
    this.name = "HardenedOpenAIProviderProfileError";
    this.fields = names;
  }
}

export class HardenedOpenAIResponseBoundaryError extends Error {
  readonly code:
    | "openai_redirect_rejected"
    | "openai_request_origin_rejected"
    | "openai_response_origin_rejected";
  readonly httpStatus: number | null;
  readonly providerRequestId: string | null;
  readonly responseHeaders: Headers | null;

  constructor(
    code: HardenedOpenAIResponseBoundaryError["code"],
    options: Readonly<{
      httpStatus?: number;
      providerRequestId?: string | null;
      responseHeaders?: Headers;
    }> = {},
  ) {
    super(code);
    this.name = "HardenedOpenAIResponseBoundaryError";
    this.code = code;
    this.httpStatus = options.httpStatus ?? null;
    this.providerRequestId = options.providerRequestId ?? null;
    this.responseHeaders = options.responseHeaders ?? null;
  }
}

type HardenedOpenAIResponsesExecution = Readonly<{
  data: OpenAIResponse;
  response: Response;
  requestId: string | null;
}>;

type HardenedOpenAIInputTokenCountExecution = Readonly<{
  data: InputTokenCountResponse;
  response: Response;
  requestId: string | null;
}>;

export type HardenedOpenAIResponsesRawExecution = Readonly<{
  data: unknown;
  response: Response;
  requestId: string | null;
  bodyParseError: boolean;
}>;

const hardenedBoundaryBrand: unique symbol = Symbol(
  "hardenedOpenAIResponsesBoundary",
);
const hardenedRawBoundaryBrand: unique symbol = Symbol(
  "hardenedOpenAIResponsesRawBoundary",
);
const hardenedInputTokenCountBoundaryBrand: unique symbol = Symbol(
  "hardenedOpenAIInputTokenCountBoundary",
);

export type HardenedOpenAIResponsesBoundary = Readonly<{
  version: "hardened_openai_responses_boundary.v1";
  sdkVersion: typeof hardenedOpenAISDKVersion;
  credentialProfileKey: string;
  projectKeyDigest: string;
  execute: (
    request: ResponseCreateParamsNonStreaming,
    options: Readonly<{
      clientRequestId: string;
      abortSignal?: AbortSignal;
    }>,
  ) => Promise<HardenedOpenAIResponsesExecution>;
  countInputTokens: (
    request: InputTokenCountParams,
    options: Readonly<{
      clientRequestId: string;
      abortSignal?: AbortSignal;
    }>,
  ) => Promise<HardenedOpenAIInputTokenCountExecution>;
  [hardenedBoundaryBrand]: true;
}>;

export type HardenedOpenAIResponsesRawBoundary = Readonly<{
  version: "hardened_openai_responses_raw_boundary.v1";
  sdkVersion: typeof hardenedOpenAISDKVersion;
  credentialProfileKey: string;
  projectKeyDigest: string;
  execute: (
    request: ResponseCreateParamsNonStreaming,
    options: Readonly<{
      clientRequestId: string;
      abortSignal?: AbortSignal;
    }>,
  ) => Promise<HardenedOpenAIResponsesRawExecution>;
  [hardenedRawBoundaryBrand]: true;
}>;

export type HardenedOpenAIInputTokenCountBoundary = Readonly<{
  version: "hardened_openai_input_token_count_boundary.v1";
  sdkVersion: typeof hardenedOpenAISDKVersion;
  credentialProfileKey: string;
  projectKeyDigest: string;
  countInputTokens: (
    request: InputTokenCountParams,
    options: Readonly<{
      clientRequestId: string;
      abortSignal?: AbortSignal;
    }>,
  ) => Promise<HardenedOpenAIInputTokenCountExecution>;
  [hardenedInputTokenCountBoundaryBrand]: true;
}>;

function requestURL(input: Parameters<typeof globalThis.fetch>[0]) {
  if (typeof input === "string") return new URL(input);
  if (input instanceof URL) return input;
  return new URL(input.url);
}

function validProviderRequestId(value: string | null) {
  return value !== null && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/.test(value)
    ? value
    : null;
}

function createGuardedFetch(
  upstream: typeof globalThis.fetch,
  approvedURL: string,
) {
  return async (
    input: Parameters<typeof globalThis.fetch>[0],
    init?: Parameters<typeof globalThis.fetch>[1],
  ) => {
    const url = requestURL(input);
    if (url.href !== approvedURL) {
      throw new HardenedOpenAIResponseBoundaryError(
        "openai_request_origin_rejected",
      );
    }

    const response = await upstream(input, { ...init, redirect: "manual" });
    const providerRequestId = validProviderRequestId(
      response.headers.get("x-request-id"),
    );
    const responseEvidence = {
      httpStatus: response.status,
      providerRequestId,
      responseHeaders: response.headers,
    } as const;

    if (response.status >= 300 && response.status < 400) {
      throw new HardenedOpenAIResponseBoundaryError(
        "openai_redirect_rejected",
        responseEvidence,
      );
    }

    if (response.url) {
      let finalURL: URL;
      try {
        finalURL = new URL(response.url);
      } catch {
        throw new HardenedOpenAIResponseBoundaryError(
          "openai_response_origin_rejected",
          responseEvidence,
        );
      }
      if (finalURL.href !== approvedURL) {
        throw new HardenedOpenAIResponseBoundaryError(
          "openai_response_origin_rejected",
          responseEvidence,
        );
      }
    }

    return response;
  };
}

const silentLogger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

function validateFactoryOptions(
  options: Readonly<{
    environment: EnvironmentSource;
    profile: HardenedOpenAIProviderProfile;
    fetch: typeof globalThis.fetch;
  }>,
) {
  const unsafeVariables = ambientVariableNames.filter(
    (name) => options.environment[name] !== undefined,
  );
  if (unsafeVariables.length > 0) {
    throw new HardenedOpenAIProviderConfigurationError(unsafeVariables);
  }

  const parsed = providerProfileSchema.safeParse(options.profile);
  if (!parsed.success) {
    throw new HardenedOpenAIProviderProfileError(
      parsed.error.issues.map((issue) =>
        String(issue.path[0] ?? "provider_profile"),
      ),
    );
  }
  return parsed.data;
}

function createResponsesClient(
  profile: HardenedOpenAIProviderProfile,
  fetch: typeof globalThis.fetch,
  approvedURL: string,
) {
  return new OpenAI({
    apiKey: profile.apiKey,
    adminAPIKey: null,
    organization: profile.organization,
    project: profile.project,
    webhookSecret: null,
    baseURL: "https://api.openai.com/v1",
    timeout: profile.timeoutMs,
    maxRetries: 0,
    defaultHeaders: undefined,
    fetchOptions: { redirect: "manual" },
    fetch: createGuardedFetch(fetch, approvedURL),
    logLevel: "off",
    logger: silentLogger,
  });
}

function assertClientRequestId(clientRequestId: string) {
  if (!/^[\x20-\x7E]+$/.test(clientRequestId) || clientRequestId.length > 512) {
    throw new HardenedOpenAIProviderProfileError(["clientRequestId"]);
  }
}

function requestOptions(
  clientRequestId: string,
  profile: HardenedOpenAIProviderProfile,
  abortSignal?: AbortSignal,
) {
  return {
    headers: { "X-Client-Request-Id": clientRequestId },
    maxRetries: 0,
    timeout: profile.timeoutMs,
    ...(abortSignal ? { signal: abortSignal } : {}),
  };
}

function projectKeyDigest(profile: HardenedOpenAIProviderProfile) {
  return deriveOpenAIProjectKeyDigest({
    organizationId: profile.organization,
    projectId: profile.project,
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function createHardenedOpenAIResponsesBoundary(
  options: Readonly<{
    environment: EnvironmentSource;
    profile: HardenedOpenAIProviderProfile;
    fetch: typeof globalThis.fetch;
  }>,
): HardenedOpenAIResponsesBoundary {
  const profile = validateFactoryOptions(options);
  const responsesClient = createResponsesClient(
    profile,
    options.fetch,
    approvedResponsesURL,
  );
  const inputTokensClient = createResponsesClient(
    profile,
    options.fetch,
    approvedInputTokensURL,
  );

  return {
    version: "hardened_openai_responses_boundary.v1",
    sdkVersion: hardenedOpenAISDKVersion,
    credentialProfileKey: profile.credentialProfileKey,
    projectKeyDigest: deriveOpenAIProjectKeyDigest({
      organizationId: profile.organization,
      projectId: profile.project,
    }),
    async execute(request, executionOptions) {
      const clientRequestId = executionOptions.clientRequestId;
      assertClientRequestId(clientRequestId);
      const result = await responsesClient.responses
        .create(
          request,
          requestOptions(
            clientRequestId,
            profile,
            executionOptions.abortSignal,
          ),
        )
        .withResponse();
      return {
        data: result.data,
        response: result.response,
        requestId: result.request_id,
      };
    },
    async countInputTokens(request, executionOptions) {
      const clientRequestId = executionOptions.clientRequestId;
      assertClientRequestId(clientRequestId);
      const result = await inputTokensClient.responses.inputTokens
        .count(
          request,
          requestOptions(
            clientRequestId,
            profile,
            executionOptions.abortSignal,
          ),
        )
        .withResponse();
      return {
        data: result.data,
        response: result.response,
        requestId: result.request_id,
      };
    },
    [hardenedBoundaryBrand]: true,
  };
}

export function createHardenedOpenAIResponsesRawBoundary(
  options: Readonly<{
    environment: EnvironmentSource;
    profile: HardenedOpenAIProviderProfile;
    fetch: typeof globalThis.fetch;
  }>,
): HardenedOpenAIResponsesRawBoundary {
  const profile = validateFactoryOptions(options);
  const responsesClient = createResponsesClient(
    profile,
    options.fetch,
    approvedResponsesURL,
  );

  return {
    version: "hardened_openai_responses_raw_boundary.v1",
    sdkVersion: hardenedOpenAISDKVersion,
    credentialProfileKey: profile.credentialProfileKey,
    projectKeyDigest: projectKeyDigest(profile),
    async execute(request, executionOptions) {
      const clientRequestId = executionOptions.clientRequestId;
      assertClientRequestId(clientRequestId);
      const response = await responsesClient.responses
        .create(
          request,
          requestOptions(
            clientRequestId,
            profile,
            executionOptions.abortSignal,
          ),
        )
        .asResponse();

      if (!response.ok) {
        let errorPayload: unknown;
        try {
          errorPayload = await response.clone().json();
        } catch {
          errorPayload = undefined;
        }
        throw APIError.generate(
          response.status,
          isRecord(errorPayload) ? errorPayload : undefined,
          undefined,
          response.headers,
        );
      }

      let data: unknown = null;
      let bodyParseError = false;
      try {
        data = await response.json();
      } catch {
        bodyParseError = true;
      }
      return {
        data,
        response,
        requestId: validProviderRequestId(response.headers.get("x-request-id")),
        bodyParseError,
      };
    },
    [hardenedRawBoundaryBrand]: true,
  };
}

export function createHardenedOpenAIInputTokenCountBoundary(
  options: Readonly<{
    environment: EnvironmentSource;
    profile: HardenedOpenAIProviderProfile;
    fetch: typeof globalThis.fetch;
  }>,
): HardenedOpenAIInputTokenCountBoundary {
  const profile = validateFactoryOptions(options);
  const inputTokensClient = createResponsesClient(
    profile,
    options.fetch,
    approvedInputTokensURL,
  );

  return {
    version: "hardened_openai_input_token_count_boundary.v1",
    sdkVersion: hardenedOpenAISDKVersion,
    credentialProfileKey: profile.credentialProfileKey,
    projectKeyDigest: projectKeyDigest(profile),
    async countInputTokens(request, executionOptions) {
      const clientRequestId = executionOptions.clientRequestId;
      assertClientRequestId(clientRequestId);
      const result = await inputTokensClient.responses.inputTokens
        .count(
          request,
          requestOptions(
            clientRequestId,
            profile,
            executionOptions.abortSignal,
          ),
        )
        .withResponse();
      return {
        data: result.data,
        response: result.response,
        requestId: result.request_id,
      };
    },
    [hardenedInputTokenCountBoundaryBrand]: true,
  };
}
