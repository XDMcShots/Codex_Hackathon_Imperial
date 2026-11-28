import { describe, expect, it } from "vitest";

import {
  ApplicationError,
  toApplicationError,
} from "@/shared/contracts/application-error";

describe("toApplicationError", () => {
  it("preserves a known stable application error", () => {
    const error = new ApplicationError("forbidden");

    expect(toApplicationError(error)).toBe(error);
    expect(error.message).toBe("This action is not available.");
    expect(error.httpStatus).toBe(403);
    expect(error).toMatchObject({
      recoveryContractVersion: "provider_recovery.v1",
      recoveryScope: "application",
      recoveryDisposition: "none",
      mayCauseAdditionalProviderExposure: false,
    });
  });

  it("maps an unknown failure to a stable non-revealing envelope error", () => {
    const cause = new Error("database password must not escape");
    const error = toApplicationError(cause);

    expect(error.code).toBe("internal_failure");
    expect(error.message).toBe("The request could not be completed.");
    expect(error.message).not.toContain("password");
    expect(error.cause).toBe(cause);
  });

  it("maps an oversized request to the stable transport boundary", () => {
    const error = new ApplicationError("request_too_large");

    expect(error.message).toBe("This request is too large.");
    expect(error.httpStatus).toBe(413);
    expect(error.retryable).toBe(false);
  });

  it("keeps model-budget denial distinct from a provider failure", () => {
    const error = new ApplicationError("model_budget_exhausted");

    expect(error.message).toBe(
      "AI support has reached its current usage limit. You can continue without it.",
    );
    expect(error.httpStatus).toBe(429);
    expect(error.retryable).toBe(true);
  });

  it("[EMO-CTX-PROVIDER-062] keeps delivery unknown neutral and non-retryable by default", () => {
    const error = new ApplicationError("delivery_unknown");

    expect(error).toMatchObject({
      code: "delivery_unknown",
      httpStatus: 503,
      retryable: false,
      recoveryScope: "application",
      recoveryDisposition: "none",
      mayCauseAdditionalProviderExposure: false,
    });
    expect(error.message).not.toMatch(/retry|provider|token|cost|request id/i);
  });
});
