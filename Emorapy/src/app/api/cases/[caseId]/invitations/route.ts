import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { z } from "zod";

import {
  scheduleAccountAnalytics,
  scheduleProductAnalyticsFailure,
} from "@/server/analytics/analytics-runtime";
import { getInvitationRuntime } from "@/server/domain/invitation/invitation-runtime";
import { sendInvitationRequestSchema } from "@/server/domain/invitation/invitation-request-schemas";
import { commandResponse, errorResponse } from "@/server/http/api-envelope";
import {
  authenticatedIdempotencyKey,
  authenticatedRoutePrincipal,
  parseAuthenticatedRequest,
} from "@/server/http/authenticated-route";
import { ApplicationError } from "@/shared/contracts/application-error";
import { assertExpectedPrincipal } from "@/server/http/expected-principal";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type RouteContext = Readonly<{
  params: Promise<Readonly<{ caseId: string }>>;
}>;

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
      sendInvitationRequestSchema,
    );
    const runtime = getInvitationRuntime();
    const expiresAt = new Date(body.expiresAt);
    const idempotencyKey = authenticatedIdempotencyKey(request);
    analyticsPrincipalId = principal.id;
    let result: Awaited<ReturnType<typeof runtime.service.send>>;
    try {
      result = await runtime.service.send(principal.id, caseId.data, {
        expectedCaseVersion: body.expectedCaseVersion,
        expiresAt,
        idempotencyKey,
      });
    } catch (error) {
      scheduleProductAnalyticsFailure({
        principalId: analyticsPrincipalId,
        operation: "room_invitation_send",
        surface: "shared",
        sourceKey: requestId,
        error,
        capabilityState: "available",
      });
      throw error;
    }
    if (result.invitation.status === "sent") {
      scheduleAccountAnalytics({
        principalId: principal.id,
        event: "room_invitation_sent",
        properties: {},
        occurredAt: result.receipt.committedAt,
        sourceKey: result.receipt.operationId,
        sourceOutcome:
          result.receipt.idempotencyStatus === "replayed"
            ? "replayed"
            : "committed",
      });
    }
    return commandResponse(result.invitation, result.receipt);
  } catch (error) {
    return errorResponse(error, requestId);
  }
}
