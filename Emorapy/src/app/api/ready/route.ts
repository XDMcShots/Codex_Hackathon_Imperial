import { randomUUID } from "node:crypto";

import { NextResponse } from "next/server";
import type { QueryConfig } from "pg";

import { getModelProcessingProvider } from "@/server/runtime/model-runtime";
import { getCoreEnvironment } from "@/server/config/environment";
import { getDatabaseEnvironment } from "@/server/config/database-environment";
import { getRuntimeBudgetEnvironment } from "@/server/config/runtime-budget-environment";
import { getDatabaseConnection } from "@/server/data/database";
import { createContentSafeLogger } from "@/server/observability/content-safe-logger";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const logger = createContentSafeLogger();
const databaseProbeTimeoutMs = 2_000;
const databaseProbe: QueryConfig & Readonly<{ query_timeout: number }> = {
  text: "select 1",
  query_timeout: databaseProbeTimeoutMs,
};

export async function GET() {
  const requestId = randomUUID();

  try {
    const environment = getCoreEnvironment();
    getDatabaseEnvironment();
    getModelProcessingProvider(process.env);
    getRuntimeBudgetEnvironment();
    await getDatabaseConnection().pool.query(databaseProbe);

    logger.info("readiness_check_succeeded", {
      requestId,
      operation: "readiness.check",
      environment: environment.APP_ENV,
      status: "ready",
    });

    return NextResponse.json(
      {
        status: "ready" as const,
        environment: environment.APP_ENV,
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    logger.error("readiness_check_failed", {
      requestId,
      operation: "readiness.check",
      status: "unavailable",
      errorCode: "internal_failure",
    });

    return NextResponse.json(
      { status: "unavailable" as const },
      {
        status: 503,
        headers: { "Cache-Control": "no-store" },
      },
    );
  }
}
