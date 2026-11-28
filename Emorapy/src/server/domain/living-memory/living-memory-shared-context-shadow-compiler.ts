import { createHash } from "node:crypto";

import { and, asc, eq, inArray } from "drizzle-orm";
import { z } from "zod";

import type { EmorapyDatabase } from "@/server/data/database";
import {
  livingMemoryDependencies,
  livingMemoryItems,
  livingMemoryItemVersions,
  livingMemoryProjectionDependencies,
  livingMemoryProjections,
  livingMemoryProjectionVersions,
  memoryProcessingAuthorities,
  relationshipParticipants,
  relationshipRooms,
  relationships,
} from "@/server/data/schema";
import { compileSharedMemoryForCaseUsing } from "@/server/domain/memory/shared-memory-compiler";
import { sharedMemoryContextLimit } from "@/shared/contracts/memory";
import {
  livingMemoryAssertionAuthorities,
  livingMemoryClasses,
  livingMemoryProjectionPolicyVersion,
  livingMemorySensitivities,
} from "@/shared/contracts/living-memory";

import { assertLivingMemorySourceAuthorityUsing } from "./living-memory-source-authority";
import { hashLivingMemoryContent } from "./living-memory-policy";

type Transaction = Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];
type Database = EmorapyDatabase | Transaction;
export type SharedRelationshipEvidenceEntry = Awaited<
  ReturnType<typeof compileSharedMemoryForCaseUsing>
>[number];

export const sharedRelationshipContextShadowPolicyVersion =
  "shared_relationship_context_shadow.v1" as const;
export const sharedRelationshipSupportContextLimit = 8;
export const sharedRelationshipSupportCharacterLimit = 8_000;

export const sharedRelationshipContextShadowUnavailableReasons = [
  "authority_unavailable",
  "relationship_unavailable",
  "room_scope_invalid",
  "projection_absent",
  "projection_stale",
  "projection_invalid",
  "dependency_stale",
  "provider_exposure_withheld",
  "review_due",
  "expired",
] as const;

export type SharedRelationshipContextShadowUnavailableReason =
  (typeof sharedRelationshipContextShadowUnavailableReasons)[number];

const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);
const projectionEntrySchema = z.discriminatedUnion("sourceAuthority", [
  z
    .object({
      sourceAuthority: z.literal("living_memory"),
      sourceId: z.uuid(),
      sourceVersion: z.number().int().positive(),
      sourceContentHash: sha256Schema,
      memoryClass: z.enum(livingMemoryClasses),
      statement: z.string().min(1).max(1_500),
      supportImplication: z.string().min(1).max(1_500),
      sensitivity: z.enum(livingMemorySensitivities),
      assertionAuthority: z.enum(livingMemoryAssertionAuthorities),
    })
    .strict(),
  z
    .object({
      sourceAuthority: z.literal("legacy_shared_memory"),
      sourceId: z.uuid(),
      sourceVersion: z.number().int().positive(),
      sourceContentHash: sha256Schema,
      ownerUserId: z.null(),
      relationshipId: z.uuid(),
      memoryClass: z.enum(livingMemoryClasses),
      statement: z.string().min(1).max(1_500),
      supportImplication: z.string().min(1).max(1_500),
      sensitivity: z.enum(livingMemorySensitivities),
      assertionAuthority: z.enum(livingMemoryAssertionAuthorities),
    })
    .strict(),
]);
const relationshipProjectionSnapshotSchema = z
  .object({
    policyVersion: z.literal(livingMemoryProjectionPolicyVersion),
    kind: z.literal("relationship_model"),
    ownerUserId: z.null(),
    relationshipId: z.uuid(),
    entries: z.array(projectionEntrySchema),
  })
  .strict();

type ProjectionEntry = z.infer<typeof projectionEntrySchema>;

export type SharedRelationshipSupportEntry = Readonly<{
  ordinal: number;
  itemId: string;
  itemVersion: number;
  itemContentHash: string;
  statement: string;
  supportImplication: string;
  sensitivity: "low" | "moderate";
  assertionAuthority: ProjectionEntry["assertionAuthority"];
}>;

export type SharedRelationshipContextShadowDependency = Readonly<{
  ordinal: number;
  lane: "shared_evidence" | "relationship_support";
  sourceAuthority: "legacy_shared_memory" | "living_memory";
  sourceId: string;
  sourceVersion: number;
  sourceContentHash: string;
}>;

export type SharedRelationshipContextShadowCompilation = Readonly<{
  policyVersion: typeof sharedRelationshipContextShadowPolicyVersion;
  relationshipId: string;
  caseId: string;
  roomId: string;
  projectionId: string;
  projectionVersion: number;
  projectionContentHash: string;
  selectionDigest: string;
  evidenceIndexedCount: number;
  evidenceOmittedCount: number;
  supportEligibleCount: number;
  supportOmittedCount: number;
  supportCharacters: number;
  sharedEvidence: readonly SharedRelationshipEvidenceEntry[];
  relationshipSupport: readonly SharedRelationshipSupportEntry[];
  selectedDependencies: readonly SharedRelationshipContextShadowDependency[];
}>;

export type SharedRelationshipContextShadowCompileResult =
  | Readonly<{
      kind: "compiled";
      compilation: SharedRelationshipContextShadowCompilation;
    }>
  | Readonly<{
      kind: "unavailable";
      reason: SharedRelationshipContextShadowUnavailableReason;
    }>;

type CompileInput = Readonly<{
  fixtureNamespace: string;
  relationshipId: string;
  caseId: string;
  roomId: string;
  currentTime: Date;
}>;

function identity(entry: ProjectionEntry) {
  return `${entry.sourceAuthority}:${entry.sourceId}:${entry.sourceVersion}`;
}

function unavailable(
  reason: SharedRelationshipContextShadowUnavailableReason,
): SharedRelationshipContextShadowCompileResult {
  return { kind: "unavailable", reason };
}

function digest(value: unknown) {
  return createHash("sha256")
    .update(JSON.stringify(value), "utf8")
    .digest("hex");
}

export async function compileSharedRelationshipContextShadowUsing(
  database: Database,
  input: CompileInput,
): Promise<SharedRelationshipContextShadowCompileResult> {
  const [relationship] = await database
    .select({ status: relationships.status })
    .from(relationships)
    .where(
      and(
        eq(relationships.fixtureNamespace, input.fixtureNamespace),
        eq(relationships.id, input.relationshipId),
      ),
    )
    .limit(1);
  if (relationship?.status !== "linked") {
    return unavailable("relationship_unavailable");
  }

  const [room] = await database
    .select({ id: relationshipRooms.id })
    .from(relationshipRooms)
    .where(
      and(
        eq(relationshipRooms.fixtureNamespace, input.fixtureNamespace),
        eq(relationshipRooms.id, input.roomId),
        eq(relationshipRooms.caseId, input.caseId),
        eq(relationshipRooms.relationshipId, input.relationshipId),
      ),
    )
    .limit(1);
  if (!room) return unavailable("room_scope_invalid");

  const participants = await database
    .select({
      userId: relationshipParticipants.userId,
      accessEndedAt: relationshipParticipants.accessEndedAt,
    })
    .from(relationshipParticipants)
    .where(
      and(
        eq(relationshipParticipants.fixtureNamespace, input.fixtureNamespace),
        eq(relationshipParticipants.relationshipId, input.relationshipId),
      ),
    )
    .orderBy(asc(relationshipParticipants.userId));
  const activeParticipantIds = participants
    .filter((participant) => participant.accessEndedAt === null)
    .map((participant) => participant.userId);
  if (activeParticipantIds.length !== 2) {
    return unavailable("relationship_unavailable");
  }
  const authorities = await database
    .select({ ownerUserId: memoryProcessingAuthorities.ownerUserId })
    .from(memoryProcessingAuthorities)
    .where(
      and(
        eq(
          memoryProcessingAuthorities.fixtureNamespace,
          input.fixtureNamespace,
        ),
        eq(memoryProcessingAuthorities.currentState, "granted"),
        inArray(memoryProcessingAuthorities.ownerUserId, activeParticipantIds),
      ),
    );
  if (
    new Set(authorities.map((authority) => authority.ownerUserId)).size !== 2
  ) {
    return unavailable("authority_unavailable");
  }

  const [projection] = await database
    .select({
      id: livingMemoryProjections.id,
      version: livingMemoryProjections.currentVersion,
      state: livingMemoryProjections.currentState,
      ownerUserId: livingMemoryProjections.ownerUserId,
      relationshipId: livingMemoryProjections.relationshipId,
      versionState: livingMemoryProjectionVersions.state,
      snapshot: livingMemoryProjectionVersions.snapshot,
      contentHash: livingMemoryProjectionVersions.contentHash,
    })
    .from(livingMemoryProjections)
    .innerJoin(
      livingMemoryProjectionVersions,
      and(
        eq(
          livingMemoryProjectionVersions.projectionId,
          livingMemoryProjections.id,
        ),
        eq(
          livingMemoryProjectionVersions.version,
          livingMemoryProjections.currentVersion,
        ),
      ),
    )
    .where(
      and(
        eq(livingMemoryProjections.fixtureNamespace, input.fixtureNamespace),
        eq(livingMemoryProjections.kind, "relationship_model"),
        eq(livingMemoryProjections.relationshipId, input.relationshipId),
      ),
    )
    .limit(1);
  if (!projection) return unavailable("projection_absent");
  if (projection.state !== "current" || projection.versionState !== "current") {
    return unavailable("projection_stale");
  }
  const snapshot = relationshipProjectionSnapshotSchema.safeParse(
    projection.snapshot,
  );
  if (
    !snapshot.success ||
    snapshot.data.relationshipId !== input.relationshipId ||
    projection.ownerUserId !== null ||
    projection.relationshipId !== input.relationshipId ||
    hashLivingMemoryContent(snapshot.data) !== projection.contentHash ||
    snapshot.data.entries.some(
      (entry) =>
        entry.sourceAuthority === "legacy_shared_memory" &&
        entry.relationshipId !== input.relationshipId,
    )
  ) {
    return unavailable("projection_invalid");
  }
  const projectionDependencies = await database
    .select()
    .from(livingMemoryProjectionDependencies)
    .where(
      and(
        eq(
          livingMemoryProjectionDependencies.fixtureNamespace,
          input.fixtureNamespace,
        ),
        eq(livingMemoryProjectionDependencies.projectionId, projection.id),
        eq(
          livingMemoryProjectionDependencies.projectionVersion,
          projection.version,
        ),
      ),
    );
  const dependencyByIdentity = new Map(
    projectionDependencies.map((dependency) => [
      `${dependency.sourceAuthority}:${dependency.sourceId}:${dependency.sourceVersion}`,
      dependency,
    ]),
  );
  if (
    projectionDependencies.length !== snapshot.data.entries.length ||
    snapshot.data.entries.some((entry) => {
      const dependency = dependencyByIdentity.get(identity(entry));
      return (
        !dependency ||
        dependency.sourceContentHash !== entry.sourceContentHash ||
        dependency.ownerUserId !== null ||
        dependency.relationshipId !== input.relationshipId
      );
    })
  ) {
    return unavailable("projection_invalid");
  }

  const canonicalSharedEvidence = await compileSharedMemoryForCaseUsing(
    database,
    input.fixtureNamespace,
    input.relationshipId,
    input.caseId,
    input.currentTime,
    sharedMemoryContextLimit,
  );
  const indexedLegacyEntries = new Map(
    snapshot.data.entries
      .filter((entry) => entry.sourceAuthority === "legacy_shared_memory")
      .map((entry) => [`${entry.sourceId}:${entry.sourceVersion}`, entry]),
  );
  const sharedEvidence = canonicalSharedEvidence.filter((entry) =>
    indexedLegacyEntries.has(`${entry.itemId}:${entry.itemVersion}`),
  );

  const livingEntries = snapshot.data.entries.filter(
    (entry) => entry.sourceAuthority === "living_memory",
  );
  const supportCandidates: SharedRelationshipSupportEntry[] = [];
  if (livingEntries.length > 0) {
    const rows = await database
      .select({
        itemId: livingMemoryItems.id,
        itemVersion: livingMemoryItems.currentVersion,
        itemState: livingMemoryItems.currentState,
        ownerUserId: livingMemoryItems.ownerUserId,
        subjectUserId: livingMemoryItems.subjectUserId,
        relationshipId: livingMemoryItems.relationshipId,
        statement: livingMemoryItemVersions.statement,
        supportImplication: livingMemoryItemVersions.supportImplication,
        memoryClass: livingMemoryItemVersions.memoryClass,
        sensitivity: livingMemoryItemVersions.sensitivity,
        assertionAuthority: livingMemoryItemVersions.assertionAuthority,
        purposes: livingMemoryItemVersions.purposes,
        consumers: livingMemoryItemVersions.consumers,
        providerExposure: livingMemoryItemVersions.providerExposure,
        reviewAt: livingMemoryItemVersions.reviewAt,
        expiresAt: livingMemoryItemVersions.expiresAt,
        contentHash: livingMemoryItemVersions.contentHash,
      })
      .from(livingMemoryItems)
      .innerJoin(
        livingMemoryItemVersions,
        and(
          eq(livingMemoryItemVersions.itemId, livingMemoryItems.id),
          eq(
            livingMemoryItemVersions.version,
            livingMemoryItems.currentVersion,
          ),
        ),
      )
      .where(
        and(
          eq(livingMemoryItems.fixtureNamespace, input.fixtureNamespace),
          inArray(
            livingMemoryItems.id,
            livingEntries.map((entry) => entry.sourceId),
          ),
        ),
      );
    const rowById = new Map(rows.map((row) => [row.itemId, row]));
    const itemDependencies = await database
      .select()
      .from(livingMemoryDependencies)
      .where(
        and(
          eq(livingMemoryDependencies.fixtureNamespace, input.fixtureNamespace),
          inArray(
            livingMemoryDependencies.itemId,
            livingEntries.map((entry) => entry.sourceId),
          ),
        ),
      );
    const dependenciesByItem = Map.groupBy(
      itemDependencies,
      (dependency) => dependency.itemId,
    );

    for (const entry of livingEntries) {
      const row = rowById.get(entry.sourceId);
      const dependencies = (
        dependenciesByItem.get(entry.sourceId) ?? []
      ).filter((dependency) => dependency.itemVersion === entry.sourceVersion);
      if (
        !row ||
        row.itemVersion !== entry.sourceVersion ||
        row.itemState !== "active" ||
        row.ownerUserId !== null ||
        row.subjectUserId !== null ||
        row.relationshipId !== input.relationshipId ||
        row.contentHash !== entry.sourceContentHash ||
        row.statement !== entry.statement ||
        row.supportImplication !== entry.supportImplication ||
        row.memoryClass !== "relationship_support_pattern" ||
        row.sensitivity !== entry.sensitivity ||
        row.assertionAuthority !== entry.assertionAuthority ||
        !row.purposes.includes("relationship_model_maintenance") ||
        !row.purposes.includes("shared_support_adaptation") ||
        !row.consumers.includes("relationship_model_compiler") ||
        !row.consumers.includes("shared_relationship_support_compiler") ||
        dependencies.length === 0
      ) {
        return unavailable("dependency_stale");
      }
      if (row.providerExposure !== "eligible") {
        return unavailable("provider_exposure_withheld");
      }
      if (
        !row.reviewAt ||
        row.reviewAt.getTime() <= input.currentTime.getTime()
      ) {
        return unavailable("review_due");
      }
      if (
        row.expiresAt &&
        row.expiresAt.getTime() <= input.currentTime.getTime()
      ) {
        return unavailable("expired");
      }
      try {
        await assertLivingMemorySourceAuthorityUsing(database, {
          fixtureNamespace: input.fixtureNamespace,
          target: {
            scope: "relationship",
            ownerUserId: null,
            subjectUserId: null,
            relationshipId: input.relationshipId,
          },
          dependencies,
          now: input.currentTime,
        });
      } catch {
        return unavailable("dependency_stale");
      }
      if (row.sensitivity !== "low" && row.sensitivity !== "moderate") {
        return unavailable("provider_exposure_withheld");
      }
      supportCandidates.push({
        ordinal: supportCandidates.length,
        itemId: row.itemId,
        itemVersion: row.itemVersion,
        itemContentHash: row.contentHash,
        statement: row.statement,
        supportImplication: row.supportImplication,
        sensitivity: row.sensitivity,
        assertionAuthority: row.assertionAuthority,
      });
    }
  }

  const relationshipSupport: SharedRelationshipSupportEntry[] = [];
  let supportCharacters = 0;
  for (const candidate of supportCandidates) {
    const characters =
      candidate.statement.length + candidate.supportImplication.length;
    if (
      relationshipSupport.length >= sharedRelationshipSupportContextLimit ||
      supportCharacters + characters > sharedRelationshipSupportCharacterLimit
    ) {
      continue;
    }
    relationshipSupport.push({
      ...candidate,
      ordinal: relationshipSupport.length,
    });
    supportCharacters += characters;
  }
  const payload = {
    policyVersion: sharedRelationshipContextShadowPolicyVersion,
    relationshipId: input.relationshipId,
    caseId: input.caseId,
    roomId: input.roomId,
    projectionId: projection.id,
    projectionVersion: projection.version,
    projectionContentHash: projection.contentHash,
    evidenceIndexedCount: indexedLegacyEntries.size,
    evidenceOmittedCount: indexedLegacyEntries.size - sharedEvidence.length,
    supportEligibleCount: supportCandidates.length,
    supportOmittedCount: supportCandidates.length - relationshipSupport.length,
    supportCharacters,
    sharedEvidence,
    relationshipSupport,
    selectedDependencies: [
      ...sharedEvidence.map((entry, ordinal) => {
        const indexed = indexedLegacyEntries.get(
          `${entry.itemId}:${entry.itemVersion}`,
        );
        if (!indexed)
          throw new Error("Missing selected Shared evidence index.");
        return {
          ordinal,
          lane: "shared_evidence" as const,
          sourceAuthority: "legacy_shared_memory" as const,
          sourceId: entry.itemId,
          sourceVersion: entry.itemVersion,
          sourceContentHash: indexed.sourceContentHash,
        };
      }),
      ...relationshipSupport.map((entry, index) => ({
        ordinal: sharedEvidence.length + index,
        lane: "relationship_support" as const,
        sourceAuthority: "living_memory" as const,
        sourceId: entry.itemId,
        sourceVersion: entry.itemVersion,
        sourceContentHash: entry.itemContentHash,
      })),
    ],
  };
  return {
    kind: "compiled",
    compilation: {
      ...payload,
      selectionDigest: digest({
        domain: "emorapy.shared_relationship_context_shadow_selection.v1",
        ...payload,
      }),
    },
  };
}

export async function reauthorizeSharedRelationshipContextShadowUsing(
  database: Database,
  input: CompileInput,
  expected: SharedRelationshipContextShadowCompilation,
) {
  const current = await compileSharedRelationshipContextShadowUsing(
    database,
    input,
  );
  return (
    current.kind === "compiled" &&
    current.compilation.projectionId === expected.projectionId &&
    current.compilation.projectionVersion === expected.projectionVersion &&
    current.compilation.projectionContentHash ===
      expected.projectionContentHash &&
    current.compilation.selectionDigest === expected.selectionDigest
  );
}
