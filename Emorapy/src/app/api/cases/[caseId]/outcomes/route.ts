import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { z } from "zod";

import { getOutcomeRuntime } from "@/server/domain/outcomes/outcome-runtime";
import { privateOutcomeWriteRequestSchema } from "@/server/domain/outcomes/outcome-request-schemas";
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
type RouteContext = Readonly<{ params: Promise<Readonly<{ caseId: string }>> }>;

export async function POST(request: NextRequest, context: RouteContext) {
  const requestId = randomUUID();
  try {
    const principal = await authenticatedRoutePrincipal(request);
    if (request.headers.has("X-Emorapy-Expected-Principal")) {
      assertExpectedPrincipal(request, principal.id);
    }
    const caseId = z
      .string()
      .uuid()
      .safeParse((await context.params).caseId);
    if (!caseId.success) throw new ApplicationError("invalid_request");
    const body = await parseAuthenticatedRequest(
      request,
      privateOutcomeWriteRequestSchema,
    );
    const result = await getOutcomeRuntime().service.write(
      principal.id,
      caseId.data,
      { ...body, idempotencyKey: authenticatedIdempotencyKey(request) },
    );
    return commandResponse(result.outcome, result.receipt);
  } catch (error) {
    return errorResponse(error, requestId);
  }
}
