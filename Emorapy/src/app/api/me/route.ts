import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";

import { errorResponse, queryResponse } from "@/server/http/api-envelope";
import { authenticatedRoutePrincipal } from "@/server/http/authenticated-route";
import { createContentSafeLogger } from "@/server/observability/content-safe-logger";
import { toApplicationError } from "@/shared/contracts/application-error";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const logger = createContentSafeLogger();

export async function GET(request: NextRequest) {
  const requestId = randomUUID();

  try {
    const principal = await authenticatedRoutePrincipal(request);

    logger.info("session_resolved", {
      requestId,
      operation: "session.resolve",
      status: "resolved",
      principalId: principal.id,
    });

    return queryResponse(principal);
  } catch (error) {
    const applicationError = toApplicationError(error);

    logger.warn("session_rejected", {
      requestId,
      operation: "session.resolve",
      status: "rejected",
      errorCode: applicationError.code,
    });

    return errorResponse(applicationError, requestId);
  }
}
