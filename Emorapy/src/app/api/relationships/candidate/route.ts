import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";

import { findRelationshipCandidateByCode } from "@/server/domain/relationship/relationship-overview";
import { errorResponse, queryResponse } from "@/server/http/api-envelope";
import { authenticatedRoutePrincipal } from "@/server/http/authenticated-route";
import { assertExpectedPrincipal } from "@/server/http/expected-principal";
import { createContentSafeLogger } from "@/server/observability/content-safe-logger";
import {
  ApplicationError,
  toApplicationError,
} from "@/shared/contracts/application-error";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const logger = createContentSafeLogger();

export async function GET(request: NextRequest) {
  const requestId = randomUUID();

  try {
    const principal = await authenticatedRoutePrincipal(request);
    if (request.headers.has("X-Emorapy-Expected-Principal")) {
      assertExpectedPrincipal(request, principal.id);
    }
    const values = request.nextUrl.searchParams.getAll("connectionCode");
    if (values.length !== 1) throw new ApplicationError("invalid_request");
    const candidate = await findRelationshipCandidateByCode(
      principal.id,
      values[0] ?? "",
    );
    if (!candidate) throw new ApplicationError("not_found");

    logger.info("relationship_query_succeeded", {
      requestId,
      operation: "relationship.candidate.resolve",
      status: "resolved",
      principalId: principal.id,
      targetId: candidate.id,
    });
    return queryResponse(candidate);
  } catch (error) {
    const applicationError = toApplicationError(error);
    logger.warn("relationship_request_rejected", {
      requestId,
      operation: "relationship.candidate.resolve",
      status: "rejected",
      errorCode: applicationError.code,
    });
    return errorResponse(applicationError, requestId);
  }
}
