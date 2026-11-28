import type { NextRequest } from "next/server";
import type { z } from "zod";

import {
  requireCurrentPrincipal,
  requireCurrentSession,
} from "@/server/auth/current-principal";
import { sessionCookieName } from "@/server/auth/session-cookie";
import { getRuntimeBudgetEnvironment } from "@/server/config/runtime-budget-environment";
import { getDatabaseConnection } from "@/server/data/database";
import { parseJsonRequestBody } from "@/server/http/json-request";
import { admitAuthenticatedApiRequest } from "@/server/runtime-budget/api-admission";
import { ApplicationError } from "@/shared/contracts/application-error";

export async function authenticatedRoutePrincipal(request: NextRequest) {
  const principal = await requireCurrentPrincipal(
    request.cookies.get(sessionCookieName)?.value,
  );
  await admitAuthenticatedApiRequest({
    database: getDatabaseConnection().database,
    environment: getRuntimeBudgetEnvironment(),
    actorId: principal.id,
  });
  return principal;
}

export async function authenticatedRouteSession(request: NextRequest) {
  const session = await requireCurrentSession(
    request.cookies.get(sessionCookieName)?.value,
  );
  await admitAuthenticatedApiRequest({
    database: getDatabaseConnection().database,
    environment: getRuntimeBudgetEnvironment(),
    actorId: session.principal.id,
  });
  return session;
}

export async function parseAuthenticatedRequest<TSchema extends z.ZodType>(
  request: NextRequest,
  schema: TSchema,
): Promise<z.output<TSchema>> {
  const result = schema.safeParse(await parseJsonRequestBody(request));

  if (!result.success) {
    throw new ApplicationError("invalid_request");
  }

  return result.data;
}

export function authenticatedIdempotencyKey(request: NextRequest) {
  const value = request.headers.get("Idempotency-Key");

  if (!value || !/^[A-Za-z0-9_-]{8,128}$/.test(value)) {
    throw new ApplicationError("invalid_request");
  }

  return value;
}
