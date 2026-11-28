import { randomUUID } from "node:crypto";

import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { z } from "zod";

import type { EmorapyDatabase } from "@/server/data/database";
import {
  livingMemoryDependencies,
  livingMemoryItems,
  livingMemoryItemVersions,
  memoryProcessingAuthorities,
  operationReceipts,
  privateModelRuns,
  relationshipParticipants,
  relationships,
  sharedLivingMemoryRuns,
} from "@/server/data/schema";
import { ApplicationError } from "@/shared/contracts/application-error";
import type {
  LivingMemoryAtom,
  LivingMemoryDependency,
  LivingMemoryItemView,
  LivingMemoryTarget,
  LivingMemoryVersionOrigin,
} from "@/shared/contracts/living-memory";

import {
  livingMemoryReceiptView,
  livingMemoryRequestFingerprint,
  requireLivingMemoryEnabled,
  validateLivingMemoryIdempotencyKey,
  type LivingMemoryDatabase,
  type LivingMemoryTransaction,
} from "./living-memory-command-support";
import {
  appendLivingMemoryLifecycleVersionUsing,
  markDependentLivingMemoryProjectionsStaleUsing,
  markTargetLivingMemoryProjectionStaleUsing,
} from "./living-memory-persistence";
import {
  assertLivingMemoryPolicy,
  hashLivingMemoryContent,
  nextLivingMemoryState,
} from "./living-memory-policy";
import { assertLivingMemorySourceAuthorityUsing } from "./living-memory-source-authority";
import {
  invalidateLivingMemoryDependentsForSourceMutationUsing,
  type LivingMemorySourceMutationInput,
} from "./living-memory-source-mutation";
import {
  changeLivingMemoryItemRequestSchema,
  createLivingMemoryItemRequestSchema,
} from "./living-memory-request-schemas";

type Options = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  enabled: boolean;
  now?: () => Date;
  createId?: () => string;
}>;

type CreateInput = Readonly<{
  target: LivingMemoryTarget;
  state: "provisional" | "active";
  versionOrigin: LivingMemoryVersionOrigin;
  atom: LivingMemoryAtom;
  dependencies: readonly LivingMemoryDependency[];
  idempotencyKey: string;
}>;
export type LivingMemoryChangeInput = Readonly<{
  action:
    "correct" | "promote" | "reject" | "withdraw" | "invalidate" | "expire";
  expectedVersion: number;
  atom?: LivingMemoryAtom;
  dependencies?: readonly LivingMemoryDependency[];
  idempotencyKey: string;
}>;
const createCommand = "living_memory.item.create";
const commandByAction = {
  correct: "living_memory.item.correct",
  promote: "living_memory.item.promote",
  reject: "living_memory.item.reject",
  withdraw: "living_memory.item.withdraw",
  invalidate: "living_memory.item.invalidate",
  expire: "living_memory.item.expire",
} as const;

function atomFromVersion(
  version: typeof livingMemoryItemVersions.$inferSelect,
): LivingMemoryAtom {
  return {
    statement: version.statement,
    supportImplication: version.supportImplication,
    memoryClass: version.memoryClass,
    sensitivity: version.sensitivity,
    assertionAuthority: version.assertionAuthority,
    timeHorizon: version.timeHorizon,
    confidencePermille: version.confidencePermille,
    sourceDiversity: version.sourceDiversity,
    purposes: version.purposes,
    consumers: version.consumers,
    providerExposure: version.providerExposure,
    reviewAt: version.reviewAt?.toISOString() ?? null,
    expiresAt: version.expiresAt?.toISOString() ?? null,
  };
}

function targetFromItem(
  item: typeof livingMemoryItems.$inferSelect,
): LivingMemoryTarget {
  if (
    item.scope === "owner_private" &&
    item.ownerUserId &&
    item.subjectUserId &&
    !item.relationshipId
  ) {
    return {
      scope: "owner_private",
      ownerUserId: item.ownerUserId,
      subjectUserId: item.subjectUserId,
      relationshipId: null,
    };
  }
  if (
    item.scope === "relationship" &&
    item.relationshipId &&
    !item.ownerUserId
  ) {
    return {
      scope: "relationship",
      ownerUserId: null,
      subjectUserId: item.subjectUserId,
      relationshipId: item.relationshipId,
    };
  }
  throw new ApplicationError("internal_failure");
}

function dependencyView(
  dependency: typeof livingMemoryDependencies.$inferSelect,
): LivingMemoryDependency {
  return {
    sourceKind: dependency.sourceKind,
    sourceId: dependency.sourceId,
    sourceVersion: dependency.sourceVersion,
    sourceContentHash: dependency.sourceContentHash,
    sourceOwnerUserId: dependency.sourceOwnerUserId,
    relationshipId: dependency.relationshipId,
    role: dependency.role,
  };
}

function assertNotExpiredForAdmission(atom: LivingMemoryAtom, changedAt: Date) {
  if (
    atom.expiresAt !== null &&
    Date.parse(atom.expiresAt) <= changedAt.getTime()
  ) {
    throw new ApplicationError("invalid_transition");
  }
}

function versionOriginFromVersion(
  version: typeof livingMemoryItemVersions.$inferSelect,
): LivingMemoryVersionOrigin {
  if (
    version.versionOriginKind === "owner_direct" &&
    version.originPrivateModelRunId === null &&
    version.originSharedModelRunId === null
  ) {
    return { kind: "owner_direct", privateModelRunId: null };
  }
  if (
    version.versionOriginKind === "private_model_extracted" &&
    version.originPrivateModelRunId &&
    version.originSharedModelRunId === null
  ) {
    return {
      kind: "private_model_extracted",
      privateModelRunId: version.originPrivateModelRunId,
    };
  }
  if (
    version.versionOriginKind === "shared_model_extracted" &&
    version.originPrivateModelRunId === null &&
    version.originSharedModelRunId
  ) {
    return {
      kind: "shared_model_extracted",
      privateModelRunId: null,
      sharedModelRunId: version.originSharedModelRunId,
    };
  }
  throw new ApplicationError("internal_failure");
}

export function createLivingMemoryItemService(options: Options) {
  const now = options.now ?? (() => new Date());
  const createId = options.createId ?? randomUUID;

  async function readAuthorityUsing(
    database: LivingMemoryDatabase,
    userId: string,
  ) {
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

  async function readRelationshipParticipantsUsing(
    database: LivingMemoryDatabase,
    relationshipId: string,
    accessMode: false | "expand" | "reduce",
  ) {
    const [relationship] = await database
      .select({ status: relationships.status })
      .from(relationships)
      .where(
        and(
          eq(relationships.id, relationshipId),
          eq(relationships.fixtureNamespace, options.fixtureNamespace),
        ),
      )
      .limit(1);
    if (!relationship) throw new ApplicationError("not_found");
    if (accessMode === "expand" && relationship.status === "paused") {
      throw new ApplicationError("relationship_paused");
    }
    if (accessMode === "expand" && relationship.status === "unlinked") {
      throw new ApplicationError("relationship_unlinked");
    }
    return database
      .select({
        userId: relationshipParticipants.userId,
        accessEndedAt: relationshipParticipants.accessEndedAt,
      })
      .from(relationshipParticipants)
      .where(
        and(
          eq(relationshipParticipants.relationshipId, relationshipId),
          eq(
            relationshipParticipants.fixtureNamespace,
            options.fixtureNamespace,
          ),
        ),
      );
  }

  async function assertTargetAccessUsing(
    database: LivingMemoryDatabase,
    actorUserId: string,
    target: LivingMemoryTarget,
    accessMode: false | "expand" | "reduce",
  ) {
    if (target.scope === "owner_private") {
      if (target.ownerUserId !== actorUserId) {
        throw new ApplicationError("not_found");
      }
      if (
        accessMode === "expand" &&
        !(await readAuthorityUsing(database, actorUserId))
      ) {
        throw new ApplicationError("consent_required");
      }
      return;
    }
    const participants = await readRelationshipParticipantsUsing(
      database,
      target.relationshipId,
      accessMode,
    );
    const actor = participants.find(
      (participant) => participant.userId === actorUserId,
    );
    if (!actor || (accessMode === "expand" && actor.accessEndedAt !== null)) {
      throw new ApplicationError("not_found");
    }
    if (accessMode === "expand") {
      const activeParticipants = participants.filter(
        (participant) => participant.accessEndedAt === null,
      );
      if (activeParticipants.length !== 2) {
        throw new ApplicationError("invalid_transition");
      }
      const decisions = await Promise.all(
        activeParticipants.map((participant) =>
          readAuthorityUsing(database, participant.userId),
        ),
      );
      if (decisions.some((granted) => !granted)) {
        throw new ApplicationError("consent_required");
      }
    }
    return participants;
  }

  function assertRelationshipSourceParticipants(
    target: LivingMemoryTarget,
    dependencies: readonly LivingMemoryDependency[],
    participants:
      | readonly Readonly<{ userId: string; accessEndedAt: Date | null }>[]
      | undefined,
  ) {
    if (target.scope !== "relationship") return;
    if (!participants) throw new ApplicationError("internal_failure");
    const activeUserIds = new Set(
      participants
        .filter((participant) => participant.accessEndedAt === null)
        .map((participant) => participant.userId),
    );
    if (target.subjectUserId && !activeUserIds.has(target.subjectUserId)) {
      throw new ApplicationError("forbidden");
    }
    if (
      dependencies.some(
        (dependency) =>
          dependency.sourceOwnerUserId !== null &&
          !activeUserIds.has(dependency.sourceOwnerUserId),
      )
    ) {
      throw new ApplicationError("forbidden");
    }
  }

  async function readItemUsing(
    database: LivingMemoryDatabase,
    actorUserId: string,
    itemId: string,
  ): Promise<LivingMemoryItemView> {
    const [item] = await database
      .select()
      .from(livingMemoryItems)
      .where(
        and(
          eq(livingMemoryItems.fixtureNamespace, options.fixtureNamespace),
          eq(livingMemoryItems.id, itemId),
        ),
      )
      .limit(1);
    if (!item) throw new ApplicationError("not_found");
    const target = targetFromItem(item);
    await assertTargetAccessUsing(database, actorUserId, target, false);
    const [version] = await database
      .select()
      .from(livingMemoryItemVersions)
      .where(
        and(
          eq(livingMemoryItemVersions.itemId, item.id),
          eq(livingMemoryItemVersions.version, item.currentVersion),
        ),
      )
      .limit(1);
    if (!version) throw new ApplicationError("internal_failure");
    const dependencies = await database
      .select()
      .from(livingMemoryDependencies)
      .where(
        and(
          eq(livingMemoryDependencies.itemId, item.id),
          eq(livingMemoryDependencies.itemVersion, item.currentVersion),
        ),
      )
      .orderBy(
        asc(livingMemoryDependencies.role),
        asc(livingMemoryDependencies.sourceKind),
        asc(livingMemoryDependencies.sourceId),
      );
    return {
      ...target,
      id: item.id,
      version: item.currentVersion,
      state: item.currentState,
      versionOrigin: versionOriginFromVersion(version),
      atom: atomFromVersion(version),
      dependencies: dependencies.map(dependencyView),
      createdAt: item.createdAt.toISOString(),
      updatedAt: item.updatedAt.toISOString(),
      withdrawnAt: item.withdrawnAt?.toISOString() ?? null,
      invalidatedAt: item.invalidatedAt?.toISOString() ?? null,
    };
  }

  async function replayItemOperation(
    database: LivingMemoryDatabase,
    actorUserId: string,
    commandType: string,
    idempotencyKey: string,
    requestFingerprint: string,
  ) {
    const [receipt] = await database
      .select()
      .from(operationReceipts)
      .where(
        and(
          eq(operationReceipts.fixtureNamespace, options.fixtureNamespace),
          eq(operationReceipts.actorUserId, actorUserId),
          eq(operationReceipts.commandType, commandType),
          eq(operationReceipts.idempotencyKey, idempotencyKey),
        ),
      )
      .limit(1);
    if (!receipt) return null;
    if (receipt.requestFingerprint !== requestFingerprint) {
      throw new ApplicationError("duplicate_mismatch");
    }
    return {
      item: await readItemUsing(database, actorUserId, receipt.targetId),
      receipt: livingMemoryReceiptView(receipt, "replayed"),
    };
  }

  async function lockTarget(
    transaction: LivingMemoryTransaction,
    target: LivingMemoryTarget,
  ) {
    const result =
      target.scope === "owner_private"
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
    if (result.rowCount !== 1) throw new ApplicationError("not_found");
  }

  async function lockItem(
    transaction: LivingMemoryTransaction,
    itemId: string,
  ) {
    const result = await transaction.execute(sql`
      select id from living_memory_items
      where fixture_namespace = ${options.fixtureNamespace}
        and id = ${itemId}
      for update
    `);
    if (result.rowCount !== 1) throw new ApplicationError("not_found");
  }

  async function assertVersionOriginUsing(
    transaction: LivingMemoryTransaction,
    actorUserId: string,
    target: LivingMemoryTarget,
    origin: LivingMemoryVersionOrigin,
  ) {
    if (origin.kind === "owner_direct") return;
    const [run] =
      origin.kind === "private_model_extracted"
        ? await transaction
            .select({ id: privateModelRuns.id })
            .from(privateModelRuns)
            .where(
              and(
                eq(privateModelRuns.fixtureNamespace, options.fixtureNamespace),
                eq(privateModelRuns.id, origin.privateModelRunId),
                eq(privateModelRuns.ownerUserId, actorUserId),
                eq(privateModelRuns.status, "validated"),
              ),
            )
            .limit(1)
        : target.scope === "relationship"
          ? await transaction
              .select({ id: sharedLivingMemoryRuns.id })
              .from(sharedLivingMemoryRuns)
              .where(
                and(
                  eq(
                    sharedLivingMemoryRuns.fixtureNamespace,
                    options.fixtureNamespace,
                  ),
                  eq(sharedLivingMemoryRuns.id, origin.sharedModelRunId),
                  eq(
                    sharedLivingMemoryRuns.relationshipId,
                    target.relationshipId,
                  ),
                  eq(sharedLivingMemoryRuns.status, "validated"),
                ),
              )
              .limit(1)
          : [];
    if (!run) throw new ApplicationError("forbidden");
  }

  async function lockChangeSourcesBeforeItemUsing(
    transaction: LivingMemoryTransaction,
    actorUserId: string,
    itemId: string,
    request: z.infer<typeof changeLivingMemoryItemRequestSchema>,
    changedAt: Date,
  ) {
    if (request.action !== "correct" && request.action !== "promote") return;
    const [item] = await transaction
      .select()
      .from(livingMemoryItems)
      .where(
        and(
          eq(livingMemoryItems.fixtureNamespace, options.fixtureNamespace),
          eq(livingMemoryItems.id, itemId),
        ),
      )
      .limit(1);
    if (!item) throw new ApplicationError("not_found");
    const target = targetFromItem(item);
    await assertTargetAccessUsing(transaction, actorUserId, target, "expand");
    if (
      target.scope === "relationship" &&
      (request.action === "promote" ||
        (request.action === "correct" && item.currentState === "active"))
    ) {
      throw new ApplicationError("invalid_transition");
    }
    if (item.currentVersion !== request.expectedVersion) {
      throw new ApplicationError("stale_version", {
        currentVersion: item.currentVersion,
        currentState: item.currentState,
      });
    }
    const [current] = await transaction
      .select()
      .from(livingMemoryItemVersions)
      .where(
        and(
          eq(livingMemoryItemVersions.itemId, item.id),
          eq(livingMemoryItemVersions.version, item.currentVersion),
        ),
      )
      .limit(1);
    if (!current) throw new ApplicationError("internal_failure");
    const currentDependencies = await transaction
      .select()
      .from(livingMemoryDependencies)
      .where(
        and(
          eq(livingMemoryDependencies.itemId, item.id),
          eq(livingMemoryDependencies.itemVersion, item.currentVersion),
        ),
      );
    const nextAtom = request.atom ?? atomFromVersion(current);
    const nextDependencies =
      request.dependencies ?? currentDependencies.map(dependencyView);
    assertNotExpiredForAdmission(nextAtom, changedAt);
    assertLivingMemoryPolicy({
      target,
      state: nextLivingMemoryState(item.currentState, request.action) as
        "active" | "provisional",
      versionOrigin: { kind: "owner_direct", privateModelRunId: null },
      atom: nextAtom,
      dependencies: nextDependencies,
    });
    await assertLivingMemorySourceAuthorityUsing(transaction, {
      fixtureNamespace: options.fixtureNamespace,
      target,
      dependencies: nextDependencies,
      now: changedAt,
    });
  }

  function prepareCreate(rawInput: CreateInput) {
    requireLivingMemoryEnabled(options.enabled);
    validateLivingMemoryIdempotencyKey(rawInput.idempotencyKey);
    const { idempotencyKey, ...request } = rawInput;
    const parsed = createLivingMemoryItemRequestSchema.safeParse(request);
    if (!parsed.success) throw new ApplicationError("invalid_request");
    if (
      parsed.data.state === "active" &&
      (parsed.data.atom.assertionAuthority === "provisional_inference" ||
        ((parsed.data.atom.sensitivity === "high" ||
          parsed.data.atom.sensitivity === "restricted") &&
          parsed.data.atom.purposes.includes("shared_support_adaptation")))
    ) {
      throw new ApplicationError("invalid_transition");
    }
    assertLivingMemoryPolicy(parsed.data);
    return {
      idempotencyKey,
      request: parsed.data,
      requestFingerprint: livingMemoryRequestFingerprint(parsed.data),
    };
  }

  async function createPreparedUsing(
    transaction: LivingMemoryTransaction,
    actorUserId: string,
    prepared: ReturnType<typeof prepareCreate>,
  ) {
    await lockTarget(transaction, prepared.request.target);
    const participants = await assertTargetAccessUsing(
      transaction,
      actorUserId,
      prepared.request.target,
      "expand",
    );
    assertRelationshipSourceParticipants(
      prepared.request.target,
      prepared.request.dependencies,
      participants,
    );
    const changedAt = now();
    assertNotExpiredForAdmission(prepared.request.atom, changedAt);
    await assertVersionOriginUsing(
      transaction,
      actorUserId,
      prepared.request.target,
      prepared.request.versionOrigin,
    );
    await assertLivingMemorySourceAuthorityUsing(transaction, {
      fixtureNamespace: options.fixtureNamespace,
      target: prepared.request.target,
      dependencies: prepared.request.dependencies,
      now: changedAt,
    });
    const transactionReplay = await replayItemOperation(
      transaction,
      actorUserId,
      createCommand,
      prepared.idempotencyKey,
      prepared.requestFingerprint,
    );
    if (transactionReplay) return transactionReplay;

    const itemId = createId();
    const operationId = createId();
    const versionSnapshot = {
      ...prepared.request.target,
      state: prepared.request.state,
      ...prepared.request.atom,
      reviewAt: prepared.request.atom.reviewAt
        ? new Date(prepared.request.atom.reviewAt)
        : null,
      expiresAt: prepared.request.atom.expiresAt
        ? new Date(prepared.request.atom.expiresAt)
        : null,
    };
    await transaction.insert(operationReceipts).values({
      id: operationId,
      actorUserId,
      commandType: createCommand,
      idempotencyKey: prepared.idempotencyKey,
      requestFingerprint: prepared.requestFingerprint,
      targetId: itemId,
      resultingVersion: 1,
      committedAt: changedAt,
      fixtureNamespace: options.fixtureNamespace,
    });
    await transaction.insert(livingMemoryItems).values({
      id: itemId,
      ...prepared.request.target,
      currentVersion: 1,
      currentState: prepared.request.state,
      createdAt: changedAt,
      updatedAt: changedAt,
      fixtureNamespace: options.fixtureNamespace,
    });
    await transaction.insert(livingMemoryItemVersions).values({
      itemId,
      version: 1,
      ...versionSnapshot,
      contentHash: hashLivingMemoryContent({
        ...prepared.request.target,
        state: prepared.request.state,
        atom: prepared.request.atom,
      }),
      operation: "create",
      operationId,
      versionOriginKind: prepared.request.versionOrigin.kind,
      originPrivateModelRunId: prepared.request.versionOrigin.privateModelRunId,
      originSharedModelRunId:
        prepared.request.versionOrigin.kind === "shared_model_extracted"
          ? prepared.request.versionOrigin.sharedModelRunId
          : null,
      createdByUserId:
        prepared.request.versionOrigin.kind === "owner_direct"
          ? actorUserId
          : null,
      createdAt: changedAt,
      fixtureNamespace: options.fixtureNamespace,
    });
    await transaction.insert(livingMemoryDependencies).values(
      prepared.request.dependencies.map((dependency) => ({
        itemId,
        itemVersion: 1,
        ...dependency,
        fixtureNamespace: options.fixtureNamespace,
      })),
    );
    if (prepared.request.state === "active") {
      await markTargetLivingMemoryProjectionStaleUsing(transaction, {
        fixtureNamespace: options.fixtureNamespace,
        ownerUserId: prepared.request.target.ownerUserId,
        relationshipId: prepared.request.target.relationshipId,
        operationId,
        changedAt,
      });
    }
    const [receipt] = await transaction
      .select()
      .from(operationReceipts)
      .where(eq(operationReceipts.id, operationId))
      .limit(1);
    if (!receipt) throw new ApplicationError("internal_failure");
    return {
      item: await readItemUsing(transaction, actorUserId, itemId),
      receipt: livingMemoryReceiptView(receipt, "created"),
    };
  }

  async function createInTransaction(
    transaction: LivingMemoryTransaction,
    actorUserId: string,
    rawInput: CreateInput,
  ) {
    return createPreparedUsing(
      transaction,
      actorUserId,
      prepareCreate(rawInput),
    );
  }

  async function create(actorUserId: string, rawInput: CreateInput) {
    const prepared = prepareCreate(rawInput);
    const replay = await replayItemOperation(
      options.database,
      actorUserId,
      createCommand,
      prepared.idempotencyKey,
      prepared.requestFingerprint,
    );
    if (replay) return replay;

    return options.database.transaction((transaction) =>
      createPreparedUsing(transaction, actorUserId, prepared),
    );
  }

  function prepareChange(itemId: string, rawInput: LivingMemoryChangeInput) {
    requireLivingMemoryEnabled(options.enabled);
    validateLivingMemoryIdempotencyKey(rawInput.idempotencyKey);
    const { idempotencyKey, ...request } = rawInput;
    const parsed = changeLivingMemoryItemRequestSchema.safeParse(request);
    if (!parsed.success) throw new ApplicationError("invalid_request");
    const commandType = commandByAction[parsed.data.action];
    const requestFingerprint = livingMemoryRequestFingerprint({
      itemId,
      ...parsed.data,
    });
    return {
      itemId,
      idempotencyKey,
      data: parsed.data,
      commandType,
      requestFingerprint,
    };
  }

  async function changePreparedUsing(
    transaction: LivingMemoryTransaction,
    actorUserId: string,
    prepared: ReturnType<typeof prepareChange>,
  ) {
    const { itemId, idempotencyKey, data, commandType, requestFingerprint } =
      prepared;
    const parsed = { data };
    const changedAt = now();
    await lockChangeSourcesBeforeItemUsing(
      transaction,
      actorUserId,
      itemId,
      parsed.data,
      changedAt,
    );
    await lockItem(transaction, itemId);
    const [item] = await transaction
      .select()
      .from(livingMemoryItems)
      .where(
        and(
          eq(livingMemoryItems.fixtureNamespace, options.fixtureNamespace),
          eq(livingMemoryItems.id, itemId),
        ),
      )
      .limit(1);
    if (!item) throw new ApplicationError("not_found");
    const target = targetFromItem(item);
    await assertTargetAccessUsing(
      transaction,
      actorUserId,
      target,
      parsed.data.action === "correct" || parsed.data.action === "promote"
        ? "expand"
        : "reduce",
    );
    const transactionReplay = await replayItemOperation(
      transaction,
      actorUserId,
      commandType,
      idempotencyKey,
      requestFingerprint,
    );
    if (transactionReplay) return transactionReplay;
    if (item.currentVersion !== parsed.data.expectedVersion) {
      throw new ApplicationError("stale_version", {
        currentVersion: item.currentVersion,
        currentState: item.currentState,
      });
    }
    if (
      target.scope === "relationship" &&
      (parsed.data.action === "promote" ||
        parsed.data.action === "reject" ||
        (parsed.data.action === "correct" && item.currentState === "active"))
    ) {
      // Relationship activation and rejection require the exact-version
      // bilateral decision ledger. An active jointly governed pattern must be
      // withdrawn and reproposed rather than corrected by one participant.
      throw new ApplicationError("invalid_transition");
    }
    const nextState = nextLivingMemoryState(
      item.currentState,
      parsed.data.action,
    );
    const [current] = await transaction
      .select()
      .from(livingMemoryItemVersions)
      .where(
        and(
          eq(livingMemoryItemVersions.itemId, item.id),
          eq(livingMemoryItemVersions.version, item.currentVersion),
        ),
      )
      .limit(1);
    if (!current) throw new ApplicationError("internal_failure");
    const currentDependencies = await transaction
      .select()
      .from(livingMemoryDependencies)
      .where(
        and(
          eq(livingMemoryDependencies.itemId, item.id),
          eq(livingMemoryDependencies.itemVersion, item.currentVersion),
        ),
      );
    const nextAtom = parsed.data.atom ?? atomFromVersion(current);
    const nextDependencies =
      parsed.data.dependencies ?? currentDependencies.map(dependencyView);
    if (parsed.data.action === "correct" || parsed.data.action === "promote") {
      assertLivingMemoryPolicy({
        target,
        state: nextState as "active" | "provisional",
        versionOrigin: {
          kind: "owner_direct",
          privateModelRunId: null,
        },
        atom: nextAtom,
        dependencies: nextDependencies,
      });
    }

    const operationId = createId();
    const nextVersion = item.currentVersion + 1;
    await transaction.insert(operationReceipts).values({
      id: operationId,
      actorUserId,
      commandType,
      idempotencyKey,
      requestFingerprint,
      targetId: item.id,
      resultingVersion: nextVersion,
      committedAt: changedAt,
      fixtureNamespace: options.fixtureNamespace,
    });

    if (
      parsed.data.action === "reject" ||
      parsed.data.action === "withdraw" ||
      parsed.data.action === "invalidate" ||
      parsed.data.action === "expire"
    ) {
      await appendLivingMemoryLifecycleVersionUsing(transaction, {
        fixtureNamespace: options.fixtureNamespace,
        itemId: item.id,
        actorUserId,
        operationId,
        operation: parsed.data.action,
        nextState: nextState as
          "rejected" | "withdrawn" | "invalidated" | "expired",
        changedAt,
      });
    } else {
      const snapshot = {
        ...target,
        state: nextState,
        ...nextAtom,
        reviewAt: nextAtom.reviewAt ? new Date(nextAtom.reviewAt) : null,
        expiresAt: nextAtom.expiresAt ? new Date(nextAtom.expiresAt) : null,
      };
      await transaction.insert(livingMemoryItemVersions).values({
        itemId: item.id,
        version: nextVersion,
        ...snapshot,
        contentHash: hashLivingMemoryContent({
          ...target,
          state: nextState,
          atom: nextAtom,
        }),
        operation: parsed.data.action,
        operationId,
        versionOriginKind: "owner_direct",
        originPrivateModelRunId: null,
        createdByUserId: actorUserId,
        createdAt: changedAt,
        fixtureNamespace: options.fixtureNamespace,
      });
      await transaction.insert(livingMemoryDependencies).values(
        nextDependencies.map((dependency) => ({
          itemId: item.id,
          itemVersion: nextVersion,
          ...dependency,
          fixtureNamespace: options.fixtureNamespace,
        })),
      );
      await transaction
        .update(livingMemoryItems)
        .set({
          currentVersion: nextVersion,
          currentState: nextState,
          updatedAt: changedAt,
        })
        .where(
          and(
            eq(livingMemoryItems.id, item.id),
            eq(livingMemoryItems.currentVersion, item.currentVersion),
          ),
        );
    }
    await markDependentLivingMemoryProjectionsStaleUsing(transaction, {
      fixtureNamespace: options.fixtureNamespace,
      sourceAuthority: "living_memory",
      sourceId: item.id,
      sourceVersion: item.currentVersion,
      sourceContentHash: current.contentHash,
      operationId,
      changedAt,
    });
    if (item.currentState === "active" || nextState === "active") {
      await markTargetLivingMemoryProjectionStaleUsing(transaction, {
        fixtureNamespace: options.fixtureNamespace,
        ownerUserId: item.ownerUserId,
        relationshipId: item.relationshipId,
        operationId,
        changedAt,
      });
    }
    const [receipt] = await transaction
      .select()
      .from(operationReceipts)
      .where(eq(operationReceipts.id, operationId))
      .limit(1);
    if (!receipt) throw new ApplicationError("internal_failure");
    return {
      item: await readItemUsing(transaction, actorUserId, item.id),
      receipt: livingMemoryReceiptView(receipt, "created"),
    };
  }

  async function changeInTransaction(
    transaction: LivingMemoryTransaction,
    actorUserId: string,
    itemId: string,
    rawInput: LivingMemoryChangeInput,
  ) {
    const prepared = prepareChange(itemId, rawInput);
    const replay = await replayItemOperation(
      transaction,
      actorUserId,
      prepared.commandType,
      prepared.idempotencyKey,
      prepared.requestFingerprint,
    );
    if (replay) return replay;
    return changePreparedUsing(transaction, actorUserId, prepared);
  }

  async function readInTransaction(
    transaction: LivingMemoryTransaction,
    actorUserId: string,
    itemId: string,
  ) {
    return readItemUsing(transaction, actorUserId, itemId);
  }

  async function change(
    actorUserId: string,
    itemId: string,
    rawInput: LivingMemoryChangeInput,
  ) {
    const prepared = prepareChange(itemId, rawInput);
    const replay = await replayItemOperation(
      options.database,
      actorUserId,
      prepared.commandType,
      prepared.idempotencyKey,
      prepared.requestFingerprint,
    );
    if (replay) return replay;
    return options.database.transaction((transaction) =>
      changePreparedUsing(transaction, actorUserId, prepared),
    );
  }

  async function list(actorUserId: string) {
    requireLivingMemoryEnabled(options.enabled);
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
    const relationshipIds = memberships.map(
      (membership) => membership.relationshipId,
    );
    const ownerItems = await options.database
      .select({ id: livingMemoryItems.id })
      .from(livingMemoryItems)
      .where(
        and(
          eq(livingMemoryItems.fixtureNamespace, options.fixtureNamespace),
          eq(livingMemoryItems.ownerUserId, actorUserId),
        ),
      );
    const relationshipItems =
      relationshipIds.length === 0
        ? []
        : await options.database
            .select({ id: livingMemoryItems.id })
            .from(livingMemoryItems)
            .where(
              and(
                eq(
                  livingMemoryItems.fixtureNamespace,
                  options.fixtureNamespace,
                ),
                inArray(livingMemoryItems.relationshipId, relationshipIds),
              ),
            );
    return Promise.all(
      [...ownerItems, ...relationshipItems].map((item) =>
        readItemUsing(options.database, actorUserId, item.id),
      ),
    );
  }

  async function invalidateForSourceMutation(
    actorUserId: string,
    rawInput: LivingMemorySourceMutationInput,
  ) {
    return options.database.transaction(async (transaction) => {
      return invalidateLivingMemoryDependentsForSourceMutationUsing(
        transaction,
        {
          fixtureNamespace: options.fixtureNamespace,
          now,
          createId,
          recordEmptyMutation: true,
          assertRelationshipMutationUsing: async (
            database,
            currentActorUserId,
            relationshipId,
          ) => {
            await assertTargetAccessUsing(
              database,
              currentActorUserId,
              {
                scope: "relationship",
                ownerUserId: null,
                subjectUserId: null,
                relationshipId,
              },
              "reduce",
            );
          },
        },
        actorUserId,
        rawInput,
      );
    });
  }

  return {
    create,
    createInTransaction,
    change,
    changeInTransaction,
    readInTransaction,
    list,
    read: readItemUsing.bind(null, options.database),
    invalidateForSourceMutation,
  };
}
