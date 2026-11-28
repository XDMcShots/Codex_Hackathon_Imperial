import { z } from "zod";

import { contentFreeCanonicalDigest } from "@/server/ai/provider-control/provider-execution-profile";

export const providerBatchReconciliationProfileVersion =
  "provider_batch_reconciliation_profile.v1" as const;
export const providerBatchManifestVersion =
  "provider_batch_manifest.v1" as const;
export const providerBatchEvidenceVersion =
  "provider_batch_evidence.v1" as const;

export const providerBatchEndpointClasses = [
  "batches_create",
  "batches_retrieve",
  "batches_cancel",
] as const;
export type ProviderBatchEndpointClass =
  (typeof providerBatchEndpointClasses)[number];

export const providerBatchStatuses = [
  "validating",
  "failed",
  "in_progress",
  "finalizing",
  "completed",
  "expired",
  "cancelling",
  "cancelled",
] as const;
export type ProviderBatchStatus = (typeof providerBatchStatuses)[number];

const digestSchema = z.string().regex(/^[a-f0-9]{64}$/);
const contentSafeCodeSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9]+(?:_[a-z0-9]+)*$/);
const providerValueSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);
const safePositiveInteger = z
  .number()
  .int()
  .min(1)
  .max(Number.MAX_SAFE_INTEGER);
const safeNonnegativeInteger = z
  .number()
  .int()
  .min(0)
  .max(Number.MAX_SAFE_INTEGER);

const providerBatchReconciliationProfileSchema = z
  .object({
    version: z.literal(providerBatchReconciliationProfileVersion),
    credentialProfileKey: contentSafeCodeSchema,
    projectKeyDigest: digestSchema,
    endpoint: z.literal("/v1/responses"),
    completionWindow: z.literal("24h"),
    outputExpiresAfter: z
      .object({ anchor: z.literal("created_at"), seconds: z.literal(259_200) })
      .strict(),
    maximumRequests: z.literal(50_000),
    maximumInputFileBytes: z.literal(209_715_200),
    customIdAuthority: z.literal("sorted_unique_content_free"),
    resultJoin: z.literal("custom_id_not_file_order"),
    terminalPartition: z.literal(
      "output_error_or_derived_blocked_exactly_once",
    ),
    dataAuthority: z.literal("repository_owned_fictional_only"),
    durableContent: z.literal("identities_digests_counts_and_categories_only"),
    deliveryUnknown: z.literal("terminal_no_automatic_replay"),
  })
  .strict();

export type ProviderBatchReconciliationProfile = z.infer<
  typeof providerBatchReconciliationProfileSchema
>;

export const frozenProviderBatchReconciliationProfile =
  providerBatchReconciliationProfileSchema.parse({
    version: providerBatchReconciliationProfileVersion,
    credentialProfileKey: "openai_primary_v1",
    projectKeyDigest:
      "9e86ac9f30a76c6aa7ec85b731cf4fde7b69cb45ba6da1484a55bf0f3d3e7c0a",
    endpoint: "/v1/responses",
    completionWindow: "24h",
    outputExpiresAfter: { anchor: "created_at", seconds: 259_200 },
    maximumRequests: 50_000,
    maximumInputFileBytes: 209_715_200,
    customIdAuthority: "sorted_unique_content_free",
    resultJoin: "custom_id_not_file_order",
    terminalPartition: "output_error_or_derived_blocked_exactly_once",
    dataAuthority: "repository_owned_fictional_only",
    durableContent: "identities_digests_counts_and_categories_only",
    deliveryUnknown: "terminal_no_automatic_replay",
  });

export const providerBatchReconciliationProfileDigest =
  contentFreeCanonicalDigest(
    "emorapy.provider_batch_reconciliation_profile.v1",
    frozenProviderBatchReconciliationProfile,
  );

export function freezeProviderBatchReconciliationProfile(
  rawProfile: ProviderBatchReconciliationProfile,
) {
  const profile = providerBatchReconciliationProfileSchema.parse(rawProfile);
  return {
    profile,
    digest: contentFreeCanonicalDigest(
      "emorapy.provider_batch_reconciliation_profile.v1",
      profile,
    ),
  } as const;
}

const providerBatchManifestSchema = z
  .object({
    version: z.literal(providerBatchManifestVersion),
    providerExecutionProfileDigest: digestSchema,
    modelMappingDigest: digestSchema,
    requestedModel: providerValueSchema,
    endpoint: z.literal("/v1/responses"),
    completionWindow: z.literal("24h"),
    outputExpiresAfter: z
      .object({ anchor: z.literal("created_at"), seconds: z.literal(259_200) })
      .strict(),
    inputArtifactDigest: digestSchema,
    candidateManifestDigest: digestSchema,
    waveDigest: digestSchema,
    customIds: z
      .array(contentSafeCodeSchema)
      .min(1)
      .max(frozenProviderBatchReconciliationProfile.maximumRequests),
    budget: z
      .object({
        worstCaseInputTokens: safeNonnegativeInteger,
        worstCaseOutputTokens: safeNonnegativeInteger,
        worstCaseNanoUsd: safePositiveInteger,
      })
      .strict(),
  })
  .strict()
  .superRefine((manifest, context) => {
    const sorted = [...manifest.customIds].sort();
    if (
      new Set(sorted).size !== sorted.length ||
      sorted.some((value, index) => value !== manifest.customIds[index])
    ) {
      context.addIssue({
        code: "custom",
        message: "Batch custom IDs must be unique and sorted.",
      });
    }
  });

export type ProviderBatchManifestInput = z.input<
  typeof providerBatchManifestSchema
>;
export type ProviderBatchManifest = z.output<
  typeof providerBatchManifestSchema
>;

export function freezeProviderBatchManifest(
  rawManifest: ProviderBatchManifestInput,
) {
  const manifest = providerBatchManifestSchema.parse(rawManifest);
  const expectedCustomIdsDigest = contentFreeCanonicalDigest(
    "emorapy.provider_batch_custom_ids.v1",
    manifest.customIds,
  );
  return {
    manifest,
    expectedCustomIdsDigest,
    digest: contentFreeCanonicalDigest(
      "emorapy.provider_batch_manifest.v1",
      manifest,
    ),
  } as const;
}

export const providerBatchObservationSchema = z
  .object({
    providerBatchId: z
      .string()
      .min(1)
      .max(256)
      .regex(/^batch_[A-Za-z0-9][A-Za-z0-9_-]*$/),
    inputFileId: z
      .string()
      .min(1)
      .max(256)
      .regex(/^file-[A-Za-z0-9][A-Za-z0-9_-]*$/),
    endpoint: z.literal("/v1/responses"),
    completionWindow: z.literal("24h"),
    model: providerValueSchema.nullable(),
    status: z.enum(providerBatchStatuses),
    createdAt: z.date(),
    expiresAt: z.date(),
    outputFileId: z
      .string()
      .regex(/^file-[A-Za-z0-9][A-Za-z0-9_-]*$/)
      .nullable(),
    errorFileId: z
      .string()
      .regex(/^file-[A-Za-z0-9][A-Za-z0-9_-]*$/)
      .nullable(),
    requestCounts: z
      .object({
        total: safeNonnegativeInteger,
        completed: safeNonnegativeInteger,
        failed: safeNonnegativeInteger,
      })
      .strict(),
  })
  .strict()
  .superRefine((observation, context) => {
    if (
      observation.expiresAt.getTime() <= observation.createdAt.getTime() ||
      observation.requestCounts.completed + observation.requestCounts.failed >
        observation.requestCounts.total
    ) {
      context.addIssue({
        code: "custom",
        message: "Invalid Batch observation.",
      });
    }
  });

export type ProviderBatchObservation = z.infer<
  typeof providerBatchObservationSchema
>;

export function providerBatchEvidenceDigest(value: unknown): string {
  return contentFreeCanonicalDigest(
    "emorapy.provider_batch_evidence.v1",
    value,
  );
}
