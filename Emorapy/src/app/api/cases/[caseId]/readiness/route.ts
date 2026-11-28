import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { z } from "zod";

import { caseReadinessCommandSchema } from "@/server/domain/case/case-readiness-request-schemas";
import { getCaseReadinessRuntime } from "@/server/domain/case/case-readiness-runtime";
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
import { ApplicationError } from "@/shared/contracts/application-error";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type RouteContext = Readonly<{
  params: Promise<Readonly<{ caseId: string }>>;
}>;

const caseIdSchema = z.string().uuid();

async function routeCaseId(context: RouteContext) {
  const parsed = caseIdSchema.safeParse((await context.params).caseId);
  if (!parsed.success) throw new ApplicationError("invalid_request");
  return parsed.data;
}

export async function GET(request: NextRequest, context: RouteContext) {
  const requestId = randomUUID();
  try {
    const principal = await authenticatedRoutePrincipal(request);
    const caseId = await routeCaseId(context);
    return queryResponse(
      await getCaseReadinessRuntime().service.getReadiness(
        principal.id,
        caseId,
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
    const caseId = await routeCaseId(context);
    const body = await parseAuthenticatedRequest(
      request,
      caseReadinessCommandSchema,
    );
    const result = await getCaseReadinessRuntime().service.changeReadiness(
      principal.id,
      caseId,
      { ...body, idempotencyKey: authenticatedIdempotencyKey(request) },
    );
    return commandResponse(result.readiness, result.receipt);
  } catch (error) {
    return errorResponse(error, requestId);
  }
}
