import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { z } from "zod";

import { perspectiveExchangeProposalRequestSchema } from "@/server/domain/room/perspective-exchange-request-schemas";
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
  params: Promise<Readonly<{ caseId: string }>>;
}>;

export async function POST(request: NextRequest, context: RouteContext) {
  const requestId = randomUUID();
  try {
    const principal = await authenticatedRoutePrincipal(request);
    if (request.headers.has("X-Emorapy-Expected-Principal")) {
      assertExpectedPrincipal(request, principal.id);
    }
    const parsedCaseId = z
      .string()
      .uuid()
      .safeParse((await context.params).caseId);
    if (!parsedCaseId.success) throw new ApplicationError("invalid_request");
    const body = await parseAuthenticatedRequest(
      request,
      perspectiveExchangeProposalRequestSchema,
    );
    const result =
      await getRoomRuntime().perspectiveExchangeConsentService.propose(
        principal.id,
        parsedCaseId.data,
        { ...body, idempotencyKey: authenticatedIdempotencyKey(request) },
      );
    return commandResponse(result.module, result.receipt);
  } catch (error) {
    return errorResponse(error, requestId);
  }
}
