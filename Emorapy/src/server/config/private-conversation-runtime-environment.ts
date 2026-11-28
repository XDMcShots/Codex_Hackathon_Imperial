import { z } from "zod";

import { EnvironmentConfigurationError } from "@/server/config/environment";

type EnvironmentSource = Readonly<Record<string, string | undefined>>;

const identifierSchema = z
  .string()
  .min(1)
  .max(128)
  .refine((value) => value.trim() === value && value.length > 0);
const positiveSafeIntegerSchema = z
  .number()
  .int()
  .positive()
  .refine(Number.isSafeInteger);
const positiveSafeMemorySourceRowsSchema = positiveSafeIntegerSchema.refine(
  (value) => Number.isSafeInteger(value + 1),
);
const nonnegativeSafeIntegerSchema = z
  .number()
  .int()
  .nonnegative()
  .refine(Number.isSafeInteger);

const capacitySchema = z
  .object({
    window: positiveSafeIntegerSchema,
    maxInputTokens: positiveSafeIntegerSchema,
    compactionTriggerTokens: positiveSafeIntegerSchema,
    safetyMargin: nonnegativeSafeIntegerSchema,
  })
  .strict();

const deploymentPolicySchema = z
  .object({
    schemaVersion: z.literal("ecr_personal_deployment/3"),
    revision: identifierSchema,
    expectedPrivateModel: z.enum(["gpt-5.6-luna", "gpt-5.6-sol"]),
    allowedReturnedModels: z
      .array(identifierSchema)
      .min(1)
      .superRefine((models, context) => {
        for (let index = 1; index < models.length; index += 1) {
          const previous = models[index - 1];
          const current = models[index];
          if (
            previous === undefined ||
            current === undefined ||
            previous >= current
          ) {
            context.addIssue({
              code: "custom",
              path: [index],
              message: "Returned models must be unique and sorted.",
            });
          }
        }
      }),
    reply: z
      .object({
        maxOutputTokens: positiveSafeIntegerSchema,
        capacity: capacitySchema,
      })
      .strict(),
    summary: z
      .object({
        maxOutputTokens: positiveSafeIntegerSchema,
        capacity: capacitySchema,
      })
      .strict(),
    retention: z
      .object({
        reserveTokens: positiveSafeIntegerSchema,
        keepRecentTokens: nonnegativeSafeIntegerSchema,
      })
      .strict(),
    maxCompactionPasses: positiveSafeIntegerSchema,
    maxProviderAttempts: positiveSafeIntegerSchema,
    leaseDurationMs: positiveSafeIntegerSchema,
    sourceContentReadBatchSize: positiveSafeIntegerSchema,
    maxMemorySourceRows: positiveSafeMemorySourceRowsSchema,
    tools: z
      .object({
        limits: z
          .object({
            scanPageSources: positiveSafeIntegerSchema,
            maxSearchResults: positiveSafeIntegerSchema,
            excerptCodePoints: positiveSafeIntegerSchema,
            readPageCodePoints: positiveSafeIntegerSchema,
            maxQueryCodePoints: positiveSafeIntegerSchema,
            maxCursorBytes: positiveSafeIntegerSchema,
          })
          .strict(),
        maxToolCalls: positiveSafeIntegerSchema,
      })
      .strict(),
    costExposure: z
      .object({
        revision: identifierSchema,
        inputNanoUsdCeilingPerToken: positiveSafeIntegerSchema,
        outputNanoUsdCeilingPerToken: positiveSafeIntegerSchema,
      })
      .strict(),
  })
  .strict()
  .superRefine((policy, context) => {
    const { reply, summary } = policy;
    if (policy.maxProviderAttempts < 3) {
      context.addIssue({
        code: "custom",
        path: ["maxProviderAttempts"],
        message: "The run must permit a summary phase and final reply.",
      });
    }
    if (policy.leaseDurationMs < 1_000 || policy.leaseDurationMs > 300_000) {
      context.addIssue({
        code: "custom",
        path: ["leaseDurationMs"],
        message: "Lease duration is outside the supported range.",
      });
    }

    for (const [name, model] of [
      ["reply", reply],
      ["summary", summary],
    ] as const) {
      const { capacity } = model;
      const reserved =
        BigInt(capacity.maxInputTokens) +
        BigInt(model.maxOutputTokens) +
        BigInt(capacity.safetyMargin);
      const available =
        BigInt(capacity.window) -
        BigInt(model.maxOutputTokens) -
        BigInt(capacity.safetyMargin);
      if (
        capacity.compactionTriggerTokens > capacity.maxInputTokens ||
        reserved > BigInt(capacity.window) ||
        BigInt(capacity.compactionTriggerTokens) > available
      ) {
        context.addIssue({
          code: "custom",
          path: [name, "capacity"],
          message: "Capacity values do not fit the declared model window.",
        });
      }
    }

    const minimumWindow = Math.min(
      reply.capacity.window,
      summary.capacity.window,
    );
    if (
      policy.retention.reserveTokens < 2 ||
      policy.retention.reserveTokens >= minimumWindow ||
      policy.retention.keepRecentTokens >
        minimumWindow - policy.retention.reserveTokens
    ) {
      context.addIssue({
        code: "custom",
        path: ["retention"],
        message: "Retention values do not fit both model windows.",
      });
    }
  });

export type PrivateConversationRuntimeDeploymentPolicy = z.infer<
  typeof deploymentPolicySchema
>;

export type PrivateConversationRuntimeEnvironment = Readonly<
  | { mode: "legacy" }
  | {
      mode: "ecr_v1";
      policy: PrivateConversationRuntimeDeploymentPolicy;
      modelRequestCountPolicy?: "uncapped";
    }
>;

function freezeValue<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const nested of Object.values(value as Record<string, unknown>)) {
      freezeValue(nested);
    }
    Object.freeze(value);
  }
  return value;
}

export function parsePrivateConversationRuntimeEnvironment(
  source: EnvironmentSource,
): PrivateConversationRuntimeEnvironment {
  const mode = source.PRIVATE_CONVERSATION_RUNTIME_MODE ?? "legacy";
  const setting = "FEELING_GOOD_PERSONAL_MODEL_REQUEST_COUNT_POLICY";
  const modelRequestCountPolicy = source[setting] ?? "profile";
  if (
    modelRequestCountPolicy !== "profile" &&
    (modelRequestCountPolicy !== "uncapped" ||
      source.APP_ENV !== "production" ||
      source.AUTH_PROVIDER !== "clerk" ||
      mode !== "ecr_v1")
  ) {
    throw new EnvironmentConfigurationError([setting]);
  }
  if (mode === "legacy") return Object.freeze({ mode: "legacy" });
  if (mode !== "ecr_v1") {
    throw new EnvironmentConfigurationError([
      "PRIVATE_CONVERSATION_RUNTIME_MODE",
    ]);
  }

  let value: unknown;
  try {
    value = JSON.parse(source.PRIVATE_CONVERSATION_RUNTIME_POLICY_JSON ?? "");
  } catch {
    throw new EnvironmentConfigurationError([
      "PRIVATE_CONVERSATION_RUNTIME_POLICY_JSON",
    ]);
  }

  const parsed = deploymentPolicySchema.safeParse(value);
  if (!parsed.success) {
    throw new EnvironmentConfigurationError([
      "PRIVATE_CONVERSATION_RUNTIME_POLICY_JSON",
    ]);
  }

  return freezeValue({
    mode: "ecr_v1" as const,
    policy: parsed.data,
    ...(modelRequestCountPolicy === "uncapped"
      ? { modelRequestCountPolicy }
      : {}),
  });
}
