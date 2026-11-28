import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { z } from "zod";

import { roomMessageRequestSchema } from "@/server/domain/room/room-request-schemas";
import { getRoomRuntime } from "@/server/domain/room/room-runtime";
import { errorResponse, queryResponse } from "@/server/http/api-envelope";
import { assertExpectedPrincipal } from "@/server/http/expected-principal";
import {
  authenticatedIdempotencyKey,
  authenticatedRoutePrincipal,
  parseAuthenticatedRequest,
} from "@/server/http/authenticated-route";
import { ApplicationError } from "@/shared/contracts/application-error";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type RouteContext = Readonly<{
  params: Promise<Readonly<{ roomId: string }>>;
}>;

export async function POST(request: NextRequest, context: RouteContext) {
  const requestId = randomUUID();
  try {
    const principal = await authenticatedRoutePrincipal(request);
    assertExpectedPrincipal(request, principal.id);
    const parsedRoomId = z
      .string()
      .uuid()
      .safeParse((await context.params).roomId);
    if (!parsedRoomId.success) throw new ApplicationError("invalid_request");
    const body = await parseAuthenticatedRequest(
      request,
      roomMessageRequestSchema,
    );
    const idempotencyKey = authenticatedIdempotencyKey(request);
    const result = await getRoomRuntime().service.readMessageReceiptByRoomId(
      principal.id,
      parsedRoomId.data,
      { ...body, idempotencyKey },
    );
    const response = queryResponse(result);
    response.headers.set("Cache-Control", "no-store");
    return response;
  } catch (error) {
    const response = errorResponse(error, requestId);
    response.headers.set("Cache-Control", "no-store");
    return response;
  }
}
