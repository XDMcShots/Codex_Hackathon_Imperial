import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { z } from "zod";

import { discardPrivateCaseRequestSchema } from "@/server/domain/case/private-case-request-schemas";
import { getPrivateCaseRuntime } from "@/server/domain/case/private-case-runtime";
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
    const idempotencyKey = authenticatedIdempotencyKey(request);
    const parsedCaseId = z
      .string()
      .uuid()
      .safeParse((await context.params).caseId);

    if (!parsedCaseId.success) {
      throw new ApplicationError("invalid_request");
    }

    const body = await parseAuthenticatedRequest(
      request,
      discardPrivateCaseRequestSchema,
    );
    const result = await getPrivateCaseRuntime().service.discardCase(
      principal.id,
      parsedCaseId.data,
      { ...body, idempotencyKey },
    );
    return commandResponse(result.case, result.receipt);
  } catch (error) {
    return errorResponse(error, requestId);
  }
}
