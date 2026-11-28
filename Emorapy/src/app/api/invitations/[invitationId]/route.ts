import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { z } from "zod";

import { getInvitationRuntime } from "@/server/domain/invitation/invitation-runtime";
import { errorResponse, queryResponse } from "@/server/http/api-envelope";
import { authenticatedRoutePrincipal } from "@/server/http/authenticated-route";
import { ApplicationError } from "@/shared/contracts/application-error";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type RouteContext = Readonly<{
  params: Promise<Readonly<{ invitationId: string }>>;
}>;

export async function GET(request: NextRequest, context: RouteContext) {
  const requestId = randomUUID();
  try {
    const principal = await authenticatedRoutePrincipal(request);
    const result = z
      .string()
      .uuid()
      .safeParse((await context.params).invitationId);
    if (!result.success) throw new ApplicationError("invalid_request");
    return queryResponse(
      await getInvitationRuntime().service.getForRecipient(
        principal.id,
        result.data,
      ),
    );
  } catch (error) {
    return errorResponse(error, requestId);
  }
}
