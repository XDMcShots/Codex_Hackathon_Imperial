import { randomUUID } from "node:crypto";

import { getCoreEnvironment } from "@/server/config/environment";
import { errorResponse, queryResponse } from "@/server/http/api-envelope";
import { createContentSafeLogger } from "@/server/observability/content-safe-logger";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const logger = createContentSafeLogger();

export async function GET() {
  const requestId = randomUUID();

  try {
    const environment = getCoreEnvironment();

    logger.info("health_check_succeeded", {
      requestId,
      operation: "health.check",
      environment: environment.APP_ENV,
      status: "ok",
    });

    return queryResponse({
      status: "ok" as const,
      environment: environment.APP_ENV,
    });
  } catch (error) {
    logger.error("health_check_failed", {
      requestId,
      operation: "health.check",
      status: "failed",
      errorCode: "internal_failure",
    });

    return errorResponse(error, requestId);
  }
}
