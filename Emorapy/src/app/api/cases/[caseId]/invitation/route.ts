import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { z } from "zod";

import { getInvitationRuntime } from "@/server/domain/invitation/invitation-runtime";
import { errorResponse, queryResponse } from "@/server/http/api-envelope";
import { authenticatedRoutePrincipal } from "@/server/http/authenticated-route";
import { ApplicationError } from "@/shared/contracts/application-error";
import { assertExpectedPrincipal } from "@/server/http/expected-principal";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type RouteContext = Readonly<{
  params: Promise<Readonly<{ caseId: string }>>;
}>;

export async function GET(request: NextRequest, context: RouteContext) {
  const requestId = randomUUID();
  try {
    const principal = await authenticatedRoutePrincipal(request);
    if (request.headers.has("X-Emorapy-Expected-Principal")) {
      assertExpectedPrincipal(request, principal.id);
    }
    const result = z
      .string()
      .uuid()
      .safeParse((await context.params).caseId);
    if (!result.success) throw new ApplicationError("invalid_request");
    return queryResponse(
      await getInvitationRuntime().service.getForOwner(
        principal.id,
        result.data,
      ),
    );
  } catch (error) {
    return errorResponse(error, requestId);
  }
}
