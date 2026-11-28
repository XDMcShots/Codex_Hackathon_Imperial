import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { z } from "zod";
import { assertStreamSession } from "@/server/auth/stream-session";

import {
  createRoomEventStream,
  RoomEventStreamRecoveryError,
} from "@/server/domain/room/room-event-stream";
import { roomEventQuerySchema } from "@/server/domain/room/room-request-schemas";
import { getRoomRuntime } from "@/server/domain/room/room-runtime";
import { errorResponse } from "@/server/http/api-envelope";
import { authenticatedRouteSession } from "@/server/http/authenticated-route";
import {
  ApplicationError,
  toApplicationError,
} from "@/shared/contracts/application-error";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type RouteContext = Readonly<{
  params: Promise<Readonly<{ roomId: string }>>;
}>;

export async function GET(request: NextRequest, context: RouteContext) {
  const requestId = randomUUID();
  try {
    const session = await authenticatedRouteSession(request);
    const parsedRoomId = z
      .string()
      .uuid()
      .safeParse((await context.params).roomId);
    if (!parsedRoomId.success) throw new ApplicationError("invalid_request");
    if (request.nextUrl.searchParams.getAll("cursor").length !== 1) {
      throw new ApplicationError("invalid_request");
    }
    const query = roomEventQuerySchema.safeParse(
      Object.fromEntries(request.nextUrl.searchParams.entries()),
    );
    if (!query.success) throw new ApplicationError("invalid_request");

    const room = getRoomRuntime();
    const roomId = parsedRoomId.data;
    await assertStreamSession(session, room.sessionService.resolveSession);
    const initialPage = await room.eventService.readEventsByRoomId(
      session.principal.id,
      roomId,
      query.data.cursor,
    );
    const lease =
      initialPage.kind === "events"
        ? await room.eventStreamLeaseService.acquire({
            actorId: session.principal.id,
            roomId: initialPage.roomId,
          })
        : undefined;
    const stream = createRoomEventStream({
      initialPage,
      initialCursor: query.data.cursor,
      caseId: initialPage.caseId,
      ...(lease ? { lease } : {}),
      signal: request.signal,
      authorityExpiresAt: session.authenticationExpiresAt,
      pollIntervalMs: room.environment.APP_ENV === "test" ? 100 : 500,
      heartbeatIntervalMs: room.environment.APP_ENV === "test" ? 500 : 15_000,
      readNext: async (cursor) => {
        try {
          await assertStreamSession(
            session,
            room.sessionService.resolveSession,
          );
          return await room.eventService.readEventsByRoomId(
            session.principal.id,
            roomId,
            cursor,
          );
        } catch (error) {
          const applicationError = toApplicationError(error);
          const authorityChanged = [
            "unauthenticated",
            "forbidden",
            "not_found",
            "case_closed",
            "relationship_paused",
            "relationship_unlinked",
            "safety_hold",
          ].includes(applicationError.code);
          throw new RoomEventStreamRecoveryError(
            authorityChanged ? "authority_changed" : "transport_recovery",
            { cause: error },
          );
        }
      },
    });

    return new Response(stream, {
      headers: {
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "Content-Type": "text/event-stream; charset=utf-8",
        "X-Accel-Buffering": "no",
      },
    });
  } catch (error) {
    return errorResponse(error, requestId);
  }
}
