import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";

import { createPrivateCaseRequestSchema } from "@/server/domain/case/private-case-request-schemas";
import { getPrivateCaseRuntime } from "@/server/domain/case/private-case-runtime";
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

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  const requestId = randomUUID();

  try {
    const principal = await authenticatedRoutePrincipal(request);
    const summaries =
      await getPrivateCaseRuntime().service.listActiveCaseSummaries(
        principal.id,
      );
    return queryResponse(summaries);
  } catch (error) {
    return errorResponse(error, requestId);
  }
}

export async function POST(request: NextRequest) {
  const requestId = randomUUID();

  try {
    const principal = await authenticatedRoutePrincipal(request);
    if (request.headers.has("X-Emorapy-Expected-Principal")) {
      assertExpectedPrincipal(request, principal.id);
    }
    const idempotencyKey = authenticatedIdempotencyKey(request);
    const body = await parseAuthenticatedRequest(
      request,
      createPrivateCaseRequestSchema,
    );
    const result =
      body.entryMode === "progressive_room"
        ? await getPrivateCaseRuntime().service.createRoomDraft(principal.id, {
            neutralTopic: body.neutralTopic,
            idempotencyKey,
          })
        : await getPrivateCaseRuntime().service.createCase(principal.id, {
            privateTitle: body.privateTitle,
            neutralTopic: body.neutralTopic,
            incidentPrompt: body.incidentPrompt,
            desiredOutcome: body.desiredOutcome,
            readiness: body.readiness,
            idempotencyKey,
          });
    return commandResponse(result.case, result.receipt);
  } catch (error) {
    return errorResponse(error, requestId);
  }
}
