import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { z } from "zod";

import { closeCaseRequestSchema } from "@/server/domain/closure/closure-request-schemas";
import { getClosureRuntime } from "@/server/domain/closure/closure-runtime";
import {
  commandResponse,
  errorResponse,
  queryResponse,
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
  params: Promise<Readonly<{ caseId: string }>>;
}>;

async function parsedCaseId(context: RouteContext) {
  const result = z
    .string()
    .uuid()
    .safeParse((await context.params).caseId);
  if (!result.success) throw new ApplicationError("invalid_request");
  return result.data;
}

export async function GET(request: NextRequest, context: RouteContext) {
  const requestId = randomUUID();
  try {
    const principal = await authenticatedRoutePrincipal(request);
    if (request.headers.has("X-Emorapy-Expected-Principal")) {
      assertExpectedPrincipal(request, principal.id);
    }
    return queryResponse(
      await getClosureRuntime().service.getClosure(
        principal.id,
        await parsedCaseId(context),
      ),
    );
  } catch (error) {
    return errorResponse(error, requestId);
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
      closeCaseRequestSchema,
    );
    const result = await getClosureRuntime().service.closeCase(
      principal.id,
      await parsedCaseId(context),
      { ...body, idempotencyKey: authenticatedIdempotencyKey(request) },
    );
    return commandResponse(result.closure, result.receipt);
  } catch (error) {
    return errorResponse(error, requestId);
  }
}
