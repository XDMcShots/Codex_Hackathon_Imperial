import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";

import { editRelationshipProposalRequestSchema } from "@/server/domain/relationship/relationship-request-schemas";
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
    const { proposalId } = await context.params;
    const proposal = await getRelationshipRuntime().service.getProposal(
      principal.id,
      proposalId,
    );
    logger.info("relationship_query_succeeded", {
      requestId,
      operation: "relationship.proposal.read",
      status: "succeeded",
      principalId: principal.id,
      targetId: proposal.id,
    });
    return queryResponse(proposal);
  } catch (error) {
    const applicationError = toApplicationError(error);
    logger.warn("relationship_request_rejected", {
      requestId,
      operation: "relationship.proposal.read",
      status: "rejected",
      errorCode: applicationError.code,
    });
    return errorResponse(error, requestId);
  }
}

export async function PATCH(request: NextRequest, context: RouteContext) {
  const requestId = randomUUID();

  try {
    const principal = await relationshipRoutePrincipal(request);
    if (request.headers.has("X-Emorapy-Expected-Principal")) {
      assertExpectedPrincipal(request, principal.id);
    }
    const { proposalId } = await context.params;
    const body = await parseRelationshipRequest(
      request,
      editRelationshipProposalRequestSchema,
    );
    const result = await getRelationshipRuntime().service.editProposal(
      principal.id,
      proposalId,
      {
        expectedVersion: body.expectedVersion,
        neutralLabel: body.neutralLabel,
        expiresAt: parseRelationshipDate(body.expiresAt),
        idempotencyKey: requireIdempotencyKey(request),
      },
    );

    logger.info("relationship_command_succeeded", {
      requestId,
      operation: "relationship.proposal.edit",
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
      operation: "relationship.proposal.edit",
      status: "rejected",
      errorCode: applicationError.code,
    });
    return errorResponse(error, requestId);
  }
}
