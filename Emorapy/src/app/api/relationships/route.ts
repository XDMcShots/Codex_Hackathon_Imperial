import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";

import { getRelationshipOverview } from "@/server/domain/relationship/relationship-overview";
import { createRelationshipProposalRequestSchema } from "@/server/domain/relationship/relationship-request-schemas";
import { getRelationshipRuntime } from "@/server/domain/relationship/relationship-runtime";
import { assertExpectedPrincipal } from "@/server/http/expected-principal";
import {
  commandResponse,
  errorResponse,
  queryResponse,
} from "@/server/http/api-envelope";
import {
  parseRelationshipDate,
  parseRelationshipRequest,
  relationshipRoutePrincipal,
  requireIdempotencyKey,
} from "@/server/http/relationship-route";
import { createContentSafeLogger } from "@/server/observability/content-safe-logger";
import { toApplicationError } from "@/shared/contracts/application-error";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const logger = createContentSafeLogger();

export async function GET(request: NextRequest) {
  const requestId = randomUUID();

  try {
    const principal = await relationshipRoutePrincipal(request);
    if (request.headers.has("X-Emorapy-Expected-Principal")) {
      assertExpectedPrincipal(request, principal.id);
    }
    const overview = await getRelationshipOverview(principal.id);
    logger.info("relationship_query_succeeded", {
      requestId,
      operation: "relationship.overview",
      status: "succeeded",
      principalId: principal.id,
    });
    return queryResponse(overview);
  } catch (error) {
    const applicationError = toApplicationError(error);
    logger.warn("relationship_request_rejected", {
      requestId,
      operation: "relationship.overview",
      status: "rejected",
      errorCode: applicationError.code,
    });
    return errorResponse(error, requestId);
  }
}

export async function POST(request: NextRequest) {
  const requestId = randomUUID();

  try {
    const principal = await relationshipRoutePrincipal(request);
    if (request.headers.has("X-Emorapy-Expected-Principal")) {
      assertExpectedPrincipal(request, principal.id);
    }
    const body = await parseRelationshipRequest(
      request,
      createRelationshipProposalRequestSchema,
    );
    const result = await getRelationshipRuntime().service.createProposal(
      principal.id,
      {
        inviteeUserId: body.inviteeUserId,
        neutralLabel: body.neutralLabel,
        expiresAt: parseRelationshipDate(body.expiresAt),
        idempotencyKey: requireIdempotencyKey(request),
      },
    );

    logger.info("relationship_command_succeeded", {
      requestId,
      operation: "relationship.proposal.create",
      status: "succeeded",
      principalId: principal.id,
      operationId: result.receipt.operationId,
      targetId: result.receipt.targetId,
    });

    return commandResponse(result.proposal, result.receipt);
  } catch (error) {
    const applicationError = toApplicationError(error);
    logger.warn("relationship_request_rejected", {
      requestId,
      operation: "relationship.proposal.create",
      status: "rejected",
      errorCode: applicationError.code,
    });
    return errorResponse(error, requestId);
  }
}
