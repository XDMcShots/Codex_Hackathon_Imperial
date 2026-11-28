import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { z } from "zod";

import { decideContextCapsuleRequestSchema } from "@/server/domain/consent/context-capsule-request-schemas";
import { getContextCapsuleRuntime } from "@/server/domain/consent/context-capsule-runtime";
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
  params: Promise<Readonly<{ caseId: string; capsuleId: string }>>;
}>;

export async function POST(request: NextRequest, context: RouteContext) {
  const requestId = randomUUID();
  try {
    const principal = await authenticatedRoutePrincipal(request);
    const ids = z
      .object({ caseId: z.string().uuid(), capsuleId: z.string().uuid() })
      .strict()
      .safeParse(await context.params);
    if (!ids.success) throw new ApplicationError("invalid_request");
    const body = await parseAuthenticatedRequest(
      request,
      decideContextCapsuleRequestSchema,
    );
    const result = await getContextCapsuleRuntime().service.decide(
      principal.id,
      ids.data.caseId,
      ids.data.capsuleId,
      { ...body, idempotencyKey: authenticatedIdempotencyKey(request) },
    );
    return commandResponse(result.review, result.receipt);
  } catch (error) {
    return errorResponse(error, requestId);
  }
}
