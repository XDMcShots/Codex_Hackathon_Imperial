import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { z } from "zod";

import {
  fakeModelFixtureIds,
  type FakeModelFixtureId,
} from "@/server/ai/fake/fake-model-adapter";
import {
  scheduleAccountAnalytics,
  scheduleProductAnalyticsFailure,
} from "@/server/analytics/analytics-runtime";
import { getRoomRuntime } from "@/server/domain/room/room-runtime";
import { roomGuideInterventionRequestSchema } from "@/server/domain/room/room-request-schemas";
import { commandResponse, errorResponse } from "@/server/http/api-envelope";
import { assertExpectedPrincipal } from "@/server/http/expected-principal";
import {
  authenticatedIdempotencyKey,
  authenticatedRoutePrincipal,
  parseAuthenticatedRequest,
} from "@/server/http/authenticated-route";
import { ApplicationError } from "@/shared/contracts/application-error";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type RouteContext = Readonly<{
  params: Promise<Readonly<{ caseId: string }>>;
}>;

function requestedFixture(request: NextRequest, appEnvironment: string) {
  const requested = request.headers.get("X-Emorapy-Fake-Outcome");
  if (!requested) return "success" as const;
  if (
    (appEnvironment !== "test" && appEnvironment !== "local") ||
    !fakeModelFixtureIds.includes(requested as FakeModelFixtureId)
  ) {
    throw new ApplicationError("invalid_request");
  }
  return requested as FakeModelFixtureId;
}

export async function POST(request: NextRequest, context: RouteContext) {
  const requestId = randomUUID();
  let analyticsPrincipalId: string | undefined;
  try {
    const principal = await authenticatedRoutePrincipal(request);
    if (request.headers.has("X-Emorapy-Expected-Principal")) {
      assertExpectedPrincipal(request, principal.id);
    }
    const caseId = z
      .string()
      .uuid()
      .safeParse((await context.params).caseId);
    if (!caseId.success) throw new ApplicationError("invalid_request");
    const body = await parseAuthenticatedRequest(
      request,
      roomGuideInterventionRequestSchema,
    );
    const roomRuntime = getRoomRuntime();
    const idempotencyKey = authenticatedIdempotencyKey(request);
    const fixture = requestedFixture(request, roomRuntime.environment.APP_ENV);
    analyticsPrincipalId = principal.id;
    let result: Awaited<
      ReturnType<typeof roomRuntime.sharedGuideInterventionService.request>
    >;
    try {
      result = await roomRuntime.sharedGuideInterventionService.request(
        principal.id,
        caseId.data,
        { ...body, idempotencyKey, fixture },
      );
    } catch (error) {
      scheduleProductAnalyticsFailure({
        principalId: analyticsPrincipalId,
        operation: "shared_ai_run",
        surface: "shared",
        sourceKey: requestId,
        error,
        capabilityState: "available",
      });
      throw error;
    }
    if (result?.result.message.status === "saved") {
      scheduleAccountAnalytics({
        principalId: principal.id,
        event: "ai_reply_published",
        properties: {
          surface: "shared",
          latencyBucket: "unknown",
          capabilityState: "available",
        },
        occurredAt: result.receipt.committedAt,
        sourceKey: result.receipt.operationId,
        sourceOutcome:
          result.receipt.idempotencyStatus === "replayed"
            ? "replayed"
            : "committed",
      });
    }
    return result
      ? commandResponse(result.result, result.receipt)
      : new Response(null, { status: 204 });
  } catch (error) {
    return errorResponse(error, requestId);
  }
}
