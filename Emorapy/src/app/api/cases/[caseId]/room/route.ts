import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { z } from "zod";

import { getRoomRuntime } from "@/server/domain/room/room-runtime";
import {
  roomActivationRequestSchema,
  roomSnapshotQuerySchema,
} from "@/server/domain/room/room-request-schemas";
import {
  commandResponse,
  errorResponse,
  queryResponse,
} from "@/server/http/api-envelope";
import {
  authenticatedIdempotencyKey,
  authenticatedRoutePrincipal,
  parseAuthenticatedRequest,
} from "@/server/http/authenticated-route";
import { ApplicationError } from "@/shared/contracts/application-error";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type RouteContext = Readonly<{
  params: Promise<Readonly<{ caseId: string }>>;
}>;

async function routeCaseId(context: RouteContext) {
  const parsed = z
    .string()
    .uuid()
    .safeParse((await context.params).caseId);
  if (!parsed.success) throw new ApplicationError("invalid_request");
  return parsed.data;
}

export async function GET(request: NextRequest, context: RouteContext) {
  const requestId = randomUUID();
  try {
    const principal = await authenticatedRoutePrincipal(request);
    const caseId = await routeCaseId(context);
    if (request.nextUrl.searchParams.getAll("cursor").length > 1) {
      throw new ApplicationError("invalid_request");
    }
    const query = roomSnapshotQuerySchema.safeParse(
      Object.fromEntries(request.nextUrl.searchParams.entries()),
    );
    if (!query.success) throw new ApplicationError("invalid_request");
    return queryResponse(
      await getRoomRuntime().service.getRoom(
        principal.id,
        caseId,
        query.data.cursor,
      ),
    );
  } catch (error) {
    return errorResponse(error, requestId);
  }
}

export async function POST(request: NextRequest, context: RouteContext) {
  const requestId = randomUUID();
  try {
    const principal = await authenticatedRoutePrincipal(request);
    const caseId = await routeCaseId(context);
    const body = await parseAuthenticatedRequest(
      request,
      roomActivationRequestSchema,
    );
    const result = await getRoomRuntime().service.activate(
      principal.id,
      caseId,
      { ...body, idempotencyKey: authenticatedIdempotencyKey(request) },
    );
    return commandResponse(result.room, result.receipt);
  } catch (error) {
    return errorResponse(error, requestId);
  }
}
