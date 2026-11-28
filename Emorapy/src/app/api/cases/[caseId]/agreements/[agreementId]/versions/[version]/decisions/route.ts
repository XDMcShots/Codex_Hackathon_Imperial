import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { z } from "zod";

import { roomAgreementDecisionRequestSchema } from "@/server/domain/room/room-request-schemas";
import { getRoomRuntime } from "@/server/domain/room/room-runtime";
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
  params: Promise<
    Readonly<{ caseId: string; agreementId: string; version: string }>
  >;
}>;

export async function POST(request: NextRequest, context: RouteContext) {
  const requestId = randomUUID();
  try {
    const principal = await authenticatedRoutePrincipal(request);
    if (request.headers.has("X-Emorapy-Expected-Principal")) {
      assertExpectedPrincipal(request, principal.id);
    }
    const params = await context.params;
    const parsed = z
      .object({
        caseId: z.string().uuid(),
        agreementId: z.string().uuid(),
        version: z.coerce.number().int().positive(),
      })
      .safeParse(params);
    if (!parsed.success) throw new ApplicationError("invalid_request");
    const body = await parseAuthenticatedRequest(
      request,
      roomAgreementDecisionRequestSchema,
    );
    if (body.expectedAgreementVersion !== parsed.data.version)
      throw new ApplicationError("invalid_request");
    const result = await getRoomRuntime().agreementService.decide(
      principal.id,
      parsed.data.caseId,
      parsed.data.agreementId,
      { ...body, idempotencyKey: authenticatedIdempotencyKey(request) },
    );
    return commandResponse(result.agreement, result.receipt);
  } catch (error) {
    return errorResponse(error, requestId);
  }
}
