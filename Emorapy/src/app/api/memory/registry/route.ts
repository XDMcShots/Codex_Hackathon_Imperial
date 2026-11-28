import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { z } from "zod";

import { readContextRegistryUsing } from "@/server/application/context-registry";
import { getApplicationRuntimeEnvironment } from "@/server/config/application-runtime-environment";
import { parseSharedExactLongHistoryEnvironment } from "@/server/config/shared-exact-long-history-environment";
import { getDatabaseConnection } from "@/server/data/database";
import { errorResponse, queryResponse } from "@/server/http/api-envelope";
import { authenticatedRoutePrincipal } from "@/server/http/authenticated-route";
import { assertExpectedPrincipal } from "@/server/http/expected-principal";
import { ApplicationError } from "@/shared/contracts/application-error";
import { registryCollections } from "@/shared/contracts/context-registry";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const querySchema = z
  .object({
    collection: z.enum(registryCollections),
    cursor: z.string().min(1).max(2048).optional(),
  })
  .strict();

export async function GET(request: NextRequest) {
  let response;
  try {
    const principal = await authenticatedRoutePrincipal(request);
    assertExpectedPrincipal(request, principal.id);
    const entries = [...request.nextUrl.searchParams.entries()];
    if (new Set(entries.map(([name]) => name)).size !== entries.length)
      throw new ApplicationError("invalid_request");
    const parsed = querySchema.safeParse(Object.fromEntries(entries));
    if (!parsed.success) throw new ApplicationError("invalid_request");
    const environment = getApplicationRuntimeEnvironment();
    response = queryResponse(
      await readContextRegistryUsing({
        database: getDatabaseConnection().database,
        fixtureNamespace: environment.DEMO_FIXTURE_NAMESPACE,
        actorUserId: principal.id,
        secret: environment.SESSION_SIGNING_SECRET,
        collection: parsed.data.collection,
        cursor: parsed.data.cursor ?? null,
        longHistoryRuntimeEnabled: parseSharedExactLongHistoryEnvironment(
          process.env,
        ).enabled,
      }),
    );
  } catch (error) {
    response = errorResponse(error, randomUUID());
  }
  response.headers.set("Cache-Control", "private, no-store");
  response.headers.set("Vary", "Cookie, X-Emorapy-Expected-Principal");
  return response;
}
