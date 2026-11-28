import { createHash, randomUUID } from "node:crypto";

import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";

import { getSharedAiSourceTimeEnvironment } from "@/server/config/shared-ai-source-time-environment";
import type { SharedAiSourceTimeEnvironment } from "@/server/config/shared-ai-source-time-environment";
import type { EmorapyDatabase } from "@/server/data/database";
import {
  operationReceipts,
  relationshipParticipants,
  relationshipRooms,
  relationships,
  roomMessageRetrospectiveGrants,
  roomSharedLongHistoryCharterDecisions,
  roomSharedLongHistoryCharterParticipants,
  roomSharedLongHistoryCharters,
} from "@/server/data/schema";
import { lockRelationshipAuthorityForCaseUsing } from "@/server/domain/relationship/relationship-authority-lock";
import {
  readSharedRuntimeRoomLaneUsing,
  type SharedRuntimeRoomAdmissionContext,
} from "@/server/domain/room/shared-runtime-room-admission";
import { isPostgresUniqueViolation } from "@/server/domain/relationship/relationship-contracts";
import {
  authorizeRoomCapabilityReductionUsing,
  authorizeRoomUsing,
} from "@/server/domain/room/room-service";
import { ApplicationError } from "@/shared/contracts/application-error";

type CharterTransaction = Parameters<
  Parameters<EmorapyDatabase["transaction"]>[0]
>[0];
type CharterDatabase = EmorapyDatabase | CharterTransaction;

type Options = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  now?: () => Date;
  createId?: () => string;
  sharedRuntimeRoomAdmissionContext?: SharedRuntimeRoomAdmissionContext;
  sourceTimeEnvironment?: SharedAiSourceTimeEnvironment;
}>;

type CharterRoomReference = Readonly<{
  roomId: string;
  caseId: string;
  relationshipId: string;
}>;

const idempotencyKeySchema = z.string().regex(/^[A-Za-z0-9_-]{8,128}$/);
const retrospectiveGrantReferenceSchema = z
  .object({ id: z.string().uuid(), version: z.number().int().positive() })
  .strict();
const proposalInputSchema = z
  .object({
    retrospectiveGrant: retrospectiveGrantReferenceSchema.nullable(),
    expiresAt: z.coerce.date(),
    reviewAt: z.coerce.date().nullable(),
    idempotencyKey: idempotencyKeySchema,
  })
  .strict();
const decisionInputSchema = z
  .object({
    charterVersion: z.number().int().positive(),
    proposalHash: z.string().regex(/^[a-f0-9]{64}$/),
    decision: z.enum(["approve", "reject"]),
    idempotencyKey: idempotencyKeySchema,
  })
  .strict();
const withdrawalInputSchema = z
  .object({
    charterVersion: z.number().int().positive(),
    proposalHash: z.string().regex(/^[a-f0-9]{64}$/),
    expectedCapabilityRevision: z.number().int().positive(),
    idempotencyKey: idempotencyKeySchema,
  })
  .strict();

const commands = {
  propose: "room.shared_long_history_charter.propose",
  decide: "room.shared_long_history_charter.decide",
  withdraw: "room.shared_long_history_charter.withdraw",
} as const;

function digest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

async function lockCaseUsing(
  transaction: CharterTransaction,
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
  database: CharterDatabase,
  fixtureNamespace: string,
  relationshipId: string,
) {
  const [relationship] = await database
    .select({ version: relationships.version, status: relationships.status })
    .from(relationships)
    .where(
      and(
        eq(relationships.id, relationshipId),
        eq(relationships.fixtureNamespace, fixtureNamespace),
      ),
    )
    .limit(1);
  const participants = await database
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
  const canonical = participants.map((participant, index) => ({
    userId: participant.userId,
    version: participant.version,
    participantSlot:
      index === 0
        ? ("participant_slot_1" as const)
        : ("participant_slot_2" as const),
  }));
  return {
    version: relationship.version,
    digest: digest(
      canonical.map(({ userId, version }) => ({ userId, version })),
    ),
    participants: canonical,
    userIds: canonical.map((participant) => participant.userId),
  };
}

async function readRetrospectiveGrantUsing(
  database: CharterDatabase,
  input: Readonly<{
    fixtureNamespace: string;
    caseId: string;
    roomId: string;
    participantSetVersion: number;
    participantSetDigest: string;
    reference: z.infer<typeof retrospectiveGrantReferenceSchema>;
    now: Date;
  }>,
) {
  const [grant] = await database
    .select({
      id: roomMessageRetrospectiveGrants.id,
      version: roomMessageRetrospectiveGrants.version,
      fromSequence: roomMessageRetrospectiveGrants.fromSequence,
      throughSequence: roomMessageRetrospectiveGrants.throughSequence,
      sourceSetDigest: roomMessageRetrospectiveGrants.sourceSetDigest,
      sourceCount: roomMessageRetrospectiveGrants.sourceCount,
      participantSetVersion:
        roomMessageRetrospectiveGrants.participantSetVersion,
      participantSetDigest: roomMessageRetrospectiveGrants.participantSetDigest,
      expiresAt: roomMessageRetrospectiveGrants.expiresAt,
      status: roomMessageRetrospectiveGrants.status,
      purpose: roomMessageRetrospectiveGrants.purpose,
    })
    .from(roomMessageRetrospectiveGrants)
    .where(
      and(
        eq(roomMessageRetrospectiveGrants.id, input.reference.id),
        eq(roomMessageRetrospectiveGrants.version, input.reference.version),
        eq(roomMessageRetrospectiveGrants.caseId, input.caseId),
        eq(roomMessageRetrospectiveGrants.roomId, input.roomId),
        eq(
          roomMessageRetrospectiveGrants.fixtureNamespace,
          input.fixtureNamespace,
        ),
      ),
    )
    .limit(1);
  if (
    !grant ||
    grant.status !== "effective" ||
    grant.purpose !== "shared_conversation" ||
    grant.expiresAt <= input.now ||
    grant.participantSetVersion !== input.participantSetVersion ||
    grant.participantSetDigest !== input.participantSetDigest
  ) {
    throw new ApplicationError("stale_version", {
      currentState: "retrospective_grant_unavailable",
    });
  }
  return grant;
}

async function expireOpenChartersUsing(
  transaction: CharterTransaction,
  fixtureNamespace: string,
  roomId: string,
  currentTime: Date,
) {
  await transaction
    .update(roomSharedLongHistoryCharters)
    .set({
      status: "expired",
      endedAt: currentTime,
      capabilityRevision: sql`case
        when ${roomSharedLongHistoryCharters.status} = 'effective'
          then ${roomSharedLongHistoryCharters.capabilityRevision} + 1
        else ${roomSharedLongHistoryCharters.capabilityRevision}
      end`,
    })
    .where(
      and(
        eq(roomSharedLongHistoryCharters.fixtureNamespace, fixtureNamespace),
        eq(roomSharedLongHistoryCharters.roomId, roomId),
        inArray(roomSharedLongHistoryCharters.status, ["pending", "effective"]),
        sql`${roomSharedLongHistoryCharters.expiresAt} <= ${currentTime}`,
      ),
    );
}

async function readStoredCharterUsing(
  database: CharterDatabase,
  fixtureNamespace: string,
  charterId: string,
) {
  const [charter] = await database
    .select()
    .from(roomSharedLongHistoryCharters)
    .where(
      and(
        eq(roomSharedLongHistoryCharters.id, charterId),
        eq(roomSharedLongHistoryCharters.fixtureNamespace, fixtureNamespace),
      ),
    )
    .limit(1);
  return charter ?? null;
}

async function readCharterViewUsing(
  database: CharterDatabase,
  fixtureNamespace: string,
  charterId: string,
  currentTime: Date,
) {
  const charter = await readStoredCharterUsing(
    database,
    fixtureNamespace,
    charterId,
  );
  if (!charter) throw new ApplicationError("not_found");
  const participants = await database
    .select({
      participantUserId:
        roomSharedLongHistoryCharterParticipants.participantUserId,
      participantVersion:
        roomSharedLongHistoryCharterParticipants.participantVersion,
      participantSlot: roomSharedLongHistoryCharterParticipants.participantSlot,
    })
    .from(roomSharedLongHistoryCharterParticipants)
    .where(
      and(
        eq(roomSharedLongHistoryCharterParticipants.charterId, charter.id),
        eq(
          roomSharedLongHistoryCharterParticipants.charterVersion,
          charter.version,
        ),
      ),
    )
    .orderBy(asc(roomSharedLongHistoryCharterParticipants.participantSlot));
  const decisions = await database
    .select({
      participantUserId:
        roomSharedLongHistoryCharterDecisions.participantUserId,
      decision: roomSharedLongHistoryCharterDecisions.decision,
      proposalHash: roomSharedLongHistoryCharterDecisions.proposalHash,
      createdAt: roomSharedLongHistoryCharterDecisions.createdAt,
    })
    .from(roomSharedLongHistoryCharterDecisions)
    .where(
      and(
        eq(roomSharedLongHistoryCharterDecisions.charterId, charter.id),
        eq(
          roomSharedLongHistoryCharterDecisions.charterVersion,
          charter.version,
        ),
      ),
    )
    .orderBy(asc(roomSharedLongHistoryCharterDecisions.participantUserId));
  const effectiveStatus =
    (charter.status === "pending" || charter.status === "effective") &&
    charter.expiresAt <= currentTime
      ? "expired"
      : charter.status;
  let authorityState:
    | "pending"
    | "effective"
    | "rejected"
    | "expired"
    | "withdrawn"
    | "stale_participant_set"
    | "stale_retrospective_grant" = effectiveStatus;
  if (effectiveStatus === "pending" || effectiveStatus === "effective") {
    const [room] = await database
      .select({ relationshipId: relationshipRooms.relationshipId })
      .from(relationshipRooms)
      .where(
        and(
          eq(relationshipRooms.id, charter.roomId),
          eq(relationshipRooms.fixtureNamespace, fixtureNamespace),
        ),
      )
      .limit(1);
    if (!room) {
      authorityState = "stale_participant_set";
    } else {
      try {
        const currentParticipantSet = await readParticipantSetUsing(
          database,
          fixtureNamespace,
          room.relationshipId,
        );
        if (
          currentParticipantSet.version !== charter.participantSetVersion ||
          currentParticipantSet.digest !== charter.participantSetDigest
        ) {
          authorityState = "stale_participant_set";
        } else if (charter.retrospectiveGrantId) {
          try {
            const retrospective = await readRetrospectiveGrantUsing(database, {
              fixtureNamespace,
              caseId: charter.caseId,
              roomId: charter.roomId,
              participantSetVersion: currentParticipantSet.version,
              participantSetDigest: currentParticipantSet.digest,
              reference: {
                id: charter.retrospectiveGrantId,
                version: charter.retrospectiveGrantVersion!,
              },
              now: currentTime,
            });
            if (
              retrospective.fromSequence !==
                charter.retrospectiveFromSequence ||
              retrospective.throughSequence !==
                charter.retrospectiveThroughSequence ||
              retrospective.sourceSetDigest !==
                charter.retrospectiveSourceSetDigest ||
              retrospective.sourceCount !== charter.retrospectiveSourceCount
            ) {
              authorityState = "stale_retrospective_grant";
            }
          } catch (error) {
            if (error instanceof ApplicationError) {
              authorityState = "stale_retrospective_grant";
            } else {
              throw error;
            }
          }
        }
      } catch (error) {
        if (error instanceof ApplicationError) {
          authorityState = "stale_participant_set";
        } else {
          throw error;
        }
      }
    }
  }
  return {
    id: charter.id,
    version: charter.version,
    caseId: charter.caseId,
    roomId: charter.roomId,
    purpose: charter.purpose,
    taskId: charter.taskId,
    operationClass: charter.operationClass,
    retrospectiveGrant:
      charter.retrospectiveGrantId && charter.retrospectiveGrantVersion
        ? {
            id: charter.retrospectiveGrantId,
            version: charter.retrospectiveGrantVersion,
            fromSequence: charter.retrospectiveFromSequence!,
            throughSequence: charter.retrospectiveThroughSequence!,
            sourceSetDigest: charter.retrospectiveSourceSetDigest!,
            sourceCount: charter.retrospectiveSourceCount!,
          }
        : null,
    participantSetVersion: charter.participantSetVersion,
    participantSetDigest: charter.participantSetDigest,
    proposalHash: charter.proposalHash,
    status: effectiveStatus,
    authorityState,
    prospectiveStartSequence: charter.prospectiveStartSequence,
    capabilityRevision: charter.capabilityRevision,
    expiresAt: charter.expiresAt.toISOString(),
    reviewAt: charter.reviewAt?.toISOString() ?? null,
    createdAt: charter.createdAt.toISOString(),
    effectiveAt: charter.effectiveAt?.toISOString() ?? null,
    endedAt: charter.endedAt?.toISOString() ?? null,
    participants,
    decisions: decisions.map((decision) => ({
      ...decision,
      createdAt: decision.createdAt.toISOString(),
    })),
  };
}

async function replayUsing(
  database: CharterDatabase,
  input: Readonly<{
    fixtureNamespace: string;
    actorUserId: string;
    commandType: (typeof commands)[keyof typeof commands];
    idempotencyKey: string;
    requestFingerprint: string;
  }>,
) {
  const [receipt] = await database
    .select({
      operationId: operationReceipts.id,
      requestFingerprint: operationReceipts.requestFingerprint,
      targetId: operationReceipts.targetId,
      resultingVersion: operationReceipts.resultingVersion,
      committedAt: operationReceipts.committedAt,
    })
    .from(operationReceipts)
    .where(
      and(
        eq(operationReceipts.fixtureNamespace, input.fixtureNamespace),
        eq(operationReceipts.actorUserId, input.actorUserId),
        eq(operationReceipts.commandType, input.commandType),
        eq(operationReceipts.idempotencyKey, input.idempotencyKey),
      ),
    )
    .limit(1);
  if (!receipt) return null;
  if (receipt.requestFingerprint !== input.requestFingerprint) {
    throw new ApplicationError("duplicate_mismatch");
  }
  return receipt;
}

export async function readCurrentSharedLongHistoryCharterUsing(
  database: CharterDatabase,
  input: Readonly<{
    fixtureNamespace: string;
    actorUserId: string;
    caseId: string;
    now: Date;
  }>,
) {
  const room = await authorizeRoomUsing(
    database,
    input.fixtureNamespace,
    input.actorUserId,
    input.caseId,
  );
  const [current] = await database
    .select({ id: roomSharedLongHistoryCharters.id })
    .from(roomSharedLongHistoryCharters)
    .where(
      and(
        eq(roomSharedLongHistoryCharters.roomId, room.roomId),
        eq(
          roomSharedLongHistoryCharters.fixtureNamespace,
          input.fixtureNamespace,
        ),
      ),
    )
    .orderBy(desc(roomSharedLongHistoryCharters.version))
    .limit(1);
  if (!current) return null;
  return readCharterViewUsing(
    database,
    input.fixtureNamespace,
    current.id,
    input.now,
  );
}

export function createSharedLongHistoryCharterService(options: Options) {
  const now = options.now ?? (() => new Date());

  async function isLegacyProposalAllowedForRoomUsing(
    database: CharterDatabase,
    room: CharterRoomReference,
  ) {
    if (!options.sharedRuntimeRoomAdmissionContext) return true;

    const roomLane = await readSharedRuntimeRoomLaneUsing(database, {
      context: options.sharedRuntimeRoomAdmissionContext,
      fixtureNamespace: options.fixtureNamespace,
      room,
      sourceTimeEnvironment:
        options.sourceTimeEnvironment ?? getSharedAiSourceTimeEnvironment(),
      evaluateNativeAdmission: false,
    });
    return !roomLane.blockNewLegacyDirectMention;
  }

  async function isLegacyProposalAllowedForRoom(room: CharterRoomReference) {
    return isLegacyProposalAllowedForRoomUsing(options.database, room);
  }
  const createId = options.createId ?? randomUUID;

  async function propose(
    actorUserId: string,
    caseId: string,
    rawInput: z.input<typeof proposalInputSchema>,
  ) {
    const parsed = proposalInputSchema.safeParse(rawInput);
    if (!parsed.success) throw new ApplicationError("invalid_request");
    const input = parsed.data;
    const currentTime = now();
    if (
      input.expiresAt <= currentTime ||
      (input.reviewAt !== null &&
        (input.reviewAt <= currentTime || input.reviewAt > input.expiresAt))
    ) {
      throw new ApplicationError("invalid_request");
    }
    const requestFingerprint = digest({ caseId, ...input });
    const replay = await replayUsing(options.database, {
      fixtureNamespace: options.fixtureNamespace,
      actorUserId,
      commandType: commands.propose,
      idempotencyKey: input.idempotencyKey,
      requestFingerprint,
    });
    if (replay) {
      await authorizeRoomUsing(
        options.database,
        options.fixtureNamespace,
        actorUserId,
        caseId,
      );
      return {
        charter: await readCharterViewUsing(
          options.database,
          options.fixtureNamespace,
          replay.targetId,
          currentTime,
        ),
        receipt: {
          ...replay,
          idempotencyStatus: "replayed" as const,
          committedAt: replay.committedAt.toISOString(),
        },
      };
    }
    try {
      return await options.database.transaction(async (transaction) => {
        await lockCaseUsing(transaction, options.fixtureNamespace, caseId);
        const concurrentReplay = await replayUsing(transaction, {
          fixtureNamespace: options.fixtureNamespace,
          actorUserId,
          commandType: commands.propose,
          idempotencyKey: input.idempotencyKey,
          requestFingerprint,
        });
        if (concurrentReplay) {
          return {
            charter: await readCharterViewUsing(
              transaction,
              options.fixtureNamespace,
              concurrentReplay.targetId,
              currentTime,
            ),
            receipt: {
              ...concurrentReplay,
              idempotencyStatus: "replayed" as const,
              committedAt: concurrentReplay.committedAt.toISOString(),
            },
          };
        }
        const room = await authorizeRoomUsing(
          transaction,
          options.fixtureNamespace,
          actorUserId,
          caseId,
        );
        if (!(await isLegacyProposalAllowedForRoomUsing(transaction, room))) {
          throw new ApplicationError("stale_version");
        }
        await expireOpenChartersUsing(
          transaction,
          options.fixtureNamespace,
          room.roomId,
          currentTime,
        );
        const participantSet = await readParticipantSetUsing(
          transaction,
          options.fixtureNamespace,
          room.relationshipId,
        );
        const retrospective = input.retrospectiveGrant
          ? await readRetrospectiveGrantUsing(transaction, {
              fixtureNamespace: options.fixtureNamespace,
              caseId,
              roomId: room.roomId,
              participantSetVersion: participantSet.version,
              participantSetDigest: participantSet.digest,
              reference: input.retrospectiveGrant,
              now: currentTime,
            })
          : null;
        const [latest] = await transaction
          .select({
            version: roomSharedLongHistoryCharters.version,
            capabilityRevision:
              roomSharedLongHistoryCharters.capabilityRevision,
          })
          .from(roomSharedLongHistoryCharters)
          .where(
            and(
              eq(roomSharedLongHistoryCharters.roomId, room.roomId),
              eq(
                roomSharedLongHistoryCharters.fixtureNamespace,
                options.fixtureNamespace,
              ),
            ),
          )
          .orderBy(desc(roomSharedLongHistoryCharters.version))
          .limit(1);
        const version = (latest?.version ?? 0) + 1;
        const capabilityRevision = (latest?.capabilityRevision ?? 0) + 1;
        const proposalHash = digest({
          contract: "shared_long_history_charter.v1",
          caseId,
          roomId: room.roomId,
          version,
          purpose: "shared_conversation",
          taskId: "AI-SHR-CONVERSE-001",
          operationClass: "direct_mention",
          retrospectiveGrant: retrospective
            ? {
                id: retrospective.id,
                version: retrospective.version,
                fromSequence: retrospective.fromSequence,
                throughSequence: retrospective.throughSequence,
                sourceSetDigest: retrospective.sourceSetDigest,
                sourceCount: retrospective.sourceCount,
              }
            : null,
          participantSetVersion: participantSet.version,
          participantSetDigest: participantSet.digest,
          capabilityRevision,
          expiresAt: input.expiresAt.toISOString(),
          reviewAt: input.reviewAt?.toISOString() ?? null,
        });
        const charterId = createId();
        const operationId = createId();
        await transaction.insert(operationReceipts).values({
          id: operationId,
          actorUserId,
          commandType: commands.propose,
          idempotencyKey: input.idempotencyKey,
          requestFingerprint,
          targetId: charterId,
          resultingVersion: version,
          committedAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        });
        await transaction.insert(roomSharedLongHistoryCharters).values({
          id: charterId,
          caseId,
          roomId: room.roomId,
          version,
          purpose: "shared_conversation",
          taskId: "AI-SHR-CONVERSE-001",
          operationClass: "direct_mention",
          retrospectiveGrantId: retrospective?.id ?? null,
          retrospectiveGrantVersion: retrospective?.version ?? null,
          retrospectiveFromSequence: retrospective?.fromSequence ?? null,
          retrospectiveThroughSequence: retrospective?.throughSequence ?? null,
          retrospectiveSourceSetDigest: retrospective?.sourceSetDigest ?? null,
          retrospectiveSourceCount: retrospective?.sourceCount ?? null,
          participantSetVersion: participantSet.version,
          participantSetDigest: participantSet.digest,
          proposalHash,
          status: "pending",
          prospectiveStartSequence: null,
          capabilityRevision,
          expiresAt: input.expiresAt,
          reviewAt: input.reviewAt,
          createdByUserId: actorUserId,
          createdAt: currentTime,
          effectiveAt: null,
          endedAt: null,
          fixtureNamespace: options.fixtureNamespace,
        });
        await transaction
          .insert(roomSharedLongHistoryCharterParticipants)
          .values(
            participantSet.participants.map((participant) => ({
              charterId,
              charterVersion: version,
              participantUserId: participant.userId,
              participantVersion: participant.version,
              participantSlot: participant.participantSlot,
            })),
          );
        return {
          charter: await readCharterViewUsing(
            transaction,
            options.fixtureNamespace,
            charterId,
            currentTime,
          ),
          receipt: {
            operationId,
            requestFingerprint,
            targetId: charterId,
            resultingVersion: version,
            idempotencyStatus: "created" as const,
            committedAt: currentTime.toISOString(),
          },
        };
      });
    } catch (error) {
      if (isPostgresUniqueViolation(error)) {
        const concurrentReplay = await replayUsing(options.database, {
          fixtureNamespace: options.fixtureNamespace,
          actorUserId,
          commandType: commands.propose,
          idempotencyKey: input.idempotencyKey,
          requestFingerprint,
        });
        if (concurrentReplay) {
          return {
            charter: await readCharterViewUsing(
              options.database,
              options.fixtureNamespace,
              concurrentReplay.targetId,
              currentTime,
            ),
            receipt: {
              ...concurrentReplay,
              idempotencyStatus: "replayed" as const,
              committedAt: concurrentReplay.committedAt.toISOString(),
            },
          };
        }
        throw new ApplicationError("conflict", { cause: error });
      }
      throw error;
    }
  }

  async function decide(
    actorUserId: string,
    caseId: string,
    charterId: string,
    rawInput: z.input<typeof decisionInputSchema>,
  ) {
    const parsed = decisionInputSchema.safeParse(rawInput);
    if (!parsed.success) throw new ApplicationError("invalid_request");
    const input = parsed.data;
    const requestFingerprint = digest({ caseId, charterId, ...input });
    const currentTime = now();
    const replay = await replayUsing(options.database, {
      fixtureNamespace: options.fixtureNamespace,
      actorUserId,
      commandType: commands.decide,
      idempotencyKey: input.idempotencyKey,
      requestFingerprint,
    });
    if (replay) {
      await authorizeRoomUsing(
        options.database,
        options.fixtureNamespace,
        actorUserId,
        caseId,
      );
      return {
        charter: await readCharterViewUsing(
          options.database,
          options.fixtureNamespace,
          charterId,
          currentTime,
        ),
        receipt: {
          ...replay,
          idempotencyStatus: "replayed" as const,
          committedAt: replay.committedAt.toISOString(),
        },
      };
    }
    try {
      return await options.database.transaction(async (transaction) => {
        await lockCaseUsing(transaction, options.fixtureNamespace, caseId);
        const concurrentReplay = await replayUsing(transaction, {
          fixtureNamespace: options.fixtureNamespace,
          actorUserId,
          commandType: commands.decide,
          idempotencyKey: input.idempotencyKey,
          requestFingerprint,
        });
        if (concurrentReplay) {
          return {
            charter: await readCharterViewUsing(
              transaction,
              options.fixtureNamespace,
              charterId,
              currentTime,
            ),
            receipt: {
              ...concurrentReplay,
              idempotencyStatus: "replayed" as const,
              committedAt: concurrentReplay.committedAt.toISOString(),
            },
          };
        }
        const room = await authorizeRoomUsing(
          transaction,
          options.fixtureNamespace,
          actorUserId,
          caseId,
        );
        await expireOpenChartersUsing(
          transaction,
          options.fixtureNamespace,
          room.roomId,
          currentTime,
        );
        const [charter] = await transaction
          .select()
          .from(roomSharedLongHistoryCharters)
          .where(
            and(
              eq(roomSharedLongHistoryCharters.id, charterId),
              eq(roomSharedLongHistoryCharters.caseId, caseId),
              eq(roomSharedLongHistoryCharters.roomId, room.roomId),
              eq(
                roomSharedLongHistoryCharters.fixtureNamespace,
                options.fixtureNamespace,
              ),
            ),
          )
          .for("update")
          .limit(1);
        if (!charter) throw new ApplicationError("not_found");
        if (
          charter.status !== "pending" ||
          charter.version !== input.charterVersion ||
          charter.proposalHash !== input.proposalHash ||
          charter.expiresAt <= currentTime
        ) {
          throw new ApplicationError("stale_version");
        }
        const participantSet = await readParticipantSetUsing(
          transaction,
          options.fixtureNamespace,
          room.relationshipId,
        );
        if (
          participantSet.version !== charter.participantSetVersion ||
          participantSet.digest !== charter.participantSetDigest ||
          !participantSet.userIds.includes(actorUserId)
        ) {
          throw new ApplicationError("stale_version", {
            currentState: "participant_set_changed",
          });
        }
        if (charter.retrospectiveGrantId) {
          const retrospective = await readRetrospectiveGrantUsing(transaction, {
            fixtureNamespace: options.fixtureNamespace,
            caseId,
            roomId: room.roomId,
            participantSetVersion: participantSet.version,
            participantSetDigest: participantSet.digest,
            reference: {
              id: charter.retrospectiveGrantId,
              version: charter.retrospectiveGrantVersion!,
            },
            now: currentTime,
          });
          if (
            retrospective.fromSequence !== charter.retrospectiveFromSequence ||
            retrospective.throughSequence !==
              charter.retrospectiveThroughSequence ||
            retrospective.sourceSetDigest !==
              charter.retrospectiveSourceSetDigest ||
            retrospective.sourceCount !== charter.retrospectiveSourceCount
          ) {
            throw new ApplicationError("stale_version", {
              currentState: "retrospective_grant_changed",
            });
          }
        }
        const operationId = createId();
        await transaction.insert(operationReceipts).values({
          id: operationId,
          actorUserId,
          commandType: commands.decide,
          idempotencyKey: input.idempotencyKey,
          requestFingerprint,
          targetId: charterId,
          resultingVersion: charter.version,
          committedAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        });
        await transaction.insert(roomSharedLongHistoryCharterDecisions).values({
          id: createId(),
          charterId,
          charterVersion: charter.version,
          participantUserId: actorUserId,
          proposalHash: charter.proposalHash,
          decision: input.decision,
          operationId,
          createdAt: currentTime,
        });
        if (input.decision === "reject") {
          await transaction
            .update(roomSharedLongHistoryCharters)
            .set({ status: "rejected", endedAt: currentTime })
            .where(
              and(
                eq(roomSharedLongHistoryCharters.id, charterId),
                eq(roomSharedLongHistoryCharters.status, "pending"),
              ),
            );
        } else {
          const approvals = await transaction
            .select({
              participantUserId:
                roomSharedLongHistoryCharterDecisions.participantUserId,
            })
            .from(roomSharedLongHistoryCharterDecisions)
            .where(
              and(
                eq(roomSharedLongHistoryCharterDecisions.charterId, charterId),
                eq(
                  roomSharedLongHistoryCharterDecisions.charterVersion,
                  charter.version,
                ),
                eq(
                  roomSharedLongHistoryCharterDecisions.proposalHash,
                  charter.proposalHash,
                ),
                eq(roomSharedLongHistoryCharterDecisions.decision, "approve"),
              ),
            );
          if (
            participantSet.userIds.every((userId) =>
              approvals.some(
                (approval) => approval.participantUserId === userId,
              ),
            )
          ) {
            const [sequence] = await transaction
              .select({ messageSequence: relationshipRooms.messageSequence })
              .from(relationshipRooms)
              .where(
                and(
                  eq(relationshipRooms.id, room.roomId),
                  eq(
                    relationshipRooms.fixtureNamespace,
                    options.fixtureNamespace,
                  ),
                ),
              )
              .limit(1);
            if (!sequence) throw new ApplicationError("internal_failure");
            await transaction
              .update(roomSharedLongHistoryCharters)
              .set({
                status: "effective",
                prospectiveStartSequence: sequence.messageSequence + 1,
                effectiveAt: currentTime,
              })
              .where(
                and(
                  eq(roomSharedLongHistoryCharters.id, charterId),
                  eq(roomSharedLongHistoryCharters.status, "pending"),
                ),
              );
          }
        }
        return {
          charter: await readCharterViewUsing(
            transaction,
            options.fixtureNamespace,
            charterId,
            currentTime,
          ),
          receipt: {
            operationId,
            requestFingerprint,
            targetId: charterId,
            resultingVersion: charter.version,
            idempotencyStatus: "created" as const,
            committedAt: currentTime.toISOString(),
          },
        };
      });
    } catch (error) {
      if (isPostgresUniqueViolation(error)) {
        const concurrentReplay = await replayUsing(options.database, {
          fixtureNamespace: options.fixtureNamespace,
          actorUserId,
          commandType: commands.decide,
          idempotencyKey: input.idempotencyKey,
          requestFingerprint,
        });
        if (concurrentReplay) {
          return {
            charter: await readCharterViewUsing(
              options.database,
              options.fixtureNamespace,
              charterId,
              currentTime,
            ),
            receipt: {
              ...concurrentReplay,
              idempotencyStatus: "replayed" as const,
              committedAt: concurrentReplay.committedAt.toISOString(),
            },
          };
        }
        throw new ApplicationError("conflict", { cause: error });
      }
      throw error;
    }
  }

  async function withdraw(
    actorUserId: string,
    caseId: string,
    charterId: string,
    rawInput: z.input<typeof withdrawalInputSchema>,
  ) {
    const parsed = withdrawalInputSchema.safeParse(rawInput);
    if (!parsed.success) throw new ApplicationError("invalid_request");
    const input = parsed.data;
    const currentTime = now();
    const requestFingerprint = digest({ caseId, charterId, ...input });
    const replay = await replayUsing(options.database, {
      fixtureNamespace: options.fixtureNamespace,
      actorUserId,
      commandType: commands.withdraw,
      idempotencyKey: input.idempotencyKey,
      requestFingerprint,
    });
    if (replay) {
      await authorizeRoomCapabilityReductionUsing(
        options.database,
        options.fixtureNamespace,
        actorUserId,
        caseId,
      );
      return {
        charter: await readCharterViewUsing(
          options.database,
          options.fixtureNamespace,
          charterId,
          currentTime,
        ),
        receipt: {
          ...replay,
          idempotencyStatus: "replayed" as const,
          committedAt: replay.committedAt.toISOString(),
        },
      };
    }
    return options.database.transaction(async (transaction) => {
      await lockCaseUsing(transaction, options.fixtureNamespace, caseId);
      const concurrentReplay = await replayUsing(transaction, {
        fixtureNamespace: options.fixtureNamespace,
        actorUserId,
        commandType: commands.withdraw,
        idempotencyKey: input.idempotencyKey,
        requestFingerprint,
      });
      if (concurrentReplay) {
        return {
          charter: await readCharterViewUsing(
            transaction,
            options.fixtureNamespace,
            charterId,
            currentTime,
          ),
          receipt: {
            ...concurrentReplay,
            idempotencyStatus: "replayed" as const,
            committedAt: concurrentReplay.committedAt.toISOString(),
          },
        };
      }
      const room = await authorizeRoomCapabilityReductionUsing(
        transaction,
        options.fixtureNamespace,
        actorUserId,
        caseId,
      );
      await expireOpenChartersUsing(
        transaction,
        options.fixtureNamespace,
        room.roomId,
        currentTime,
      );
      const [charter] = await transaction
        .select()
        .from(roomSharedLongHistoryCharters)
        .where(
          and(
            eq(roomSharedLongHistoryCharters.id, charterId),
            eq(roomSharedLongHistoryCharters.caseId, caseId),
            eq(roomSharedLongHistoryCharters.roomId, room.roomId),
            eq(
              roomSharedLongHistoryCharters.fixtureNamespace,
              options.fixtureNamespace,
            ),
          ),
        )
        .for("update")
        .limit(1);
      if (!charter) throw new ApplicationError("not_found");
      if (
        charter.status !== "effective" ||
        charter.version !== input.charterVersion ||
        charter.proposalHash !== input.proposalHash ||
        charter.capabilityRevision !== input.expectedCapabilityRevision
      ) {
        throw new ApplicationError("stale_version");
      }
      const participantSet = await readParticipantSetUsing(
        transaction,
        options.fixtureNamespace,
        room.relationshipId,
      );
      if (
        participantSet.version !== charter.participantSetVersion ||
        participantSet.digest !== charter.participantSetDigest ||
        !participantSet.userIds.includes(actorUserId)
      ) {
        throw new ApplicationError("stale_version", {
          currentState: "participant_set_changed",
        });
      }
      const operationId = createId();
      await transaction.insert(operationReceipts).values({
        id: operationId,
        actorUserId,
        commandType: commands.withdraw,
        idempotencyKey: input.idempotencyKey,
        requestFingerprint,
        targetId: charterId,
        resultingVersion: charter.version,
        committedAt: currentTime,
        fixtureNamespace: options.fixtureNamespace,
      });
      await transaction
        .update(roomSharedLongHistoryCharters)
        .set({
          status: "withdrawn",
          capabilityRevision: charter.capabilityRevision + 1,
          endedAt: currentTime,
        })
        .where(
          and(
            eq(roomSharedLongHistoryCharters.id, charterId),
            eq(roomSharedLongHistoryCharters.status, "effective"),
            eq(
              roomSharedLongHistoryCharters.capabilityRevision,
              input.expectedCapabilityRevision,
            ),
          ),
        );
      return {
        charter: await readCharterViewUsing(
          transaction,
          options.fixtureNamespace,
          charterId,
          currentTime,
        ),
        receipt: {
          operationId,
          requestFingerprint,
          targetId: charterId,
          resultingVersion: charter.version,
          idempotencyStatus: "created" as const,
          committedAt: currentTime.toISOString(),
        },
      };
    });
  }

  async function getCurrent(actorUserId: string, caseId: string) {
    return readCurrentSharedLongHistoryCharterUsing(options.database, {
      fixtureNamespace: options.fixtureNamespace,
      actorUserId,
      caseId,
      now: now(),
    });
  }

  async function getByVersion(
    actorUserId: string,
    caseId: string,
    charterVersion: number,
  ) {
    const parsedVersion = z.number().int().positive().safeParse(charterVersion);
    if (!parsedVersion.success) throw new ApplicationError("invalid_request");
    const room = await authorizeRoomUsing(
      options.database,
      options.fixtureNamespace,
      actorUserId,
      caseId,
    );
    const [charter] = await options.database
      .select({ id: roomSharedLongHistoryCharters.id })
      .from(roomSharedLongHistoryCharters)
      .where(
        and(
          eq(roomSharedLongHistoryCharters.caseId, caseId),
          eq(roomSharedLongHistoryCharters.roomId, room.roomId),
          eq(roomSharedLongHistoryCharters.version, parsedVersion.data),
          eq(
            roomSharedLongHistoryCharters.fixtureNamespace,
            options.fixtureNamespace,
          ),
        ),
      )
      .limit(1);
    if (!charter) throw new ApplicationError("not_found");
    return readCharterViewUsing(
      options.database,
      options.fixtureNamespace,
      charter.id,
      now(),
    );
  }

  return {
    propose,
    decide,
    withdraw,
    getCurrent,
    getByVersion,
    isLegacyProposalAllowedForRoom,
  };
}
