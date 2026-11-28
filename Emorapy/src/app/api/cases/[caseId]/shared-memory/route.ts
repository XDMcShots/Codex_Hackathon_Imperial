import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { z } from "zod";

import { createSharedMemoryProposalRequestSchema } from "@/server/domain/memory/shared-memory-request-schemas";
import { getSharedMemoryRuntime } from "@/server/domain/memory/shared-memory-runtime";
import {
  commandResponse,
  errorResponse,
  queryResponse,
  privateNoStore,
} from "@/server/http/api-envelope";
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

async function caseIdUsing(context: RouteContext) {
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
    if (request.headers.has("X-Emorapy-Expected-Principal")) {
      assertExpectedPrincipal(request, principal.id);
    }
    return privateNoStore(
      queryResponse(
        await getSharedMemoryRuntime().service.getMemory(
          principal.id,
          await caseIdUsing(context),
        ),
      ),
    );
  } catch (error) {
    return privateNoStore(errorResponse(error, requestId));
  }
}

export async function POST(request: NextRequest, context: RouteContext) {
  const requestId = randomUUID();
  try {
    const principal = await authenticatedRoutePrincipal(request);
    if (request.headers.has("X-Emorapy-Expected-Principal")) {
      assertExpectedPrincipal(request, principal.id);
    }
    const body = await parseAuthenticatedRequest(
      request,
      createSharedMemoryProposalRequestSchema,
    );
    const result = await getSharedMemoryRuntime().service.createProposal(
      principal.id,
      await caseIdUsing(context),
      { ...body, idempotencyKey: authenticatedIdempotencyKey(request) },
    );
    return privateNoStore(commandResponse(result.memory, result.receipt));
  } catch (error) {
    return privateNoStore(errorResponse(error, requestId));
  }
}
