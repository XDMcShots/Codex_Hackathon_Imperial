import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { z } from "zod";

import { roomMessageFutureAiUseWithdrawalRequestSchema } from "@/server/domain/room/room-request-schemas";
import { getRoomRuntime } from "@/server/domain/room/room-runtime";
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
  params: Promise<Readonly<{ roomId: string; messageId: string }>>;
}>;

export async function POST(request: NextRequest, context: RouteContext) {
  const requestId = randomUUID();
  try {
    const principal = await authenticatedRoutePrincipal(request);
    const parsed = z
      .object({ roomId: z.string().uuid(), messageId: z.string().uuid() })
      .strict()
      .safeParse(await context.params);
    if (!parsed.success) throw new ApplicationError("invalid_request");
    const body = await parseAuthenticatedRequest(
      request,
      roomMessageFutureAiUseWithdrawalRequestSchema,
    );
    const result =
      await getRoomRuntime().messageFutureAiUseService.withdrawFutureUseByRoomId(
        principal.id,
        parsed.data.roomId,
        parsed.data.messageId,
        { ...body, idempotencyKey: authenticatedIdempotencyKey(request) },
      );
    return commandResponse(result.withdrawal, result.receipt);
  } catch (error) {
    return errorResponse(error, requestId);
  }
}
