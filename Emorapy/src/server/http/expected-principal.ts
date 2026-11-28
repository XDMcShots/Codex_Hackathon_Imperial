import type { NextRequest } from "next/server";
import { z } from "zod";

import { ApplicationError } from "@/shared/contracts/application-error";

export function assertExpectedPrincipal(
  request: NextRequest,
  authenticatedId: string,
) {
  const expected = z
    .uuid()
    .safeParse(request.headers.get("X-Emorapy-Expected-Principal"));
  if (!expected.success) throw new ApplicationError("invalid_request");
  if (expected.data !== authenticatedId)
    throw new ApplicationError("unauthenticated");
}
