import { createHash, randomUUID } from "node:crypto";

import { and, asc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";

import { sharedAiSourceTimeCompatibilityRevision } from "@/server/config/shared-ai-source-time-environment";
import type { EmorapyDatabase } from "@/server/data/database";
import {
  aiInterventions,
  operationReceipts,
  relationshipParticipants,
  relationships,
  roomMessageRetrospectiveGrantDecisions,
  roomMessageRetrospectiveGrants,
  roomMessageRetrospectiveGrantParticipants,
  roomMessageRetrospectiveGrantSources,
  roomMessages,
} from "@/server/data/schema";
import { lockRelationshipAuthorityForCaseUsing } from "@/server/domain/relationship/relationship-authority-lock";
import { isPostgresUniqueViolation } from "@/server/domain/relationship/relationship-contracts";
import {
  authorizeRoomCapabilityReductionByIdUsing,
  authorizeRoomCapabilityReductionUsing,
  authorizeRoomUsing,
} from "@/server/domain/room/room-service";
import { ApplicationError } from "@/shared/contracts/application-error";

type FutureUseTransaction = Parameters<
  Parameters<EmorapyDatabase["transaction"]>[0]
>[0];
type FutureUseDatabase = EmorapyDatabase | FutureUseTransaction;

type Options = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  now?: () => Date;
  createId?: () => string;
  invalidateLivingMemoryDependents?: (
    transaction: FutureUseTransaction,
    input: Readonly<{
      actorUserId: string;
      messageId: string;
      messageVersion: number;
      contentHash: string;
      operationId: string;
      changedAt: Date;
    }>,
  ) => Promise<Readonly<{ invalidatedItemIds: readonly string[] }>>;
}>;

const idempotencyKey = z.string().regex(/^[A-Za-z0-9_-]{8,128}$/);
const grantProposalInput = z.object({
  purpose: z.enum(["shared_conversation", "facilitator_intervention"]),
  fromSequence: z.number().int().positive(),
  throughSequence: z.number().int().positive(),
  expiresAt: z.coerce.date(),
  idempotencyKey,
});
const grantDecisionInput = z.object({
  grantVersion: z.number().int().positive(),
  proposalHash: z.string().regex(/^[a-f0-9]{64}$/),
  decision: z.enum(["approve", "reject"]),
  idempotencyKey,
});
const withdrawalInput = z.object({
  expectedMessageVersion: z.number().int().positive(),
  expectedFutureUseVersion: z.number().int().positive(),
  expectedFutureUseState: z.literal("eligible"),
  expectedCompatibilityRevision: z.literal(
    sharedAiSourceTimeCompatibilityRevision,
  ),
  idempotencyKey,
});

function hash(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function hashExactText(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

async function lockCaseUsing(
  transaction: FutureUseTransaction,
  fixtureNamespace: string,
  caseId: string,
) {
  await lockRelationshipAuthorityForCaseUsing(
    transaction,
    fixtureNamespace,
    caseId,
  );
  await transaction.execute(sql`
    select id
    from repair_cases
    where id = ${caseId}
      and fixture_namespace = ${fixtureNamespace}
    for update
  `);
}

async function readParticipantSetUsing(
  transaction: FutureUseTransaction,
  fixtureNamespace: string,
  relationshipId: string,
) {
  const [relationship] = await transaction
    .select({ version: relationships.version, status: relationships.status })
    .from(relationships)
    .where(
      and(
        eq(relationships.id, relationshipId),
        eq(relationships.fixtureNamespace, fixtureNamespace),
      ),
    )
    .limit(1);
  const participants = await transaction
    .select({
      userId: relationshipParticipants.userId,
      version: relationshipParticipants.version,
      accessEndedAt: relationshipParticipants.accessEndedAt,
    })
    .from(relationshipParticipants)
    .where(
      and(
        eq(relationshipParticipants.relationshipId, relationshipId),
        eq(relationshipParticipants.fixtureNamespace, fixtureNamespace),
      ),
    )
    .orderBy(asc(relationshipParticipants.userId));
  if (
    !relationship ||
    relationship.status !== "linked" ||
    participants.length !== 2 ||
    participants.some((participant) => participant.accessEndedAt !== null)
  ) {
    throw new ApplicationError("relationship_unlinked");
  }
  return {
    version: relationship.version,
    digest: hash(
      participants.map((participant) => ({
        userId: participant.userId,
        version: participant.version,
      })),
    ),
    participants: participants.map((participant) => ({
      userId: participant.userId,
      version: participant.version,
    })),
    userIds: participants.map((participant) => participant.userId),
  };
}

async function readGrantSourcesUsing(
  transaction: FutureUseTransaction,
  input: Readonly<{
    fixtureNamespace: string;
    roomId: string;
    fromSequence: number;
    throughSequence: number;
    participantUserIds: readonly string[];
  }>,
) {
  const rows = await transaction
    .select({
      messageId: roomMessages.id,
      messageVersion: roomMessages.version,
      messageSequence: roomMessages.messageSequence,
      sourceUserId: roomMessages.authorUserId,
      sourceAuthorFutureUseVersion: roomMessages.sourceAuthorFutureUseVersion,
      sourceAuthorFutureUseState: roomMessages.sourceAuthorFutureUseState,
      creationSharedAiUseClass: roomMessages.creationSharedAiUseClass,
      sourceTimeCompatibilityRevision:
        roomMessages.sourceTimeCompatibilityRevision,
      exactText: roomMessages.displayContent,
    })
    .from(roomMessages)
    .where(
      and(
        eq(roomMessages.roomId, input.roomId),
        eq(roomMessages.fixtureNamespace, input.fixtureNamespace),
        sql`${roomMessages.messageSequence} between ${input.fromSequence} and ${input.throughSequence}`,
        eq(roomMessages.authorType, "human"),
        eq(roomMessages.creationSharedAiUseClass, "ordinary_prohibited"),
        eq(roomMessages.sourceAuthorFutureUseState, "eligible"),
        eq(roomMessages.futureSharedAiUseStatus, "prohibited"),
        isNull(roomMessages.retrospectiveGrantId),
        isNull(roomMessages.retrospectiveGrantVersion),
        eq(
          roomMessages.sourceTimeCompatibilityRevision,
          sharedAiSourceTimeCompatibilityRevision,
        ),
        isNull(roomMessages.invalidatedAt),
      ),
    )
    .orderBy(asc(roomMessages.messageSequence), asc(roomMessages.id));
  if (
    rows.length === 0 ||
    rows.some(
      (row) =>
        !row.messageSequence ||
        !row.sourceUserId ||
        !row.sourceAuthorFutureUseVersion ||
        !input.participantUserIds.includes(row.sourceUserId),
    )
  ) {
    throw new ApplicationError("consent_required");
  }
  return rows.map((row) => ({
    messageId: row.messageId,
    messageVersion: row.messageVersion,
    messageSequence: row.messageSequence!,
    sourceUserId: row.sourceUserId!,
    sourceAuthorFutureUseVersion: row.sourceAuthorFutureUseVersion!,
    contentHash: hashExactText(row.exactText),
  }));
}

function grantSourceSetDigest(
  sources: readonly Readonly<{
    messageId: string;
    messageVersion: number;
    messageSequence: number;
    sourceUserId: string;
    sourceAuthorFutureUseVersion: number;
    contentHash: string;
  }>[],
) {
  return hash(sources);
}

async function replayGrantProposalUsing(
  database: FutureUseDatabase,
  input: Readonly<{
    fixtureNamespace: string;
    actorUserId: string;
    caseId: string;
    idempotencyKey: string;
    requestFingerprint: string;
  }>,
) {
  const [record] = await database
    .select({
      operationId: operationReceipts.id,
      requestFingerprint: operationReceipts.requestFingerprint,
      committedAt: operationReceipts.committedAt,
      id: roomMessageRetrospectiveGrants.id,
      caseId: roomMessageRetrospectiveGrants.caseId,
      version: roomMessageRetrospectiveGrants.version,
      proposalHash: roomMessageRetrospectiveGrants.proposalHash,
      purpose: roomMessageRetrospectiveGrants.purpose,
      fromSequence: roomMessageRetrospectiveGrants.fromSequence,
      throughSequence: roomMessageRetrospectiveGrants.throughSequence,
      sourceCount: roomMessageRetrospectiveGrants.sourceCount,
      sourceSetDigest: roomMessageRetrospectiveGrants.sourceSetDigest,
      participantSetVersion:
        roomMessageRetrospectiveGrants.participantSetVersion,
      participantSetDigest: roomMessageRetrospectiveGrants.participantSetDigest,
      expiresAt: roomMessageRetrospectiveGrants.expiresAt,
      status: roomMessageRetrospectiveGrants.status,
    })
    .from(operationReceipts)
    .innerJoin(
      roomMessageRetrospectiveGrants,
      eq(roomMessageRetrospectiveGrants.id, operationReceipts.targetId),
    )
    .where(
      and(
        eq(operationReceipts.actorUserId, input.actorUserId),
        eq(
          operationReceipts.commandType,
          "room_message.retrospective_grant.propose",
        ),
        eq(operationReceipts.idempotencyKey, input.idempotencyKey),
        eq(operationReceipts.fixtureNamespace, input.fixtureNamespace),
        eq(
          roomMessageRetrospectiveGrants.fixtureNamespace,
          input.fixtureNamespace,
        ),
      ),
    )
    .limit(1);
  if (!record) return null;
  await authorizeRoomUsing(
    database,
    input.fixtureNamespace,
    input.actorUserId,
    input.caseId,
  );
  if (
    record.caseId !== input.caseId ||
    record.requestFingerprint !== input.requestFingerprint
  ) {
    throw new ApplicationError("duplicate_mismatch");
  }
  return {
    grant: {
      id: record.id,
      version: record.version,
      proposalHash: record.proposalHash,
      purpose: record.purpose,
      fromSequence: record.fromSequence,
      throughSequence: record.throughSequence,
      sourceCount: record.sourceCount,
      sourceSetDigest: record.sourceSetDigest,
      participantSetVersion: record.participantSetVersion,
      participantSetDigest: record.participantSetDigest,
      expiresAt: record.expiresAt.toISOString(),
      status: record.status,
    },
    receipt: {
      operationId: record.operationId,
      requestFingerprint: record.requestFingerprint,
      idempotencyStatus: "replayed" as const,
      committedAt: record.committedAt.toISOString(),
    },
  };
}

async function replayGrantDecisionUsing(
  database: FutureUseDatabase,
  input: Readonly<{
    fixtureNamespace: string;
    actorUserId: string;
    caseId: string;
    grantId: string;
    idempotencyKey: string;
    requestFingerprint: string;
  }>,
) {
  const [record] = await database
    .select({
      operationId: operationReceipts.id,
      requestFingerprint: operationReceipts.requestFingerprint,
      caseId: roomMessageRetrospectiveGrants.caseId,
      grantId: roomMessageRetrospectiveGrantDecisions.grantId,
      status: roomMessageRetrospectiveGrants.status,
    })
    .from(operationReceipts)
    .innerJoin(
      roomMessageRetrospectiveGrantDecisions,
      eq(
        roomMessageRetrospectiveGrantDecisions.operationId,
        operationReceipts.id,
      ),
    )
    .innerJoin(
      roomMessageRetrospectiveGrants,
      eq(
        roomMessageRetrospectiveGrants.id,
        roomMessageRetrospectiveGrantDecisions.grantId,
      ),
    )
    .where(
      and(
        eq(operationReceipts.actorUserId, input.actorUserId),
        eq(
          operationReceipts.commandType,
          "room_message.retrospective_grant.decide",
        ),
        eq(operationReceipts.idempotencyKey, input.idempotencyKey),
        eq(operationReceipts.fixtureNamespace, input.fixtureNamespace),
        eq(
          roomMessageRetrospectiveGrants.fixtureNamespace,
          input.fixtureNamespace,
        ),
      ),
    )
    .limit(1);
  if (!record) return null;
  await authorizeRoomUsing(
    database,
    input.fixtureNamespace,
    input.actorUserId,
    input.caseId,
  );
  if (
    record.caseId !== input.caseId ||
    record.grantId !== input.grantId ||
    record.requestFingerprint !== input.requestFingerprint
  ) {
    throw new ApplicationError("duplicate_mismatch");
  }
  return {
    status: record.status,
    operationId: record.operationId,
    idempotencyStatus: "replayed" as const,
  };
}

async function replayWithdrawalUsing(
  database: FutureUseDatabase,
  input: Readonly<{
    fixtureNamespace: string;
    actorUserId: string;
    caseId: string;
    messageId: string;
    idempotencyKey: string;
    requestFingerprint: string;
  }>,
) {
  const [record] = await database
    .select({
      operationId: operationReceipts.id,
      requestFingerprint: operationReceipts.requestFingerprint,
      resultingVersion: operationReceipts.resultingVersion,
      committedAt: operationReceipts.committedAt,
      targetId: operationReceipts.targetId,
      caseId: roomMessages.caseId,
      messageVersion: roomMessages.version,
      futureUseVersion: roomMessages.sourceAuthorFutureUseVersion,
      futureUseState: roomMessages.sourceAuthorFutureUseState,
    })
    .from(operationReceipts)
    .innerJoin(roomMessages, eq(roomMessages.id, operationReceipts.targetId))
    .where(
      and(
        eq(operationReceipts.actorUserId, input.actorUserId),
        eq(
          operationReceipts.commandType,
          "room_message.future_ai_use.withdraw",
        ),
        eq(operationReceipts.idempotencyKey, input.idempotencyKey),
        eq(operationReceipts.fixtureNamespace, input.fixtureNamespace),
        eq(roomMessages.fixtureNamespace, input.fixtureNamespace),
      ),
    )
    .limit(1);
  if (!record) return null;
  await authorizeRoomCapabilityReductionUsing(
    database,
    input.fixtureNamespace,
    input.actorUserId,
    input.caseId,
  );
  if (
    record.caseId !== input.caseId ||
    record.targetId !== input.messageId ||
    record.requestFingerprint !== input.requestFingerprint
  ) {
    throw new ApplicationError("duplicate_mismatch");
  }
  if (
    record.futureUseState !== "withdrawn" ||
    record.futureUseVersion !== record.resultingVersion
  ) {
    throw new ApplicationError("conflict");
  }
  const causalInterventions = await database
    .select({ interventionId: aiInterventions.id })
    .from(aiInterventions)
    .where(
      and(
        eq(aiInterventions.caseId, input.caseId),
        eq(aiInterventions.status, "withheld"),
        eq(aiInterventions.failureKind, "context_revoked"),
        eq(aiInterventions.invalidatedByOperationId, record.operationId),
        eq(aiInterventions.fixtureNamespace, input.fixtureNamespace),
      ),
    );
  return {
    withdrawal: {
      messageId: input.messageId,
      messageVersion: record.messageVersion,
      sourceAuthorFutureUseVersion: record.resultingVersion,
      sourceAuthorFutureUseState: "withdrawn" as const,
      invalidatedPendingOperationCount: new Set(
        causalInterventions.map((intervention) => intervention.interventionId),
      ).size,
      transcriptVisibilityChanged: false as const,
    },
    receipt: {
      operationId: record.operationId,
      commandType: "room_message.future_ai_use.withdraw" as const,
      targetId: input.messageId,
      resultingVersion: record.resultingVersion,
      idempotencyStatus: "replayed" as const,
      committedAt: record.committedAt.toISOString(),
    },
  };
}

export function createRoomMessageFutureAiUseService(options: Options) {
  const now = options.now ?? (() => new Date());
  const createId = options.createId ?? randomUUID;

  async function proposeRetrospectiveGrant(
    actorUserId: string,
    caseId: string,
    rawInput: z.input<typeof grantProposalInput>,
  ) {
    const parsed = grantProposalInput.safeParse(rawInput);
    if (
      !parsed.success ||
      parsed.data.throughSequence < parsed.data.fromSequence
    ) {
      throw new ApplicationError("invalid_request");
    }
    const input = parsed.data;
    const requestFingerprint = hash({ caseId, ...input });
    const replay = await replayGrantProposalUsing(options.database, {
      fixtureNamespace: options.fixtureNamespace,
      actorUserId,
      caseId,
      idempotencyKey: input.idempotencyKey,
      requestFingerprint,
    });
    if (replay) return replay;
    if (input.expiresAt <= now()) throw new ApplicationError("invalid_request");
    try {
      return await options.database.transaction(async (transaction) => {
        await lockCaseUsing(transaction, options.fixtureNamespace, caseId);
        const concurrentReplay = await replayGrantProposalUsing(transaction, {
          fixtureNamespace: options.fixtureNamespace,
          actorUserId,
          caseId,
          idempotencyKey: input.idempotencyKey,
          requestFingerprint,
        });
        if (concurrentReplay) return concurrentReplay;
        const room = await authorizeRoomUsing(
          transaction,
          options.fixtureNamespace,
          actorUserId,
          caseId,
        );
        const participantSet = await readParticipantSetUsing(
          transaction,
          options.fixtureNamespace,
          room.relationshipId,
        );
        const sources = await readGrantSourcesUsing(transaction, {
          fixtureNamespace: options.fixtureNamespace,
          roomId: room.roomId,
          fromSequence: input.fromSequence,
          throughSequence: input.throughSequence,
          participantUserIds: participantSet.userIds,
        });
        const [latest] = await transaction
          .select({ version: roomMessageRetrospectiveGrants.version })
          .from(roomMessageRetrospectiveGrants)
          .where(
            and(
              eq(roomMessageRetrospectiveGrants.roomId, room.roomId),
              eq(
                roomMessageRetrospectiveGrants.fixtureNamespace,
                options.fixtureNamespace,
              ),
            ),
          )
          .orderBy(sql`${roomMessageRetrospectiveGrants.version} desc`)
          .limit(1);
        const grantVersion = (latest?.version ?? 0) + 1;
        const sourceSetDigest = grantSourceSetDigest(sources);
        const proposalHash = hash({
          contract: "room_message_retrospective_grant.v1",
          caseId,
          roomId: room.roomId,
          grantVersion,
          purpose: input.purpose,
          fromSequence: input.fromSequence,
          throughSequence: input.throughSequence,
          sourceSetDigest,
          sourceCount: sources.length,
          participantSetVersion: participantSet.version,
          participantSetDigest: participantSet.digest,
          expiresAt: input.expiresAt.toISOString(),
        });
        const grantId = createId();
        const operationId = createId();
        const currentTime = now();
        await transaction.insert(operationReceipts).values({
          id: operationId,
          actorUserId,
          commandType: "room_message.retrospective_grant.propose",
          idempotencyKey: input.idempotencyKey,
          requestFingerprint,
          targetId: grantId,
          resultingVersion: grantVersion,
          committedAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        });
        await transaction.insert(roomMessageRetrospectiveGrants).values({
          id: grantId,
          caseId,
          roomId: room.roomId,
          version: grantVersion,
          purpose: input.purpose,
          fromSequence: input.fromSequence,
          throughSequence: input.throughSequence,
          sourceSetDigest,
          sourceCount: sources.length,
          participantSetVersion: participantSet.version,
          participantSetDigest: participantSet.digest,
          proposalHash,
          status: "pending",
          expiresAt: input.expiresAt,
          createdByUserId: actorUserId,
          createdAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        });
        await transaction
          .insert(roomMessageRetrospectiveGrantParticipants)
          .values(
            participantSet.participants.map((participant) => ({
              grantId,
              grantVersion,
              participantUserId: participant.userId,
              participantVersion: participant.version,
            })),
          );
        await transaction.insert(roomMessageRetrospectiveGrantSources).values(
          sources.map((source) => ({
            grantId,
            grantVersion,
            ...source,
          })),
        );
        return {
          grant: {
            id: grantId,
            version: grantVersion,
            proposalHash,
            purpose: input.purpose,
            fromSequence: input.fromSequence,
            throughSequence: input.throughSequence,
            sourceCount: sources.length,
            sourceSetDigest,
            participantSetVersion: participantSet.version,
            participantSetDigest: participantSet.digest,
            expiresAt: input.expiresAt.toISOString(),
            status: "pending" as const,
          },
          receipt: {
            operationId,
            requestFingerprint,
            idempotencyStatus: "created" as const,
            committedAt: currentTime.toISOString(),
          },
        };
      });
    } catch (error) {
      if (isPostgresUniqueViolation(error)) {
        const concurrentReplay = await replayGrantProposalUsing(
          options.database,
          {
            fixtureNamespace: options.fixtureNamespace,
            actorUserId,
            caseId,
            idempotencyKey: input.idempotencyKey,
            requestFingerprint,
          },
        );
        if (concurrentReplay) return concurrentReplay;
        throw new ApplicationError("duplicate_mismatch", { cause: error });
      }
      throw error;
    }
  }

  async function decideRetrospectiveGrant(
    actorUserId: string,
    caseId: string,
    grantId: string,
    rawInput: z.input<typeof grantDecisionInput>,
  ) {
    const parsed = grantDecisionInput.safeParse(rawInput);
    if (!parsed.success) throw new ApplicationError("invalid_request");
    const input = parsed.data;
    const requestFingerprint = hash({ caseId, grantId, ...input });
    const replay = await replayGrantDecisionUsing(options.database, {
      fixtureNamespace: options.fixtureNamespace,
      actorUserId,
      caseId,
      grantId,
      idempotencyKey: input.idempotencyKey,
      requestFingerprint,
    });
    if (replay) return replay;
    try {
      return await options.database.transaction(async (transaction) => {
        await lockCaseUsing(transaction, options.fixtureNamespace, caseId);
        const concurrentReplay = await replayGrantDecisionUsing(transaction, {
          fixtureNamespace: options.fixtureNamespace,
          actorUserId,
          caseId,
          grantId,
          idempotencyKey: input.idempotencyKey,
          requestFingerprint,
        });
        if (concurrentReplay) return concurrentReplay;
        const room = await authorizeRoomUsing(
          transaction,
          options.fixtureNamespace,
          actorUserId,
          caseId,
        );
        const participantSet = await readParticipantSetUsing(
          transaction,
          options.fixtureNamespace,
          room.relationshipId,
        );
        const [grant] = await transaction
          .select()
          .from(roomMessageRetrospectiveGrants)
          .where(
            and(
              eq(roomMessageRetrospectiveGrants.id, grantId),
              eq(roomMessageRetrospectiveGrants.caseId, caseId),
              eq(roomMessageRetrospectiveGrants.roomId, room.roomId),
              eq(
                roomMessageRetrospectiveGrants.fixtureNamespace,
                options.fixtureNamespace,
              ),
            ),
          )
          .for("update")
          .limit(1);
        if (!grant) throw new ApplicationError("not_found");
        if (
          grant.status !== "pending" ||
          grant.version !== input.grantVersion ||
          grant.proposalHash !== input.proposalHash ||
          grant.expiresAt <= now() ||
          grant.participantSetVersion !== participantSet.version ||
          grant.participantSetDigest !== participantSet.digest
        ) {
          throw new ApplicationError("stale_version");
        }
        const operationId = createId();
        const currentTime = now();
        await transaction.insert(operationReceipts).values({
          id: operationId,
          actorUserId,
          commandType: "room_message.retrospective_grant.decide",
          idempotencyKey: input.idempotencyKey,
          requestFingerprint,
          targetId: grantId,
          resultingVersion: grant.version,
          committedAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        });
        await transaction
          .insert(roomMessageRetrospectiveGrantDecisions)
          .values({
            id: createId(),
            grantId,
            grantVersion: grant.version,
            participantUserId: actorUserId,
            proposalHash: grant.proposalHash,
            decision: input.decision,
            operationId,
            createdAt: currentTime,
          });
        if (input.decision === "reject") {
          const [rejected] = await transaction
            .update(roomMessageRetrospectiveGrants)
            .set({ status: "rejected", resolvedAt: currentTime })
            .where(
              and(
                eq(roomMessageRetrospectiveGrants.id, grantId),
                eq(roomMessageRetrospectiveGrants.status, "pending"),
              ),
            )
            .returning({ id: roomMessageRetrospectiveGrants.id });
          if (!rejected) throw new ApplicationError("stale_version");
          return {
            status: "rejected" as const,
            operationId,
            idempotencyStatus: "created" as const,
          };
        }
        const decisions = await transaction
          .select({
            participantUserId:
              roomMessageRetrospectiveGrantDecisions.participantUserId,
            decision: roomMessageRetrospectiveGrantDecisions.decision,
            proposalHash: roomMessageRetrospectiveGrantDecisions.proposalHash,
          })
          .from(roomMessageRetrospectiveGrantDecisions)
          .where(
            and(
              eq(roomMessageRetrospectiveGrantDecisions.grantId, grantId),
              eq(
                roomMessageRetrospectiveGrantDecisions.grantVersion,
                grant.version,
              ),
            ),
          );
        const approved = new Set(
          decisions
            .filter(
              (decision) =>
                decision.decision === "approve" &&
                decision.proposalHash === grant.proposalHash,
            )
            .map((decision) => decision.participantUserId),
        );
        if (!participantSet.userIds.every((userId) => approved.has(userId))) {
          return {
            status: "pending" as const,
            operationId,
            idempotencyStatus: "created" as const,
          };
        }
        const currentSources = await readGrantSourcesUsing(transaction, {
          fixtureNamespace: options.fixtureNamespace,
          roomId: room.roomId,
          fromSequence: grant.fromSequence,
          throughSequence: grant.throughSequence,
          participantUserIds: participantSet.userIds,
        });
        if (
          currentSources.length !== grant.sourceCount ||
          grantSourceSetDigest(currentSources) !== grant.sourceSetDigest
        ) {
          throw new ApplicationError("stale_version");
        }
        const [activated] = await transaction
          .update(roomMessageRetrospectiveGrants)
          .set({ status: "effective", resolvedAt: currentTime })
          .where(
            and(
              eq(roomMessageRetrospectiveGrants.id, grantId),
              eq(roomMessageRetrospectiveGrants.status, "pending"),
            ),
          )
          .returning({ id: roomMessageRetrospectiveGrants.id });
        if (!activated) throw new ApplicationError("stale_version");
        for (const source of currentSources) {
          const [updated] = await transaction
            .update(roomMessages)
            .set({
              retrospectiveGrantId: grantId,
              retrospectiveGrantVersion: grant.version,
              futureSharedAiUseStatus: "eligible",
            })
            .where(
              and(
                eq(roomMessages.id, source.messageId),
                eq(roomMessages.version, source.messageVersion),
                eq(
                  roomMessages.sourceAuthorFutureUseVersion,
                  source.sourceAuthorFutureUseVersion,
                ),
                eq(roomMessages.sourceAuthorFutureUseState, "eligible"),
                eq(
                  roomMessages.creationSharedAiUseClass,
                  "ordinary_prohibited",
                ),
                eq(roomMessages.fixtureNamespace, options.fixtureNamespace),
              ),
            )
            .returning({ id: roomMessages.id });
          if (!updated) throw new ApplicationError("stale_version");
        }
        return {
          status: "effective" as const,
          operationId,
          idempotencyStatus: "created" as const,
        };
      });
    } catch (error) {
      if (isPostgresUniqueViolation(error)) {
        const concurrentReplay = await replayGrantDecisionUsing(
          options.database,
          {
            fixtureNamespace: options.fixtureNamespace,
            actorUserId,
            caseId,
            grantId,
            idempotencyKey: input.idempotencyKey,
            requestFingerprint,
          },
        );
        if (concurrentReplay) return concurrentReplay;
        throw new ApplicationError("duplicate_mismatch", { cause: error });
      }
      throw error;
    }
  }

  async function withdrawFutureUse(
    actorUserId: string,
    caseId: string,
    messageId: string,
    rawInput: z.input<typeof withdrawalInput>,
  ) {
    const parsed = withdrawalInput.safeParse(rawInput);
    if (!parsed.success) throw new ApplicationError("invalid_request");
    const input = parsed.data;
    const requestFingerprint = hash({ caseId, messageId, ...input });
    const replay = await replayWithdrawalUsing(options.database, {
      fixtureNamespace: options.fixtureNamespace,
      actorUserId,
      caseId,
      messageId,
      idempotencyKey: input.idempotencyKey,
      requestFingerprint,
    });
    if (replay) return replay;
    try {
      return await options.database.transaction(async (transaction) => {
        await lockCaseUsing(transaction, options.fixtureNamespace, caseId);
        const concurrentReplay = await replayWithdrawalUsing(transaction, {
          fixtureNamespace: options.fixtureNamespace,
          actorUserId,
          caseId,
          messageId,
          idempotencyKey: input.idempotencyKey,
          requestFingerprint,
        });
        if (concurrentReplay) return concurrentReplay;
        await authorizeRoomCapabilityReductionUsing(
          transaction,
          options.fixtureNamespace,
          actorUserId,
          caseId,
        );
        const [message] = await transaction
          .select({
            authorType: roomMessages.authorType,
            authorUserId: roomMessages.authorUserId,
            version: roomMessages.version,
            futureUseVersion: roomMessages.sourceAuthorFutureUseVersion,
            futureUseState: roomMessages.sourceAuthorFutureUseState,
            sourceTimeCompatibilityRevision:
              roomMessages.sourceTimeCompatibilityRevision,
            displayContent: roomMessages.displayContent,
          })
          .from(roomMessages)
          .where(
            and(
              eq(roomMessages.id, messageId),
              eq(roomMessages.caseId, caseId),
              eq(roomMessages.fixtureNamespace, options.fixtureNamespace),
            ),
          )
          .for("update")
          .limit(1);
        if (!message) throw new ApplicationError("not_found");
        if (message.authorUserId !== actorUserId) {
          throw new ApplicationError("forbidden");
        }
        if (
          message.authorType !== "human" ||
          message.version !== input.expectedMessageVersion ||
          message.futureUseVersion !== input.expectedFutureUseVersion ||
          message.futureUseState !== input.expectedFutureUseState ||
          message.sourceTimeCompatibilityRevision !==
            input.expectedCompatibilityRevision
        ) {
          throw new ApplicationError("stale_version");
        }
        const operationId = createId();
        const currentTime = now();
        const resultingVersion = input.expectedFutureUseVersion + 1;
        await transaction.insert(operationReceipts).values({
          id: operationId,
          actorUserId,
          commandType: "room_message.future_ai_use.withdraw",
          idempotencyKey: input.idempotencyKey,
          requestFingerprint,
          targetId: messageId,
          resultingVersion,
          committedAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        });
        const [updated] = await transaction
          .update(roomMessages)
          .set({
            sourceAuthorFutureUseVersion: resultingVersion,
            sourceAuthorFutureUseState: "withdrawn",
            retrospectiveGrantId: null,
            retrospectiveGrantVersion: null,
            futureSharedAiUseStatus: "prohibited",
          })
          .where(
            and(
              eq(roomMessages.id, messageId),
              eq(
                roomMessages.sourceAuthorFutureUseVersion,
                input.expectedFutureUseVersion,
              ),
              eq(roomMessages.sourceAuthorFutureUseState, "eligible"),
              eq(roomMessages.fixtureNamespace, options.fixtureNamespace),
            ),
          )
          .returning({ id: roomMessages.id });
        if (!updated) throw new ApplicationError("stale_version");
        const pendingDependencies = await transaction
          .select({
            interventionId: aiInterventions.id,
            isManifestDependency: sql<boolean>`ctx004a_manifest_depends_on_room_message(
              ${aiInterventions.manifestId},
              ${messageId}::uuid,
              ${message.version}::bigint,
              ${options.fixtureNamespace}::text,
              ${caseId}::uuid
            )`,
          })
          .from(aiInterventions)
          .where(
            and(
              eq(aiInterventions.caseId, caseId),
              eq(aiInterventions.status, "pending"),
              eq(aiInterventions.fixtureNamespace, options.fixtureNamespace),
              or(
                eq(aiInterventions.directMentionMessageId, messageId),
                sql`ctx004a_manifest_depends_on_room_message(
                  ${aiInterventions.manifestId},
                  ${messageId}::uuid,
                  ${message.version}::bigint,
                  ${options.fixtureNamespace}::text,
                  ${caseId}::uuid
                )`,
              ),
            ),
          );
        const causalInterventionIds = [
          ...new Set(
            pendingDependencies
              .filter((dependency) => dependency.isManifestDependency)
              .map((dependency) => dependency.interventionId),
          ),
        ];
        const provenanceOnlyInterventionIds = [
          ...new Set(
            pendingDependencies
              .filter((dependency) => !dependency.isManifestDependency)
              .map((dependency) => dependency.interventionId),
          ),
        ];
        let invalidatedPendingOperationCount = 0;
        if (causalInterventionIds.length > 0) {
          const invalidated = await transaction
            .update(aiInterventions)
            .set({
              status: "withheld",
              failureKind: "context_revoked",
              completedAt: currentTime,
              invalidatedAt: currentTime,
              invalidatedByOperationId: operationId,
            })
            .where(
              and(
                inArray(aiInterventions.id, causalInterventionIds),
                eq(aiInterventions.caseId, caseId),
                eq(aiInterventions.status, "pending"),
                eq(aiInterventions.fixtureNamespace, options.fixtureNamespace),
              ),
            )
            .returning({ id: aiInterventions.id });
          invalidatedPendingOperationCount = invalidated.length;
        }
        if (provenanceOnlyInterventionIds.length > 0) {
          const withheld = await transaction
            .update(aiInterventions)
            .set({
              status: "withheld",
              failureKind: "context_revoked",
              completedAt: currentTime,
            })
            .where(
              and(
                inArray(aiInterventions.id, provenanceOnlyInterventionIds),
                eq(aiInterventions.caseId, caseId),
                eq(aiInterventions.status, "pending"),
                eq(aiInterventions.fixtureNamespace, options.fixtureNamespace),
              ),
            )
            .returning({ id: aiInterventions.id });
          invalidatedPendingOperationCount += withheld.length;
        }
        const livingMemoryInvalidation =
          await options.invalidateLivingMemoryDependents?.(transaction, {
            actorUserId,
            messageId,
            messageVersion: message.version,
            contentHash: hashExactText(message.displayContent),
            operationId,
            changedAt: currentTime,
          });
        return {
          withdrawal: {
            messageId,
            messageVersion: message.version,
            sourceAuthorFutureUseVersion: resultingVersion,
            sourceAuthorFutureUseState: "withdrawn" as const,
            invalidatedPendingOperationCount,
            invalidatedLivingMemoryItemCount:
              livingMemoryInvalidation?.invalidatedItemIds.length ?? 0,
            transcriptVisibilityChanged: false as const,
          },
          receipt: {
            operationId,
            commandType: "room_message.future_ai_use.withdraw" as const,
            targetId: messageId,
            resultingVersion,
            idempotencyStatus: "created" as const,
            committedAt: currentTime.toISOString(),
          },
        };
      });
    } catch (error) {
      if (isPostgresUniqueViolation(error)) {
        const concurrentReplay = await replayWithdrawalUsing(options.database, {
          fixtureNamespace: options.fixtureNamespace,
          actorUserId,
          caseId,
          messageId,
          idempotencyKey: input.idempotencyKey,
          requestFingerprint,
        });
        if (concurrentReplay) return concurrentReplay;
        throw new ApplicationError("duplicate_mismatch", { cause: error });
      }
      throw error;
    }
  }

  async function withdrawFutureUseByRoomId(
    actorUserId: string,
    roomId: string,
    messageId: string,
    rawInput: z.input<typeof withdrawalInput>,
  ) {
    const room = await authorizeRoomCapabilityReductionByIdUsing(
      options.database,
      options.fixtureNamespace,
      actorUserId,
      roomId,
    );
    return withdrawFutureUse(actorUserId, room.caseId, messageId, rawInput);
  }

  return {
    proposeRetrospectiveGrant,
    decideRetrospectiveGrant,
    withdrawFutureUse,
    withdrawFutureUseByRoomId,
  };
}
