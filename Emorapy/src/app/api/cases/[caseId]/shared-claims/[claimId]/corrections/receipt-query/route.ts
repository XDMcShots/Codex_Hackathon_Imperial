import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { z } from "zod";

import { roomSharedSourceChangeRequestSchema } from "@/server/domain/room/room-request-schemas";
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
  params: Promise<Readonly<{ caseId: string; claimId: string }>>;
}>;

export async function POST(request: NextRequest, context: RouteContext) {
  const requestId = randomUUID();
  try {
    const principal = await authenticatedRoutePrincipal(request);
    assertExpectedPrincipal(request, principal.id);
    const ids = z
      .object({ caseId: z.string().uuid(), claimId: z.string().uuid() })
      .strict()
      .safeParse(await context.params);
    if (!ids.success) throw new ApplicationError("invalid_request");
    const body = await parseAuthenticatedRequest(
      request,
      roomSharedSourceChangeRequestSchema,
    );
    const idempotencyKey = authenticatedIdempotencyKey(request);
    const result = await getRoomRuntime().sharedSourceService.readChangeReceipt(
      principal.id,
      ids.data.caseId,
      ids.data.claimId,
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
