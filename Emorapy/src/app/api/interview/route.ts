import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { getApplicationRuntimeEnvironment } from "@/server/config/application-runtime-environment";
import { getDatabaseConnection } from "@/server/data/database";
import { createInterviewHarness } from "@/server/domain/private/interview/personal-interview-harness";
import {
  interviewSyntheticFetch,
  localInterviewEnabled,
} from "@/server/domain/private/interview/personal-interview-policy";
import { createInterviewService } from "@/server/domain/private/interview/personal-interview-service";
import {
  errorResponse,
  privateNoStore,
  queryResponse,
} from "@/server/http/api-envelope";
import {
  authenticatedRouteSession,
  parseAuthenticatedRequest,
} from "@/server/http/authenticated-route";
import { assertExpectedPrincipal } from "@/server/http/expected-principal";
import { ApplicationError } from "@/shared/contracts/application-error";
import { interviewCommandSchema } from "@/shared/contracts/personal-interview";

export const runtime = "nodejs";

let service: ReturnType<typeof createInterviewService> | undefined;

export async function POST(request: NextRequest) {
  try {
    if (!localInterviewEnabled()) throw new ApplicationError("not_found");
    const origin = request.headers.get("origin");
    if (
      (origin && origin !== request.nextUrl.origin) ||
      request.headers.get("sec-fetch-site") === "cross-site"
    ) {
      throw new ApplicationError("forbidden");
    }

    const session = await authenticatedRouteSession(request);
    assertExpectedPrincipal(request, session.principal.id);
    if (
      !session.principal.fictional ||
      session.principal.authProvider !== "demo"
    ) {
      throw new ApplicationError("not_found");
    }

    const input = await parseAuthenticatedRequest(
      request,
      interviewCommandSchema,
    );
    if (!service) {
      const fetch = Reflect.get(globalThis, interviewSyntheticFetch) as unknown;
      if (typeof fetch !== "function")
        throw new ApplicationError("model_unavailable");
      const runTurn = createInterviewHarness({
        database: getDatabaseConnection().database,
        fixtureNamespace:
          getApplicationRuntimeEnvironment().DEMO_FIXTURE_NAMESPACE,
        environment: process.env,
        fetch: fetch as typeof globalThis.fetch,
      });
      service = createInterviewService({ runTurn });
    }
    return privateNoStore(queryResponse(await service(session, input)));
  } catch (error) {
    return privateNoStore(errorResponse(error, randomUUID()));
  }
}
