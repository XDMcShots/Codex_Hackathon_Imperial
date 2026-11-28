import { createHash } from "node:crypto";

import type { LivingMemoryProjectionEntry } from "@/shared/contracts/living-memory";
import {
  sharedPersonalizationEligibleParticipantMemoryClasses,
  type SharedPersonalizationAuthorityCompilation,
} from "@/shared/contracts/living-memory-shared-personalization";

export const livingMemorySupportEnvelopeSourcePolicyVersion =
  "living_memory_support_envelope_source.v1" as const;

export const livingMemorySupportEnvelopeSourceLimits = Object.freeze({
  maximumProjectionEntries: 256,
  maximumSelectedEntries: 8,
  maximumSelectedCharacters: 8_000,
});

export type SupportEnvelopeSourceEntry = Readonly<{
  sourceId: string;
  sourceVersion: number;
  sourceContentHash: string;
  memoryClass: LivingMemoryProjectionEntry["memoryClass"];
  sensitivity: LivingMemoryProjectionEntry["sensitivity"];
  statement: string;
  supportImplication: string;
  reviewAt: string | null;
  expiresAt: string | null;
}>;

export type SupportEnvelopeProjectionIdentity = Readonly<{
  id: string;
  version: number;
  contentHash: string;
}>;

export type SupportEnvelopeSourceBundle = Readonly<{
  role: "participant_support_input" | "relationship_support_input";
  ownerUserId: string | null;
  projectionId: string;
  projectionVersion: number;
  projectionContentHash: string;
  neutral: boolean;
  eligibleEntryCount: number;
  selectedEntryCount: number;
  omittedByBudgetCount: number;
  selectedCharacters: number;
  validThrough: string | null;
  entries: readonly SupportEnvelopeSourceEntry[];
  inputDigest: string;
}>;

export type LivingMemorySupportEnvelopeSourceCompilation = Readonly<{
  policyVersion: typeof livingMemorySupportEnvelopeSourcePolicyVersion;
  relationshipId: string;
  authority: SharedPersonalizationAuthorityCompilation;
  participantBundles: readonly [
    SupportEnvelopeSourceBundle,
    SupportEnvelopeSourceBundle,
  ];
  relationshipBundle: SupportEnvelopeSourceBundle;
  generationSetDigest: string;
}>;

export const livingMemorySupportEnvelopeSourceUnavailableReasons = [
  "shared_personalization_unavailable",
  "personal_projection_unavailable",
  "relationship_projection_unavailable",
  "projection_invalid",
  "projection_over_budget",
  "dependency_stale",
] as const;

export type LivingMemorySupportEnvelopeSourceUnavailableReason =
  (typeof livingMemorySupportEnvelopeSourceUnavailableReasons)[number];

export type LivingMemorySupportEnvelopeSourceResult =
  | Readonly<{
      kind: "compiled";
      compilation: LivingMemorySupportEnvelopeSourceCompilation;
    }>
  | Readonly<{
      kind: "unavailable";
      reason: LivingMemorySupportEnvelopeSourceUnavailableReason;
    }>;

export function hashLivingMemorySupportEnvelopeSource(value: unknown) {
  return createHash("sha256")
    .update(JSON.stringify(value), "utf8")
    .digest("hex");
}

function sourceOrder(entries: readonly SupportEnvelopeSourceEntry[]) {
  const classRank = new Map<string, number>(
    sharedPersonalizationEligibleParticipantMemoryClasses.map(
      (memoryClass, index) => [memoryClass, index],
    ),
  );
  return [...entries].sort((left, right) => {
    const rankDifference =
      (classRank.get(left.memoryClass) ?? Number.MAX_SAFE_INTEGER) -
      (classRank.get(right.memoryClass) ?? Number.MAX_SAFE_INTEGER);
    if (rankDifference !== 0) return rankDifference;
    return [left.sourceId, left.sourceVersion]
      .join(":")
      .localeCompare([right.sourceId, right.sourceVersion].join(":"));
  });
}

export function selectLivingMemorySupportEnvelopeSources(
  entries: readonly SupportEnvelopeSourceEntry[],
) {
  const ordered = sourceOrder(entries);
  const selected: SupportEnvelopeSourceEntry[] = [];
  let characters = 0;
  for (const entry of ordered) {
    const nextCharacters =
      characters + entry.statement.length + entry.supportImplication.length;
    if (
      selected.length >=
        livingMemorySupportEnvelopeSourceLimits.maximumSelectedEntries ||
      nextCharacters >
        livingMemorySupportEnvelopeSourceLimits.maximumSelectedCharacters
    ) {
      continue;
    }
    selected.push(entry);
    characters = nextCharacters;
  }
  return { selected, characters } as const;
}

function earliestValidity(entries: readonly SupportEnvelopeSourceEntry[]) {
  const boundaries = entries.flatMap((entry) =>
    [entry.reviewAt, entry.expiresAt].filter(
      (value): value is string => value !== null,
    ),
  );
  return boundaries.length === 0
    ? null
    : boundaries.sort((left, right) => left.localeCompare(right))[0]!;
}

export function buildLivingMemorySupportEnvelopeSourceBundle(
  role: SupportEnvelopeSourceBundle["role"],
  ownerUserId: string | null,
  projection: SupportEnvelopeProjectionIdentity,
  entries: readonly SupportEnvelopeSourceEntry[],
): SupportEnvelopeSourceBundle {
  const { selected, characters } =
    selectLivingMemorySupportEnvelopeSources(entries);
  const digestInput = {
    policyVersion: livingMemorySupportEnvelopeSourcePolicyVersion,
    role,
    ownerUserId,
    projectionId: projection.id,
    projectionVersion: projection.version,
    projectionContentHash: projection.contentHash,
    entries: selected,
  };
  return Object.freeze({
    role,
    ownerUserId,
    projectionId: projection.id,
    projectionVersion: projection.version,
    projectionContentHash: projection.contentHash,
    neutral: selected.length === 0,
    eligibleEntryCount: entries.length,
    selectedEntryCount: selected.length,
    omittedByBudgetCount: entries.length - selected.length,
    selectedCharacters: characters,
    validThrough: earliestValidity(selected),
    entries: Object.freeze(selected.map((entry) => Object.freeze(entry))),
    inputDigest: hashLivingMemorySupportEnvelopeSource(digestInput),
  });
}
