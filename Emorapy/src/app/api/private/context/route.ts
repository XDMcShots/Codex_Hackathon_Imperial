import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";

import { getPersonalContextRuntime } from "@/server/domain/personal-context/personal-context-runtime";
import { errorResponse, queryResponse } from "@/server/http/api-envelope";
import { assertExpectedPrincipal } from "@/server/http/expected-principal";
import { authenticatedRoutePrincipal } from "@/server/http/authenticated-route";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  const requestId = randomUUID();

  try {
    const principal = await authenticatedRoutePrincipal(request);
    if (request.headers.has("X-Emorapy-Expected-Principal")) {
      assertExpectedPrincipal(request, principal.id);
    }
    const items = await getPersonalContextRuntime().service.list(principal.id);
    return queryResponse({ items });
  } catch (error) {
    return errorResponse(error, requestId);
  }
}
