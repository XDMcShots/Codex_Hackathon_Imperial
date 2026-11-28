import { z } from "zod";

import { EnvironmentConfigurationError } from "@/server/config/environment";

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
    schemaVersion: z.literal("ecr_shared_deployment/1"),
    revision: identifierSchema,
    expectedSharedModel: z.literal("gpt-5.6-sol"),
    sharedSpeakerProjection: z.literal("room_participant_v1").optional(),
    sharedCaseBriefProjection: z
      .literal("case_brief_room_participants_v1")
      .optional(),
    sharedCaseMemoryProjection: z
      .literal("case_approved_perspectives_v1")
      .optional(),
    sharedRelationshipSupportProjection: z
      .enum(["approved_style_v1", "fixed_preferences_v1"])
      .optional(),
    historySearchGuidance: z.literal("literal_lookup_v1").optional(),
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
    if (
      (policy.sharedCaseBriefProjection !== undefined ||
        policy.sharedCaseMemoryProjection !== undefined ||
        policy.sharedRelationshipSupportProjection !== undefined) &&
      policy.sharedSpeakerProjection !== "room_participant_v1"
    ) {
      context.addIssue({
        code: "custom",
        path: ["sharedSpeakerProjection"],
        message:
          "Shared projections require Room participant speaker projection.",
      });
    }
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
      ["reply", policy.reply],
      ["summary", policy.summary],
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
      policy.reply.capacity.window,
      policy.summary.capacity.window,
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

export type SharedConversationRuntimeDeploymentPolicy = Readonly<
  z.infer<typeof deploymentPolicySchema>
>;

export function parseSharedConversationRuntimeDeploymentPolicy(
  value: unknown,
): SharedConversationRuntimeDeploymentPolicy {
  const parsed = deploymentPolicySchema.safeParse(value);
  if (!parsed.success) {
    throw new EnvironmentConfigurationError([
      "SHARED_CONVERSATION_RUNTIME_POLICY",
    ]);
  }
  return deepFreeze(parsed.data);
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const nested of Object.values(value as Record<string, unknown>)) {
      deepFreeze(nested);
    }
    Object.freeze(value);
  }
  return value;
}
