import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";

import { createDemoSessionService } from "@/server/auth/demo-session-service";
import {
  sessionCookieName,
  sessionCookieOptions,
  verifySessionReference,
} from "@/server/auth/session-cookie";
import { getDemoSessionEnvironment } from "@/server/config/demo-session-environment";
import { getAuthEnvironment } from "@/server/config/auth-environment";
import { getDatabaseConnection } from "@/server/data/database";
import { commandResponse, errorResponse } from "@/server/http/api-envelope";
import { createContentSafeLogger } from "@/server/observability/content-safe-logger";
import {
  ApplicationError,
  toApplicationError,
} from "@/shared/contracts/application-error";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const logger = createContentSafeLogger();

export async function DELETE(request: NextRequest) {
  const requestId = randomUUID();

  try {
    if (getAuthEnvironment().provider === "disabled") {
      throw new ApplicationError("not_found");
    }
    const environment = getDemoSessionEnvironment();
    const sessionId = verifySessionReference(
      request.cookies.get(sessionCookieName)?.value,
      environment.APP_ENV,
      environment.SESSION_SIGNING_SECRET,
    );

    if (!sessionId) {
      throw new ApplicationError("unauthenticated");
    }

    const service = createDemoSessionService({
      database: getDatabaseConnection().database,
      environment,
    });
    await service.resolveSession(sessionId);
    await service.revokeSession(sessionId);

    const response = commandResponse(
      { status: "signed_out" as const },
      {
        operationId: requestId,
        commandType: "session.revoke",
        targetId: "current_session",
        resultingVersion: 1,
        idempotencyStatus: "not_applicable",
        committedAt: new Date().toISOString(),
      },
    );
    response.cookies.set(sessionCookieName, "", {
      ...sessionCookieOptions(environment.APP_ENV, new Date(0)),
      maxAge: 0,
    });

    logger.info("session_revoked", {
      requestId,
      operation: "session.revoke",
      environment: environment.APP_ENV,
      status: "revoked",
    });

    return response;
  } catch (error) {
    const applicationError = toApplicationError(error);
    const response = errorResponse(applicationError, requestId);

    if (applicationError.code === "unauthenticated") {
      response.cookies.set(sessionCookieName, "", {
        httpOnly: true,
        sameSite: "lax",
        path: "/",
        maxAge: 0,
      });
    }

    logger.warn("session_rejected", {
      requestId,
      operation: "session.revoke",
      status: "rejected",
      errorCode: applicationError.code,
    });

    return response;
  }
}
