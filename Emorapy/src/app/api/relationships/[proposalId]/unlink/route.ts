import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";

import { relationshipLifecycleCommandRequestSchema } from "@/server/domain/relationship/relationship-request-schemas";
import { getRelationshipRuntime } from "@/server/domain/relationship/relationship-runtime";
import { assertExpectedPrincipal } from "@/server/http/expected-principal";
import { commandResponse, errorResponse } from "@/server/http/api-envelope";
import {
  parseRelationshipId,
  parseRelationshipRequest,
  relationshipRoutePrincipal,
  requireIdempotencyKey,
} from "@/server/http/relationship-route";
import { createContentSafeLogger } from "@/server/observability/content-safe-logger";
import { toApplicationError } from "@/shared/contracts/application-error";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const logger = createContentSafeLogger();

type RouteContext = Readonly<{
  params: Promise<Readonly<{ proposalId: string }>>;
}>;

export async function POST(request: NextRequest, context: RouteContext) {
  const requestId = randomUUID();
  try {
    const principal = await relationshipRoutePrincipal(request);
    if (request.headers.has("X-Emorapy-Expected-Principal")) {
      assertExpectedPrincipal(request, principal.id);
    }
    const relationshipId = parseRelationshipId(
      (await context.params).proposalId,
    );
    const body = await parseRelationshipRequest(
      request,
      relationshipLifecycleCommandRequestSchema,
    );
    const result = await getRelationshipRuntime().lifecycleService.unlink(
      principal.id,
      relationshipId,
      { ...body, idempotencyKey: requireIdempotencyKey(request) },
    );
    logger.info("relationship_command_succeeded", {
      requestId,
      operation: "relationship.unlink",
      status: "succeeded",
      principalId: principal.id,
      operationId: result.receipt.operationId,
      targetId: relationshipId,
    });
    return commandResponse(result.lifecycle, result.receipt);
  } catch (error) {
    const applicationError = toApplicationError(error);
    logger.warn("relationship_request_rejected", {
      requestId,
      operation: "relationship.unlink",
      status: "rejected",
      errorCode: applicationError.code,
    });
    return errorResponse(error, requestId);
  }
}
