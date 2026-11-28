import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";

import { getRelationshipRuntime } from "@/server/domain/relationship/relationship-runtime";
import { assertExpectedPrincipal } from "@/server/http/expected-principal";
import { errorResponse, queryResponse } from "@/server/http/api-envelope";
import {
  parseRelationshipId,
  relationshipRoutePrincipal,
} from "@/server/http/relationship-route";
import { createContentSafeLogger } from "@/server/observability/content-safe-logger";
import { toApplicationError } from "@/shared/contracts/application-error";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const logger = createContentSafeLogger();

type RouteContext = Readonly<{
  params: Promise<Readonly<{ proposalId: string }>>;
}>;

export async function GET(request: NextRequest, context: RouteContext) {
  const requestId = randomUUID();
  try {
    const principal = await relationshipRoutePrincipal(request);
    if (request.headers.has("X-Emorapy-Expected-Principal")) {
      assertExpectedPrincipal(request, principal.id);
    }
    const relationshipId = parseRelationshipId(
      (await context.params).proposalId,
    );
    const lifecycle =
      await getRelationshipRuntime().lifecycleService.getLifecycle(
        principal.id,
        relationshipId,
      );
    logger.info("relationship_query_succeeded", {
      requestId,
      operation: "relationship.lifecycle",
      status: "succeeded",
      principalId: principal.id,
      targetId: relationshipId,
    });
    return queryResponse(lifecycle);
  } catch (error) {
    const applicationError = toApplicationError(error);
    logger.warn("relationship_request_rejected", {
      requestId,
      operation: "relationship.lifecycle",
      status: "rejected",
      errorCode: applicationError.code,
    });
    return errorResponse(error, requestId);
  }
}
