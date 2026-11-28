import { describe, expect, it } from "vitest";

import { standaloneAlphaV1BudgetProfile } from "@/server/runtime-budget/budget-profiles";
import {
  completedModelCostNanoUsd,
  conservativeModelExposureNanoUsd,
} from "@/server/runtime-budget/model-pricing";

const pricing = standaloneAlphaV1BudgetProfile.model.pricing;

describe("standalone_alpha_v1 model pricing", () => {
  it("reserves serialized input at the conservative cache-write rate", () => {
    expect(
      conservativeModelExposureNanoUsd({
        serializedRequestBytes: 1_000,
        maxOutputTokens: 100,
        pricing,
      }),
    ).toBe(9_250_000);
  });

  it("settles completed usage by exact token class without double counting reasoning", () => {
    expect(
      completedModelCostNanoUsd(
        {
          inputTokens: 1_000,
          cachedInputTokens: 200,
          cacheWriteTokens: 100,
          outputTokens: 50,
          reasoningTokens: 25,
          totalTokens: 1_050,
        },
        pricing,
      ),
    ).toBe(5_725_000);
  });

  it("rejects inconsistent or unsafe usage instead of undercounting", () => {
    expect(() =>
      completedModelCostNanoUsd(
        {
          inputTokens: 10,
          cachedInputTokens: 8,
          cacheWriteTokens: 3,
          outputTokens: 0,
          reasoningTokens: 0,
          totalTokens: 10,
        },
        pricing,
      ),
    ).toThrow();
  });
});
