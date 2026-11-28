import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { z } from "zod";

import { getRoomRuntime } from "@/server/domain/room/room-runtime";
import { roomRepairPlanCancellationRequestSchema } from "@/server/domain/room/room-request-schemas";
import { commandResponse, errorResponse } from "@/server/http/api-envelope";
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
  params: Promise<Readonly<{ caseId: string; planId: string }>>;
}>;

export async function POST(request: NextRequest, context: RouteContext) {
  const requestId = randomUUID();
  try {
    const principal = await authenticatedRoutePrincipal(request);
    if (request.headers.has("X-Emorapy-Expected-Principal")) {
      assertExpectedPrincipal(request, principal.id);
    }
    const params = await context.params;
    const caseId = z.string().uuid().safeParse(params.caseId);
    const planId = z.string().uuid().safeParse(params.planId);
    if (!caseId.success || !planId.success) {
      throw new ApplicationError("invalid_request");
    }
    const body = await parseAuthenticatedRequest(
      request,
      roomRepairPlanCancellationRequestSchema,
    );
    const result = await getRoomRuntime().activityService.cancel(
      principal.id,
      caseId.data,
      planId.data,
      { ...body, idempotencyKey: authenticatedIdempotencyKey(request) },
    );
    const responseData = body.expectedDesignSessionId
      ? await getRoomRuntime().repairPlanDesignService.read(
          principal.id,
          caseId.data,
        )
      : result.activity;
    if (!responseData) throw new ApplicationError("internal_failure");
    return commandResponse(responseData, result.receipt);
  } catch (error) {
    return errorResponse(error, requestId);
  }
}
