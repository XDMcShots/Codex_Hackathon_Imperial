import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { z } from "zod";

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

function parseMessageIds(searchParams: URLSearchParams): string[] {
  if ([...searchParams.keys()].some((key) => key !== "messageId")) {
    throw new ApplicationError("invalid_request");
  }

  const values = searchParams.getAll("messageId");
  const parsed = z.array(z.uuid()).min(1).max(50).safeParse(values);
  if (!parsed.success) {
    throw new ApplicationError("invalid_request");
  }

  const messageIds = parsed.data.map((messageId) => messageId.toLowerCase());
  if (new Set(messageIds).size !== messageIds.length) {
    throw new ApplicationError("invalid_request");
  }

  return messageIds;
}

export async function GET(request: NextRequest, context: RouteContext) {
  const requestId = randomUUID();
  try {
    const principal = await authenticatedRoutePrincipal(request);
    assertExpectedPrincipal(request, principal.id);
    const parsedRoomId = z.uuid().safeParse((await context.params).roomId);
    if (!parsedRoomId.success) throw new ApplicationError("invalid_request");

    const messageIds = parseMessageIds(request.nextUrl.searchParams);
    const result =
      await getRoomRuntime().service.readSharedRuntimeRequestStatusesByRoomId(
        principal.id,
        parsedRoomId.data.toLowerCase(),
        messageIds,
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
