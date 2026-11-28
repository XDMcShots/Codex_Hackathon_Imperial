import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { z } from "zod";

import { roomCharterDecisionRequestSchema } from "@/server/domain/room/room-request-schemas";
import { getRoomRuntime } from "@/server/domain/room/room-runtime";
import { commandResponse, errorResponse } from "@/server/http/api-envelope";
import {
  authenticatedIdempotencyKey,
  authenticatedRoutePrincipal,
  parseAuthenticatedRequest,
} from "@/server/http/authenticated-route";
import { ApplicationError } from "@/shared/contracts/application-error";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type RouteContext = Readonly<{
  params: Promise<Readonly<{ caseId: string; version: string }>>;
}>;

export async function POST(request: NextRequest, context: RouteContext) {
  const requestId = randomUUID();
  try {
    const principal = await authenticatedRoutePrincipal(request);
    const params = await context.params;
    const parsed = z
      .object({
        caseId: z.string().uuid(),
        version: z.coerce.number().int().positive(),
      })
      .strict()
      .safeParse(params);
    if (!parsed.success) throw new ApplicationError("invalid_request");
    const body = await parseAuthenticatedRequest(
      request,
      roomCharterDecisionRequestSchema,
    );
    const result = await getRoomRuntime().service.decideCharter(
      principal.id,
      parsed.data.caseId,
      parsed.data.version,
      { ...body, idempotencyKey: authenticatedIdempotencyKey(request) },
    );
    return commandResponse(result.room, result.receipt);
  } catch (error) {
    return errorResponse(error, requestId);
  }
}
