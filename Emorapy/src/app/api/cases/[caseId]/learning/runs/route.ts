import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { z } from "zod";

import {
  fakeModelFixtureIds,
  type FakeModelFixtureId,
} from "@/server/ai/fake/fake-model-adapter";
import { generatePrivateLearningRequestSchema } from "@/server/domain/memory/private-learning-request-schemas";
import { getPrivateLearningRuntime } from "@/server/domain/memory/private-learning-runtime";
import { commandResponse, errorResponse } from "@/server/http/api-envelope";
import {
  authenticatedIdempotencyKey,
  authenticatedRoutePrincipal,
  parseAuthenticatedRequest,
} from "@/server/http/authenticated-route";
import { assertExpectedPrincipal } from "@/server/http/expected-principal";
import { ApplicationError } from "@/shared/contracts/application-error";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
type RouteContext = Readonly<{
  params: Promise<Readonly<{ caseId: string }>>;
}>;

function requestedFixture(request: NextRequest, appEnvironment: string) {
  const requested = request.headers.get("X-Emorapy-Fake-Outcome");
  if (!requested) return "success" as const;
  if (
    (appEnvironment !== "test" && appEnvironment !== "local") ||
    !fakeModelFixtureIds.includes(requested as FakeModelFixtureId)
  ) {
    throw new ApplicationError("invalid_request");
  }
  return requested as FakeModelFixtureId;
}

export async function POST(request: NextRequest, context: RouteContext) {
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
    const body = await parseAuthenticatedRequest(
      request,
      generatePrivateLearningRequestSchema,
    );
    const runtime = getPrivateLearningRuntime();
    const result = await runtime.service.generate(principal.id, caseId.data, {
      ...body,
      idempotencyKey: authenticatedIdempotencyKey(request),
      fixture: requestedFixture(request, runtime.environment.APP_ENV),
    });
    return commandResponse(result.learning, result.receipt);
  } catch (error) {
    return errorResponse(error, requestId);
  }
}
