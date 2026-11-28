import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { z } from "zod";

import {
  scheduleAccountAnalytics,
  scheduleProductAnalyticsFailure,
} from "@/server/analytics/analytics-runtime";
import { roomMessageRequestSchema } from "@/server/domain/room/room-request-schemas";
import { getRoomRuntime } from "@/server/domain/room/room-runtime";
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
  params: Promise<Readonly<{ roomId: string }>>;
}>;

export async function POST(request: NextRequest, context: RouteContext) {
  const requestId = randomUUID();
  let analyticsPrincipalId: string | undefined;
  try {
    const principal = await authenticatedRoutePrincipal(request);
    assertExpectedPrincipal(request, principal.id);
    const parsedRoomId = z
      .string()
      .uuid()
      .safeParse((await context.params).roomId);
    if (!parsedRoomId.success) throw new ApplicationError("invalid_request");
    const body = await parseAuthenticatedRequest(
      request,
      roomMessageRequestSchema,
    );
    const runtime = getRoomRuntime();
    const idempotencyKey = authenticatedIdempotencyKey(request);
    analyticsPrincipalId = principal.id;
    let result: Awaited<ReturnType<typeof runtime.service.sendMessageByRoomId>>;
    try {
      result = await runtime.service.sendMessageByRoomId(
        principal.id,
        parsedRoomId.data,
        { ...body, idempotencyKey },
      );
    } catch (error) {
      scheduleProductAnalyticsFailure({
        principalId: analyticsPrincipalId,
        operation: "shared_message_save",
        surface: "shared",
        sourceKey: requestId,
        error,
        capabilityState: "available",
      });
      throw error;
    }
    scheduleAccountAnalytics({
      principalId: principal.id,
      event: "human_message_saved",
      properties: { surface: "shared" },
      occurredAt: result.receipt.committedAt,
      sourceKey: result.receipt.operationId,
      sourceOutcome:
        result.receipt.idempotencyStatus === "replayed"
          ? "replayed"
          : "committed",
    });
    return commandResponse(result.room, result.receipt);
  } catch (error) {
    return errorResponse(error, requestId);
  }
}
