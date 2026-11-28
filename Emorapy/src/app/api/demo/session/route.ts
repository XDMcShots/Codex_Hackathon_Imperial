import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";

import {
  createDemoSessionService,
  demoSessionRequestSchema,
} from "@/server/auth/demo-session-service";
import {
  sessionCookieName,
  sessionCookieOptions,
  signSessionReference,
  verifySessionReference,
} from "@/server/auth/session-cookie";
import { getDemoSessionEnvironment } from "@/server/config/demo-session-environment";
import { getAuthEnvironment } from "@/server/config/auth-environment";
import { getDatabaseConnection } from "@/server/data/database";
import { commandResponse, errorResponse } from "@/server/http/api-envelope";
import { parseJsonRequestBody } from "@/server/http/json-request";
import { createContentSafeLogger } from "@/server/observability/content-safe-logger";
import {
  ApplicationError,
  toApplicationError,
} from "@/shared/contracts/application-error";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const logger = createContentSafeLogger();

export async function POST(request: NextRequest) {
  const requestId = randomUUID();

  try {
    if (getAuthEnvironment().provider !== "demo") {
      throw new ApplicationError("not_found");
    }

    const body = await parseJsonRequestBody(request);
    const parsedRequest = demoSessionRequestSchema.safeParse(body);

    if (!parsedRequest.success) {
      throw new ApplicationError("invalid_request");
    }

    const environment = getDemoSessionEnvironment();
    const service = createDemoSessionService({
      database: getDatabaseConnection().database,
      environment,
    });
    const existingSessionId = verifySessionReference(
      request.cookies.get(sessionCookieName)?.value,
      environment.APP_ENV,
      environment.SESSION_SIGNING_SECRET,
    );

    const isolatesReviewerRun =
      environment.APP_ENV === "preview" ||
      environment.APP_ENV === "hosted_demo";
    const createdSession = isolatesReviewerRun
      ? await service.replaceReviewerRunSession(
          existingSessionId,
          parsedRequest.data.fictionalPrincipalKey,
        )
      : await service.replaceSession(
          existingSessionId,
          parsedRequest.data.fictionalPrincipalKey,
        );
    const committedAt = new Date().toISOString();
    const response = commandResponse(createdSession.principal, {
      operationId: requestId,
      commandType: "demo_session.create",
      targetId: "current_session",
      resultingVersion: 1,
      idempotencyStatus: "created",
      committedAt,
    });

    response.cookies.set(
      sessionCookieName,
      signSessionReference(
        createdSession.sessionId,
        environment.APP_ENV,
        environment.SESSION_SIGNING_SECRET,
      ),
      sessionCookieOptions(environment.APP_ENV, createdSession.expiresAt),
    );

    logger.info("session_created", {
      requestId,
      operation: "session.create",
      environment: environment.APP_ENV,
      status: "created",
      principalId: createdSession.principal.id,
    });

    return response;
  } catch (error) {
    const applicationError = toApplicationError(error);

    logger.warn("session_rejected", {
      requestId,
      operation: "session.create",
      status: "rejected",
      errorCode: applicationError.code,
    });

    return errorResponse(applicationError, requestId);
  }
}
