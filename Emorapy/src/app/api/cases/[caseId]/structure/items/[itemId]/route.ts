import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { z } from "zod";

import { decideStructuredReflectionItemRequestSchema } from "@/server/domain/case/structured-reflection-request-schemas";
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
  params: Promise<Readonly<{ caseId: string; itemId: string }>>;
}>;

export async function PATCH(request: NextRequest, context: RouteContext) {
  const requestId = randomUUID();

  try {
    const principal = await authenticatedRoutePrincipal(request);
    const params = await context.params;
    const ids = z
      .object({ caseId: z.string().uuid(), itemId: z.string().uuid() })
      .strict()
      .safeParse(params);
    if (!ids.success) throw new ApplicationError("invalid_request");
    const body = await parseAuthenticatedRequest(
      request,
      decideStructuredReflectionItemRequestSchema,
    );
    const result = await getStructuredReflectionRuntime().service.decideItem(
      principal.id,
      ids.data.caseId,
      ids.data.itemId,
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
