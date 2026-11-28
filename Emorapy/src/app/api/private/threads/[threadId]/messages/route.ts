import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";

import {
  scheduleAccountAnalytics,
  scheduleProductAnalyticsFailure,
} from "@/server/analytics/analytics-runtime";
import { appendPrivateMessageRequestSchema } from "@/server/domain/private/private-conversation-request-schemas";
import { getPrivateConversationRuntime } from "@/server/domain/private/private-conversation-runtime";
import { commandResponse, errorResponse } from "@/server/http/api-envelope";
import { assertExpectedPrincipal } from "@/server/http/expected-principal";
import {
  authenticatedRoutePrincipal,
  parseAuthenticatedRequest,
} from "@/server/http/authenticated-route";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type RouteContext = Readonly<{
  params: Promise<Readonly<{ threadId: string }>>;
}>;

export async function POST(request: NextRequest, context: RouteContext) {
  const requestId = randomUUID();
  let analyticsPrincipalId: string | undefined;

  try {
    const principal = await authenticatedRoutePrincipal(request);
    if (request.headers.has("X-Emorapy-Expected-Principal")) {
      assertExpectedPrincipal(request, principal.id);
    }
    const { threadId } = await context.params;
    const body = await parseAuthenticatedRequest(
      request,
      appendPrivateMessageRequestSchema,
    );
    const runtime = getPrivateConversationRuntime();
    analyticsPrincipalId = principal.id;
    let result: Awaited<ReturnType<typeof runtime.service.appendHumanMessage>>;
    try {
      result = await runtime.service.appendHumanMessage(
        principal.id,
        threadId,
        body,
      );
    } catch (error) {
      scheduleProductAnalyticsFailure({
        principalId: analyticsPrincipalId,
        operation: "private_message_save",
        surface: "private",
        sourceKey: requestId,
        error,
        capabilityState: "available",
      });
      throw error;
    }

    const savedMessage = result.thread.messages.find(
      (message) => message.id === result.messageId,
    );
    if (savedMessage) {
      scheduleAccountAnalytics({
        principalId: principal.id,
        event: "human_message_saved",
        properties: { surface: "private" },
        occurredAt: savedMessage.createdAt,
        sourceKey: result.messageId,
        sourceOutcome:
          result.idempotencyStatus === "replayed" ? "replayed" : "committed",
      });
    }

    return commandResponse(
      { thread: result.thread, messageId: result.messageId },
      {
        operationId: result.messageId,
        commandType: "private_message.create",
        targetId: result.messageId,
        resultingVersion: result.thread.version,
        idempotencyStatus: result.idempotencyStatus,
        committedAt: new Date().toISOString(),
      },
    );
  } catch (error) {
    return errorResponse(error, requestId);
  }
}
