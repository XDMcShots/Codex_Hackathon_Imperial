import type { ModelTokenUsage } from "@/server/ai/adapter/model-adapter";
import type { ActiveRuntimeBudgetProfile } from "@/server/runtime-budget/budget-profiles";

type Pricing = ActiveRuntimeBudgetProfile["model"]["pricing"];

function safeNonnegativeInteger(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error("Model usage must contain safe nonnegative integers.");
  }
  return value;
}

export function conservativeModelExposureNanoUsd(options: {
  serializedRequestBytes: number;
  maxOutputTokens: number;
  pricing: Pricing;
}): number {
  const serializedRequestBytes = safeNonnegativeInteger(
    options.serializedRequestBytes,
  );
  const maxOutputTokens = safeNonnegativeInteger(options.maxOutputTokens);
  const exposure =
    serializedRequestBytes * options.pricing.cacheWriteNanoUsdPerToken +
    maxOutputTokens * options.pricing.outputNanoUsdPerToken;

  if (!Number.isSafeInteger(exposure)) {
    throw new Error("Model exposure exceeds the supported integer range.");
  }
  return exposure;
}

export function completedModelCostNanoUsd(
  usage: ModelTokenUsage,
  pricing: Pricing,
): number {
  const inputTokens = safeNonnegativeInteger(usage.inputTokens);
  const cachedInputTokens = safeNonnegativeInteger(usage.cachedInputTokens);
  const cacheWriteTokens = safeNonnegativeInteger(usage.cacheWriteTokens);
  const outputTokens = safeNonnegativeInteger(usage.outputTokens);
  const pricedInputTokens = cachedInputTokens + cacheWriteTokens;

  if (pricedInputTokens > inputTokens) {
    throw new Error("Model input token classes exceed total input tokens.");
  }

  const cost =
    (inputTokens - pricedInputTokens) * pricing.uncachedInputNanoUsdPerToken +
    cachedInputTokens * pricing.cachedInputNanoUsdPerToken +
    cacheWriteTokens * pricing.cacheWriteNanoUsdPerToken +
    outputTokens * pricing.outputNanoUsdPerToken;

  if (!Number.isSafeInteger(cost)) {
    throw new Error("Model cost exceeds the supported integer range.");
  }
  return cost;
}
