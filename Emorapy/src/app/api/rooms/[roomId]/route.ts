import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { z } from "zod";

import { roomSnapshotQuerySchema } from "@/server/domain/room/room-request-schemas";
import { getRoomRuntime } from "@/server/domain/room/room-runtime";
import { errorResponse, queryResponse } from "@/server/http/api-envelope";
import { assertExpectedPrincipal } from "@/server/http/expected-principal";
import { authenticatedRoutePrincipal } from "@/server/http/authenticated-route";
import { ApplicationError } from "@/shared/contracts/application-error";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type RouteContext = Readonly<{
  params: Promise<Readonly<{ roomId: string }>>;
}>;

export async function GET(request: NextRequest, context: RouteContext) {
  const requestId = randomUUID();
  try {
    const principal = await authenticatedRoutePrincipal(request);
    if (request.headers.has("X-Emorapy-Expected-Principal")) {
      assertExpectedPrincipal(request, principal.id);
    }
    const parsedRoomId = z
      .string()
      .uuid()
      .safeParse((await context.params).roomId);
    if (!parsedRoomId.success) throw new ApplicationError("invalid_request");
    if (request.nextUrl.searchParams.getAll("cursor").length > 1) {
      throw new ApplicationError("invalid_request");
    }
    const query = roomSnapshotQuerySchema.safeParse(
      Object.fromEntries(request.nextUrl.searchParams.entries()),
    );
    if (!query.success) throw new ApplicationError("invalid_request");
    return queryResponse(
      await getRoomRuntime().service.getRoomById(
        principal.id,
        parsedRoomId.data,
        query.data.cursor,
      ),
    );
  } catch (error) {
    return errorResponse(error, requestId);
  }
}
