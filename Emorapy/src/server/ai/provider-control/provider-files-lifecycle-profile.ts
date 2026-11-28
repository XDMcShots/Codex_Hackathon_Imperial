import { z } from "zod";

import { contentFreeCanonicalDigest } from "@/server/ai/provider-control/provider-execution-profile";

export const providerFilesLifecycleProfileVersion =
  "provider_files_lifecycle_profile.v1" as const;
export const providerFilesLifecycleEvidenceVersion =
  "provider_files_lifecycle_evidence.v1" as const;

export const providerFilesEndpointClasses = [
  "files_create",
  "files_retrieve",
  "files_content",
  "files_delete",
  "files_list",
] as const;

export type ProviderFilesEndpointClass =
  (typeof providerFilesEndpointClasses)[number];

const digestSchema = z.string().regex(/^[a-f0-9]{64}$/);
const contentSafeCodeSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9]+(?:_[a-z0-9]+)*$/);

const providerFilesLifecycleProfileSchema = z
  .object({
    version: z.literal(providerFilesLifecycleProfileVersion),
    credentialProfileKey: contentSafeCodeSchema,
    projectKeyDigest: digestSchema,
    purpose: z.literal("batch"),
    acceptedFilenameSuffix: z.literal(".jsonl"),
    inputExpiry: z
      .object({
        anchor: z.literal("created_at"),
        seconds: z.literal(172_800),
      })
      .strict(),
    outputErrorMaximumRetentionSeconds: z.literal(2_592_000),
    maximumBytes: z.literal(209_715_200),
    inventory: z
      .object({
        purpose: z.literal("batch"),
        order: z.literal("asc"),
        pageLimit: z.literal(1_000),
        requireExhaustivePagination: z.literal(true),
      })
      .strict(),
    dataAuthority: z.literal("repository_owned_fictional_only"),
    durableContent: z.literal("digest_and_counts_only"),
    deliveryUnknown: z.literal("terminal_no_automatic_replay"),
  })
  .strict();

export type ProviderFilesLifecycleProfile = z.infer<
  typeof providerFilesLifecycleProfileSchema
>;

export const frozenProviderFilesLifecycleProfile =
  providerFilesLifecycleProfileSchema.parse({
    version: providerFilesLifecycleProfileVersion,
    credentialProfileKey: "openai_primary_v1",
    projectKeyDigest:
      "9e86ac9f30a76c6aa7ec85b731cf4fde7b69cb45ba6da1484a55bf0f3d3e7c0a",
    purpose: "batch",
    acceptedFilenameSuffix: ".jsonl",
    inputExpiry: { anchor: "created_at", seconds: 172_800 },
    outputErrorMaximumRetentionSeconds: 2_592_000,
    maximumBytes: 209_715_200,
    inventory: {
      purpose: "batch",
      order: "asc",
      pageLimit: 1_000,
      requireExhaustivePagination: true,
    },
    dataAuthority: "repository_owned_fictional_only",
    durableContent: "digest_and_counts_only",
    deliveryUnknown: "terminal_no_automatic_replay",
  });

export const providerFilesLifecycleProfileDigest = contentFreeCanonicalDigest(
  "emorapy.provider_files_lifecycle_profile.v1",
  frozenProviderFilesLifecycleProfile,
);

export function freezeProviderFilesLifecycleProfile(
  rawProfile: ProviderFilesLifecycleProfile,
): Readonly<{ profile: ProviderFilesLifecycleProfile; digest: string }> {
  const profile = providerFilesLifecycleProfileSchema.parse(rawProfile);
  const digest = contentFreeCanonicalDigest(
    "emorapy.provider_files_lifecycle_profile.v1",
    profile,
  );
  return { profile, digest };
}

const providerFileMetadataSchema = z
  .object({
    providerFileId: z
      .string()
      .min(1)
      .max(256)
      .regex(/^file-[A-Za-z0-9][A-Za-z0-9_-]*$/),
    purpose: z.literal("batch"),
    filename: z
      .string()
      .min(7)
      .max(128)
      .regex(/^[a-z0-9]+(?:[._-][a-z0-9]+)*\.jsonl$/),
    bytes: z.number().int().min(1).max(209_715_200),
    createdAt: z.date(),
    expiresAt: z.date(),
  })
  .strict()
  .superRefine((metadata, context) => {
    if (metadata.expiresAt.getTime() <= metadata.createdAt.getTime()) {
      context.addIssue({
        code: "custom",
        message: "Provider file expiry must be after creation.",
      });
    }
  });

export type ProviderFileMetadata = z.infer<typeof providerFileMetadataSchema>;

export function validateProviderFileMetadata(
  rawMetadata: ProviderFileMetadata,
  role: "input" | "output" | "error",
): ProviderFileMetadata {
  const metadata = providerFileMetadataSchema.parse(rawMetadata);
  const retentionSeconds = Math.floor(
    (metadata.expiresAt.getTime() - metadata.createdAt.getTime()) / 1_000,
  );
  const maximum =
    role === "input"
      ? frozenProviderFilesLifecycleProfile.inputExpiry.seconds
      : frozenProviderFilesLifecycleProfile.outputErrorMaximumRetentionSeconds;
  if (retentionSeconds > maximum) {
    throw new Error("provider_file_retention_exceeds_profile");
  }
  return metadata;
}

export function providerFileEvidenceDigest(
  value: Readonly<Record<string, unknown>>,
): string {
  return contentFreeCanonicalDigest(
    "emorapy.provider_files_lifecycle_evidence.v1",
    value,
  );
}
