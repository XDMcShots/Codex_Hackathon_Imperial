import type { NextRequest } from "next/server";
import type { z } from "zod";
import { z as zod } from "zod";

import { authenticatedRoutePrincipal } from "@/server/http/authenticated-route";
import { parseJsonRequestBody } from "@/server/http/json-request";
import { ApplicationError } from "@/shared/contracts/application-error";

export async function relationshipRoutePrincipal(request: NextRequest) {
  return authenticatedRoutePrincipal(request);
}

export async function parseRelationshipRequest<TSchema extends z.ZodType>(
  request: NextRequest,
  schema: TSchema,
): Promise<z.output<TSchema>> {
  const body = await parseJsonRequestBody(request);
  const result = schema.safeParse(body);

  if (!result.success) {
    throw new ApplicationError("invalid_request");
  }

  return result.data;
}

export function requireIdempotencyKey(request: NextRequest) {
  const value = request.headers.get("Idempotency-Key");

  if (!value) {
    throw new ApplicationError("invalid_request");
  }

  return value;
}

export function parseRelationshipDate(value: string) {
  const parsed = new Date(value);

  if (!Number.isFinite(parsed.getTime())) {
    throw new ApplicationError("invalid_request");
  }

  return parsed;
}

export function parseRelationshipId(value: string) {
  const parsed = zod.string().uuid().safeParse(value);
  if (!parsed.success) throw new ApplicationError("invalid_request");
  return parsed.data;
}
