import { randomUUID } from "node:crypto";

import { and, asc, eq, inArray, sql } from "drizzle-orm";

import type { EmorapyDatabase } from "@/server/data/database";
import {
  livingMemoryDependencies,
  livingMemoryItems,
  livingMemoryItemVersions,
  livingMemoryProjectionDependencies,
  livingMemoryProjections,
  livingMemoryProjectionVersions,
  memoryProcessingAuthorities,
  operationReceipts,
  relationshipParticipants,
  relationships,
} from "@/server/data/schema";
import { ApplicationError } from "@/shared/contracts/application-error";
import {
  livingMemoryProjectionPolicyVersion,
  type LegacyMemoryAdapterEntry,
  type LivingMemoryProjectionEntry,
  type LivingMemoryProjectionKind,
  type LivingMemoryProjectionSnapshot,
  type LivingMemoryProjectionView,
} from "@/shared/contracts/living-memory";

import {
  livingMemoryReceiptView,
  livingMemoryRequestFingerprint,
  requireLivingMemoryEnabled,
  validateLivingMemoryIdempotencyKey,
  type LivingMemoryDatabase,
} from "./living-memory-command-support";
import {
  loadLegacyPersonalMemoryEntriesUsing,
  loadLegacyRelationshipMemoryEntriesUsing,
} from "./living-memory-legacy-adapter";
import { markDependentLivingMemoryProjectionsStaleUsing } from "./living-memory-persistence";
import { hashLivingMemoryContent } from "./living-memory-policy";
import { invalidateLivingMemoryEnvelopePublicationsForProjectionUsing } from "./living-memory-support-envelope-publication-invalidation";
import { livingMemoryProjectionRequestSchema } from "./living-memory-request-schemas";

type Options = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  enabled: boolean;
  now?: () => Date;
  createId?: () => string;
}>;

type ProjectionTarget = Readonly<{
  kind: LivingMemoryProjectionKind;
  ownerUserId: string | null;
  relationshipId: string | null;
}>;

const rebuildCommand = "living_memory.projection.rebuild";
const staleLegacyCommand = "living_memory.projection.mark_legacy_stale";

function legacyAuthorityForSourceKind(
  kind: typeof livingMemoryDependencies.$inferSelect.sourceKind,
) {
  if (kind === "legacy_personal_context") return "legacy_personal_context";
  if (kind === "legacy_private_memory") return "legacy_private_memory";
  if (kind === "legacy_shared_memory") return "legacy_shared_memory";
  return null;
}

function dependencyIdentity(entry: LivingMemoryProjectionEntry) {
  return `${entry.sourceAuthority}:${entry.sourceId}:${entry.sourceVersion}`;
}

function projectionEntryFromLiving(
  row: typeof livingMemoryItemVersions.$inferSelect,
): LivingMemoryProjectionEntry {
  return {
    sourceAuthority: "living_memory",
    sourceId: row.itemId,
    sourceVersion: row.version,
    sourceContentHash: row.contentHash,
    memoryClass: row.memoryClass,
    statement: row.statement,
    supportImplication: row.supportImplication,
    sensitivity: row.sensitivity,
    assertionAuthority: row.assertionAuthority,
  };
}

function sortProjectionEntries(
  entries: readonly LivingMemoryProjectionEntry[],
) {
  return [...entries].sort((left, right) =>
    dependencyIdentity(left).localeCompare(dependencyIdentity(right)),
  );
}

export function createLivingMemoryProjectionService(options: Options) {
  const now = options.now ?? (() => new Date());
  const createId = options.createId ?? randomUUID;

  async function grantedUsing(database: LivingMemoryDatabase, userId: string) {
    const [authority] = await database
      .select({ state: memoryProcessingAuthorities.currentState })
      .from(memoryProcessingAuthorities)
      .where(
        and(
          eq(
            memoryProcessingAuthorities.fixtureNamespace,
            options.fixtureNamespace,
          ),
          eq(memoryProcessingAuthorities.ownerUserId, userId),
        ),
      )
      .limit(1);
    return authority?.state === "granted";
  }

  async function assertTargetAccessUsing(
    database: LivingMemoryDatabase,
    actorUserId: string,
    target: ProjectionTarget,
    write: boolean,
  ) {
    if (target.kind === "personal_model") {
      if (
        !target.ownerUserId ||
        target.relationshipId ||
        actorUserId !== target.ownerUserId
      ) {
        throw new ApplicationError("not_found");
      }
      if (write && !(await grantedUsing(database, actorUserId))) {
        throw new ApplicationError("consent_required");
      }
      return;
    }
    if (!target.relationshipId || target.ownerUserId) {
      throw new ApplicationError("invalid_request");
    }
    const [relationship] = await database
      .select({ status: relationships.status })
      .from(relationships)
      .where(
        and(
          eq(relationships.fixtureNamespace, options.fixtureNamespace),
          eq(relationships.id, target.relationshipId),
        ),
      )
      .limit(1);
    if (!relationship) throw new ApplicationError("not_found");
    const participants = await database
      .select({
        userId: relationshipParticipants.userId,
        accessEndedAt: relationshipParticipants.accessEndedAt,
      })
      .from(relationshipParticipants)
      .where(
        and(
          eq(
            relationshipParticipants.fixtureNamespace,
            options.fixtureNamespace,
          ),
          eq(relationshipParticipants.relationshipId, target.relationshipId),
        ),
      );
    const actor = participants.find(
      (participant) => participant.userId === actorUserId,
    );
    if (!actor || (write && actor.accessEndedAt !== null)) {
      throw new ApplicationError("not_found");
    }
    if (write) {
      if (relationship.status === "paused") {
        throw new ApplicationError("relationship_paused");
      }
      if (relationship.status === "unlinked") {
        throw new ApplicationError("relationship_unlinked");
      }
      const active = participants.filter(
        (participant) => participant.accessEndedAt === null,
      );
      if (
        active.length !== 2 ||
        (
          await Promise.all(
            active.map((participant) =>
              grantedUsing(database, participant.userId),
            ),
          )
        ).some((value) => !value)
      ) {
        throw new ApplicationError("consent_required");
      }
    }
  }

  async function currentProjectionUsing(
    database: LivingMemoryDatabase,
    target: ProjectionTarget,
  ) {
    const conditions = [
      eq(livingMemoryProjections.fixtureNamespace, options.fixtureNamespace),
      eq(livingMemoryProjections.kind, target.kind),
    ];
    if (target.kind === "personal_model" && target.ownerUserId) {
      conditions.push(
        eq(livingMemoryProjections.ownerUserId, target.ownerUserId),
      );
    } else if (target.relationshipId) {
      conditions.push(
        eq(livingMemoryProjections.relationshipId, target.relationshipId),
      );
    }
    const [projection] = await database
      .select()
      .from(livingMemoryProjections)
      .where(and(...conditions))
      .limit(1);
    return projection ?? null;
  }

  async function readProjectionUsing(
    database: LivingMemoryDatabase,
    actorUserId: string,
    projectionId: string,
  ): Promise<LivingMemoryProjectionView> {
    const [projection] = await database
      .select()
      .from(livingMemoryProjections)
      .where(
        and(
          eq(
            livingMemoryProjections.fixtureNamespace,
            options.fixtureNamespace,
          ),
          eq(livingMemoryProjections.id, projectionId),
        ),
      )
      .limit(1);
    if (!projection) throw new ApplicationError("not_found");
    await assertTargetAccessUsing(
      database,
      actorUserId,
      {
        kind: projection.kind,
        ownerUserId: projection.ownerUserId,
        relationshipId: projection.relationshipId,
      },
      false,
    );
    const [version] = await database
      .select()
      .from(livingMemoryProjectionVersions)
      .where(
        and(
          eq(livingMemoryProjectionVersions.projectionId, projection.id),
          eq(livingMemoryProjectionVersions.version, projection.currentVersion),
        ),
      )
      .limit(1);
    if (!version) throw new ApplicationError("internal_failure");
    return {
      id: projection.id,
      version: projection.currentVersion,
      state: projection.currentState,
      snapshot: version.snapshot,
      createdAt: projection.createdAt.toISOString(),
      updatedAt: projection.updatedAt.toISOString(),
    };
  }

  async function compileEntriesUsing(
    database: LivingMemoryDatabase,
    target: ProjectionTarget,
    changedAt: Date,
  ) {
    const targetCondition =
      target.kind === "personal_model" && target.ownerUserId
        ? eq(livingMemoryItems.ownerUserId, target.ownerUserId)
        : eq(livingMemoryItems.relationshipId, target.relationshipId!);
    const livingRows = await database
      .select({ version: livingMemoryItemVersions })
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
          eq(livingMemoryItems.fixtureNamespace, options.fixtureNamespace),
          targetCondition,
          eq(livingMemoryItems.currentState, "active"),
        ),
      )
      .orderBy(asc(livingMemoryItems.createdAt));
    const eligibleLivingRows = livingRows.filter(({ version }) =>
      target.kind === "personal_model"
        ? version.purposes.includes("personal_model_maintenance") &&
          version.consumers.includes("personal_model_compiler")
        : version.purposes.includes("relationship_model_maintenance") &&
          version.consumers.includes("relationship_model_compiler"),
    );
    const livingEntries = eligibleLivingRows.map((row) =>
      projectionEntryFromLiving(row.version),
    );

    const legacyEntries: readonly LegacyMemoryAdapterEntry[] =
      target.kind === "personal_model" && target.ownerUserId
        ? await loadLegacyPersonalMemoryEntriesUsing(
            database,
            options.fixtureNamespace,
            target.ownerUserId,
          )
        : await loadLegacyRelationshipMemoryEntriesUsing(
            database,
            options.fixtureNamespace,
            target.relationshipId!,
            changedAt,
          );
    const livingIds = eligibleLivingRows.map((row) => row.version.itemId);
    const shadowedLegacyKeys = new Set<string>();
    if (livingIds.length > 0) {
      const dependencies = await database
        .select()
        .from(livingMemoryDependencies)
        .where(
          and(
            eq(
              livingMemoryDependencies.fixtureNamespace,
              options.fixtureNamespace,
            ),
            inArray(livingMemoryDependencies.itemId, livingIds),
          ),
        );
      const currentVersionById = new Map(
        eligibleLivingRows.map((row) => [
          row.version.itemId,
          row.version.version,
        ]),
      );
      for (const dependency of dependencies) {
        if (
          currentVersionById.get(dependency.itemId) !== dependency.itemVersion
        ) {
          continue;
        }
        const authority = legacyAuthorityForSourceKind(dependency.sourceKind);
        if (authority) {
          shadowedLegacyKeys.add(
            `${authority}:${dependency.sourceId}:${dependency.sourceVersion}`,
          );
        }
      }
    }
    const seenStatements = new Set(
      livingEntries.map((entry) => entry.statement),
    );
    const admittedLegacy = legacyEntries.filter((entry) => {
      if (
        shadowedLegacyKeys.has(dependencyIdentity(entry)) ||
        seenStatements.has(entry.statement)
      ) {
        return false;
      }
      seenStatements.add(entry.statement);
      return true;
    });
    return sortProjectionEntries([...livingEntries, ...admittedLegacy]);
  }

  async function rebuild(
    actorUserId: string,
    rawTarget: ProjectionTarget,
    idempotencyKey: string,
  ) {
    requireLivingMemoryEnabled(options.enabled);
    validateLivingMemoryIdempotencyKey(idempotencyKey);
    const parsed = livingMemoryProjectionRequestSchema.safeParse(rawTarget);
    if (!parsed.success) throw new ApplicationError("invalid_request");
    const target = parsed.data;
    const requestFingerprint = livingMemoryRequestFingerprint(target);
    const [existingReceipt] = await options.database
      .select()
      .from(operationReceipts)
      .where(
        and(
          eq(operationReceipts.fixtureNamespace, options.fixtureNamespace),
          eq(operationReceipts.actorUserId, actorUserId),
          eq(operationReceipts.commandType, rebuildCommand),
          eq(operationReceipts.idempotencyKey, idempotencyKey),
        ),
      )
      .limit(1);
    if (existingReceipt) {
      if (existingReceipt.requestFingerprint !== requestFingerprint) {
        throw new ApplicationError("duplicate_mismatch");
      }
      return {
        projection: await readProjectionUsing(
          options.database,
          actorUserId,
          existingReceipt.targetId,
        ),
        receipt: livingMemoryReceiptView(existingReceipt, "replayed"),
      };
    }

    return options.database.transaction(async (transaction) => {
      await assertTargetAccessUsing(transaction, actorUserId, target, true);
      const lockResult =
        target.kind === "personal_model"
          ? await transaction.execute(sql`
              select id from users
              where fixture_namespace = ${options.fixtureNamespace}
                and id = ${target.ownerUserId}
              for update
            `)
          : await transaction.execute(sql`
              select id from relationships
              where fixture_namespace = ${options.fixtureNamespace}
                and id = ${target.relationshipId}
              for update
            `);
      if (lockResult.rowCount !== 1) throw new ApplicationError("not_found");
      const current = await currentProjectionUsing(transaction, target);
      const projectionId = current?.id ?? createId();
      const nextVersion = (current?.currentVersion ?? 0) + 1;
      const changedAt = now();
      const [replacedVersion] = current
        ? await transaction
            .select({ contentHash: livingMemoryProjectionVersions.contentHash })
            .from(livingMemoryProjectionVersions)
            .where(
              and(
                eq(livingMemoryProjectionVersions.projectionId, current.id),
                eq(
                  livingMemoryProjectionVersions.version,
                  current.currentVersion,
                ),
              ),
            )
            .limit(1)
        : [null];
      if (current && !replacedVersion) {
        throw new ApplicationError("internal_failure");
      }
      const entries = await compileEntriesUsing(transaction, target, changedAt);
      const snapshot: LivingMemoryProjectionSnapshot = {
        policyVersion: livingMemoryProjectionPolicyVersion,
        kind: target.kind,
        ownerUserId: target.ownerUserId,
        relationshipId: target.relationshipId,
        entries,
      };
      const operationId = createId();
      await transaction.insert(operationReceipts).values({
        id: operationId,
        actorUserId,
        commandType: rebuildCommand,
        idempotencyKey,
        requestFingerprint,
        targetId: projectionId,
        resultingVersion: nextVersion,
        committedAt: changedAt,
        fixtureNamespace: options.fixtureNamespace,
      });
      if (!current) {
        await transaction.insert(livingMemoryProjections).values({
          id: projectionId,
          ...target,
          currentVersion: 1,
          currentState: "current",
          createdAt: changedAt,
          updatedAt: changedAt,
          fixtureNamespace: options.fixtureNamespace,
        });
      } else {
        const updated = await transaction
          .update(livingMemoryProjections)
          .set({
            currentVersion: nextVersion,
            currentState: "current",
            updatedAt: changedAt,
          })
          .where(
            and(
              eq(livingMemoryProjections.id, projectionId),
              eq(
                livingMemoryProjections.currentVersion,
                current.currentVersion,
              ),
            ),
          )
          .returning({ id: livingMemoryProjections.id });
        if (updated.length !== 1) throw new ApplicationError("stale_version");
      }
      await transaction.insert(livingMemoryProjectionVersions).values({
        projectionId,
        version: nextVersion,
        state: "current",
        snapshot,
        contentHash: hashLivingMemoryContent(snapshot),
        operation: current ? "rebuild" : "create",
        operationId,
        createdAt: changedAt,
        fixtureNamespace: options.fixtureNamespace,
      });
      if (entries.length > 0) {
        await transaction.insert(livingMemoryProjectionDependencies).values(
          entries.map((entry) => ({
            projectionId,
            projectionVersion: nextVersion,
            sourceAuthority: entry.sourceAuthority,
            sourceId: entry.sourceId,
            sourceVersion: entry.sourceVersion,
            sourceContentHash: entry.sourceContentHash,
            ownerUserId: target.ownerUserId,
            relationshipId: target.relationshipId,
            fixtureNamespace: options.fixtureNamespace,
          })),
        );
      }
      if (current && replacedVersion) {
        await invalidateLivingMemoryEnvelopePublicationsForProjectionUsing(
          transaction,
          {
            fixtureNamespace: options.fixtureNamespace,
            projectionId: current.id,
            projectionVersion: current.currentVersion,
            projectionContentHash: replacedVersion.contentHash,
            changedAt,
            createId,
          },
        );
      }
      const [receipt] = await transaction
        .select()
        .from(operationReceipts)
        .where(eq(operationReceipts.id, operationId))
        .limit(1);
      if (!receipt) throw new ApplicationError("internal_failure");
      return {
        projection: await readProjectionUsing(
          transaction,
          actorUserId,
          projectionId,
        ),
        receipt: livingMemoryReceiptView(receipt, "created"),
      };
    });
  }

  async function markLegacySourceStale(
    actorUserId: string,
    input: Readonly<{
      sourceAuthority:
        | "legacy_personal_context"
        | "legacy_private_memory"
        | "legacy_shared_memory";
      sourceId: string;
      sourceVersion: number;
      sourceContentHash: string;
      ownerUserId: string | null;
      relationshipId: string | null;
      idempotencyKey: string;
    }>,
  ) {
    requireLivingMemoryEnabled(options.enabled);
    validateLivingMemoryIdempotencyKey(input.idempotencyKey);
    const personal = input.sourceAuthority !== "legacy_shared_memory";
    const target: ProjectionTarget = personal
      ? {
          kind: "personal_model",
          ownerUserId: input.ownerUserId,
          relationshipId: null,
        }
      : {
          kind: "relationship_model",
          ownerUserId: null,
          relationshipId: input.relationshipId,
        };
    await assertTargetAccessUsing(options.database, actorUserId, target, true);
    const requestFingerprint = livingMemoryRequestFingerprint(input);
    const [existing] = await options.database
      .select()
      .from(operationReceipts)
      .where(
        and(
          eq(operationReceipts.fixtureNamespace, options.fixtureNamespace),
          eq(operationReceipts.actorUserId, actorUserId),
          eq(operationReceipts.commandType, staleLegacyCommand),
          eq(operationReceipts.idempotencyKey, input.idempotencyKey),
        ),
      )
      .limit(1);
    if (existing) {
      if (existing.requestFingerprint !== requestFingerprint) {
        throw new ApplicationError("duplicate_mismatch");
      }
      const staleVersions = await options.database
        .select({ projectionId: livingMemoryProjectionVersions.projectionId })
        .from(livingMemoryProjectionVersions)
        .where(eq(livingMemoryProjectionVersions.operationId, existing.id));
      return {
        staleProjectionCount: staleVersions.length,
        receipt: livingMemoryReceiptView(existing, "replayed"),
      };
    }
    return options.database.transaction(async (transaction) => {
      const operationId = createId();
      const changedAt = now();
      await transaction.insert(operationReceipts).values({
        id: operationId,
        actorUserId,
        commandType: staleLegacyCommand,
        idempotencyKey: input.idempotencyKey,
        requestFingerprint,
        targetId: input.sourceId,
        resultingVersion: 1,
        committedAt: changedAt,
        fixtureNamespace: options.fixtureNamespace,
      });
      const staleProjectionCount =
        await markDependentLivingMemoryProjectionsStaleUsing(transaction, {
          fixtureNamespace: options.fixtureNamespace,
          sourceAuthority: input.sourceAuthority,
          sourceId: input.sourceId,
          sourceVersion: input.sourceVersion,
          sourceContentHash: input.sourceContentHash,
          operationId,
          changedAt,
        });
      const [receipt] = await transaction
        .select()
        .from(operationReceipts)
        .where(eq(operationReceipts.id, operationId))
        .limit(1);
      if (!receipt) throw new ApplicationError("internal_failure");
      return {
        staleProjectionCount,
        receipt: livingMemoryReceiptView(receipt, "created"),
      };
    });
  }

  async function listForActor(actorUserId: string) {
    requireLivingMemoryEnabled(options.enabled);
    const own = await options.database
      .select({ id: livingMemoryProjections.id })
      .from(livingMemoryProjections)
      .where(
        and(
          eq(
            livingMemoryProjections.fixtureNamespace,
            options.fixtureNamespace,
          ),
          eq(livingMemoryProjections.ownerUserId, actorUserId),
        ),
      );
    const memberships = await options.database
      .select({ relationshipId: relationshipParticipants.relationshipId })
      .from(relationshipParticipants)
      .where(
        and(
          eq(
            relationshipParticipants.fixtureNamespace,
            options.fixtureNamespace,
          ),
          eq(relationshipParticipants.userId, actorUserId),
        ),
      );
    const relationshipIds = memberships.map((row) => row.relationshipId);
    const shared =
      relationshipIds.length === 0
        ? []
        : await options.database
            .select({ id: livingMemoryProjections.id })
            .from(livingMemoryProjections)
            .where(
              and(
                eq(
                  livingMemoryProjections.fixtureNamespace,
                  options.fixtureNamespace,
                ),
                inArray(
                  livingMemoryProjections.relationshipId,
                  relationshipIds,
                ),
              ),
            );
    return Promise.all(
      [...own, ...shared].map((projection) =>
        readProjectionUsing(options.database, actorUserId, projection.id),
      ),
    );
  }

  return {
    rebuild,
    read: readProjectionUsing.bind(null, options.database),
    listForActor,
    markLegacySourceStale,
  };
}
