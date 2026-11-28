import { createHash } from "node:crypto";

import { and, asc, eq, inArray, sql } from "drizzle-orm";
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
  privateMemoryItems,
  privateMemoryItemVersions,
  privateOutcomes,
} from "@/server/data/schema";
import { loadLegacyPersonalMemoryEntriesUsing } from "@/server/domain/living-memory/living-memory-legacy-adapter";
import { hashLivingMemoryContent } from "@/server/domain/living-memory/living-memory-policy";
import { privateMemoryHasApprovedLineage } from "@/server/domain/memory/private-memory-lineage";
import { lockPrivateReflectionMemorySources } from "@/server/domain/private/private-reflection-memory-lock";
import { privateConversationContextLimits } from "@/shared/contracts/private-conversation-context";
import {
  livingMemoryAssertionAuthorities,
  livingMemoryClasses,
  livingMemoryProjectionPolicyVersion,
  livingMemorySensitivities,
  type LivingMemoryProjectionEntry,
} from "@/shared/contracts/living-memory";

type Transaction = Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];
type Database = EmorapyDatabase | Transaction;

export const privatePersonalProjectionSelectionPolicyVersion =
  "private_personal_projection_selection.v1" as const;

export const privatePersonalProjectionUnavailableReasons = [
  "authority_unavailable",
  "projection_absent",
  "projection_stale",
  "projection_invalid",
  "dependency_stale",
  "provider_exposure_withheld",
  "review_due",
  "expired",
] as const;

export type PrivatePersonalProjectionUnavailableReason =
  (typeof privatePersonalProjectionUnavailableReasons)[number];

const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);
const projectionEntrySchema = z
  .object({
    sourceAuthority: z.enum([
      "living_memory",
      "legacy_personal_context",
      "legacy_private_memory",
      "legacy_shared_memory",
    ]),
    sourceId: z.uuid(),
    sourceVersion: z.number().int().positive(),
    sourceContentHash: sha256Schema,
    ownerUserId: z.uuid().nullable().optional(),
    relationshipId: z.null().optional(),
    memoryClass: z.enum(livingMemoryClasses),
    statement: z.string().min(1).max(1_500),
    supportImplication: z.string().min(1).max(1_500),
    sensitivity: z.enum(livingMemorySensitivities),
    assertionAuthority: z.enum(livingMemoryAssertionAuthorities),
  })
  .strict();

const personalProjectionSnapshotSchema = z
  .object({
    policyVersion: z.literal(livingMemoryProjectionPolicyVersion),
    kind: z.literal("personal_model"),
    ownerUserId: z.uuid(),
    relationshipId: z.null(),
    entries: z.array(projectionEntrySchema),
  })
  .strict();

export type PrivatePersonalProjectionSelectionEntry = Readonly<
  LivingMemoryProjectionEntry & { ordinal: number }
>;

export type PrivatePersonalProjectionCompilation = Readonly<{
  policyVersion: typeof privatePersonalProjectionSelectionPolicyVersion;
  projectionId: string;
  projectionVersion: number;
  projectionContentHash: string;
  selectionDigest: string;
  selectedCharacters: number;
  eligibleEntryCount: number;
  omittedByBudgetCount: number;
  entries: readonly PrivatePersonalProjectionSelectionEntry[];
}>;

export type PrivatePersonalProjectionCompileResult =
  | Readonly<{
      kind: "compiled";
      compilation: PrivatePersonalProjectionCompilation;
    }>
  | Readonly<{
      kind: "unavailable";
      reason: PrivatePersonalProjectionUnavailableReason;
    }>;

type CompileInput = Readonly<{
  fixtureNamespace: string;
  ownerUserId: string;
  transcriptCharacters: number;
  currentTime: Date;
}>;

function identity(entry: LivingMemoryProjectionEntry) {
  return `${entry.sourceAuthority}:${entry.sourceId}:${entry.sourceVersion}`;
}

function entriesMatch(
  left: LivingMemoryProjectionEntry,
  right: LivingMemoryProjectionEntry,
) {
  return (
    left.sourceAuthority === right.sourceAuthority &&
    left.sourceId === right.sourceId &&
    left.sourceVersion === right.sourceVersion &&
    left.sourceContentHash === right.sourceContentHash &&
    left.memoryClass === right.memoryClass &&
    left.statement === right.statement &&
    left.supportImplication === right.supportImplication &&
    left.sensitivity === right.sensitivity &&
    left.assertionAuthority === right.assertionAuthority
  );
}

function selectionDigest(
  projectionId: string,
  projectionVersion: number,
  entries: readonly PrivatePersonalProjectionSelectionEntry[],
) {
  return createHash("sha256")
    .update(
      JSON.stringify({
        policyVersion: privatePersonalProjectionSelectionPolicyVersion,
        projectionId,
        projectionVersion,
        entries,
      }),
      "utf8",
    )
    .digest("hex");
}

function unavailable(
  reason: PrivatePersonalProjectionUnavailableReason,
): PrivatePersonalProjectionCompileResult {
  return { kind: "unavailable", reason };
}

export async function compilePrivatePersonalProjectionUsing(
  database: Database,
  input: CompileInput,
): Promise<PrivatePersonalProjectionCompileResult> {
  const [authority] = await database
    .select({ state: memoryProcessingAuthorities.currentState })
    .from(memoryProcessingAuthorities)
    .where(
      and(
        eq(
          memoryProcessingAuthorities.fixtureNamespace,
          input.fixtureNamespace,
        ),
        eq(memoryProcessingAuthorities.ownerUserId, input.ownerUserId),
      ),
    )
    .limit(1);
  if (authority?.state !== "granted") {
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
        eq(livingMemoryProjections.kind, "personal_model"),
        eq(livingMemoryProjections.ownerUserId, input.ownerUserId),
      ),
    )
    .limit(1);
  if (!projection) return unavailable("projection_absent");
  if (projection.state !== "current" || projection.versionState !== "current") {
    return unavailable("projection_stale");
  }

  const parsedSnapshot = personalProjectionSnapshotSchema.safeParse(
    projection.snapshot,
  );
  if (
    !parsedSnapshot.success ||
    parsedSnapshot.data.ownerUserId !== input.ownerUserId ||
    projection.ownerUserId !== input.ownerUserId ||
    projection.relationshipId !== null ||
    hashLivingMemoryContent(parsedSnapshot.data) !== projection.contentHash
  ) {
    return unavailable("projection_invalid");
  }
  const entries = parsedSnapshot.data.entries;
  if (
    entries.some(
      (entry) =>
        entry.ownerUserId !== undefined &&
        entry.ownerUserId !== input.ownerUserId,
    )
  ) {
    return unavailable("projection_invalid");
  }
  const dependencies = await database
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
    dependencies.map((dependency) => [
      `${dependency.sourceAuthority}:${dependency.sourceId}:${dependency.sourceVersion}`,
      dependency,
    ]),
  );
  if (
    dependencies.length !== entries.length ||
    entries.some((entry) => {
      const dependency = dependencyByIdentity.get(identity(entry));
      return (
        !dependency ||
        dependency.sourceContentHash !== entry.sourceContentHash ||
        dependency.ownerUserId !== input.ownerUserId ||
        dependency.relationshipId !== null
      );
    })
  ) {
    return unavailable("projection_invalid");
  }

  const directPrivateEntries = entries.filter(
    (entry) => entry.sourceAuthority === "legacy_private_memory",
  );
  if (directPrivateEntries.length > 0) {
    const authorized = await database
      .select({
        id: privateMemoryItems.id,
        version: privateMemoryItems.currentVersion,
      })
      .from(privateMemoryItems)
      .innerJoin(
        privateMemoryItemVersions,
        and(
          eq(privateMemoryItemVersions.itemId, privateMemoryItems.id),
          eq(
            privateMemoryItemVersions.version,
            privateMemoryItems.currentVersion,
          ),
        ),
      )
      .innerJoin(
        privateOutcomes,
        and(
          eq(privateOutcomes.id, privateMemoryItems.sourceOutcomeId),
          eq(privateOutcomes.fixtureNamespace, input.fixtureNamespace),
          eq(privateOutcomes.ownerUserId, input.ownerUserId),
          eq(privateOutcomes.caseId, privateMemoryItems.caseId),
          eq(
            privateOutcomes.currentVersion,
            privateMemoryItems.sourceOutcomeVersion,
          ),
          eq(privateOutcomes.currentStatus, "submitted"),
        ),
      )
      .where(
        and(
          eq(privateMemoryItems.fixtureNamespace, input.fixtureNamespace),
          eq(privateMemoryItems.ownerUserId, input.ownerUserId),
          eq(privateMemoryItems.currentStatus, "active"),
          eq(privateMemoryItemVersions.purpose, "future_private_support"),
          inArray(
            privateMemoryItems.id,
            directPrivateEntries.map((entry) => entry.sourceId),
          ),
          privateMemoryHasApprovedLineage(),
        ),
      );
    if (
      directPrivateEntries.some(
        (entry) =>
          !authorized.some(
            (item) =>
              item.id === entry.sourceId &&
              item.version === entry.sourceVersion,
          ),
      )
    ) {
      return unavailable("dependency_stale");
    }
  }

  const legacyEntries = await loadLegacyPersonalMemoryEntriesUsing(
    database,
    input.fixtureNamespace,
    input.ownerUserId,
  );
  const legacyByIdentity = new Map(
    legacyEntries.map((entry) => [identity(entry), entry]),
  );
  for (const entry of entries) {
    if (entry.sourceAuthority === "legacy_shared_memory") {
      return unavailable("projection_invalid");
    }
    if (entry.sourceAuthority === "living_memory") continue;
    const current = legacyByIdentity.get(identity(entry));
    if (!current || !entriesMatch(entry, current)) {
      return unavailable("dependency_stale");
    }
  }

  const livingEntries = entries.filter(
    (entry) => entry.sourceAuthority === "living_memory",
  );
  const coveredLegacyIdentities = new Set(
    entries
      .filter(
        (entry) =>
          entry.sourceAuthority === "legacy_personal_context" ||
          entry.sourceAuthority === "legacy_private_memory",
      )
      .map(identity),
  );
  const livingStatements = new Set(
    livingEntries.map((entry) => entry.statement),
  );
  const livingEntryById = new Map(
    livingEntries.map((entry) => [entry.sourceId, entry]),
  );
  if (livingEntries.length > 0) {
    const rows = await database
      .select({
        itemId: livingMemoryItems.id,
        currentVersion: livingMemoryItems.currentVersion,
        state: livingMemoryItems.currentState,
        ownerUserId: livingMemoryItems.ownerUserId,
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
        hasForeignDependency: sql<boolean>`exists (
          select 1 from ${livingMemoryDependencies} d
          where d.item_id = ${livingMemoryItems.id}
            and d.item_version = ${livingMemoryItems.currentVersion}
            and d.fixture_namespace <> ${input.fixtureNamespace}
        )`,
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
          eq(livingMemoryItems.ownerUserId, input.ownerUserId),
          inArray(
            livingMemoryItems.id,
            livingEntries.map((entry) => entry.sourceId),
          ),
        ),
      );
    const rowsById = new Map(rows.map((row) => [row.itemId, row]));
    const itemDependencies = await database
      .select({
        itemId: livingMemoryDependencies.itemId,
        itemVersion: livingMemoryDependencies.itemVersion,
        sourceKind: livingMemoryDependencies.sourceKind,
        sourceId: livingMemoryDependencies.sourceId,
        sourceVersion: livingMemoryDependencies.sourceVersion,
        sourceContentHash: livingMemoryDependencies.sourceContentHash,
        sourceOwnerUserId: livingMemoryDependencies.sourceOwnerUserId,
        relationshipId: livingMemoryDependencies.relationshipId,
        privateItemId: privateMemoryItems.id,
        privateItemVersion: privateMemoryItems.currentVersion,
        privateItemStatus: privateMemoryItems.currentStatus,
        privateItemText: privateMemoryItemVersions.exactText,
        privateItemClaimType: privateMemoryItemVersions.claimType,
        privateItemPurpose: privateMemoryItemVersions.purpose,
        sourceOutcomeId: privateOutcomes.id,
        approvedLineage: sql<boolean>`${privateMemoryHasApprovedLineage()}`,
      })
      .from(livingMemoryDependencies)
      .innerJoin(
        livingMemoryItems,
        and(
          eq(livingMemoryItems.id, livingMemoryDependencies.itemId),
          eq(livingMemoryItems.fixtureNamespace, input.fixtureNamespace),
          eq(livingMemoryItems.ownerUserId, input.ownerUserId),
          eq(
            livingMemoryItems.currentVersion,
            livingMemoryDependencies.itemVersion,
          ),
        ),
      )
      .leftJoin(
        privateMemoryItems,
        and(
          eq(livingMemoryDependencies.sourceKind, "legacy_private_memory"),
          eq(privateMemoryItems.id, livingMemoryDependencies.sourceId),
          eq(privateMemoryItems.fixtureNamespace, input.fixtureNamespace),
          eq(privateMemoryItems.ownerUserId, input.ownerUserId),
        ),
      )
      .leftJoin(
        privateMemoryItemVersions,
        and(
          eq(privateMemoryItemVersions.itemId, privateMemoryItems.id),
          eq(
            privateMemoryItemVersions.version,
            privateMemoryItems.currentVersion,
          ),
        ),
      )
      .leftJoin(
        privateOutcomes,
        and(
          eq(privateOutcomes.id, privateMemoryItems.sourceOutcomeId),
          eq(privateOutcomes.fixtureNamespace, input.fixtureNamespace),
          eq(privateOutcomes.ownerUserId, input.ownerUserId),
          eq(privateOutcomes.caseId, privateMemoryItems.caseId),
          eq(
            privateOutcomes.currentVersion,
            privateMemoryItems.sourceOutcomeVersion,
          ),
          eq(privateOutcomes.currentStatus, "submitted"),
        ),
      )
      .where(
        and(
          eq(livingMemoryDependencies.fixtureNamespace, input.fixtureNamespace),
          inArray(
            livingMemoryDependencies.itemId,
            livingEntries.map((entry) => entry.sourceId),
          ),
        ),
      );
    const dependencyItemVersions = new Set(
      itemDependencies.map(
        (dependency) => `${dependency.itemId}:${dependency.itemVersion}`,
      ),
    );
    for (const dependency of itemDependencies) {
      const currentEntry = livingEntryById.get(dependency.itemId);
      if (
        currentEntry?.sourceVersion === dependency.itemVersion &&
        dependency.sourceKind === "legacy_private_memory" &&
        (dependency.sourceOwnerUserId !== input.ownerUserId ||
          dependency.relationshipId !== null ||
          dependency.privateItemId !== dependency.sourceId ||
          dependency.privateItemVersion !== dependency.sourceVersion ||
          dependency.privateItemStatus !== "active" ||
          dependency.privateItemPurpose !== "future_private_support" ||
          dependency.privateItemText === null ||
          dependency.privateItemClaimType === null ||
          dependency.sourceOutcomeId === null ||
          !dependency.approvedLineage ||
          dependency.sourceContentHash !==
            hashLivingMemoryContent({
              exactText: dependency.privateItemText,
              claimType: dependency.privateItemClaimType,
            }))
      ) {
        return unavailable("dependency_stale");
      }
      if (
        currentEntry?.sourceVersion === dependency.itemVersion &&
        (dependency.sourceKind === "legacy_personal_context" ||
          dependency.sourceKind === "legacy_private_memory")
      ) {
        coveredLegacyIdentities.add(
          `${dependency.sourceKind}:${dependency.sourceId}:${dependency.sourceVersion}`,
        );
      }
    }
    for (const entry of livingEntries) {
      const row = rowsById.get(entry.sourceId);
      if (
        !row ||
        row.hasForeignDependency ||
        row.currentVersion !== entry.sourceVersion ||
        row.state !== "active" ||
        row.ownerUserId !== input.ownerUserId ||
        row.relationshipId !== null ||
        row.contentHash !== entry.sourceContentHash ||
        row.statement !== entry.statement ||
        row.supportImplication !== entry.supportImplication ||
        row.memoryClass !== entry.memoryClass ||
        row.sensitivity !== entry.sensitivity ||
        row.assertionAuthority !== entry.assertionAuthority ||
        !row.purposes.includes("private_support") ||
        !row.purposes.includes("personal_model_maintenance") ||
        !row.consumers.includes("private_support_compiler") ||
        !row.consumers.includes("personal_model_compiler")
      ) {
        return unavailable("dependency_stale");
      }
      if (
        !dependencyItemVersions.has(`${entry.sourceId}:${entry.sourceVersion}`)
      ) {
        return unavailable("dependency_stale");
      }
      if (row.providerExposure !== "eligible") {
        return unavailable("provider_exposure_withheld");
      }
      if (
        row.reviewAt &&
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
    }
  }

  if (
    legacyEntries.some(
      (entry) =>
        !coveredLegacyIdentities.has(identity(entry)) &&
        !livingStatements.has(entry.statement),
    )
  ) {
    return unavailable("dependency_stale");
  }

  const remainingTotalCapacity = Math.max(
    0,
    privateConversationContextLimits.totalSourceCharacters -
      input.transcriptCharacters,
  );
  const characterCapacity = Math.min(
    privateConversationContextLimits.memoryCharacters,
    remainingTotalCapacity,
  );
  const eligibleEntries = entries.filter(
    (entry) => entry.sourceAuthority !== "legacy_personal_context",
  );
  const selected: PrivatePersonalProjectionSelectionEntry[] = [];
  let selectedCharacters = 0;
  for (const entry of eligibleEntries) {
    if (selected.length >= privateConversationContextLimits.memoryItems) break;
    const characters = entry.statement.length + entry.supportImplication.length;
    if (characters > characterCapacity - selectedCharacters) continue;
    selected.push({ ...entry, ordinal: selected.length });
    selectedCharacters += characters;
  }

  return {
    kind: "compiled",
    compilation: Object.freeze({
      policyVersion: privatePersonalProjectionSelectionPolicyVersion,
      projectionId: projection.id,
      projectionVersion: projection.version,
      projectionContentHash: projection.contentHash,
      selectionDigest: selectionDigest(
        projection.id,
        projection.version,
        selected,
      ),
      selectedCharacters,
      eligibleEntryCount: eligibleEntries.length,
      omittedByBudgetCount: eligibleEntries.length - selected.length,
      entries: Object.freeze(selected.map((entry) => Object.freeze(entry))),
    }),
  };
}

// The caller uses a savepoint so a conflicting NOWAIT lock can withhold
// publication without aborting the transaction that records its outcome.
export async function lockPrivatePersonalProjectionSourcesUsing(
  transaction: Transaction,
  input: Pick<CompileInput, "fixtureNamespace" | "ownerUserId">,
  compilation: PrivatePersonalProjectionCompilation,
): Promise<boolean> {
  const livingVersions = new Map(
    compilation.entries
      .filter(({ sourceAuthority }) => sourceAuthority === "living_memory")
      .map(({ sourceId, sourceVersion }) => [sourceId, sourceVersion]),
  );
  const livingIds = [...livingVersions.keys()];
  const readDependencies = async () => {
    if (livingIds.length === 0) return [];
    const rows = await transaction
      .select()
      .from(livingMemoryDependencies)
      .where(
        and(
          eq(livingMemoryDependencies.fixtureNamespace, input.fixtureNamespace),
          inArray(livingMemoryDependencies.itemId, livingIds),
        ),
      )
      .orderBy(
        asc(livingMemoryDependencies.itemId),
        asc(livingMemoryDependencies.itemVersion),
        asc(livingMemoryDependencies.sourceKind),
        asc(livingMemoryDependencies.sourceId),
        asc(livingMemoryDependencies.sourceVersion),
      );
    return rows.filter(
      ({ itemId, itemVersion }) => livingVersions.get(itemId) === itemVersion,
    );
  };
  const dependencies = await readDependencies();
  const privateIds = new Set(
    compilation.entries
      .filter(
        ({ sourceAuthority }) => sourceAuthority === "legacy_private_memory",
      )
      .map(({ sourceId }) => sourceId),
  );
  for (const dependency of dependencies) {
    if (dependency.sourceKind === "legacy_private_memory") {
      privateIds.add(dependency.sourceId);
    }
  }
  if (
    !(await lockPrivateReflectionMemorySources(
      transaction,
      input.fixtureNamespace,
      input.ownerUserId,
      [...privateIds].map((id) => ({ id })),
      { noWait: true },
    ))
  ) {
    return false;
  }
  if (livingIds.length === 0) return true;
  const items = await transaction
    .select({
      id: livingMemoryItems.id,
      version: livingMemoryItems.currentVersion,
    })
    .from(livingMemoryItems)
    .where(
      and(
        eq(livingMemoryItems.fixtureNamespace, input.fixtureNamespace),
        eq(livingMemoryItems.ownerUserId, input.ownerUserId),
        inArray(livingMemoryItems.id, livingIds),
      ),
    )
    .orderBy(asc(livingMemoryItems.id))
    .for("share", { noWait: true });
  return (
    items.length === livingIds.length &&
    items.every(({ id, version }) => livingVersions.get(id) === version) &&
    JSON.stringify(dependencies) === JSON.stringify(await readDependencies())
  );
}

export async function reauthorizePrivatePersonalProjectionUsing(
  database: Database,
  input: CompileInput,
  expected: PrivatePersonalProjectionCompilation,
) {
  const current = await compilePrivatePersonalProjectionUsing(database, input);
  return (
    current.kind === "compiled" &&
    current.compilation.projectionId === expected.projectionId &&
    current.compilation.projectionVersion === expected.projectionVersion &&
    current.compilation.projectionContentHash ===
      expected.projectionContentHash &&
    current.compilation.selectionDigest === expected.selectionDigest
  );
}
