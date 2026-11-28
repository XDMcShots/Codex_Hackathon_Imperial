import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { z } from "zod";

import {
  scheduleAccountAnalytics,
  scheduleProductAnalyticsFailure,
} from "@/server/analytics/analytics-runtime";
import { getInvitationRuntime } from "@/server/domain/invitation/invitation-runtime";
import { decideInvitationRequestSchema } from "@/server/domain/invitation/invitation-request-schemas";
import { commandResponse, errorResponse } from "@/server/http/api-envelope";
import {
  authenticatedIdempotencyKey,
  authenticatedRoutePrincipal,
  parseAuthenticatedRequest,
} from "@/server/http/authenticated-route";
import { ApplicationError } from "@/shared/contracts/application-error";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type RouteContext = Readonly<{
  params: Promise<Readonly<{ invitationId: string }>>;
}>;

export async function POST(request: NextRequest, context: RouteContext) {
  const requestId = randomUUID();
  let analyticsPrincipalId: string | undefined;
  try {
    const principal = await authenticatedRoutePrincipal(request);
    const invitationId = z
      .string()
      .uuid()
      .safeParse((await context.params).invitationId);
    if (!invitationId.success) throw new ApplicationError("invalid_request");
    const body = await parseAuthenticatedRequest(
      request,
      decideInvitationRequestSchema,
    );
    const runtime = getInvitationRuntime();
    const idempotencyKey = authenticatedIdempotencyKey(request);
    analyticsPrincipalId = principal.id;
    let result: Awaited<ReturnType<typeof runtime.service.decide>>;
    try {
      result = await runtime.service.decide(principal.id, invitationId.data, {
        invitationVersion: body.invitationVersion,
        decision: body.decision,
        roomMode: body.roomMode,
        idempotencyKey,
      });
    } catch (error) {
      if (body.decision === "join") {
        scheduleProductAnalyticsFailure({
          principalId: analyticsPrincipalId,
          operation: "room_invitation_accept",
          surface: "shared",
          sourceKey: requestId,
          error,
          capabilityState: "available",
        });
      }
      throw error;
    }
    if (body.decision === "join" && result.invitation.status === "joined") {
      scheduleAccountAnalytics({
        principalId: principal.id,
        event: "room_invitation_accepted",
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
