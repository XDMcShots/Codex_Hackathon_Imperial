import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { z } from "zod";

import { updatePrivateCaseRequestSchema } from "@/server/domain/case/private-case-request-schemas";
import { getPrivateCaseRuntime } from "@/server/domain/case/private-case-runtime";
import {
  commandResponse,
  errorResponse,
  queryResponse,
} from "@/server/http/api-envelope";
import {
  authenticatedRoutePrincipal,
  parseAuthenticatedRequest,
} from "@/server/http/authenticated-route";
import { ApplicationError } from "@/shared/contracts/application-error";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type RouteContext = Readonly<{
  params: Promise<Readonly<{ caseId: string }>>;
}>;

const caseIdSchema = z.string().uuid();

async function routeCaseId(context: RouteContext) {
  const result = caseIdSchema.safeParse((await context.params).caseId);

  if (!result.success) {
    throw new ApplicationError("invalid_request");
  }

  return result.data;
}

export async function GET(request: NextRequest, context: RouteContext) {
  const requestId = randomUUID();

  try {
    const principal = await authenticatedRoutePrincipal(request);
    const caseId = await routeCaseId(context);
    const privateCase = await getPrivateCaseRuntime().service.getCase(
      principal.id,
      caseId,
    );
    return queryResponse(privateCase);
  } catch (error) {
    return errorResponse(error, requestId);
  }
}

export async function PATCH(request: NextRequest, context: RouteContext) {
  const requestId = randomUUID();

  try {
    const principal = await authenticatedRoutePrincipal(request);
    const caseId = await routeCaseId(context);
    const body = await parseAuthenticatedRequest(
      request,
      updatePrivateCaseRequestSchema,
    );
    const result = await getPrivateCaseRuntime().service.updatePreparation(
      principal.id,
      caseId,
      body,
    );
    return commandResponse(result.case, result.receipt);
  } catch (error) {
    return errorResponse(error, requestId);
  }
}
