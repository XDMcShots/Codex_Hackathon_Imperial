import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { z } from "zod";

import { editPrivateLearningProposalRequestSchema } from "@/server/domain/memory/private-learning-request-schemas";
import { getPrivateLearningRuntime } from "@/server/domain/memory/private-learning-runtime";
import { commandResponse, errorResponse } from "@/server/http/api-envelope";
import {
  authenticatedIdempotencyKey,
  authenticatedRoutePrincipal,
  parseAuthenticatedRequest,
} from "@/server/http/authenticated-route";
import { assertExpectedPrincipal } from "@/server/http/expected-principal";
import { ApplicationError } from "@/shared/contracts/application-error";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
type RouteContext = Readonly<{
  params: Promise<Readonly<{ caseId: string; proposalId: string }>>;
}>;

export async function POST(request: NextRequest, context: RouteContext) {
  const requestId = randomUUID();
  try {
    const principal = await authenticatedRoutePrincipal(request);
    if (request.headers.has("X-Emorapy-Expected-Principal")) {
      assertExpectedPrincipal(request, principal.id);
    }
    const params = await context.params;
    const ids = z
      .object({ caseId: z.uuid(), proposalId: z.uuid() })
      .safeParse(params);
    if (!ids.success) throw new ApplicationError("invalid_request");
    const body = await parseAuthenticatedRequest(
      request,
      editPrivateLearningProposalRequestSchema,
    );
    const result = await getPrivateLearningRuntime().service.edit(
      principal.id,
      ids.data.caseId,
      ids.data.proposalId,
      { ...body, idempotencyKey: authenticatedIdempotencyKey(request) },
    );
    return commandResponse(result.learning, result.receipt);
  } catch (error) {
    return errorResponse(error, requestId);
  }
}
