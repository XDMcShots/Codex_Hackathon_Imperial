import { and, eq, inArray } from "drizzle-orm";

import type { EmorapyDatabase } from "@/server/data/database";
import {
  livingMemoryDependencies,
  livingMemoryItems,
  livingMemoryItemVersions,
  livingMemoryProjectionDependencies,
  livingMemoryProjections,
  livingMemoryProjectionVersions,
} from "@/server/data/schema";
import { ApplicationError } from "@/shared/contracts/application-error";
import {
  livingMemoryProjectionPolicyVersion,
  type LivingMemoryDependency,
  type LivingMemoryProjectionEntry,
  type LivingMemoryProjectionSnapshot,
} from "@/shared/contracts/living-memory";

import { assertLivingMemorySourceAuthorityUsing } from "./living-memory-source-authority";
import { hashLivingMemoryContent } from "./living-memory-policy";
import {
  livingMemorySupportEnvelopeSourceLimits,
  type LivingMemorySupportEnvelopeSourceUnavailableReason,
} from "./living-memory-support-envelope-source-policy";

export type SupportEnvelopeSourceReadOptions = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
}>;

export type SupportEnvelopeProjectionTarget =
  | Readonly<{
      kind: "personal_model";
      ownerUserId: string;
      relationshipId: null;
    }>
  | Readonly<{
      kind: "relationship_model";
      ownerUserId: null;
      relationshipId: string;
    }>;

export type LoadedSupportEnvelopeProjection = Readonly<{
  id: string;
  version: number;
  contentHash: string;
  snapshot: LivingMemoryProjectionSnapshot;
}>;

export type CurrentSupportEnvelopeSourceItem = Readonly<{
  item: typeof livingMemoryItems.$inferSelect;
  version: typeof livingMemoryItemVersions.$inferSelect;
  dependencies: readonly LivingMemoryDependency[];
}>;

function projectionDependencyKey(entry: LivingMemoryProjectionEntry) {
  return [
    entry.sourceAuthority,
    entry.sourceId,
    entry.sourceVersion,
    entry.sourceContentHash,
  ].join(":");
}

function itemDependencyView(
  row: typeof livingMemoryDependencies.$inferSelect,
): LivingMemoryDependency {
  return {
    sourceKind: row.sourceKind,
    sourceId: row.sourceId,
    sourceVersion: row.sourceVersion,
    sourceContentHash: row.sourceContentHash,
    sourceOwnerUserId: row.sourceOwnerUserId,
    relationshipId: row.relationshipId,
    role: row.role,
  };
}

function sameProjectionEntry(
  entry: LivingMemoryProjectionEntry,
  version: typeof livingMemoryItemVersions.$inferSelect,
) {
  return (
    version.itemId === entry.sourceId &&
    version.version === entry.sourceVersion &&
    version.contentHash === entry.sourceContentHash &&
    version.memoryClass === entry.memoryClass &&
    version.statement === entry.statement &&
    version.supportImplication === entry.supportImplication &&
    version.sensitivity === entry.sensitivity &&
    version.assertionAuthority === entry.assertionAuthority
  );
}

function normalizedProjectionSnapshot(
  snapshot: LivingMemoryProjectionSnapshot,
  includeLegacyScope = false,
): LivingMemoryProjectionSnapshot {
  return {
    policyVersion: snapshot.policyVersion,
    kind: snapshot.kind,
    ownerUserId: snapshot.ownerUserId,
    relationshipId: snapshot.relationshipId,
    entries: snapshot.entries.map((entry) => ({
      sourceAuthority: entry.sourceAuthority,
      sourceId: entry.sourceId,
      sourceVersion: entry.sourceVersion,
      sourceContentHash: entry.sourceContentHash,
      ...(includeLegacyScope &&
      entry.sourceAuthority !== "living_memory" &&
      "ownerUserId" in entry &&
      "relationshipId" in entry &&
      entry.ownerUserId === snapshot.ownerUserId &&
      entry.relationshipId === snapshot.relationshipId
        ? {
            ownerUserId: entry.ownerUserId,
            relationshipId: entry.relationshipId,
          }
        : {}),
      memoryClass: entry.memoryClass,
      statement: entry.statement,
      supportImplication: entry.supportImplication,
      sensitivity: entry.sensitivity,
      assertionAuthority: entry.assertionAuthority,
    })),
  };
}

function projectionHashMatches(
  snapshot: LivingMemoryProjectionSnapshot,
  contentHash: string,
) {
  return (
    contentHash ===
      hashLivingMemoryContent(normalizedProjectionSnapshot(snapshot)) ||
    // The legacy adapter wrote target identity fields into entries before hashing.
    contentHash ===
      hashLivingMemoryContent(normalizedProjectionSnapshot(snapshot, true))
  );
}

export async function loadSupportEnvelopeProjectionUsing(
  options: SupportEnvelopeSourceReadOptions,
  target: SupportEnvelopeProjectionTarget,
): Promise<
  | LoadedSupportEnvelopeProjection
  | LivingMemorySupportEnvelopeSourceUnavailableReason
> {
  const targetCondition =
    target.kind === "personal_model"
      ? eq(livingMemoryProjections.ownerUserId, target.ownerUserId)
      : eq(livingMemoryProjections.relationshipId, target.relationshipId);
  const [projection] = await options.database
    .select()
    .from(livingMemoryProjections)
    .where(
      and(
        eq(livingMemoryProjections.fixtureNamespace, options.fixtureNamespace),
        eq(livingMemoryProjections.kind, target.kind),
        targetCondition,
      ),
    )
    .limit(1);
  const missingReason =
    target.kind === "personal_model"
      ? "personal_projection_unavailable"
      : "relationship_projection_unavailable";
  if (!projection || projection.currentState !== "current") {
    return missingReason;
  }
  const [version] = await options.database
    .select()
    .from(livingMemoryProjectionVersions)
    .where(
      and(
        eq(livingMemoryProjectionVersions.projectionId, projection.id),
        eq(livingMemoryProjectionVersions.version, projection.currentVersion),
      ),
    )
    .limit(1);
  if (
    !version ||
    version.state !== "current" ||
    version.snapshot.policyVersion !== livingMemoryProjectionPolicyVersion ||
    version.snapshot.kind !== target.kind ||
    version.snapshot.ownerUserId !== target.ownerUserId ||
    version.snapshot.relationshipId !== target.relationshipId ||
    !projectionHashMatches(version.snapshot, version.contentHash)
  ) {
    return "projection_invalid";
  }
  if (
    version.snapshot.entries.length >
    livingMemorySupportEnvelopeSourceLimits.maximumProjectionEntries
  ) {
    return "projection_over_budget";
  }
  const dependencyRows = await options.database
    .select()
    .from(livingMemoryProjectionDependencies)
    .where(
      and(
        eq(
          livingMemoryProjectionDependencies.fixtureNamespace,
          options.fixtureNamespace,
        ),
        eq(livingMemoryProjectionDependencies.projectionId, projection.id),
        eq(
          livingMemoryProjectionDependencies.projectionVersion,
          projection.currentVersion,
        ),
      ),
    );
  const dependencyKeys = new Set(
    dependencyRows.map((row) =>
      [
        row.sourceAuthority,
        row.sourceId,
        row.sourceVersion,
        row.sourceContentHash,
      ].join(":"),
    ),
  );
  if (
    dependencyKeys.size !== version.snapshot.entries.length ||
    version.snapshot.entries.some(
      (entry) => !dependencyKeys.has(projectionDependencyKey(entry)),
    )
  ) {
    return "projection_invalid";
  }
  return {
    id: projection.id,
    version: projection.currentVersion,
    contentHash: version.contentHash,
    snapshot: version.snapshot,
  };
}

export async function loadCurrentSupportEnvelopeSourceItemsUsing(
  options: SupportEnvelopeSourceReadOptions,
  projection: LoadedSupportEnvelopeProjection,
): Promise<
  ReadonlyMap<string, CurrentSupportEnvelopeSourceItem> | "dependency_stale"
> {
  const entries = projection.snapshot.entries.filter(
    (entry) => entry.sourceAuthority === "living_memory",
  );
  if (entries.length === 0) return new Map();
  const sourceIds = [...new Set(entries.map((entry) => entry.sourceId))];
  const rows = await options.database
    .select({ item: livingMemoryItems, version: livingMemoryItemVersions })
    .from(livingMemoryItems)
    .innerJoin(
      livingMemoryItemVersions,
      and(
        eq(livingMemoryItemVersions.itemId, livingMemoryItems.id),
        eq(livingMemoryItemVersions.version, livingMemoryItems.currentVersion),
      ),
    )
    .where(
      and(
        eq(livingMemoryItems.fixtureNamespace, options.fixtureNamespace),
        inArray(livingMemoryItems.id, sourceIds),
      ),
    );
  if (rows.length !== sourceIds.length) return "dependency_stale";
  const dependencyRows = await options.database
    .select()
    .from(livingMemoryDependencies)
    .where(
      and(
        eq(livingMemoryDependencies.fixtureNamespace, options.fixtureNamespace),
        inArray(livingMemoryDependencies.itemId, sourceIds),
      ),
    );
  const dependenciesByItem = Map.groupBy(
    dependencyRows,
    (dependency) => dependency.itemId,
  );
  const result = new Map<string, CurrentSupportEnvelopeSourceItem>();
  for (const row of rows) {
    const entry = entries.find(
      (candidate) => candidate.sourceId === row.item.id,
    );
    const currentDependencies = (
      dependenciesByItem.get(row.item.id) ?? []
    ).filter(
      (dependency) => dependency.itemVersion === row.item.currentVersion,
    );
    if (
      !entry ||
      row.item.currentVersion !== entry.sourceVersion ||
      row.item.currentState !== "active" ||
      currentDependencies.filter(
        (dependency) => dependency.role !== "owner_confirmation",
      ).length !== row.version.sourceDiversity ||
      !sameProjectionEntry(entry, row.version)
    ) {
      return "dependency_stale";
    }
    result.set(row.item.id, {
      item: row.item,
      version: row.version,
      dependencies: currentDependencies.map(itemDependencyView),
    });
  }
  return result;
}

export async function reauthorizeSupportEnvelopeSourcesUsing(
  options: SupportEnvelopeSourceReadOptions,
  target: SupportEnvelopeProjectionTarget,
  entries: readonly CurrentSupportEnvelopeSourceItem[],
  currentTime: Date,
) {
  try {
    for (const entry of entries) {
      await assertLivingMemorySourceAuthorityUsing(options.database, {
        fixtureNamespace: options.fixtureNamespace,
        target:
          target.kind === "personal_model"
            ? {
                scope: "owner_private",
                ownerUserId: target.ownerUserId,
                subjectUserId: target.ownerUserId,
                relationshipId: null,
              }
            : {
                scope: "relationship",
                ownerUserId: null,
                subjectUserId: null,
                relationshipId: target.relationshipId,
              },
        dependencies: entry.dependencies,
        now: currentTime,
      });
    }
    return true;
  } catch (error) {
    if (error instanceof ApplicationError) return false;
    throw error;
  }
}
