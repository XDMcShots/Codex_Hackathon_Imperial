import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";

import { createPersonalContextItemRequestSchema } from "@/server/domain/personal-context/personal-context-request-schemas";
import { getPersonalContextRuntime } from "@/server/domain/personal-context/personal-context-runtime";
import { commandResponse, errorResponse } from "@/server/http/api-envelope";
import { assertExpectedPrincipal } from "@/server/http/expected-principal";
import {
  authenticatedIdempotencyKey,
  authenticatedRoutePrincipal,
  parseAuthenticatedRequest,
} from "@/server/http/authenticated-route";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  const requestId = randomUUID();

  try {
    const principal = await authenticatedRoutePrincipal(request);
    if (request.headers.has("X-Emorapy-Expected-Principal")) {
      assertExpectedPrincipal(request, principal.id);
    }
    const body = await parseAuthenticatedRequest(
      request,
      createPersonalContextItemRequestSchema,
    );
    const result = await getPersonalContextRuntime().service.create(
      principal.id,
      {
        ...body,
        idempotencyKey: authenticatedIdempotencyKey(request),
      },
    );
    return commandResponse(result.item, result.receipt);
  } catch (error) {
    return errorResponse(error, requestId);
  }
}
