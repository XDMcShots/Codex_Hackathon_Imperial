import { z } from "zod";

import {
  canonicalDigest,
  causalCutoffSchema,
  sha256Schema,
  sourceIdSchema,
} from "@/server/ai/contracts/model-input-vnext-primitives";

export const providerReplayArtifactFormatVersion =
  "provider_replay_artifact.v1" as const;

export const providerReplayItemClasses = [
  "compaction",
  "reasoning",
  "assistant_message",
] as const;

export const replayArtifactPropagationCeilings = [
  "primary",
  "disposable_only",
] as const;

const replayCoverageItemSchema = z
  .object({
    sourceId: sourceIdSchema,
    sourceVersion: z.number().int().positive(),
    contentHash: sha256Schema,
    temporalPosition: causalCutoffSchema,
    assistantOperationId: z.uuid().nullable(),
  })
  .strict();

const replayAssistantMappingSchema = z
  .object({
    sourceId: sourceIdSchema,
    sourceVersion: z.number().int().positive(),
    contentHash: sha256Schema,
    assistantOperationId: z.uuid(),
  })
  .strict();

const replayArtifactItemDescriptorSchema = z
  .object({
    itemHandle: sourceIdSchema,
    replayOrdinal: z.number().int().nonnegative(),
    itemClass: z.enum(providerReplayItemClasses),
    itemHash: sha256Schema,
    canonicalByteLength: z.number().int().positive(),
    estimatedTokens: z.number().int().positive(),
    coverageSourceIds: z.array(sourceIdSchema).min(1).max(64),
    canonicalAssistantMapping: replayAssistantMappingSchema.nullable(),
  })
  .strict();

const replayArtifactEnvelopeBaseSchema = z
  .object({
    formatVersion: z.literal(providerReplayArtifactFormatVersion),
    artifactId: sourceIdSchema,
    artifactHash: sha256Schema,
    artifactByteLength: z.number().int().positive(),
    producingCompatibilityDigest: sha256Schema,
    principalScopeKind: z.literal("owner_private"),
    principalScopeDigest: sha256Schema,
    contextSegmentDigest: sha256Schema,
    continuityEpoch: z.number().int().nonnegative(),
    eligibilityEpoch: z.number().int().nonnegative(),
    causalCutoff: causalCutoffSchema,
    headSourceId: sourceIdSchema,
    propagationCeiling: z.enum(replayArtifactPropagationCeilings),
    coverage: z.array(replayCoverageItemSchema).min(1).max(64),
    items: z.array(replayArtifactItemDescriptorSchema).min(1).max(64),
    envelopeDigest: sha256Schema,
  })
  .strict();

type ReplayArtifactEnvelopeBase = z.infer<
  typeof replayArtifactEnvelopeBaseSchema
>;

const replayArtifactEnvelopeUnsignedSchema =
  replayArtifactEnvelopeBaseSchema.omit({ envelopeDigest: true });

function envelopeDigestFields(
  envelope: Omit<ReplayArtifactEnvelopeBase, "envelopeDigest">,
) {
  return envelope;
}

export const replayArtifactEnvelopeV1Schema =
  replayArtifactEnvelopeBaseSchema.superRefine((envelope, context) => {
    const coverageIds = new Set<string>();
    for (const [index, coverage] of envelope.coverage.entries()) {
      if (coverageIds.has(coverage.sourceId)) {
        context.addIssue({
          code: "custom",
          path: ["coverage", index, "sourceId"],
          message: "Replay coverage source IDs must be unique.",
        });
      }
      coverageIds.add(coverage.sourceId);
      const previous = envelope.coverage[index - 1];
      if (previous && previous.sourceId >= coverage.sourceId) {
        context.addIssue({
          code: "custom",
          path: ["coverage", index],
          message: "Replay coverage must have a stable source-ID order.",
        });
      }
      if (
        coverage.temporalPosition.kind !== envelope.causalCutoff.kind ||
        coverage.temporalPosition.value > envelope.causalCutoff.value
      ) {
        context.addIssue({
          code: "custom",
          path: ["coverage", index, "temporalPosition"],
          message: "Replay coverage cannot cross the frozen causal cutoff.",
        });
      }
    }

    const itemHandles = new Set<string>();
    const referencedCoverageIds = new Set<string>();
    const mappedAssistantSourceIds = new Set<string>();
    for (const [index, item] of envelope.items.entries()) {
      if (itemHandles.has(item.itemHandle)) {
        context.addIssue({
          code: "custom",
          path: ["items", index, "itemHandle"],
          message: "Replay artifact item handles must be unique.",
        });
      }
      itemHandles.add(item.itemHandle);

      const itemCoverage = new Set(item.coverageSourceIds);
      if (
        itemCoverage.size !== item.coverageSourceIds.length ||
        item.coverageSourceIds.some((sourceId) => !coverageIds.has(sourceId))
      ) {
        context.addIssue({
          code: "custom",
          path: ["items", index, "coverageSourceIds"],
          message:
            "Replay item coverage must be unique and resolve to canonical envelope coverage.",
        });
      }
      for (const [
        coverageIndex,
        sourceId,
      ] of item.coverageSourceIds.entries()) {
        referencedCoverageIds.add(sourceId);
        const previousSourceId = item.coverageSourceIds[coverageIndex - 1];
        if (previousSourceId && previousSourceId >= sourceId) {
          context.addIssue({
            code: "custom",
            path: ["items", index, "coverageSourceIds", coverageIndex],
            message: "Replay item coverage must have a stable source-ID order.",
          });
        }
      }

      const mapping = item.canonicalAssistantMapping;
      if ((item.itemClass === "assistant_message") !== (mapping !== null)) {
        context.addIssue({
          code: "custom",
          path: ["items", index, "canonicalAssistantMapping"],
          message:
            "Only assistant-message items require one canonical assistant mapping.",
        });
      }
      if (mapping) {
        const coverage = envelope.coverage.find(
          (candidate) => candidate.sourceId === mapping.sourceId,
        );
        if (
          mappedAssistantSourceIds.has(mapping.sourceId) ||
          item.coverageSourceIds.length !== 1 ||
          item.coverageSourceIds[0] !== mapping.sourceId ||
          !coverage ||
          coverage.sourceVersion !== mapping.sourceVersion ||
          coverage.contentHash !== mapping.contentHash ||
          coverage.assistantOperationId !== mapping.assistantOperationId
        ) {
          context.addIssue({
            code: "custom",
            path: ["items", index, "canonicalAssistantMapping"],
            message:
              "A replayed assistant message must map one-to-one to exact canonical coverage.",
          });
        }
        mappedAssistantSourceIds.add(mapping.sourceId);
      }

      const previous = envelope.items[index - 1];
      if (
        previous &&
        (previous.replayOrdinal > item.replayOrdinal ||
          (previous.replayOrdinal === item.replayOrdinal &&
            previous.itemHandle >= item.itemHandle))
      ) {
        context.addIssue({
          code: "custom",
          path: ["items", index],
          message: "Replay artifact items must have a stable strict order.",
        });
      }
    }

    const headCoverage = envelope.coverage.find(
      (coverage) => coverage.sourceId === envelope.headSourceId,
    );
    if (
      !headCoverage ||
      headCoverage.temporalPosition.kind !== envelope.causalCutoff.kind ||
      headCoverage.temporalPosition.value !== envelope.causalCutoff.value ||
      [...coverageIds].some((sourceId) => !referencedCoverageIds.has(sourceId))
    ) {
      context.addIssue({
        code: "custom",
        path: ["coverage"],
        message:
          "Replay coverage must equal the item-coverage union and bind the declared head to the frozen causal cutoff.",
      });
    }
    for (const [index, coverage] of envelope.coverage.entries()) {
      if (
        coverage.assistantOperationId !== null &&
        !mappedAssistantSourceIds.has(coverage.sourceId)
      ) {
        context.addIssue({
          code: "custom",
          path: ["coverage", index, "assistantOperationId"],
          message:
            "Canonical assistant coverage requires exactly one assistant-message mapping.",
        });
      }
    }

    const { envelopeDigest, ...unsigned } = envelope;
    if (envelopeDigest !== canonicalDigest(envelopeDigestFields(unsigned))) {
      context.addIssue({
        code: "custom",
        path: ["envelopeDigest"],
        message: "Replay envelope digest does not match its metadata.",
      });
    }
  });

export type ReplayArtifactEnvelopeV1 = z.infer<
  typeof replayArtifactEnvelopeV1Schema
>;

export function sealReplayArtifactEnvelopeV1(
  envelope: Omit<ReplayArtifactEnvelopeBase, "envelopeDigest">,
): ReplayArtifactEnvelopeV1 {
  const unsigned = replayArtifactEnvelopeUnsignedSchema.parse(envelope);
  return replayArtifactEnvelopeV1Schema.parse({
    ...unsigned,
    envelopeDigest: canonicalDigest(envelopeDigestFields(unsigned)),
  });
}

export const providerReplayItemReferenceSchema = z
  .object({
    formatVersion: z.literal(providerReplayArtifactFormatVersion),
    artifactId: sourceIdSchema,
    artifactHash: sha256Schema,
    envelopeDigest: sha256Schema,
    producingCompatibilityDigest: sha256Schema,
    principalScopeKind: z.literal("owner_private"),
    principalScopeDigest: sha256Schema,
    contextSegmentDigest: sha256Schema,
    continuityEpoch: z.number().int().nonnegative(),
    eligibilityEpoch: z.number().int().nonnegative(),
    causalCutoff: causalCutoffSchema,
    headSourceId: sourceIdSchema,
    propagationCeiling: z.enum(replayArtifactPropagationCeilings),
    itemHandle: sourceIdSchema,
    replayOrdinal: z.number().int().nonnegative(),
    itemClass: z.enum(providerReplayItemClasses),
    itemHash: sha256Schema,
    canonicalByteLength: z.number().int().positive(),
    estimatedTokens: z.number().int().positive(),
    coverageDigest: sha256Schema,
  })
  .strict();

export type ProviderReplayItemReference = z.infer<
  typeof providerReplayItemReferenceSchema
>;
