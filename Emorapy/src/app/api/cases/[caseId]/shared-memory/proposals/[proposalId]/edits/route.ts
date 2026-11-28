import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { z } from "zod";

import { editSharedMemoryProposalRequestSchema } from "@/server/domain/memory/shared-memory-request-schemas";
import { getSharedMemoryRuntime } from "@/server/domain/memory/shared-memory-runtime";
import {
  commandResponse,
  errorResponse,
  privateNoStore,
} from "@/server/http/api-envelope";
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
    const ids = z
      .object({ caseId: z.uuid(), proposalId: z.uuid() })
      .safeParse(await context.params);
    if (!ids.success) throw new ApplicationError("invalid_request");
    const body = await parseAuthenticatedRequest(
      request,
      editSharedMemoryProposalRequestSchema,
    );
    const result = await getSharedMemoryRuntime().service.editProposal(
      principal.id,
      ids.data.caseId,
      ids.data.proposalId,
      { ...body, idempotencyKey: authenticatedIdempotencyKey(request) },
    );
    return privateNoStore(commandResponse(result.memory, result.receipt));
  } catch (error) {
    return privateNoStore(errorResponse(error, requestId));
  }
}
