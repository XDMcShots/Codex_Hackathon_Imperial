import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { z } from "zod";

import { getRoomRuntime } from "@/server/domain/room/room-runtime";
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

const stopRequestSchema = z
  .object({
    sourceMessageVersion: z.number().int().positive().safe(),
  })
  .strict();

type RouteContext = Readonly<{
  params: Promise<Readonly<{ roomId: string; messageId: string }>>;
}>;

export async function POST(request: NextRequest, context: RouteContext) {
  const requestId = randomUUID();
  try {
    const principal = await authenticatedRoutePrincipal(request);
    assertExpectedPrincipal(request, principal.id);
    const parsed = z
      .object({ roomId: z.uuid(), messageId: z.uuid() })
      .strict()
      .safeParse(await context.params);
    if (!parsed.success) throw new ApplicationError("invalid_request");

    const body = await parseAuthenticatedRequest(request, stopRequestSchema);
    const runtime = getRoomRuntime();
    const result = await runtime.stopPendingDirectMention({
      actorId: principal.id,
      roomId: parsed.data.roomId.toLowerCase(),
      sourceMessageId: parsed.data.messageId.toLowerCase(),
      sourceMessageVersion: body.sourceMessageVersion,
      idempotencyKey: authenticatedIdempotencyKey(request),
    });

    if (result.status === "stopped" || result.status === "replayed") {
      const room = await runtime.service.getRoomById(
        principal.id,
        parsed.data.roomId.toLowerCase(),
      );
      return privateNoStore(
        commandResponse(
          {
            room,
            stoppedRequest: {
              operationId: result.operationId,
              roomId: result.roomId,
              sourceMessageId: result.sourceMessageId,
              sourceMessageVersion: result.sourceMessageVersion,
            },
          },
          result.receipt,
        ),
      );
    }
    if (result.status === "published" || result.status === "terminal") {
      return privateNoStore(
        queryResponse({
          status: result.status,
          operationId: result.operationId,
          roomId: result.roomId,
          sourceMessageId: result.sourceMessageId,
          sourceMessageVersion: result.sourceMessageVersion,
        }),
      );
    }

    switch (result.status) {
      case "denied":
        throw new ApplicationError("forbidden");
      case "invalid_input":
        throw new ApplicationError("invalid_request");
      case "not_admissible":
      case "not_found":
        throw new ApplicationError("not_found");
      case "conflict":
        throw new ApplicationError("conflict");
      case "unavailable":
        throw new ApplicationError("retryable_failure");
    }
  } catch (error) {
    return privateNoStore(errorResponse(error, requestId));
  }
}
