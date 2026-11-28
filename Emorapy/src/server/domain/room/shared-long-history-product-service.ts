import type { z } from "zod";

import type { EmorapyDatabase } from "@/server/data/database";
import {
  authorizeRoomByIdUsing,
  authorizeRoomCapabilityReductionByIdUsing,
} from "@/server/domain/room/room-service";
import type { createSharedLongHistoryCharterService } from "@/server/domain/room/shared-long-history-charter-service";
import type {
  sharedLongHistoryDecisionRequestSchema,
  sharedLongHistoryProposalRequestSchema,
  sharedLongHistoryWithdrawalRequestSchema,
} from "@/server/domain/room/shared-long-history-request-schemas";
import type { SharedLongHistoryCharterReadModel } from "@/shared/contracts/shared-long-history";

type CharterService = ReturnType<typeof createSharedLongHistoryCharterService>;

type Options = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  charterService: CharterService;
  now?: () => Date;
}>;

function mapCharter(
  actorUserId: string,
  now: Date,
  charter: Awaited<ReturnType<CharterService["getCurrent"]>>,
  roomParticipants: readonly Readonly<{ id: string; displayName: string }>[],
): SharedLongHistoryCharterReadModel["currentCharter"] {
  if (!charter) return null;
  return {
    id: charter.id,
    version: charter.version,
    status: charter.status,
    authorityState:
      charter.authorityState === "stale_participant_set" ||
      charter.authorityState === "stale_retrospective_grant"
        ? charter.authorityState
        : "current",
    proposalHash: charter.proposalHash,
    prospectiveStartSequence: charter.prospectiveStartSequence,
    retrospectiveRange: charter.retrospectiveGrant
      ? {
          fromSequence: charter.retrospectiveGrant.fromSequence,
          throughSequence: charter.retrospectiveGrant.throughSequence,
          sourceCount: charter.retrospectiveGrant.sourceCount,
        }
      : null,
    capabilityRevision: charter.capabilityRevision,
    expiresAt: charter.expiresAt,
    reviewAt: charter.reviewAt,
    reviewDue: charter.reviewAt !== null && new Date(charter.reviewAt) <= now,
    createdAt: charter.createdAt,
    effectiveAt: charter.effectiveAt,
    endedAt: charter.endedAt,
    participants: charter.participants.map((participant) => {
      const decision = charter.decisions.find(
        (candidate) =>
          candidate.participantUserId === participant.participantUserId,
      );
      const currentParticipant = roomParticipants.find(
        (candidate) => candidate.id === participant.participantUserId,
      );
      return {
        userId: participant.participantUserId,
        displayName: currentParticipant?.displayName ?? "Participant",
        isCurrentUser: participant.participantUserId === actorUserId,
        participantSlot: participant.participantSlot as
          "participant_slot_1" | "participant_slot_2",
        decision: decision?.decision ?? null,
        decidedAt: decision?.createdAt ?? null,
      };
    }),
  };
}

function actionsFor(
  actorUserId: string,
  charter: SharedLongHistoryCharterReadModel["currentCharter"],
  capabilities: Readonly<{ canWrite: boolean; canReduce: boolean }>,
): SharedLongHistoryCharterReadModel["availableActions"] {
  if (
    !charter ||
    ["rejected", "expired", "withdrawn"].includes(charter.status)
  ) {
    return capabilities.canWrite ? ["propose"] : [];
  }
  if (charter.authorityState !== "current") return [];
  if (charter.status === "effective") {
    return capabilities.canReduce ? ["withdraw"] : [];
  }
  if (!capabilities.canWrite) return [];
  const actor = charter.participants.find(
    (participant) => participant.isCurrentUser,
  );
  return actor?.decision ? [] : ["approve", "reject"];
}

export function createSharedLongHistoryProductService(options: Options) {
  const now = options.now ?? (() => new Date());

  async function readModel(
    actorUserId: string,
    room: Awaited<ReturnType<typeof authorizeRoomByIdUsing>>,
    currentCharter: Awaited<ReturnType<CharterService["getCurrent"]>>,
  ) {
    const charter = mapCharter(
      actorUserId,
      now(),
      currentCharter,
      room.participants,
    );
    const availableActions = actionsFor(actorUserId, charter, {
      canWrite: room.capabilities.writeHumanMessage.allowed,
      canReduce: room.capabilities.reduceCapability.allowed,
    });
    const proposalAllowed =
      !availableActions.includes("propose") ||
      (await options.charterService.isLegacyProposalAllowedForRoom(room));

    return {
      caseId: room.caseId,
      roomId: room.roomId,
      sourceBoundary: {
        included: "human_room_messages",
        privateSourcesIncluded: false,
        historicalFacilitatorMessagesIncluded: false,
        opaqueContinuityIncluded: false,
      },
      currentCharter: charter,
      availableActions: proposalAllowed
        ? availableActions
        : availableActions.filter((action) => action !== "propose"),
    } satisfies SharedLongHistoryCharterReadModel;
  }

  async function read(
    actorUserId: string,
    roomId: string,
    charterOverride?: Awaited<ReturnType<CharterService["getCurrent"]>>,
  ) {
    const room = await authorizeRoomByIdUsing(
      options.database,
      options.fixtureNamespace,
      actorUserId,
      roomId,
    );
    return readModel(
      actorUserId,
      room,
      charterOverride === undefined
        ? await options.charterService.getCurrent(actorUserId, room.caseId)
        : charterOverride,
    );
  }

  async function propose(
    actorUserId: string,
    roomId: string,
    input: z.infer<typeof sharedLongHistoryProposalRequestSchema> &
      Readonly<{ idempotencyKey: string }>,
  ) {
    const room = await authorizeRoomByIdUsing(
      options.database,
      options.fixtureNamespace,
      actorUserId,
      roomId,
    );
    const result = await options.charterService.propose(
      actorUserId,
      room.caseId,
      input,
    );
    return {
      data: await read(actorUserId, roomId, result.charter),
      receipt: {
        ...result.receipt,
        commandType: "room.shared_long_history_charter.propose",
      },
    };
  }

  async function decide(
    actorUserId: string,
    roomId: string,
    charterVersion: number,
    input: z.infer<typeof sharedLongHistoryDecisionRequestSchema> &
      Readonly<{ idempotencyKey: string }>,
  ) {
    const room = await authorizeRoomByIdUsing(
      options.database,
      options.fixtureNamespace,
      actorUserId,
      roomId,
    );
    const charter = await options.charterService.getByVersion(
      actorUserId,
      room.caseId,
      charterVersion,
    );
    const result = await options.charterService.decide(
      actorUserId,
      room.caseId,
      charter.id,
      { ...input, charterVersion },
    );
    return {
      data: await readModel(actorUserId, room, result.charter),
      receipt: {
        ...result.receipt,
        commandType: "room.shared_long_history_charter.decide",
      },
    };
  }

  async function withdraw(
    actorUserId: string,
    roomId: string,
    charterVersion: number,
    input: z.infer<typeof sharedLongHistoryWithdrawalRequestSchema> &
      Readonly<{ idempotencyKey: string }>,
  ) {
    const room = await authorizeRoomCapabilityReductionByIdUsing(
      options.database,
      options.fixtureNamespace,
      actorUserId,
      roomId,
    );
    const charter = await options.charterService.getByVersion(
      actorUserId,
      room.caseId,
      charterVersion,
    );
    const result = await options.charterService.withdraw(
      actorUserId,
      room.caseId,
      charter.id,
      { ...input, charterVersion },
    );
    return {
      data: await read(actorUserId, roomId, result.charter),
      receipt: {
        ...result.receipt,
        commandType: "room.shared_long_history_charter.withdraw",
      },
    };
  }

  return {
    getCurrentByRoomId: read,
    proposeByRoomId: propose,
    decideByRoomId: decide,
    withdrawByRoomId: withdraw,
  };
}
