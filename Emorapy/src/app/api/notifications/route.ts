import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";

import { getInvitationRuntime } from "@/server/domain/invitation/invitation-runtime";
import { errorResponse, queryResponse } from "@/server/http/api-envelope";
import { authenticatedRoutePrincipal } from "@/server/http/authenticated-route";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  const requestId = randomUUID();
  try {
    const principal = await authenticatedRoutePrincipal(request);
    return queryResponse(
      await getInvitationRuntime().service.listNotifications(principal.id),
    );
  } catch (error) {
    return errorResponse(error, requestId);
  }
}
