import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";

import { saveSharedFixedPreferencesRequestSchema } from "@/shared/contracts/shared-fixed-preferences";
import { getPersonalContextRuntime } from "@/server/domain/personal-context/personal-context-runtime";
import {
  errorResponse,
  privateNoStore,
  queryResponse,
} from "@/server/http/api-envelope";
import { assertExpectedPrincipal } from "@/server/http/expected-principal";
import {
  authenticatedRoutePrincipal,
  parseAuthenticatedRequest,
} from "@/server/http/authenticated-route";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  const requestId = randomUUID();

  try {
    const principal = await authenticatedRoutePrincipal(request);
    if (request.headers.has("X-Emorapy-Expected-Principal")) {
      assertExpectedPrincipal(request, principal.id);
    }
    const result = await getPersonalContextRuntime().sharedPreferences.read(
      principal.id,
    );
    return privateNoStore(queryResponse(result));
  } catch (error) {
    return privateNoStore(errorResponse(error, requestId));
  }
}

export async function PUT(request: NextRequest) {
  const requestId = randomUUID();

  try {
    const principal = await authenticatedRoutePrincipal(request);
    assertExpectedPrincipal(request, principal.id);
    const body = await parseAuthenticatedRequest(
      request,
      saveSharedFixedPreferencesRequestSchema,
    );
    const result = await getPersonalContextRuntime().sharedPreferences.save(
      principal.id,
      body,
    );
    return privateNoStore(queryResponse(result));
  } catch (error) {
    return privateNoStore(errorResponse(error, requestId));
  }
}
