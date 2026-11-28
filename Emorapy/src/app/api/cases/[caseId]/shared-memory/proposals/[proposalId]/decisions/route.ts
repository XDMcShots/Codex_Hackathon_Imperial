import { randomUUID } from "node:crypto";

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

import { decideSharedMemoryProposalRequestSchema } from "@/server/domain/memory/shared-memory-request-schemas";
import { getSharedMemoryRuntime } from "@/server/domain/memory/shared-memory-runtime";
import { errorResponse, privateNoStore } from "@/server/http/api-envelope";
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
  params: Promise<Readonly<{ caseId: string; proposalId: string }>>;
}>;

export async function POST(request: NextRequest, context: RouteContext) {
  const requestId = randomUUID();
  try {
    const principal = await authenticatedRoutePrincipal(request);
    if (request.headers.has("X-Emorapy-Expected-Principal")) {
      assertExpectedPrincipal(request, principal.id);
    }
    const ids = z
      .object({ caseId: z.uuid(), proposalId: z.uuid() })
      .safeParse(await context.params);
    if (!ids.success) throw new ApplicationError("invalid_request");
    const body = await parseAuthenticatedRequest(
      request,
      decideSharedMemoryProposalRequestSchema,
    );
    const result = await getSharedMemoryRuntime().service.decideProposal(
      principal.id,
      ids.data.caseId,
      ids.data.proposalId,
      { ...body, idempotencyKey: authenticatedIdempotencyKey(request) },
    );
    return privateNoStore(
      NextResponse.json({ data: result.memory, receipt: result.receipt }),
    );
  } catch (error) {
    return privateNoStore(errorResponse(error, requestId));
  }
}
