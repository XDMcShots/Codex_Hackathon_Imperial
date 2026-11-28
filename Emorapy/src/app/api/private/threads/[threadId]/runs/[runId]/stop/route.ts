import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { z } from "zod";

import { getPrivateConversationRuntime } from "@/server/domain/private/private-conversation-runtime";
import {
  commandResponse,
  errorResponse,
  privateNoStore,
  queryResponse,
} from "@/server/http/api-envelope";
import {
  authenticatedIdempotencyKey,
  authenticatedRoutePrincipal,
  parseAuthenticatedRequest,
} from "@/server/http/authenticated-route";
import { assertExpectedPrincipal } from "@/server/http/expected-principal";
import { ApplicationError } from "@/shared/contracts/application-error";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const stopRequestSchema = z.object({ sourceMessageId: z.uuid() }).strict();

type RouteContext = Readonly<{
  params: Promise<Readonly<{ threadId: string; runId: string }>>;
}>;

export async function POST(request: NextRequest, context: RouteContext) {
  const requestId = randomUUID();

  try {
    const principal = await authenticatedRoutePrincipal(request);
    if (request.headers.has("X-Emorapy-Expected-Principal")) {
      assertExpectedPrincipal(request, principal.id);
    }
    const { threadId, runId } = await context.params;
    const body = await parseAuthenticatedRequest(request, stopRequestSchema);
    const idempotencyKey = authenticatedIdempotencyKey(request);
    const runtime = getPrivateConversationRuntime();
    if (typeof runtime.stopPrivateConversationRun !== "function") {
      throw new ApplicationError("forbidden");
    }

    const result = await runtime.stopPrivateConversationRun({
      principalId: principal.id,
      threadId,
      operationId: runId,
      sourceMessageId: body.sourceMessageId,
      idempotencyKey,
    });

    if (result.status === "stopped" || result.status === "replayed") {
      const thread = await runtime.service.getThreadPage(
        principal.id,
        threadId,
      );
      return privateNoStore(
        commandResponse(
          { thread, stoppedRun: result.stoppedRun },
          result.receipt,
        ),
      );
    }
    if (result.status === "published") {
      return privateNoStore(
        queryResponse({
          status: result.status,
          threadId: result.threadId,
          runId: result.runId,
          sourceMessageId: result.sourceMessageId,
          outputMessageId: result.outputMessageId,
        }),
      );
    }

    switch (result.status) {
      case "denied":
        throw new ApplicationError("forbidden");
      case "invalid_input":
        throw new ApplicationError("invalid_request");
      case "not_admissible":
        throw new ApplicationError("not_found");
      case "conflict":
        throw new ApplicationError("conflict");
      case "authority_changed":
        throw new ApplicationError("stale_version");
      case "operation_registered":
        throw new ApplicationError("invalid_transition");
      case "unavailable":
        throw new ApplicationError("retryable_failure");
    }
  } catch (error) {
    return privateNoStore(errorResponse(error, requestId));
  }
}
