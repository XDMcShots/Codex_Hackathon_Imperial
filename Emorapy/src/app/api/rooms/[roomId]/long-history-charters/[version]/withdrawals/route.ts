import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { z } from "zod";

import { sharedLongHistoryWithdrawalRequestSchema } from "@/server/domain/room/shared-long-history-request-schemas";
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
  params: Promise<Readonly<{ roomId: string; version: string }>>;
}>;

export async function POST(request: NextRequest, context: RouteContext) {
  const requestId = randomUUID();
  try {
    const principal = await authenticatedRoutePrincipal(request);
    if (request.headers.has("X-Emorapy-Expected-Principal")) {
      assertExpectedPrincipal(request, principal.id);
    }
    const parsed = z
      .object({
        roomId: z.string().uuid(),
        version: z.coerce.number().int().positive(),
      })
      .strict()
      .safeParse(await context.params);
    if (!parsed.success) throw new ApplicationError("invalid_request");
    const result =
      await getRoomRuntime().longHistoryProductService.withdrawByRoomId(
        principal.id,
        parsed.data.roomId,
        parsed.data.version,
        {
          ...(await parseAuthenticatedRequest(
            request,
            sharedLongHistoryWithdrawalRequestSchema,
          )),
          idempotencyKey: authenticatedIdempotencyKey(request),
        },
      );
    return commandResponse(result.data, result.receipt);
  } catch (error) {
    return errorResponse(error, requestId);
  }
}
