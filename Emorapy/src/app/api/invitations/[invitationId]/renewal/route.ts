import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { z } from "zod";

import { getInvitationRuntime } from "@/server/domain/invitation/invitation-runtime";
import { renewInvitationRequestSchema } from "@/server/domain/invitation/invitation-request-schemas";
import { commandResponse, errorResponse } from "@/server/http/api-envelope";
import {
  authenticatedIdempotencyKey,
  authenticatedRoutePrincipal,
  parseAuthenticatedRequest,
} from "@/server/http/authenticated-route";
import { ApplicationError } from "@/shared/contracts/application-error";
import { assertExpectedPrincipal } from "@/server/http/expected-principal";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type RouteContext = Readonly<{
  params: Promise<Readonly<{ invitationId: string }>>;
}>;

export async function POST(request: NextRequest, context: RouteContext) {
  const requestId = randomUUID();
  try {
    const principal = await authenticatedRoutePrincipal(request);
    if (request.headers.has("X-Emorapy-Expected-Principal")) {
      assertExpectedPrincipal(request, principal.id);
    }
    const invitationId = z
      .string()
      .uuid()
      .safeParse((await context.params).invitationId);
    if (!invitationId.success) throw new ApplicationError("invalid_request");
    const body = await parseAuthenticatedRequest(
      request,
      renewInvitationRequestSchema,
    );
    const result = await getInvitationRuntime().service.renew(
      principal.id,
      invitationId.data,
      {
        expectedVersion: body.expectedVersion,
        expiresAt: new Date(body.expiresAt),
        idempotencyKey: authenticatedIdempotencyKey(request),
      },
    );
    return commandResponse(result.invitation, result.receipt);
  } catch (error) {
    return errorResponse(error, requestId);
  }
}
