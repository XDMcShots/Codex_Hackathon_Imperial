import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { z } from "zod";

import {
  fakeModelFixtureIds,
  type FakeModelFixtureId,
} from "@/server/ai/fake/fake-model-adapter";
import { generateContextCapsuleRequestSchema } from "@/server/domain/consent/context-capsule-request-schemas";
import { getContextCapsuleRuntime } from "@/server/domain/consent/context-capsule-runtime";
import { commandResponse, errorResponse } from "@/server/http/api-envelope";
import {
  authenticatedIdempotencyKey,
  authenticatedRoutePrincipal,
  parseAuthenticatedRequest,
} from "@/server/http/authenticated-route";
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
    const caseId = z
      .string()
      .uuid()
      .safeParse((await context.params).caseId);
    if (!caseId.success) throw new ApplicationError("invalid_request");
    const body = await parseAuthenticatedRequest(
      request,
      generateContextCapsuleRequestSchema,
    );
    const runtime = getContextCapsuleRuntime();
    const result = await runtime.service.generate(principal.id, caseId.data, {
      ...body,
      idempotencyKey: authenticatedIdempotencyKey(request),
      fixture: requestedFixture(request, runtime.environment.APP_ENV),
    });
    return commandResponse(result.review, result.receipt);
  } catch (error) {
    return errorResponse(error, requestId);
  }
}
