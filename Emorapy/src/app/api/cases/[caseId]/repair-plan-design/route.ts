import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { z } from "zod";

import { getRoomRuntime } from "@/server/domain/room/room-runtime";
import { errorResponse, queryResponse } from "@/server/http/api-envelope";
import { assertExpectedPrincipal } from "@/server/http/expected-principal";
import { authenticatedRoutePrincipal } from "@/server/http/authenticated-route";
import { ApplicationError } from "@/shared/contracts/application-error";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
type RouteContext = Readonly<{ params: Promise<Readonly<{ caseId: string }>> }>;

export async function GET(request: NextRequest, context: RouteContext) {
  const requestId = randomUUID();
  try {
    const principal = await authenticatedRoutePrincipal(request);
    if (request.headers.has("X-Emorapy-Expected-Principal")) {
      assertExpectedPrincipal(request, principal.id);
    }
    const caseId = z
      .string()
      .uuid()
      .safeParse((await context.params).caseId);
    if (!caseId.success) throw new ApplicationError("invalid_request");
    return queryResponse(
      await getRoomRuntime().repairPlanDesignService.read(
        principal.id,
        caseId.data,
      ),
    );
  } catch (error) {
    return errorResponse(error, requestId);
  }
}
