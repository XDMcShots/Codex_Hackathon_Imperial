import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";

import { getPrivateConversationRuntime } from "@/server/domain/private/private-conversation-runtime";
import {
  privateThreadListQuerySchema,
  startPrivateConversationRequestSchema,
} from "@/server/domain/private/private-conversation-request-schemas";
import {
  commandResponse,
  errorResponse,
  queryResponse,
} from "@/server/http/api-envelope";
import { parseOptionalJsonRequestBody } from "@/server/http/json-request";
import { assertExpectedPrincipal } from "@/server/http/expected-principal";
import {
  authenticatedIdempotencyKey,
  authenticatedRoutePrincipal,
} from "@/server/http/authenticated-route";
import { ApplicationError } from "@/shared/contracts/application-error";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  const requestId = randomUUID();

  try {
    const principal = await authenticatedRoutePrincipal(request);
    if (request.headers.has("X-Emorapy-Expected-Principal")) {
      assertExpectedPrincipal(request, principal.id);
    }
    const allowed = new Set(["status", "cursor"]);
    if (
      [...request.nextUrl.searchParams.keys()].some(
        (key) => !allowed.has(key),
      ) ||
      request.nextUrl.searchParams.getAll("status").length > 1 ||
      request.nextUrl.searchParams.getAll("cursor").length > 1
    ) {
      throw new ApplicationError("invalid_request");
    }
    const query = privateThreadListQuerySchema.safeParse({
      status: request.nextUrl.searchParams.get("status") ?? undefined,
      cursor: request.nextUrl.searchParams.get("cursor") ?? undefined,
    });
    if (!query.success) throw new ApplicationError("invalid_request");
    const result =
      await getPrivateConversationRuntime().service.listThreadPages(
        principal.id,
        query.data.status,
        query.data.cursor,
      );
    return queryResponse(result);
  } catch (error) {
    return errorResponse(error, requestId);
  }
}

export async function POST(request: NextRequest) {
  const requestId = randomUUID();

  try {
    const principal = await authenticatedRoutePrincipal(request);
    if (request.headers.has("X-Emorapy-Expected-Principal")) {
      assertExpectedPrincipal(request, principal.id);
    }
    const idempotencyKey = authenticatedIdempotencyKey(request);
    const service = getPrivateConversationRuntime().service;
    const body = await parseOptionalJsonRequestBody(request);
    if (body !== null) {
      const input = startPrivateConversationRequestSchema.safeParse(body);
      if (!input.success) throw new ApplicationError("invalid_request");
      const result = await service.startNewConversation(
        principal.id,
        input.data,
        idempotencyKey,
      );
      return commandResponse(result.thread, result.receipt);
    }

    const existing = await service.getDailyThread(principal.id);
    const thread =
      existing ?? (await service.getOrCreateDailyThread(principal.id));

    return commandResponse(thread, {
      operationId: thread.id,
      commandType: "private_thread.create",
      targetId: thread.id,
      resultingVersion: thread.version,
      idempotencyStatus: existing ? "replayed" : "created",
      committedAt: new Date().toISOString(),
    });
  } catch (error) {
    return errorResponse(error, requestId);
  }
}
