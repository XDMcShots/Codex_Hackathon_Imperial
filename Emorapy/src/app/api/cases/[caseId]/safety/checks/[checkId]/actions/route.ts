import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { z } from "zod";

import { safetyCheckActionRequestSchema } from "@/server/domain/safety/safety-request-schemas";
import { getSafetyRuntime } from "@/server/domain/safety/safety-runtime";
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
  params: Promise<Readonly<{ caseId: string; checkId: string }>>;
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
    const checkId = z.string().uuid().safeParse(params.checkId);
    if (!caseId.success || !checkId.success) {
      throw new ApplicationError("invalid_request");
    }
    const body = await parseAuthenticatedRequest(
      request,
      safetyCheckActionRequestSchema,
    );
    const result = await getSafetyRuntime().service.actOnCheck(
      principal.id,
      caseId.data,
      checkId.data,
      { ...body, idempotencyKey: authenticatedIdempotencyKey(request) },
    );
    return commandResponse(result.safety, result.receipt);
  } catch (error) {
    return errorResponse(error, requestId);
  }
}
