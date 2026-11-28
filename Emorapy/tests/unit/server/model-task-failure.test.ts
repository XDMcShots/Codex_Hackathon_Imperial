import { describe, expect, it } from "vitest";

import {
  applicationErrorForModelTaskFailure,
  isRetryableModelTaskFailure,
} from "@/server/ai/contracts/model-task-failure";
import { applicationErrorForInterventionFailure } from "@/server/domain/room/shared-intervention-service";
import { errorResponse } from "@/server/http/api-envelope";

describe("model task failure policy", () => {
  it("stores unsupported enforced input as non-retryable while preserving the model-unavailable API", () => {
    expect(
      applicationErrorForModelTaskFailure(
        "model_input_vnext_enforced_unsupported",
      ),
    ).toMatchObject({
      code: "model_unavailable",
      httpStatus: 503,
      retryable: true,
    });
    expect(
      isRetryableModelTaskFailure("model_input_vnext_enforced_unsupported"),
    ).toBe(false);
  });

  it("preserves a distinct retryable model-budget denial", () => {
    const error = applicationErrorForModelTaskFailure("model_budget_exhausted");

    expect(error).toMatchObject({
      code: "model_budget_exhausted",
      httpStatus: 429,
      retryable: true,
    });
    expect(isRetryableModelTaskFailure("model_budget_exhausted")).toBe(true);
  });

  it("keeps an already-reserved invocation retryable without calling it a provider failure", () => {
    expect(
      applicationErrorForModelTaskFailure("model_invocation_already_reserved"),
    ).toMatchObject({
      code: "retryable_failure",
      httpStatus: 503,
      retryable: true,
    });
    expect(
      isRetryableModelTaskFailure("model_invocation_already_reserved"),
    ).toBe(true);
    expect(isRetryableModelTaskFailure("max_output_tokens")).toBe(true);
  });

  it("propagates the shared direct-Mention budget denial without changing safety semantics", () => {
    expect(
      applicationErrorForInterventionFailure("model_budget_exhausted"),
    ).toMatchObject({
      code: "model_budget_exhausted",
      httpStatus: 429,
      retryable: true,
    });
    expect(
      applicationErrorForInterventionFailure("safety_signal"),
    ).toMatchObject({
      code: "safety_hold",
      retryable: false,
    });
  });

  it("reports a Shared output-token limit without granting recovery authority", async () => {
    const error = applicationErrorForInterventionFailure("max_output_tokens");
    const response = errorResponse(error, "fictional-request");
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      error: {
        code: "model_unavailable",
        recoveryScope: "application",
        recoveryDisposition: "none",
        mayCauseAdditionalProviderExposure: false,
      },
    });
    expect(
      applicationErrorForInterventionFailure("invalid_output_schema"),
    ).toMatchObject({
      code: "invalid_model_output",
      httpStatus: 502,
    });
  });

  it("separates pre-exposure Relationship-context unavailability from ambiguous delivery", () => {
    expect(
      applicationErrorForModelTaskFailure("relationship_context_unavailable"),
    ).toMatchObject({
      code: "model_unavailable",
      httpStatus: 503,
      retryable: true,
    });
    expect(
      isRetryableModelTaskFailure("relationship_context_unavailable"),
    ).toBe(false);

    expect(
      applicationErrorForModelTaskFailure("delivery_unknown"),
    ).toMatchObject({
      code: "delivery_unknown",
      retryable: false,
    });
    expect(isRetryableModelTaskFailure("delivery_unknown")).toBe(false);
  });

  it("maps a recovered unavailable runtime candidate without enabling same-source retry", () => {
    expect(
      applicationErrorForModelTaskFailure("runtime_candidate_unavailable"),
    ).toMatchObject({
      code: "model_unavailable",
      httpStatus: 503,
    });
    expect(isRetryableModelTaskFailure("runtime_candidate_unavailable")).toBe(
      false,
    );
  });

  it("maps an interrupted runtime without enabling same-source retry", () => {
    expect(
      applicationErrorForModelTaskFailure("runtime_interrupted"),
    ).toMatchObject({
      code: "model_unavailable",
      httpStatus: 503,
    });
    expect(isRetryableModelTaskFailure("runtime_interrupted")).toBe(false);
  });

  it("maps a generation stopped before dispatch without enabling same-source retry", () => {
    expect(
      applicationErrorForModelTaskFailure("runtime_not_dispatched"),
    ).toMatchObject({
      code: "model_unavailable",
      httpStatus: 503,
    });
    expect(isRetryableModelTaskFailure("runtime_not_dispatched")).toBe(false);
  });

  it("does not offer retry for revoked, stale, canary, unknown, or absent failures", () => {
    for (const failureKind of [
      "context_revoked",
      "authority_changed",
      "hidden_content_canary",
      "unknown_failure",
      null,
    ]) {
      expect(isRetryableModelTaskFailure(failureKind)).toBe(false);
    }
  });
});
