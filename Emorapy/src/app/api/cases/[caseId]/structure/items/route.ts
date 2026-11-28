import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { z } from "zod";

import { addStructuredReflectionItemRequestSchema } from "@/server/domain/case/structured-reflection-request-schemas";
import { getStructuredReflectionRuntime } from "@/server/domain/case/structured-reflection-runtime";
import { commandResponse, errorResponse } from "@/server/http/api-envelope";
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
    const caseId = z
      .string()
      .uuid()
      .safeParse((await context.params).caseId);
    if (!caseId.success) throw new ApplicationError("invalid_request");
    const body = await parseAuthenticatedRequest(
      request,
      addStructuredReflectionItemRequestSchema,
    );
    const result = await getStructuredReflectionRuntime().service.addOwnerItem(
      principal.id,
      caseId.data,
      {
        ...body,
        idempotencyKey: authenticatedIdempotencyKey(request),
      },
    );
    return commandResponse(result.review, result.receipt);
  } catch (error) {
    return errorResponse(error, requestId);
  }
}
