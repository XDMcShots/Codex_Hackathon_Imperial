import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";

import { requireCurrentSession } from "@/server/auth/current-principal";
import { sessionCookieName } from "@/server/auth/session-cookie";
import { getCoreEnvironment } from "@/server/config/environment";
import { assertTherapistHandoffSession } from "@/server/domain/therapist-handoff/session-binding";
import { prepareTherapistHandoff } from "@/server/domain/therapist-handoff/therapist-handoff";
import {
  errorResponse,
  privateNoStore,
  queryResponse,
} from "@/server/http/api-envelope";
import { parseAuthenticatedRequest } from "@/server/http/authenticated-route";
import { assertExpectedPrincipal } from "@/server/http/expected-principal";
import { ApplicationError } from "@/shared/contracts/application-error";
import {
  therapistHandoffConsentSchema,
  therapistHandoffSessionHeader,
} from "@/shared/contracts/therapist-handoff";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function assertSameOrigin(request: NextRequest) {
  const origin = request.headers.get("origin");
  const fetchSite = request.headers.get("sec-fetch-site");
  if (
    (!origin && request.method === "POST") ||
    (origin && origin !== new URL(getCoreEnvironment().APP_BASE_URL).origin) ||
    (fetchSite && fetchSite !== "same-origin")
  ) {
    throw new ApplicationError("forbidden");
  }
}

async function requireHandoffSession(request: NextRequest) {
  const session = await requireCurrentSession(
    request.cookies.get(sessionCookieName)?.value,
  );
  assertExpectedPrincipal(request, session.principal.id);
  assertTherapistHandoffSession(
    session,
    request.headers.get(therapistHandoffSessionHeader),
  );
  return session;
}

export async function POST(request: NextRequest) {
  try {
    assertSameOrigin(request);
    const { principal } = await requireHandoffSession(request);
    await parseAuthenticatedRequest(request, therapistHandoffConsentSchema);
    const brief = await prepareTherapistHandoff(principal, request.signal);
    await requireHandoffSession(request);
    return privateNoStore(queryResponse(brief));
  } catch (error) {
    return privateNoStore(errorResponse(error, randomUUID()));
  }
}

export async function HEAD(request: NextRequest) {
  try {
    assertSameOrigin(request);
    await requireHandoffSession(request);
    return privateNoStore(new NextResponse(null, { status: 204 }));
  } catch (error) {
    const { status } = errorResponse(error, randomUUID());
    return privateNoStore(new NextResponse(null, { status }));
  }
}
