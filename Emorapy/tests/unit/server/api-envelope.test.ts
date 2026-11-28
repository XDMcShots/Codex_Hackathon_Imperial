import { describe, expect, it } from "vitest";

import { errorResponse } from "@/server/http/api-envelope";
import { ApplicationError } from "@/shared/contracts/application-error";

describe("API error envelope", () => {
  it("[EMO-CTX-PROVIDER-067] exposes the versioned non-authorizing legacy recovery default", async () => {
    const response = errorResponse(
      new ApplicationError("model_unavailable"),
      "request-reference",
    );

    expect(await response.json()).toEqual({
      error: {
        code: "model_unavailable",
        message: "AI support is unavailable. You can continue without it.",
        retryable: true,
        recoveryContractVersion: "provider_recovery.v1",
        recoveryScope: "application",
        recoveryDisposition: "none",
        mayCauseAdditionalProviderExposure: false,
        requestId: "request-reference",
      },
    });
  });

  it("[EMO-SEC-002-API-007] marks unauthenticated responses as non-cacheable JSON", async () => {
    const response = errorResponse(
      new ApplicationError("unauthenticated"),
      "request-reference",
    );

    expect(response.status).toBe(401);
    expect(response.headers.get("content-type")).toBe("application/json");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("location")).toBeNull();
    expect(await response.json()).toEqual({
      error: {
        code: "unauthenticated",
        message: "Sign in to continue.",
        retryable: false,
        recoveryContractVersion: "provider_recovery.v1",
        recoveryScope: "application",
        recoveryDisposition: "none",
        mayCauseAdditionalProviderExposure: false,
        requestId: "request-reference",
      },
    });
  });
});
