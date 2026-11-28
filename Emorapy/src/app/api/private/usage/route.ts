import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";

import { getAccountUsageDisplayRuntime } from "@/server/usage-metering/account-display-runtime";
import { authenticatedRoutePrincipal } from "@/server/http/authenticated-route";
import { assertExpectedPrincipal } from "@/server/http/expected-principal";
import {
  errorResponse,
  privateNoStore,
  queryResponse,
} from "@/server/http/api-envelope";
import { ApplicationError } from "@/shared/contracts/application-error";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function requestedPool(request: NextRequest): "private" | "shared" {
  const searchParams = request.nextUrl.searchParams;
  const values = searchParams.getAll("pool");

  if (
    searchParams.size !== values.length ||
    values.length > 1 ||
    (values.length === 1 && values[0] !== "private" && values[0] !== "shared")
  ) {
    throw new ApplicationError("invalid_request");
  }

  return values[0] === "shared" ? "shared" : "private";
}

export async function GET(request: NextRequest) {
  const requestId = randomUUID();

  try {
    const principal = await authenticatedRoutePrincipal(request);
    if (request.headers.has("X-Emorapy-Expected-Principal")) {
      assertExpectedPrincipal(request, principal.id);
    }

    const kind = requestedPool(request);
    const result = await getAccountUsageDisplayRuntime().read(
      principal.id,
      kind,
    );
    return privateNoStore(queryResponse(result));
  } catch (error) {
    return privateNoStore(errorResponse(error, requestId));
  }
}
