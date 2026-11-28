import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";

import { getPrivateConversationRuntime } from "@/server/domain/private/private-conversation-runtime";
import { privateReadPageQuerySchema } from "@/server/domain/private/private-conversation-request-schemas";
import { errorResponse, queryResponse } from "@/server/http/api-envelope";
import { authenticatedRoutePrincipal } from "@/server/http/authenticated-route";
import { assertExpectedPrincipal } from "@/server/http/expected-principal";
import { ApplicationError } from "@/shared/contracts/application-error";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type RouteContext = Readonly<{
  params: Promise<Readonly<{ threadId: string }>>;
}>;

export async function GET(request: NextRequest, context: RouteContext) {
  const requestId = randomUUID();

  try {
    const principal = await authenticatedRoutePrincipal(request);
    if (request.headers.has("X-Emorapy-Expected-Principal")) {
      assertExpectedPrincipal(request, principal.id);
    }
    const { threadId } = await context.params;
    if (
      [...request.nextUrl.searchParams.keys()].some(
        (key) => key !== "cursor",
      ) ||
      request.nextUrl.searchParams.getAll("cursor").length > 1
    ) {
      throw new ApplicationError("invalid_request");
    }
    const query = privateReadPageQuerySchema.safeParse({
      cursor: request.nextUrl.searchParams.get("cursor") ?? undefined,
    });
    if (!query.success) throw new ApplicationError("invalid_request");
    const thread = await getPrivateConversationRuntime().service.getThreadPage(
      principal.id,
      threadId,
      query.data.cursor,
    );
    return queryResponse(thread);
  } catch (error) {
    return errorResponse(error, requestId);
  }
}
