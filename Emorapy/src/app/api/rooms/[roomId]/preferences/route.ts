import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { z } from "zod";

import { getRoomRuntime } from "@/server/domain/room/room-runtime";
import { errorResponse, queryResponse } from "@/server/http/api-envelope";
import {
  authenticatedRoutePrincipal,
  parseAuthenticatedRequest,
} from "@/server/http/authenticated-route";
import { assertExpectedPrincipal } from "@/server/http/expected-principal";
import { ApplicationError } from "@/shared/contracts/application-error";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const inputSchema = z
  .object({
    archived: z.boolean(),
    expectedVersion: z.number().int().nonnegative(),
  })
  .strict();

type RouteContext = Readonly<{
  params: Promise<Readonly<{ roomId: string }>>;
}>;

export async function PATCH(request: NextRequest, context: RouteContext) {
  const requestId = randomUUID();
  try {
    const principal = await authenticatedRoutePrincipal(request);
    if (request.headers.has("X-Emorapy-Expected-Principal")) {
      assertExpectedPrincipal(request, principal.id);
    }
    const roomId = z
      .string()
      .uuid()
      .safeParse((await context.params).roomId);
    if (!roomId.success) throw new ApplicationError("invalid_request");
    const body = await parseAuthenticatedRequest(request, inputSchema);
    return queryResponse(
      await getRoomRuntime().preferenceService.setArchived(
        principal.id,
        roomId.data,
        body,
      ),
    );
  } catch (error) {
    return errorResponse(error, requestId);
  }
}
