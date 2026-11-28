import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";

import { getPrivateConversationRuntime } from "@/server/domain/private/private-conversation-runtime";
import { privateThreadLifecycleTransitionRequestSchema } from "@/server/domain/private/private-conversation-request-schemas";
import { commandResponse, errorResponse } from "@/server/http/api-envelope";
import { parseJsonRequestBody } from "@/server/http/json-request";
import { assertExpectedPrincipal } from "@/server/http/expected-principal";
import {
  authenticatedIdempotencyKey,
  authenticatedRoutePrincipal,
} from "@/server/http/authenticated-route";
import { ApplicationError } from "@/shared/contracts/application-error";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type RouteContext = Readonly<{
  params: Promise<Readonly<{ threadId: string }>>;
}>;

export async function POST(request: NextRequest, context: RouteContext) {
  const requestId = randomUUID();

  try {
    const principal = await authenticatedRoutePrincipal(request);
    if (request.headers.has("X-Emorapy-Expected-Principal")) {
      assertExpectedPrincipal(request, principal.id);
    }
    const idempotencyKey = authenticatedIdempotencyKey(request);
    const { threadId } = await context.params;
    const input = privateThreadLifecycleTransitionRequestSchema.safeParse(
      await parseJsonRequestBody(request),
    );
    if (!input.success) throw new ApplicationError("invalid_request");
    const result =
      await getPrivateConversationRuntime().service.archiveConversation(
        principal.id,
        threadId,
        input.data,
        idempotencyKey,
      );
    return commandResponse(result.thread, result.receipt);
  } catch (error) {
    return errorResponse(error, requestId);
  }
}
