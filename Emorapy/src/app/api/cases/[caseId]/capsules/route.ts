import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { z } from "zod";

import { createHumanContextCapsuleRequestSchema } from "@/server/domain/consent/context-capsule-request-schemas";
import { getContextCapsuleRuntime } from "@/server/domain/consent/context-capsule-runtime";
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

async function routeCaseId(context: RouteContext) {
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
    const review = await getContextCapsuleRuntime().service.getReview(
      principal.id,
      await routeCaseId(context),
    );
    return queryResponse(review);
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
      createHumanContextCapsuleRequestSchema,
    );
    const result = await getContextCapsuleRuntime().service.createHuman(
      principal.id,
      caseId,
      { ...body, idempotencyKey: authenticatedIdempotencyKey(request) },
    );
    return commandResponse(result.review, result.receipt);
  } catch (error) {
    return errorResponse(error, requestId);
  }
}
