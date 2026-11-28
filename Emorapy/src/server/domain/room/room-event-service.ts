import { randomUUID } from "node:crypto";

import { and, asc, desc, eq, gt, lte } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import type { EmorapyDatabase } from "@/server/data/database";
import {
  aiInterventions,
  roomDomainEvents,
  roomMessages,
  users,
} from "@/server/data/schema";
import {
  decodeRoomEventCursor,
  encodeRoomEventCursor,
  type RoomEventCursorPosition,
} from "@/server/domain/room/room-event-cursor";
import {
  authorizeRoomByIdUsing,
  authorizeRoomUsing,
} from "@/server/domain/room/room-service";
import { readCurrentSharedFrameUsing } from "@/server/domain/room/shared-frame-read-model";
import { readExactContextLinksUsing } from "@/server/domain/room/shared-long-history-dependency-read-model";
import { readDisplayedInterventionUsing } from "@/server/domain/room/shared-intervention-read-model";
import { projectSharedRuntimeRequestReadModel } from "@/server/domain/room/shared-runtime-request-read-model";
import { ApplicationError } from "@/shared/contracts/application-error";
import type {
  RoomEventReadModel,
  RoomMessageCommittedEvent,
  RoomResyncRequiredEvent,
  RoomSnapshotChangedEvent,
} from "@/shared/contracts/room";

type Options = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  cursorSecret: string;
  now?: () => Date;
  createId?: () => string;
  cursorMaxAgeMs?: number;
}>;

const invocationInterventions = alias(
  aiInterventions,
  "room_event_invocation_interventions",
);

export type RoomEventPage =
  | Readonly<{
      kind: "events";
      caseId: string;
      roomId: string;
      events: readonly Exclude<RoomEventReadModel, RoomResyncRequiredEvent>[];
      cursor: string;
      roomVersion: number;
    }>
  | Readonly<{
      kind: "resync";
      caseId: string;
      roomId: string;
      event: RoomResyncRequiredEvent;
    }>;

const pageSize = 50;
const defaultCursorMaxAgeMs = 8 * 60 * 60 * 1_000;
const maximumClockSkewMs = 60_000;

export function createRoomEventService(options: Options) {
  const now = options.now ?? (() => new Date());
  const createId = options.createId ?? randomUUID;
  const cursorMaxAgeMs = options.cursorMaxAgeMs ?? defaultCursorMaxAgeMs;

  function encodePosition(
    actorUserId: string,
    roomId: string,
    eventSequence: number,
    boundaryEventId: string | null,
  ) {
    return encodeRoomEventCursor(options.cursorSecret, {
      actorUserId,
      roomId,
      streamKind: "room_events",
      eventSequence,
      boundaryEventId,
      issuedAt: now().toISOString(),
    });
  }

  async function currentPosition(actorUserId: string, roomId: string) {
    const [latest] = await options.database
      .select({
        id: roomDomainEvents.id,
        eventSequence: roomDomainEvents.eventSequence,
      })
      .from(roomDomainEvents)
      .where(
        and(
          eq(roomDomainEvents.roomId, roomId),
          eq(roomDomainEvents.fixtureNamespace, options.fixtureNamespace),
        ),
      )
      .orderBy(desc(roomDomainEvents.eventSequence), desc(roomDomainEvents.id))
      .limit(1);
    return encodePosition(
      actorUserId,
      roomId,
      latest?.eventSequence ?? 0,
      latest?.id ?? null,
    );
  }

  async function resync(
    actorUserId: string,
    caseId: string,
    roomId: string,
    roomVersion: number,
    reason: RoomResyncRequiredEvent["payload"]["reason"],
  ): Promise<RoomEventPage> {
    return {
      kind: "resync",
      caseId,
      roomId,
      event: {
        eventId: createId(),
        eventType: "stream.resync_required",
        occurredAt: now().toISOString(),
        caseId,
        caseVersion: roomVersion,
        cursor: await currentPosition(actorUserId, roomId),
        payloadSchemaVersion: 1,
        payload: { reason },
      },
    };
  }

  async function cursorPositionExists(
    roomId: string,
    position: RoomEventCursorPosition,
  ) {
    if (!position.boundaryEventId) {
      const [existing] = await options.database
        .select({ id: roomDomainEvents.id })
        .from(roomDomainEvents)
        .where(
          and(
            eq(roomDomainEvents.roomId, roomId),
            eq(roomDomainEvents.fixtureNamespace, options.fixtureNamespace),
            lte(roomDomainEvents.eventSequence, position.eventSequence),
          ),
        )
        .limit(1);
      return !existing;
    }

    const [existing] = await options.database
      .select({ id: roomDomainEvents.id })
      .from(roomDomainEvents)
      .where(
        and(
          eq(roomDomainEvents.id, position.boundaryEventId),
          eq(roomDomainEvents.roomId, roomId),
          eq(roomDomainEvents.eventSequence, position.eventSequence),
          eq(roomDomainEvents.fixtureNamespace, options.fixtureNamespace),
        ),
      )
      .limit(1);
    return Boolean(existing);
  }

  async function readEvents(
    actorUserId: string,
    caseId: string,
    cursor: string,
  ): Promise<RoomEventPage> {
    return readEventsUsing(actorUserId, { kind: "case", id: caseId }, cursor);
  }

  async function readEventsByRoomId(
    actorUserId: string,
    roomId: string,
    cursor: string,
  ): Promise<RoomEventPage> {
    return readEventsUsing(actorUserId, { kind: "room", id: roomId }, cursor);
  }

  async function readEventsUsing(
    actorUserId: string,
    identifier:
      | Readonly<{ kind: "case"; id: string }>
      | Readonly<{ kind: "room"; id: string }>,
    cursor: string,
  ): Promise<RoomEventPage> {
    const room =
      identifier.kind === "case"
        ? await authorizeRoomUsing(
            options.database,
            options.fixtureNamespace,
            actorUserId,
            identifier.id,
          )
        : await authorizeRoomByIdUsing(
            options.database,
            options.fixtureNamespace,
            actorUserId,
            identifier.id,
          );
    const caseId = room.caseId;
    const roomId = room.roomId;
    const position = decodeRoomEventCursor(
      options.cursorSecret,
      actorUserId,
      roomId,
      cursor,
    );
    const currentTime = now().getTime();
    const issuedAt = new Date(position.issuedAt).getTime();
    if (
      issuedAt > currentTime + maximumClockSkewMs ||
      currentTime - issuedAt > cursorMaxAgeMs ||
      position.eventSequence > room.eventSequence ||
      !(await cursorPositionExists(roomId, position))
    ) {
      return resync(
        actorUserId,
        caseId,
        roomId,
        room.roomVersion,
        "cursor_gap",
      );
    }

    const fetchedRows = await options.database
      .select({
        eventId: roomDomainEvents.id,
        eventType: roomDomainEvents.eventType,
        eventSequence: roomDomainEvents.eventSequence,
        roomVersion: roomDomainEvents.roomVersion,
        occurredAt: roomDomainEvents.createdAt,
        messageId: roomMessages.id,
        authorType: roomMessages.authorType,
        authorUserId: roomMessages.authorUserId,
        authorDisplayName: users.displayName,
        authorAvatarKey: users.avatarKey,
        text: roomMessages.displayContent,
        messageType: roomMessages.messageType,
        status: roomMessages.status,
        messageVersion: roomMessages.version,
        facilitatorRequested: roomMessages.facilitatorRequested,
        messageCreatedAt: roomMessages.createdAt,
        messageInvalidatedAt: roomMessages.invalidatedAt,
        interventionId: aiInterventions.id,
        invocationTaskId: invocationInterventions.taskId,
        invocationExecutionKind: invocationInterventions.executionKind,
        invocationStatus: invocationInterventions.status,
        invocationFailureKind: invocationInterventions.failureKind,
      })
      .from(roomDomainEvents)
      .leftJoin(
        roomMessages,
        and(
          eq(roomMessages.id, roomDomainEvents.messageId),
          eq(roomMessages.fixtureNamespace, options.fixtureNamespace),
        ),
      )
      .leftJoin(
        users,
        and(
          eq(users.id, roomMessages.authorUserId),
          eq(users.fixtureNamespace, options.fixtureNamespace),
        ),
      )
      .leftJoin(
        aiInterventions,
        and(
          eq(aiInterventions.displayMessageId, roomMessages.id),
          eq(aiInterventions.fixtureNamespace, options.fixtureNamespace),
        ),
      )
      .leftJoin(
        invocationInterventions,
        and(
          eq(invocationInterventions.directMentionMessageId, roomMessages.id),
          eq(
            invocationInterventions.fixtureNamespace,
            options.fixtureNamespace,
          ),
          eq(invocationInterventions.caseId, caseId),
        ),
      )
      .where(
        and(
          eq(roomDomainEvents.roomId, roomId),
          eq(roomDomainEvents.fixtureNamespace, options.fixtureNamespace),
          gt(roomDomainEvents.eventSequence, position.eventSequence),
        ),
      )
      .orderBy(asc(roomDomainEvents.eventSequence), asc(roomDomainEvents.id))
      .limit(pageSize + 1);

    if (
      fetchedRows.some(
        (row, index) =>
          row.eventSequence !== position.eventSequence + index + 1,
      )
    ) {
      return resync(
        actorUserId,
        caseId,
        roomId,
        room.roomVersion,
        "cursor_gap",
      );
    }
    // A short page must reach the head observed before the query. A full
    // lookahead page may legitimately leave more events for the next read.
    const lastFetchedSequence =
      fetchedRows.at(-1)?.eventSequence ?? position.eventSequence;
    if (
      fetchedRows.length <= pageSize &&
      lastFetchedSequence < room.eventSequence
    ) {
      return resync(
        actorUserId,
        caseId,
        roomId,
        room.roomVersion,
        "cursor_gap",
      );
    }
    const rows = fetchedRows.slice(0, pageSize);
    if (
      rows.some(
        (row) =>
          row.eventType === "room_message.saved" &&
          row.messageInvalidatedAt !== null,
      )
    ) {
      return resync(
        actorUserId,
        caseId,
        roomId,
        room.roomVersion,
        "authority_changed",
      );
    }

    const exactContextLinks = await readExactContextLinksUsing(
      options.database,
      options.fixtureNamespace,
      roomId,
      rows
        .filter(
          (row) =>
            row.authorType === "human" &&
            row.messageId !== null &&
            row.messageVersion !== null,
        )
        .map((row) => ({
          id: row.messageId!,
          version: row.messageVersion!,
        })),
    );

    let currentFrame = null;
    try {
      currentFrame = await readCurrentSharedFrameUsing(
        options.database,
        options.fixtureNamespace,
        caseId,
        now(),
      );
    } catch (error) {
      if (
        !(error instanceof ApplicationError) ||
        error.code !== "internal_failure"
      ) {
        throw error;
      }
    }
    let events;
    try {
      events = await Promise.all(
        rows.map(
          async (
            row,
          ): Promise<RoomMessageCommittedEvent | RoomSnapshotChangedEvent> => {
            const shared = {
              eventId: row.eventId,
              occurredAt: row.occurredAt.toISOString(),
              caseId,
              caseVersion: row.roomVersion,
              cursor: encodePosition(
                actorUserId,
                roomId,
                row.eventSequence!,
                row.eventId,
              ),
              payloadSchemaVersion: 1 as const,
            };
            if (row.eventType === "room_charter.changed") {
              return {
                ...shared,
                eventType: "room.snapshot_changed",
                payload: { reason: "charter_changed" },
              };
            }
            if (row.eventType === "room_shared_frame.changed") {
              return {
                ...shared,
                eventType: "room.snapshot_changed",
                payload: { reason: "shared_frame_changed" },
              };
            }
            if (row.eventType === "room_shared_source.invalidated") {
              return {
                ...shared,
                eventType: "room.snapshot_changed",
                payload: { reason: "shared_source_invalidated" },
              };
            }
            if (row.eventType === "room_shared_memory.changed") {
              return {
                ...shared,
                eventType: "room.snapshot_changed",
                payload: { reason: "shared_memory_changed" },
              };
            }
            if (row.eventType === "room_module.changed") {
              return {
                ...shared,
                eventType: "room.snapshot_changed",
                payload: { reason: "module_changed" },
              };
            }
            if (row.eventType === "room_agreement.changed") {
              return {
                ...shared,
                eventType: "room.snapshot_changed",
                payload: { reason: "agreement_changed" },
              };
            }
            if (row.eventType === "room_activity.changed") {
              return {
                ...shared,
                eventType: "room.snapshot_changed",
                payload: { reason: "activity_changed" },
              };
            }
            if (row.eventType === "room_repair_plan.changed") {
              return {
                ...shared,
                eventType: "room.snapshot_changed",
                payload: { reason: "repair_plan_design_changed" },
              };
            }
            if (
              row.eventType !== "room_message.saved" ||
              !row.messageId ||
              row.text === null ||
              !row.status ||
              row.messageVersion === null ||
              !row.messageCreatedAt
            ) {
              throw new Error("Invalid room event projection");
            }
            if (row.authorType === "shared_facilitator") {
              if (
                row.authorUserId !== null ||
                row.messageType !== "facilitator_intervention" ||
                !row.interventionId
              ) {
                throw new Error("Invalid facilitator event projection");
              }
              return {
                ...shared,
                eventType: "room.message_committed",
                payload: {
                  message: {
                    id: row.messageId,
                    authorType: "shared_facilitator",
                    authorUserId: null,
                    authorDisplayName: "Shared Facilitator",
                    authorAvatarKey: "emorapy",
                    isCurrentUser: false,
                    messageType: "facilitator_intervention",
                    text: row.text,
                    status: row.status,
                    version: row.messageVersion,
                    createdAt: row.messageCreatedAt.toISOString(),
                    intervention: await readDisplayedInterventionUsing(
                      options.database,
                      options.fixtureNamespace,
                      caseId,
                      row.messageId,
                      row.text,
                      currentFrame,
                    ),
                  },
                },
              };
            }
            if (
              row.authorType !== "human" ||
              !row.authorUserId ||
              !row.authorDisplayName ||
              !row.authorAvatarKey ||
              row.messageType !== "human" ||
              row.interventionId !== null
            ) {
              throw new Error("Invalid human event projection");
            }
            const sharedRuntimeRequestProjection =
              row.facilitatorRequested &&
              row.invocationExecutionKind === "conversation_runtime"
                ? projectSharedRuntimeRequestReadModel({
                    status: row.invocationStatus,
                    failureKind: row.invocationFailureKind,
                  })
                : null;
            return {
              ...shared,
              eventType: "room.message_committed",
              payload: {
                message: {
                  id: row.messageId,
                  authorType: "human",
                  authorUserId: row.authorUserId,
                  authorDisplayName: row.authorDisplayName,
                  authorAvatarKey: row.authorAvatarKey,
                  isCurrentUser: row.authorUserId === actorUserId,
                  messageType: "human",
                  facilitatorRequested: row.facilitatorRequested!,
                  facilitatorRequestKind: row.facilitatorRequested
                    ? row.invocationTaskId === "AI-SHR-INTERVENE-001"
                      ? "selected_message_clarification"
                      : "direct_conversation"
                    : null,
                  ...(sharedRuntimeRequestProjection ?? {}),
                  text: row.text,
                  status: row.status,
                  version: row.messageVersion,
                  createdAt: row.messageCreatedAt.toISOString(),
                  exactContextLinks:
                    exactContextLinks.get(
                      `${row.messageId}:${row.messageVersion}`,
                    ) ?? [],
                },
              },
            };
          },
        ),
      );
    } catch (error) {
      if (
        !(error instanceof ApplicationError) ||
        error.code !== "internal_failure"
      ) {
        throw error;
      }
      return resync(
        actorUserId,
        caseId,
        roomId,
        room.roomVersion,
        "authority_changed",
      );
    }
    const last = events.at(-1);
    return {
      kind: "events",
      caseId,
      roomId,
      events,
      cursor: last?.cursor ?? cursor,
      roomVersion: room.roomVersion,
    };
  }

  return { readEvents, readEventsByRoomId };
}
