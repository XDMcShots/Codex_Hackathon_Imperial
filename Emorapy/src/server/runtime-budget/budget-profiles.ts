export const runtimeBudgetProfileIds = [
  "disabled",
  "standalone_alpha_v1",
  "public_launch_v1",
] as const;

export type RuntimeBudgetProfileId = (typeof runtimeBudgetProfileIds)[number];

export type ActiveRuntimeBudgetProfile = Readonly<{
  id: Exclude<RuntimeBudgetProfileId, "disabled">;
  authenticatedApi: Readonly<{
    actor: Readonly<{ refillPerMinute: number; burst: number }>;
    environment: Readonly<{ refillPerMinute: number; burst: number }>;
  }>;
  model: Readonly<{
    scope: Readonly<{ perUtcHour: number; perUtcDay: number }>;
    environment: Readonly<{
      perUtcHour: number;
      perUtcDay: number;
      nanoUsdPerUtcDay: number | null;
    }>;
    pricing: Readonly<{
      uncachedInputNanoUsdPerToken: number;
      cachedInputNanoUsdPerToken: number;
      cacheWriteNanoUsdPerToken: number;
      outputNanoUsdPerToken: number;
    }>;
  }>;
  eventStreams: Readonly<{
    perActor: number;
    perRoom: number;
    leaseTtlMs: number;
    renewalIntervalMs: number;
  }>;
}>;

export const standaloneAlphaV1BudgetProfile = {
  id: "standalone_alpha_v1",
  authenticatedApi: {
    actor: { refillPerMinute: 120, burst: 30 },
    environment: { refillPerMinute: 600, burst: 120 },
  },
  model: {
    scope: { perUtcHour: 20, perUtcDay: 60 },
    environment: {
      perUtcHour: 60,
      perUtcDay: 120,
      nanoUsdPerUtcDay: 5_000_000_000,
    },
    pricing: {
      uncachedInputNanoUsdPerToken: 5_000,
      cachedInputNanoUsdPerToken: 500,
      cacheWriteNanoUsdPerToken: 6_250,
      outputNanoUsdPerToken: 30_000,
    },
  },
  eventStreams: {
    perActor: 2,
    perRoom: 4,
    leaseTtlMs: 45_000,
    renewalIntervalMs: 15_000,
  },
} as const satisfies ActiveRuntimeBudgetProfile;

export function resolveRuntimeBudgetProfile(
  profileId: RuntimeBudgetProfileId,
): ActiveRuntimeBudgetProfile | null {
  return profileId === "public_launch_v1"
    ? publicLaunchV1BudgetProfile
    : profileId === "standalone_alpha_v1"
      ? standaloneAlphaV1BudgetProfile
      : null;
}

// Owner-approved uncapped daily spend, without disabling request/stream guards.
export const publicLaunchV1BudgetProfile = {
  ...standaloneAlphaV1BudgetProfile,
  id: "public_launch_v1",
  model: {
    ...standaloneAlphaV1BudgetProfile.model,
    environment: {
      ...standaloneAlphaV1BudgetProfile.model.environment,
      nanoUsdPerUtcDay: null,
    },
  },
} as const satisfies ActiveRuntimeBudgetProfile;
