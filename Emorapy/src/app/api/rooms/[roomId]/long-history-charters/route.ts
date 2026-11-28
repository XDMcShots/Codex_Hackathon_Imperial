import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { z } from "zod";

import { sharedLongHistoryProposalRequestSchema } from "@/server/domain/room/shared-long-history-request-schemas";
import { getRoomRuntime } from "@/server/domain/room/room-runtime";
import {
  commandResponse,
  errorResponse,
  queryResponse,
} from "@/server/http/api-envelope";
import { assertExpectedPrincipal } from "@/server/http/expected-principal";
import {
  authenticatedIdempotencyKey,
  authenticatedRoutePrincipal,
  parseAuthenticatedRequest,
} from "@/server/http/authenticated-route";
import { ApplicationError } from "@/shared/contracts/application-error";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type RouteContext = Readonly<{ params: Promise<Readonly<{ roomId: string }>> }>;

async function roomIdUsing(context: RouteContext) {
  const parsed = z
    .string()
    .uuid()
    .safeParse((await context.params).roomId);
  if (!parsed.success) throw new ApplicationError("invalid_request");
  return parsed.data;
}

export async function GET(request: NextRequest, context: RouteContext) {
  const requestId = randomUUID();
  try {
    const principal = await authenticatedRoutePrincipal(request);
    if (request.headers.has("X-Emorapy-Expected-Principal")) {
      assertExpectedPrincipal(request, principal.id);
    }
    return queryResponse(
      await getRoomRuntime().longHistoryProductService.getCurrentByRoomId(
        principal.id,
        await roomIdUsing(context),
      ),
    );
  } catch (error) {
    return errorResponse(error, requestId);
  }
}

export async function POST(request: NextRequest, context: RouteContext) {
  const requestId = randomUUID();
  try {
    const principal = await authenticatedRoutePrincipal(request);
    if (request.headers.has("X-Emorapy-Expected-Principal")) {
      assertExpectedPrincipal(request, principal.id);
    }
    const result =
      await getRoomRuntime().longHistoryProductService.proposeByRoomId(
        principal.id,
        await roomIdUsing(context),
        {
          ...(await parseAuthenticatedRequest(
            request,
            sharedLongHistoryProposalRequestSchema,
          )),
          idempotencyKey: authenticatedIdempotencyKey(request),
        },
      );
    return commandResponse(result.data, result.receipt);
  } catch (error) {
    return errorResponse(error, requestId);
  }
}
