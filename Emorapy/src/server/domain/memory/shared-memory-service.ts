import { createHash, randomUUID } from "node:crypto";

import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";

import type { EmorapyDatabase } from "@/server/data/database";
import { lockRelationshipAuthorityForCaseUsing } from "@/server/domain/relationship/relationship-authority-lock";
import {
  caseParticipants,
  operationReceipts,
  privateLearningProposalVersions,
  privateLearningProposals,
  privateOutcomes,
  relationshipParticipants,
  relationships,
  repairCases,
  sharedMemoryItems,
  sharedMemoryItemVersions,
  sharedMemoryProposalDecisions,
  sharedMemoryProposals,
  sharedMemoryProposalVersions,
} from "@/server/data/schema";
import {
  correctSharedMemoryItemRequestSchema,
  createSharedMemoryProposalRequestSchema,
  decideSharedMemoryProposalRequestSchema,
  editSharedMemoryProposalRequestSchema,
  withdrawSharedMemoryItemRequestSchema,
} from "@/server/domain/memory/shared-memory-request-schemas";
import {
  activationAuthority,
  claimTypeForTarget,
  partnerDecisionSet,
  sharedMemoryEffectFor,
} from "@/server/domain/memory/shared-memory-policy";
import { invalidateFramesForSharedMemoryChange } from "@/server/domain/memory/shared-memory-invalidation";
import { matchesSharedMemoryDecisionToken } from "@/server/domain/memory/shared-memory-decision-token";
import { readSharedMemoryForActorUsing } from "@/server/domain/memory/shared-memory-read-model";
import { ApplicationError } from "@/shared/contracts/application-error";
import type {
  SharedMemoryAuthority,
  SharedMemoryEffect,
} from "@/shared/contracts/memory";

type Options = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  now?: () => Date;
  createId?: () => string;
  decisionTokenSecret?: string;
  decisionTokenEnvironment?: string;
  invalidatePublishedLivingMemoryResponses?: (
    transaction: Transaction,
    input: Readonly<{
      fixtureNamespace: string;
      relationshipId: string;
      itemId: string;
      itemVersion: number;
      operationId: string;
      changedAt: Date;
    }>,
  ) => Promise<unknown>;
}>;
type Transaction = Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];
type Database = EmorapyDatabase | Transaction;

const idempotencyKeySchema = z.string().regex(/^[A-Za-z0-9_-]{8,128}$/);
const createSchema = createSharedMemoryProposalRequestSchema.extend({
  idempotencyKey: idempotencyKeySchema,
});
const editSchema = editSharedMemoryProposalRequestSchema.extend({
  idempotencyKey: idempotencyKeySchema,
});
const decideSchema = decideSharedMemoryProposalRequestSchema.safeExtend({
  idempotencyKey: idempotencyKeySchema,
});
const correctSchema = correctSharedMemoryItemRequestSchema.extend({
  idempotencyKey: idempotencyKeySchema,
});
const withdrawSchema = withdrawSharedMemoryItemRequestSchema.extend({
  idempotencyKey: idempotencyKeySchema,
});

const commands = {
  create: "shared_memory.create_proposal",
  edit: "shared_memory.edit_proposal",
  decide: "shared_memory.decide_proposal",
  correct: "shared_memory.correct_item",
  withdraw: "shared_memory.withdraw_item",
} as const;

function fingerprint(value: unknown) {
  return createHash("sha256")
    .update(JSON.stringify(value), "utf8")
    .digest("hex");
}

function effectColumns(effect: SharedMemoryEffect) {
  return {
    audience: effect.audience,
    purpose: effect.purpose,
    visibilityScope: effect.scope,
    duration: effect.duration,
    expectedEffect: effect.expectedEffect,
    reviewAt: effect.reviewAt ? new Date(effect.reviewAt) : null,
    expiresAt: new Date(effect.expiresAt),
  };
}

export function createSharedMemoryService(options: Options) {
  const now = options.now ?? (() => new Date());
  const createId = options.createId ?? randomUUID;
  const decisionTokenConfig =
    options.decisionTokenSecret && options.decisionTokenEnvironment
      ? {
          secret: options.decisionTokenSecret,
          environment: options.decisionTokenEnvironment,
        }
      : undefined;

  async function lockCase(transaction: Transaction, caseId: string) {
    await lockRelationshipAuthorityForCaseUsing(
      transaction,
      options.fixtureNamespace,
      caseId,
    );
    await transaction.execute(sql`
      select id from repair_cases
      where id = ${caseId}
        and fixture_namespace = ${options.fixtureNamespace}
      for update
    `);
  }

  async function authorizeActor(
    database: Database,
    actorUserId: string,
    caseId: string,
    allowClosed = false,
  ) {
    const [row] = await database
      .select({
        relationshipId: repairCases.relationshipId,
        caseStatus: repairCases.status,
        relationshipStatus: relationships.status,
        accessEndedAt: relationshipParticipants.accessEndedAt,
      })
      .from(repairCases)
      .innerJoin(
        caseParticipants,
        and(
          eq(caseParticipants.caseId, repairCases.id),
          eq(caseParticipants.userId, actorUserId),
          eq(caseParticipants.fixtureNamespace, options.fixtureNamespace),
        ),
      )
      .innerJoin(
        relationships,
        and(
          eq(relationships.id, repairCases.relationshipId),
          eq(relationships.fixtureNamespace, options.fixtureNamespace),
        ),
      )
      .innerJoin(
        relationshipParticipants,
        and(
          eq(
            relationshipParticipants.relationshipId,
            repairCases.relationshipId,
          ),
          eq(relationshipParticipants.userId, actorUserId),
          eq(
            relationshipParticipants.fixtureNamespace,
            options.fixtureNamespace,
          ),
        ),
      )
      .where(
        and(
          eq(repairCases.id, caseId),
          eq(repairCases.fixtureNamespace, options.fixtureNamespace),
        ),
      )
      .limit(1);
    if (!row) throw new ApplicationError("not_found");
    if (row.caseStatus === "closed" && !allowClosed) {
      throw new ApplicationError("case_closed");
    }
    if (row.caseStatus === "safety_hold") {
      throw new ApplicationError("safety_hold");
    }
    if (row.relationshipStatus !== "linked" || row.accessEndedAt !== null) {
      throw new ApplicationError("relationship_unlinked");
    }
    return row;
  }

  async function currentPrivateSource(
    database: Database,
    actorUserId: string,
    caseId: string,
  ) {
    const [source] = await database
      .select({
        privateProposalId: privateLearningProposals.id,
        privateProposalVersion: privateLearningProposals.currentVersion,
        privateProposalStatus: privateLearningProposals.currentStatus,
        sourceOutcomeId: privateLearningProposals.sourceOutcomeId,
        sourceOutcomeVersion: privateLearningProposals.sourceOutcomeVersion,
        currentOutcomeVersion: privateOutcomes.currentVersion,
        currentOutcomeStatus: privateOutcomes.currentStatus,
        exactText: privateLearningProposalVersions.exactText,
      })
      .from(privateLearningProposals)
      .innerJoin(
        privateLearningProposalVersions,
        and(
          eq(
            privateLearningProposalVersions.proposalId,
            privateLearningProposals.id,
          ),
          eq(
            privateLearningProposalVersions.version,
            privateLearningProposals.currentVersion,
          ),
        ),
      )
      .innerJoin(
        privateOutcomes,
        and(
          eq(privateOutcomes.id, privateLearningProposals.sourceOutcomeId),
          eq(privateOutcomes.fixtureNamespace, options.fixtureNamespace),
        ),
      )
      .where(
        and(
          eq(
            privateLearningProposals.fixtureNamespace,
            options.fixtureNamespace,
          ),
          eq(privateLearningProposals.ownerUserId, actorUserId),
          eq(privateLearningProposals.caseId, caseId),
        ),
      )
      .limit(1);
    if (!source) throw new ApplicationError("not_found");
    if (
      !["draft", "approved"].includes(source.privateProposalStatus) ||
      source.currentOutcomeStatus !== "submitted" ||
      source.currentOutcomeVersion !== source.sourceOutcomeVersion
    ) {
      throw new ApplicationError("invalid_transition");
    }
    return source;
  }

  async function sourceIsCurrent(
    database: Database,
    proposal: typeof sharedMemoryProposals.$inferSelect,
  ) {
    const [source] = await database
      .select({
        version: privateOutcomes.currentVersion,
        status: privateOutcomes.currentStatus,
      })
      .from(privateOutcomes)
      .where(
        and(
          eq(privateOutcomes.id, proposal.sourceOutcomeId),
          eq(privateOutcomes.ownerUserId, proposal.sourceUserId),
          eq(privateOutcomes.fixtureNamespace, options.fixtureNamespace),
        ),
      )
      .limit(1);
    return (
      source?.status === "submitted" &&
      source.version === proposal.sourceOutcomeVersion
    );
  }

  async function proposalUsing(
    database: Database,
    proposalId: string,
    relationshipId: string,
  ) {
    const [row] = await database
      .select()
      .from(sharedMemoryProposals)
      .where(
        and(
          eq(sharedMemoryProposals.id, proposalId),
          eq(sharedMemoryProposals.relationshipId, relationshipId),
          eq(sharedMemoryProposals.fixtureNamespace, options.fixtureNamespace),
        ),
      )
      .limit(1);
    if (!row) throw new ApplicationError("not_found");
    return row;
  }

  async function proposalVersionUsing(
    database: Database,
    proposalId: string,
    version: number,
  ) {
    const [row] = await database
      .select()
      .from(sharedMemoryProposalVersions)
      .where(
        and(
          eq(sharedMemoryProposalVersions.proposalId, proposalId),
          eq(sharedMemoryProposalVersions.version, version),
          eq(
            sharedMemoryProposalVersions.fixtureNamespace,
            options.fixtureNamespace,
          ),
        ),
      )
      .limit(1);
    if (!row) throw new ApplicationError("not_found");
    return row;
  }

  async function itemUsing(
    database: Database,
    itemId: string,
    relationshipId: string,
  ) {
    const [row] = await database
      .select()
      .from(sharedMemoryItems)
      .where(
        and(
          eq(sharedMemoryItems.id, itemId),
          eq(sharedMemoryItems.relationshipId, relationshipId),
          eq(sharedMemoryItems.fixtureNamespace, options.fixtureNamespace),
        ),
      )
      .limit(1);
    if (!row) throw new ApplicationError("not_found");
    return row;
  }

  async function itemVersionUsing(
    database: Database,
    itemId: string,
    version: number,
  ) {
    const [row] = await database
      .select()
      .from(sharedMemoryItemVersions)
      .where(
        and(
          eq(sharedMemoryItemVersions.itemId, itemId),
          eq(sharedMemoryItemVersions.version, version),
          eq(
            sharedMemoryItemVersions.fixtureNamespace,
            options.fixtureNamespace,
          ),
        ),
      )
      .limit(1);
    if (!row) throw new ApplicationError("not_found");
    return row;
  }

  async function resultUsing(
    database: Database,
    actorUserId: string,
    caseId: string,
    receipt: typeof operationReceipts.$inferSelect,
    status: "created" | "replayed",
  ) {
    return {
      memory: await readSharedMemoryForActorUsing(
        database,
        options.fixtureNamespace,
        actorUserId,
        caseId,
        now(),
        decisionTokenConfig,
      ),
      receipt: {
        operationId: receipt.id,
        commandType: receipt.commandType,
        targetId: receipt.targetId,
        resultingVersion: receipt.resultingVersion,
        idempotencyStatus: status,
        committedAt: receipt.committedAt.toISOString(),
      },
    } as const;
  }

  function partnerDecisionResult(
    result: Awaited<ReturnType<typeof resultUsing>>,
    decisionToken: string,
    decision: string,
  ) {
    const { resultingVersion: _privateVersion, ...receipt } = result.receipt;
    void _privateVersion;
    return { ...result, receipt: { ...receipt, decisionToken, decision } };
  }

  async function replay(
    database: Database,
    actorUserId: string,
    caseId: string,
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
    const memory = await readSharedMemoryForActorUsing(
      database,
      options.fixtureNamespace,
      actorUserId,
      caseId,
      now(),
      decisionTokenConfig,
    );
    if (receipt.requestFingerprint !== requestFingerprint) {
      throw new ApplicationError("duplicate_mismatch");
    }
    return {
      memory,
      receipt: {
        operationId: receipt.id,
        commandType: receipt.commandType,
        targetId: receipt.targetId,
        resultingVersion: receipt.resultingVersion,
        idempotencyStatus: "replayed" as const,
        committedAt: receipt.committedAt.toISOString(),
      },
    };
  }

  async function writeReceipt(
    transaction: Transaction,
    input: Readonly<{
      id: string;
      actorUserId: string;
      commandType: string;
      idempotencyKey: string;
      requestFingerprint: string;
      targetId: string;
      resultingVersion: number;
      committedAt: Date;
    }>,
  ) {
    const receipt = {
      ...input,
      fixtureNamespace: options.fixtureNamespace,
    };
    await transaction.insert(operationReceipts).values(receipt);
    return receipt;
  }

  async function getMemory(actorUserId: string, caseId: string) {
    return options.database.transaction(
      (transaction) =>
        readSharedMemoryForActorUsing(
          transaction,
          options.fixtureNamespace,
          actorUserId,
          caseId,
          now(),
          decisionTokenConfig,
        ),
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );
  }

  async function createProposal(
    actorUserId: string,
    caseId: string,
    rawInput: z.input<typeof createSchema>,
  ) {
    const parsed = createSchema.safeParse(rawInput);
    if (!parsed.success) throw new ApplicationError("invalid_request");
    const requestFingerprint = fingerprint({ caseId, ...parsed.data });
    const existingReplay = await replay(
      options.database,
      actorUserId,
      caseId,
      commands.create,
      parsed.data.idempotencyKey,
      requestFingerprint,
    );
    if (existingReplay) return existingReplay;
    return options.database.transaction(async (transaction) => {
      await lockCase(transaction, caseId);
      const transactionReplay = await replay(
        transaction,
        actorUserId,
        caseId,
        commands.create,
        parsed.data.idempotencyKey,
        requestFingerprint,
      );
      if (transactionReplay) return transactionReplay;
      const authority = await authorizeActor(transaction, actorUserId, caseId);
      const source = await currentPrivateSource(
        transaction,
        actorUserId,
        caseId,
      );
      if (
        source.privateProposalVersion !==
        parsed.data.expectedPrivateProposalVersion
      ) {
        throw new ApplicationError("stale_version");
      }
      const [existing] = await transaction
        .select({ id: sharedMemoryProposals.id })
        .from(sharedMemoryProposals)
        .where(
          and(
            eq(
              sharedMemoryProposals.fixtureNamespace,
              options.fixtureNamespace,
            ),
            eq(
              sharedMemoryProposals.sourcePrivateProposalId,
              source.privateProposalId,
            ),
          ),
        )
        .limit(1);
      if (existing) throw new ApplicationError("invalid_transition");
      const proposalId = createId();
      const operationId = createId();
      const createdAt = now();
      const effect = sharedMemoryEffectFor(parsed.data.target, createdAt);
      const receipt = await writeReceipt(transaction, {
        id: operationId,
        actorUserId,
        commandType: commands.create,
        idempotencyKey: parsed.data.idempotencyKey,
        requestFingerprint,
        targetId: proposalId,
        resultingVersion: 1,
        committedAt: createdAt,
      });
      await transaction.insert(sharedMemoryProposals).values({
        id: proposalId,
        caseId,
        relationshipId: authority.relationshipId,
        sourceUserId: actorUserId,
        sourceOutcomeId: source.sourceOutcomeId,
        sourceOutcomeVersion: source.sourceOutcomeVersion,
        sourcePrivateProposalId: source.privateProposalId,
        sourcePrivateProposalVersion: source.privateProposalVersion,
        target: parsed.data.target,
        currentVersion: 1,
        currentStatus: "draft",
        createdAt,
        updatedAt: createdAt,
        fixtureNamespace: options.fixtureNamespace,
      });
      await transaction.insert(sharedMemoryProposalVersions).values({
        proposalId,
        version: 1,
        status: "draft",
        target: parsed.data.target,
        exactText: source.exactText,
        claimType: claimTypeForTarget(parsed.data.target),
        ...effectColumns(effect),
        createdByUserId: actorUserId,
        operationId,
        createdAt,
        fixtureNamespace: options.fixtureNamespace,
      });
      return resultUsing(transaction, actorUserId, caseId, receipt, "created");
    });
  }

  async function editProposal(
    actorUserId: string,
    caseId: string,
    proposalId: string,
    rawInput: z.input<typeof editSchema>,
  ) {
    const parsed = editSchema.safeParse(rawInput);
    if (!parsed.success) throw new ApplicationError("invalid_request");
    const requestFingerprint = fingerprint({
      caseId,
      proposalId,
      ...parsed.data,
    });
    const existingReplay = await replay(
      options.database,
      actorUserId,
      caseId,
      commands.edit,
      parsed.data.idempotencyKey,
      requestFingerprint,
    );
    if (existingReplay) return existingReplay;
    return options.database.transaction(async (transaction) => {
      await lockCase(transaction, caseId);
      const transactionReplay = await replay(
        transaction,
        actorUserId,
        caseId,
        commands.edit,
        parsed.data.idempotencyKey,
        requestFingerprint,
      );
      if (transactionReplay) return transactionReplay;
      const actorAuthority = await authorizeActor(
        transaction,
        actorUserId,
        caseId,
      );
      const proposal = await proposalUsing(
        transaction,
        proposalId,
        actorAuthority.relationshipId,
      );
      if (
        proposal.target === "case_limited_perspective" &&
        proposal.caseId !== caseId
      ) {
        throw new ApplicationError("not_found");
      }
      if (proposal.sourceUserId !== actorUserId) {
        throw new ApplicationError("forbidden");
      }
      if (
        proposal.currentVersion !== parsed.data.expectedProposalVersion ||
        !["draft", "correction_pending"].includes(proposal.currentStatus)
      ) {
        throw new ApplicationError("stale_version");
      }
      if (!(await sourceIsCurrent(transaction, proposal))) {
        throw new ApplicationError("invalid_transition");
      }
      const current = await proposalVersionUsing(
        transaction,
        proposal.id,
        proposal.currentVersion,
      );
      const nextVersion = proposal.currentVersion + 1;
      const changedAt = now();
      const operationId = createId();
      const receipt = await writeReceipt(transaction, {
        id: operationId,
        actorUserId,
        commandType: commands.edit,
        idempotencyKey: parsed.data.idempotencyKey,
        requestFingerprint,
        targetId: proposal.id,
        resultingVersion: nextVersion,
        committedAt: changedAt,
      });
      await transaction.insert(sharedMemoryProposalVersions).values({
        ...current,
        version: nextVersion,
        exactText: parsed.data.exactText,
        createdByUserId: actorUserId,
        operationId,
        createdAt: changedAt,
      });
      await transaction
        .update(sharedMemoryProposals)
        .set({ currentVersion: nextVersion, updatedAt: changedAt })
        .where(eq(sharedMemoryProposals.id, proposal.id));
      return resultUsing(transaction, actorUserId, caseId, receipt, "created");
    });
  }

  async function activateItem(
    transaction: Transaction,
    proposal: typeof sharedMemoryProposals.$inferSelect,
    proposalVersion: typeof sharedMemoryProposalVersions.$inferSelect,
    authority: SharedMemoryAuthority,
    operationId: string,
    changedAt: Date,
  ) {
    const [existing] = await transaction
      .select()
      .from(sharedMemoryItems)
      .where(
        and(
          eq(sharedMemoryItems.fixtureNamespace, options.fixtureNamespace),
          eq(sharedMemoryItems.proposalId, proposal.id),
        ),
      )
      .limit(1);
    const itemId = existing?.id ?? createId();
    const itemVersion = (existing?.currentVersion ?? 0) + 1;
    const acknowledgment =
      authority === "shared_dispute"
        ? "disputed"
        : authority === "shared_fact" || authority === "shared_agreement"
          ? "accepted"
          : proposal.target === "durable_shared_perspective"
            ? "acknowledged"
            : "pending";
    if (existing) {
      await transaction
        .update(sharedMemoryItems)
        .set({
          proposalVersion: proposal.currentVersion,
          sourceOutcomeVersion: proposal.sourceOutcomeVersion,
          currentVersion: itemVersion,
          currentStatus: "active",
          updatedAt: changedAt,
          withdrawnAt: null,
          invalidatedAt: null,
        })
        .where(eq(sharedMemoryItems.id, itemId));
    } else {
      await transaction.insert(sharedMemoryItems).values({
        id: itemId,
        proposalId: proposal.id,
        proposalVersion: proposal.currentVersion,
        caseId: proposal.caseId,
        relationshipId: proposal.relationshipId,
        sourceUserId: proposal.sourceUserId,
        sourceOutcomeId: proposal.sourceOutcomeId,
        sourceOutcomeVersion: proposal.sourceOutcomeVersion,
        target: proposal.target,
        currentVersion: itemVersion,
        currentStatus: "active",
        createdAt: changedAt,
        updatedAt: changedAt,
        fixtureNamespace: options.fixtureNamespace,
      });
    }
    await transaction.insert(sharedMemoryItemVersions).values({
      itemId,
      version: itemVersion,
      proposalId: proposal.id,
      proposalVersion: proposal.currentVersion,
      status: "active",
      target: proposal.target,
      authority,
      acknowledgment,
      exactText: proposalVersion.exactText,
      claimType: proposalVersion.claimType,
      audience: proposalVersion.audience,
      purpose: proposalVersion.purpose,
      visibilityScope: proposalVersion.visibilityScope,
      duration: proposalVersion.duration,
      expectedEffect: proposalVersion.expectedEffect,
      reviewAt: proposalVersion.reviewAt,
      expiresAt: proposalVersion.expiresAt,
      operationId,
      createdAt: changedAt,
      fixtureNamespace: options.fixtureNamespace,
    });
    return { itemId, itemVersion } as const;
  }

  async function assertActivationLineage(
    transaction: Transaction,
    proposal: typeof sharedMemoryProposals.$inferSelect,
    proposalVersion: typeof sharedMemoryProposalVersions.$inferSelect,
  ) {
    const [item] = await transaction
      .select()
      .from(sharedMemoryItems)
      .where(
        and(
          eq(sharedMemoryItems.fixtureNamespace, options.fixtureNamespace),
          eq(sharedMemoryItems.proposalId, proposal.id),
        ),
      )
      .for("update")
      .limit(1);

    if (
      proposalVersion.status === "draft" &&
      !item &&
      (proposal.currentStatus === "draft" ||
        proposal.currentStatus === "awaiting_partner")
    )
      return;
    if (
      proposalVersion.status !== "correction_pending" ||
      (proposal.currentStatus !== "correction_pending" &&
        proposal.currentStatus !== "awaiting_partner") ||
      !item ||
      item.currentStatus !== "correction_pending" ||
      item.relationshipId !== proposal.relationshipId ||
      item.caseId !== proposal.caseId ||
      item.sourceUserId !== proposal.sourceUserId ||
      item.sourceOutcomeId !== proposal.sourceOutcomeId ||
      item.sourceOutcomeVersion !== proposal.sourceOutcomeVersion ||
      item.target !== proposal.target
    )
      throw new ApplicationError("invalid_transition");

    const [current] = await transaction
      .select()
      .from(sharedMemoryItemVersions)
      .where(
        and(
          eq(
            sharedMemoryItemVersions.fixtureNamespace,
            options.fixtureNamespace,
          ),
          eq(sharedMemoryItemVersions.itemId, item.id),
          eq(sharedMemoryItemVersions.version, item.currentVersion),
        ),
      )
      .limit(1);
    if (
      !current ||
      current.proposalId !== proposal.id ||
      current.proposalVersion !== item.proposalVersion ||
      current.status !== "correction_pending" ||
      current.target !== proposal.target
    )
      throw new ApplicationError("invalid_transition");
    const correction = await transaction
      .select({ version: sharedMemoryProposalVersions.version })
      .from(sharedMemoryProposalVersions)
      .where(
        and(
          eq(
            sharedMemoryProposalVersions.fixtureNamespace,
            options.fixtureNamespace,
          ),
          eq(sharedMemoryProposalVersions.proposalId, proposal.id),
          eq(sharedMemoryProposalVersions.operationId, current.operationId),
          eq(sharedMemoryProposalVersions.status, "correction_pending"),
        ),
      )
      .limit(2);
    if (
      correction.length !== 1 ||
      item.proposalVersion >= correction[0]!.version ||
      correction[0]!.version > proposal.currentVersion
    )
      throw new ApplicationError("invalid_transition");
  }

  async function recordCaseLimitedPartnerReceipt(
    transaction: Transaction,
    proposal: typeof sharedMemoryProposals.$inferSelect,
    decision: "acknowledge" | "dispute",
    operationId: string,
    changedAt: Date,
  ) {
    const [item] = await transaction
      .select()
      .from(sharedMemoryItems)
      .where(
        and(
          eq(sharedMemoryItems.fixtureNamespace, options.fixtureNamespace),
          eq(sharedMemoryItems.proposalId, proposal.id),
          eq(sharedMemoryItems.currentStatus, "active"),
        ),
      )
      .for("update")
      .limit(1);
    if (!item) throw new ApplicationError("invalid_transition");
    const current = await itemVersionUsing(
      transaction,
      item.id,
      item.currentVersion,
    );
    const nextVersion = item.currentVersion + 1;
    await transaction.insert(sharedMemoryItemVersions).values({
      ...current,
      version: nextVersion,
      acknowledgment: decision === "acknowledge" ? "acknowledged" : "disputed",
      operationId,
      createdAt: changedAt,
    });
    await transaction
      .update(sharedMemoryItems)
      .set({ currentVersion: nextVersion, updatedAt: changedAt })
      .where(eq(sharedMemoryItems.id, item.id));
    return { itemId: item.id, itemVersion: nextVersion } as const;
  }

  async function decideProposal(
    actorUserId: string,
    caseId: string,
    proposalId: string,
    rawInput: z.input<typeof decideSchema>,
  ) {
    const parsed = decideSchema.safeParse(rawInput);
    if (!parsed.success) throw new ApplicationError("invalid_request");
    const requestFingerprint = fingerprint({
      caseId,
      proposalId,
      ...parsed.data,
    });
    return options.database.transaction(async (transaction) => {
      await lockCase(transaction, caseId);
      const actorAuthority = await authorizeActor(
        transaction,
        actorUserId,
        caseId,
        true,
      );
      const proposal = await proposalUsing(
        transaction,
        proposalId,
        actorAuthority.relationshipId,
      );
      if (
        proposal.target === "case_limited_perspective" &&
        proposal.caseId !== caseId
      ) {
        throw new ApplicationError("not_found");
      }
      const actorIsSource = actorUserId === proposal.sourceUserId;
      if (
        actorIsSource
          ? parsed.data.expectedProposalVersion === undefined
          : parsed.data.decisionToken === undefined
      ) {
        throw new ApplicationError("invalid_request");
      }
      if (
        !actorIsSource &&
        (!options.decisionTokenSecret ||
          options.decisionTokenSecret.length < 32 ||
          !options.decisionTokenEnvironment)
      ) {
        throw new ApplicationError("invalid_request");
      }
      const transactionReplay = await replay(
        transaction,
        actorUserId,
        caseId,
        commands.decide,
        parsed.data.idempotencyKey,
        requestFingerprint,
      );
      if (transactionReplay) {
        return actorIsSource
          ? transactionReplay
          : partnerDecisionResult(
              transactionReplay,
              parsed.data.decisionToken!,
              parsed.data.decision,
            );
      }
      if (actorAuthority.caseStatus === "closed") {
        throw new ApplicationError("case_closed");
      }
      if (
        actorIsSource &&
        proposal.currentVersion !== parsed.data.expectedProposalVersion
      ) {
        throw new ApplicationError("stale_version");
      }
      const sourceCurrent = await sourceIsCurrent(transaction, proposal);
      const version = await proposalVersionUsing(
        transaction,
        proposal.id,
        proposal.currentVersion,
      );
      const changedAt = now();
      const decisionExpired =
        version.expiresAt.getTime() <= changedAt.getTime();
      const isCaseLimitedPartnerReceipt =
        !actorIsSource &&
        proposal.target === "case_limited_perspective" &&
        proposal.currentStatus === "active";
      if (!actorIsSource) {
        if (
          !options.decisionTokenSecret ||
          options.decisionTokenSecret.length < 32 ||
          !options.decisionTokenEnvironment ||
          !parsed.data.decisionToken
        ) {
          throw new ApplicationError("invalid_request");
        }
        if (
          !matchesSharedMemoryDecisionToken(
            options.decisionTokenSecret,
            {
              environment: options.decisionTokenEnvironment,
              fixtureNamespace: options.fixtureNamespace,
              relationshipId: proposal.relationshipId,
              originCaseId: proposal.caseId,
              caseId,
              proposalId: proposal.id,
              actorId: actorUserId,
              version: proposal.currentVersion,
              status: proposal.currentStatus,
              target: proposal.target,
            },
            parsed.data.decisionToken,
          )
        ) {
          throw new ApplicationError("stale_version");
        }
      }
      if (!sourceCurrent) {
        throw new ApplicationError("invalid_transition");
      }
      let nextStatus = proposal.currentStatus;
      let authority: SharedMemoryAuthority | null = null;
      if (actorIsSource) {
        if (
          !["draft", "correction_pending"].includes(proposal.currentStatus) ||
          !["source_approve", "source_reject"].includes(parsed.data.decision)
        ) {
          throw new ApplicationError("invalid_transition");
        }
        if (parsed.data.decision === "source_reject") {
          nextStatus = "rejected";
        } else {
          authority = activationAuthority(proposal.target, "source_approve");
          nextStatus = authority ? "active" : "awaiting_partner";
        }
      } else {
        if (
          proposal.currentStatus !== "awaiting_partner" &&
          !isCaseLimitedPartnerReceipt
        ) {
          throw new ApplicationError("invalid_transition");
        }
        const allowed = partnerDecisionSet(
          proposal.target,
        ) as readonly string[];
        if (!allowed.includes(parsed.data.decision)) {
          throw new ApplicationError("invalid_transition");
        }
        if (isCaseLimitedPartnerReceipt) {
          nextStatus = "active";
        } else if (parsed.data.decision === "decline") {
          nextStatus = "rejected";
        } else {
          authority = activationAuthority(
            proposal.target,
            parsed.data.decision as
              "acknowledge" | "dispute_and_store" | "accept",
          );
          if (!authority) throw new ApplicationError("invalid_transition");
          nextStatus = "active";
        }
      }
      if (decisionExpired) {
        throw new ApplicationError("expired");
      }
      if (!actorIsSource) {
        const [previousDecision] = await transaction
          .select({ id: sharedMemoryProposalDecisions.id })
          .from(sharedMemoryProposalDecisions)
          .where(
            and(
              eq(
                sharedMemoryProposalDecisions.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(sharedMemoryProposalDecisions.proposalId, proposal.id),
              eq(
                sharedMemoryProposalDecisions.proposalVersion,
                proposal.currentVersion,
              ),
              eq(sharedMemoryProposalDecisions.actorUserId, actorUserId),
            ),
          )
          .limit(1);
        if (previousDecision) throw new ApplicationError("invalid_transition");
      }
      if (
        (actorIsSource && parsed.data.decision === "source_approve") ||
        authority !== null
      ) {
        await assertActivationLineage(transaction, proposal, version);
      }
      const operationId = createId();
      const receipt = await writeReceipt(transaction, {
        id: operationId,
        actorUserId,
        commandType: commands.decide,
        idempotencyKey: parsed.data.idempotencyKey,
        requestFingerprint,
        targetId: proposal.id,
        resultingVersion: proposal.currentVersion,
        committedAt: changedAt,
      });
      await transaction.insert(sharedMemoryProposalDecisions).values({
        id: createId(),
        proposalId: proposal.id,
        proposalVersion: proposal.currentVersion,
        actorUserId,
        decision: parsed.data.decision,
        operationId,
        createdAt: changedAt,
        fixtureNamespace: options.fixtureNamespace,
      });
      await transaction
        .update(sharedMemoryProposals)
        .set({
          currentStatus: nextStatus,
          updatedAt: changedAt,
          resolvedAt: ["active", "rejected"].includes(nextStatus)
            ? changedAt
            : null,
        })
        .where(eq(sharedMemoryProposals.id, proposal.id));
      if (authority) {
        await activateItem(
          transaction,
          proposal,
          version,
          authority,
          operationId,
          changedAt,
        );
      } else if (isCaseLimitedPartnerReceipt) {
        await recordCaseLimitedPartnerReceipt(
          transaction,
          proposal,
          parsed.data.decision as "acknowledge" | "dispute",
          operationId,
          changedAt,
        );
      }
      const sharedProjectionChanged =
        authority !== null ||
        isCaseLimitedPartnerReceipt ||
        (actorIsSource &&
          (proposal.currentStatus === "correction_pending" ||
            parsed.data.decision === "source_approve")) ||
        (!actorIsSource && parsed.data.decision === "decline");
      if (sharedProjectionChanged) {
        await invalidateFramesForSharedMemoryChange(transaction, {
          fixtureNamespace: options.fixtureNamespace,
          relationshipId: proposal.relationshipId,
          originCaseId: proposal.caseId,
          target: proposal.target,
          operationId,
          changedAt,
          createId,
          frameEffect: authority ? { kind: "all" } : { kind: "none" },
        });
      }
      const result = await resultUsing(
        transaction,
        actorUserId,
        caseId,
        receipt,
        "created",
      );
      return actorIsSource
        ? result
        : partnerDecisionResult(
            result,
            parsed.data.decisionToken!,
            parsed.data.decision,
          );
    });
  }

  async function correctItem(
    actorUserId: string,
    caseId: string,
    itemId: string,
    rawInput: z.input<typeof correctSchema>,
  ) {
    const parsed = correctSchema.safeParse(rawInput);
    if (!parsed.success) throw new ApplicationError("invalid_request");
    const requestFingerprint = fingerprint({ caseId, itemId, ...parsed.data });
    const existingReplay = await replay(
      options.database,
      actorUserId,
      caseId,
      commands.correct,
      parsed.data.idempotencyKey,
      requestFingerprint,
    );
    if (existingReplay) return existingReplay;
    return options.database.transaction(async (transaction) => {
      await lockCase(transaction, caseId);
      const transactionReplay = await replay(
        transaction,
        actorUserId,
        caseId,
        commands.correct,
        parsed.data.idempotencyKey,
        requestFingerprint,
      );
      if (transactionReplay) return transactionReplay;
      const actorAuthority = await authorizeActor(
        transaction,
        actorUserId,
        caseId,
        true,
      );
      const item = await itemUsing(
        transaction,
        itemId,
        actorAuthority.relationshipId,
      );
      if (
        item.currentVersion !== parsed.data.expectedItemVersion ||
        item.currentStatus !== "active"
      ) {
        throw new ApplicationError("stale_version");
      }
      const currentItemVersion = await itemVersionUsing(
        transaction,
        item.id,
        item.currentVersion,
      );
      if (currentItemVersion.expiresAt.getTime() <= now().getTime()) {
        throw new ApplicationError("expired");
      }
      if (
        currentItemVersion.claimType === "source_perspective" &&
        item.sourceUserId !== actorUserId
      ) {
        throw new ApplicationError("forbidden");
      }
      const proposal = await proposalUsing(
        transaction,
        item.proposalId,
        item.relationshipId,
      );
      const currentProposalVersion = await proposalVersionUsing(
        transaction,
        proposal.id,
        proposal.currentVersion,
      );
      const changedAt = now();
      const operationId = createId();
      const nextProposalVersion = proposal.currentVersion + 1;
      const nextItemVersion = item.currentVersion + 1;
      const receipt = await writeReceipt(transaction, {
        id: operationId,
        actorUserId,
        commandType: commands.correct,
        idempotencyKey: parsed.data.idempotencyKey,
        requestFingerprint,
        targetId: item.id,
        resultingVersion: nextItemVersion,
        committedAt: changedAt,
      });
      await transaction.insert(sharedMemoryProposalVersions).values({
        ...currentProposalVersion,
        version: nextProposalVersion,
        status: "correction_pending",
        exactText: parsed.data.exactText,
        createdByUserId: actorUserId,
        operationId,
        createdAt: changedAt,
      });
      await transaction
        .update(sharedMemoryProposals)
        .set({
          currentVersion: nextProposalVersion,
          currentStatus: "correction_pending",
          updatedAt: changedAt,
          resolvedAt: null,
        })
        .where(eq(sharedMemoryProposals.id, proposal.id));
      await transaction.insert(sharedMemoryItemVersions).values({
        ...currentItemVersion,
        version: nextItemVersion,
        status: "correction_pending",
        operationId,
        createdAt: changedAt,
      });
      await transaction
        .update(sharedMemoryItems)
        .set({
          currentVersion: nextItemVersion,
          currentStatus: "correction_pending",
          updatedAt: changedAt,
        })
        .where(eq(sharedMemoryItems.id, item.id));
      await invalidateFramesForSharedMemoryChange(transaction, {
        fixtureNamespace: options.fixtureNamespace,
        relationshipId: item.relationshipId,
        originCaseId: item.caseId,
        target: item.target,
        operationId,
        changedAt,
        createId,
        frameEffect: {
          kind: "dependency",
          itemId: item.id,
          itemVersion: item.currentVersion,
        },
      });
      await options.invalidatePublishedLivingMemoryResponses?.(transaction, {
        fixtureNamespace: options.fixtureNamespace,
        relationshipId: item.relationshipId,
        itemId: item.id,
        itemVersion: item.currentVersion,
        operationId,
        changedAt,
      });
      return resultUsing(transaction, actorUserId, caseId, receipt, "created");
    });
  }

  async function withdrawItem(
    actorUserId: string,
    caseId: string,
    itemId: string,
    rawInput: z.input<typeof withdrawSchema>,
  ) {
    const parsed = withdrawSchema.safeParse(rawInput);
    if (!parsed.success) throw new ApplicationError("invalid_request");
    const requestFingerprint = fingerprint({ caseId, itemId, ...parsed.data });
    const existingReplay = await replay(
      options.database,
      actorUserId,
      caseId,
      commands.withdraw,
      parsed.data.idempotencyKey,
      requestFingerprint,
    );
    if (existingReplay) return existingReplay;
    return options.database.transaction(async (transaction) => {
      await lockCase(transaction, caseId);
      const transactionReplay = await replay(
        transaction,
        actorUserId,
        caseId,
        commands.withdraw,
        parsed.data.idempotencyKey,
        requestFingerprint,
      );
      if (transactionReplay) return transactionReplay;
      const actorAuthority = await authorizeActor(
        transaction,
        actorUserId,
        caseId,
        true,
      );
      const item = await itemUsing(
        transaction,
        itemId,
        actorAuthority.relationshipId,
      );
      if (
        item.currentVersion !== parsed.data.expectedItemVersion ||
        !["active", "correction_pending"].includes(item.currentStatus)
      ) {
        throw new ApplicationError("stale_version");
      }
      const current = await itemVersionUsing(
        transaction,
        item.id,
        item.currentVersion,
      );
      const changedAt = now();
      if (current.expiresAt.getTime() <= changedAt.getTime()) {
        throw new ApplicationError("expired");
      }
      const operationId = createId();
      const nextVersion = item.currentVersion + 1;
      const receipt = await writeReceipt(transaction, {
        id: operationId,
        actorUserId,
        commandType: commands.withdraw,
        idempotencyKey: parsed.data.idempotencyKey,
        requestFingerprint,
        targetId: item.id,
        resultingVersion: nextVersion,
        committedAt: changedAt,
      });
      await transaction.insert(sharedMemoryItemVersions).values({
        ...current,
        version: nextVersion,
        status: "withdrawn",
        operationId,
        createdAt: changedAt,
      });
      await transaction
        .update(sharedMemoryItems)
        .set({
          currentVersion: nextVersion,
          currentStatus: "withdrawn",
          updatedAt: changedAt,
          withdrawnAt: changedAt,
        })
        .where(eq(sharedMemoryItems.id, item.id));
      await invalidateFramesForSharedMemoryChange(transaction, {
        fixtureNamespace: options.fixtureNamespace,
        relationshipId: item.relationshipId,
        originCaseId: item.caseId,
        target: item.target,
        operationId,
        changedAt,
        createId,
        frameEffect: {
          kind: "dependency",
          itemId: item.id,
          itemVersion: item.currentVersion,
        },
      });
      await options.invalidatePublishedLivingMemoryResponses?.(transaction, {
        fixtureNamespace: options.fixtureNamespace,
        relationshipId: item.relationshipId,
        itemId: item.id,
        itemVersion: item.currentVersion,
        operationId,
        changedAt,
      });
      return resultUsing(transaction, actorUserId, caseId, receipt, "created");
    });
  }

  return {
    getMemory,
    createProposal,
    editProposal,
    decideProposal,
    correctItem,
    withdrawItem,
  };
}
