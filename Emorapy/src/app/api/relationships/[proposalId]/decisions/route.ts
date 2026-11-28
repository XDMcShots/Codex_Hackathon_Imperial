import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";

import {
  scheduleAccountAnalytics,
  scheduleProductAnalyticsFailure,
} from "@/server/analytics/analytics-runtime";
import { decideRelationshipProposalRequestSchema } from "@/server/domain/relationship/relationship-request-schemas";
import { getRelationshipRuntime } from "@/server/domain/relationship/relationship-runtime";
import { assertExpectedPrincipal } from "@/server/http/expected-principal";
import { commandResponse, errorResponse } from "@/server/http/api-envelope";
import {
  parseRelationshipRequest,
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

export async function POST(request: NextRequest, context: RouteContext) {
  const requestId = randomUUID();
  let analyticsPrincipalId: string | undefined;

  try {
    const principal = await relationshipRoutePrincipal(request);
    if (request.headers.has("X-Emorapy-Expected-Principal")) {
      assertExpectedPrincipal(request, principal.id);
    }
    const { proposalId } = await context.params;
    const body = await parseRelationshipRequest(
      request,
      decideRelationshipProposalRequestSchema,
    );
    const runtime = getRelationshipRuntime();
    analyticsPrincipalId = principal.id;
    let result: Awaited<ReturnType<typeof runtime.service.decideProposal>>;
    try {
      result = await runtime.service.decideProposal(
        principal.id,
        proposalId,
        body,
      );
    } catch (error) {
      if (body.decision === "accept")
        scheduleProductAnalyticsFailure({
          principalId: analyticsPrincipalId,
          operation: "relationship_link",
          surface: "shared",
          sourceKey: requestId,
          error,
          capabilityState: "available",
        });
      throw error;
    }
    if (
      result.proposal.status === "confirmed" &&
      result.receipt.idempotencyStatus !== "replayed"
    ) {
      scheduleAccountAnalytics({
        principalId: principal.id,
        event: "relationship_linked",
        properties: {},
        occurredAt: result.receipt.committedAt,
        sourceKey: result.receipt.operationId,
        sourceOutcome: "committed",
      });
    }

    logger.info("relationship_command_succeeded", {
      requestId,
      operation: "relationship.proposal.decide",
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
      operation: "relationship.proposal.decide",
      status: "rejected",
      errorCode: applicationError.code,
    });
    return errorResponse(error, requestId);
  }
}
