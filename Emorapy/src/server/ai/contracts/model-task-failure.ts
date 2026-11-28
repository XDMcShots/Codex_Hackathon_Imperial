import { ApplicationError } from "@/shared/contracts/application-error";

export type ModelTaskFailureKind =
  | "model_input_vnext_enforced_unsupported"
  | "invalid_request"
  | "provider_error"
  | "provider_setup_unavailable"
  | "provider_attempt_terminal"
  | "provider_refusal"
  | "provider_incomplete"
  | "max_output_tokens"
  | "timeout"
  | "rate_limited"
  | "model_budget_exhausted"
  | "model_invocation_already_reserved"
  | "invalid_output_schema"
  | "wrong_provenance"
  | "unauthorized_action"
  | "claim_authority_violation"
  | "private_source_anchor_invalid"
  | "effect_authority_violation"
  | "intervention_authority_violation"
  | "learning_effect_authority_violation"
  | "hidden_content_canary"
  | "authority_changed"
  | "context_revoked"
  | "relationship_context_unavailable"
  | "runtime_candidate_unavailable"
  | "runtime_interrupted"
  | "runtime_not_dispatched"
  | "delivery_unknown";

const retryableFailureKinds = new Set<ModelTaskFailureKind>([
  "provider_error",
  "provider_setup_unavailable",
  "provider_refusal",
  "max_output_tokens",
  "timeout",
  "rate_limited",
  "model_budget_exhausted",
  "model_invocation_already_reserved",
  "invalid_output_schema",
  "wrong_provenance",
  "unauthorized_action",
  "claim_authority_violation",
  "effect_authority_violation",
  "intervention_authority_violation",
  "learning_effect_authority_violation",
]);

export function isRetryableModelTaskFailure(
  failureKind: string | null,
): boolean {
  return retryableFailureKinds.has(failureKind as ModelTaskFailureKind);
}

export function applicationErrorForModelTaskFailure(
  failureKind: string,
): ApplicationError {
  switch (failureKind) {
    case "model_input_vnext_enforced_unsupported":
    case "provider_refusal":
    case "provider_error":
    case "provider_setup_unavailable":
    case "provider_attempt_terminal":
    case "relationship_context_unavailable":
    case "runtime_candidate_unavailable":
    case "runtime_interrupted":
    case "runtime_not_dispatched":
      return new ApplicationError("model_unavailable");
    case "timeout":
    case "authority_changed":
    case "model_invocation_already_reserved":
      return new ApplicationError("retryable_failure");
    case "rate_limited":
      return new ApplicationError("rate_limited");
    case "model_budget_exhausted":
      return new ApplicationError("model_budget_exhausted");
    case "context_revoked":
      return new ApplicationError("forbidden");
    case "delivery_unknown":
      return new ApplicationError("delivery_unknown");
    default:
      return new ApplicationError("invalid_model_output");
  }
}
