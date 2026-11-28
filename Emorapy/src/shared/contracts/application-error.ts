export const applicationErrorCodes = [
  "unauthenticated",
  "forbidden",
  "not_found",
  "invalid_request",
  "request_too_large",
  "invalid_transition",
  "conflict",
  "stale_version",
  "consent_required",
  "neutral_topic_required",
  "charter_required",
  "case_closed",
  "safety_hold",
  "relationship_paused",
  "relationship_unlinked",
  "expired",
  "duplicate_mismatch",
  "rate_limited",
  "model_budget_exhausted",
  "model_unavailable",
  "model_output_limit",
  "invalid_model_output",
  "delivery_unknown",
  "retryable_failure",
  "internal_failure",
] as const;

export type ApplicationErrorCode = (typeof applicationErrorCodes)[number];

export const providerRecoveryContractVersion = "provider_recovery.v1" as const;

export const providerRecoveryScopes = [
  "application",
  "attempt",
  "parent_run",
] as const;

export type ProviderRecoveryScope = (typeof providerRecoveryScopes)[number];

export const providerRecoveryDispositions = [
  "none",
  "receipt_replay_only",
  "new_generation_same_trigger",
  "new_trigger_required",
] as const;

export type ProviderRecoveryDisposition =
  (typeof providerRecoveryDispositions)[number];

type ErrorDescriptor = Readonly<{
  publicMessage: string;
  httpStatus: number;
  retryable: boolean;
}>;

const applicationErrorCatalog = {
  unauthenticated: {
    publicMessage: "Sign in to continue.",
    httpStatus: 401,
    retryable: false,
  },
  forbidden: {
    publicMessage: "This action is not available.",
    httpStatus: 403,
    retryable: false,
  },
  not_found: {
    publicMessage: "The requested item was not found.",
    httpStatus: 404,
    retryable: false,
  },
  invalid_request: {
    publicMessage: "Review the request and try again.",
    httpStatus: 400,
    retryable: false,
  },
  request_too_large: {
    publicMessage: "This request is too large.",
    httpStatus: 413,
    retryable: false,
  },
  invalid_transition: {
    publicMessage: "This action is not available in the current state.",
    httpStatus: 409,
    retryable: false,
  },
  conflict: {
    publicMessage: "This action conflicts with the current state.",
    httpStatus: 409,
    retryable: false,
  },
  stale_version: {
    publicMessage: "This item changed. Refresh it before continuing.",
    httpStatus: 409,
    retryable: false,
  },
  consent_required: {
    publicMessage: "Review the current consent request before continuing.",
    httpStatus: 409,
    retryable: false,
  },
  neutral_topic_required: {
    publicMessage:
      "Choose a recipient-safe topic before reviewing or sending this invitation.",
    httpStatus: 409,
    retryable: false,
  },
  charter_required: {
    publicMessage: "The current AI mode does not allow this action.",
    httpStatus: 409,
    retryable: false,
  },
  case_closed: {
    publicMessage: "This case is closed. Review its closure record instead.",
    httpStatus: 410,
    retryable: false,
  },
  safety_hold: {
    publicMessage: "This shared action is paused.",
    httpStatus: 423,
    retryable: false,
  },
  relationship_paused: {
    publicMessage: "Shared activity is currently paused.",
    httpStatus: 423,
    retryable: false,
  },
  relationship_unlinked: {
    publicMessage: "This relationship is no longer active.",
    httpStatus: 410,
    retryable: false,
  },
  expired: {
    publicMessage: "This item has expired.",
    httpStatus: 410,
    retryable: false,
  },
  duplicate_mismatch: {
    publicMessage: "This request key was already used for another action.",
    httpStatus: 409,
    retryable: false,
  },
  rate_limited: {
    publicMessage: "Too many requests. Try again later.",
    httpStatus: 429,
    retryable: true,
  },
  model_budget_exhausted: {
    publicMessage:
      "AI support has reached its current usage limit. You can continue without it.",
    httpStatus: 429,
    retryable: true,
  },
  model_unavailable: {
    publicMessage: "AI support is unavailable. You can continue without it.",
    httpStatus: 503,
    retryable: true,
  },
  model_output_limit: {
    publicMessage:
      "AI could not finish this draft. Your conversation and agreement inputs are safe. Try again or write the proposal yourselves.",
    httpStatus: 503,
    retryable: true,
  },
  invalid_model_output: {
    publicMessage: "The AI response was withheld. Try again if you wish.",
    httpStatus: 502,
    retryable: true,
  },
  delivery_unknown: {
    publicMessage:
      "AI processing could not be confirmed. No AI result was added to the conversation.",
    httpStatus: 503,
    retryable: false,
  },
  retryable_failure: {
    publicMessage: "The request did not complete. Try again.",
    httpStatus: 503,
    retryable: true,
  },
  internal_failure: {
    publicMessage: "The request could not be completed.",
    httpStatus: 500,
    retryable: false,
  },
} as const satisfies Record<ApplicationErrorCode, ErrorDescriptor>;

export class ApplicationError extends Error {
  readonly code: ApplicationErrorCode;
  readonly httpStatus: number;
  readonly retryable: boolean;
  readonly recoveryContractVersion: typeof providerRecoveryContractVersion;
  readonly recoveryScope: ProviderRecoveryScope;
  readonly recoveryDisposition: ProviderRecoveryDisposition;
  readonly mayCauseAdditionalProviderExposure: boolean;
  readonly currentVersion: number | undefined;
  readonly currentState: string | undefined;
  readonly availableActions: readonly string[] | undefined;

  constructor(
    code: ApplicationErrorCode,
    options: Readonly<{
      cause?: unknown;
      currentVersion?: number;
      currentState?: string;
      availableActions?: readonly string[];
    }> = {},
  ) {
    const descriptor = applicationErrorCatalog[code];

    super(descriptor.publicMessage, { cause: options.cause });
    this.name = "ApplicationError";
    this.code = code;
    this.httpStatus = descriptor.httpStatus;
    this.retryable = descriptor.retryable;
    this.recoveryContractVersion = providerRecoveryContractVersion;
    this.recoveryScope = "application";
    this.recoveryDisposition = "none";
    this.mayCauseAdditionalProviderExposure = false;
    this.currentVersion = options.currentVersion;
    this.currentState = options.currentState;
    this.availableActions = options.availableActions;
  }
}

export function toApplicationError(error: unknown): ApplicationError {
  if (error instanceof ApplicationError) {
    return error;
  }

  return new ApplicationError("internal_failure", { cause: error });
}
