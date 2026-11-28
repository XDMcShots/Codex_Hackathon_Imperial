import { clerkMiddleware, type ClerkMiddlewareAuth } from "@clerk/nextjs/server";
import { NextRequest, NextResponse, type NextFetchEvent } from "next/server";

import {
  avatarPreviewPath,
  avatarTokenPath,
} from "@/features/avatar-playback/demo-fixture";
import {
  avatarDevAccess,
  avatarDevDenied,
  avatarNoStore,
} from "@/features/avatar-playback/dev-access";
import {
  canUseHomepageMia,
  homepageMiaSessionPath,
} from "@/features/mental-support/homepage-mia-access";
import {
  canDictatePrivateDraft,
  localPrivateDictationConfigured,
} from "@/features/private-conversation/private-dictation-access";
import { isJudgeAccessAuthorized } from "@/server/auth/judge-access-gate";
import { sessionCookieName } from "@/server/auth/session-cookie";
import { parseAuthEnvironment } from "@/server/config/auth-environment";
import { parseCoreEnvironment } from "@/server/config/environment";
import { parseJudgeAccessEnvironment } from "@/server/config/judge-access-environment";
import { errorResponse } from "@/server/http/api-envelope";
import { ApplicationError } from "@/shared/contracts/application-error";
import { schedulePublicDocumentRequest } from "@/server/analytics/server-request-analytics";

const publicOperationalPaths = new Set(["/api/health", "/api/ready"]);
const publicPathPrefixes = ["/brand-assets", "/_next/static", "/_next/image"];

export function isApiRequestPath(pathname: string) {
  return pathname === "/api" || pathname.startsWith("/api/");
}

function createClerkApiRequest(request: NextRequest) {
  const headers = new Headers(request.headers);
  headers.set("Accept", "application/json");
  headers.set("Sec-Fetch-Dest", "empty");

  return new NextRequest(request.url, {
    headers,
    method: request.method,
  });
}

export function isPublicHostedPath(pathname: string) {
  return (
    pathname === "/" ||
    pathname === "/about" ||
    pathname === "/stories/the-bridge" ||
    pathname === "/privacy" ||
    pathname === "/terms" ||
    pathname === "/favicon.ico" ||
    publicOperationalPaths.has(pathname) ||
    publicPathPrefixes.some(
      (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
    )
  );
}

export function isPublicClerkPath(pathname: string) {
  return (
    pathname === "/" ||
    pathname === "/start" ||
    pathname === "/sign-in" ||
    pathname.startsWith("/sign-in/") ||
    pathname === "/sign-up" ||
    pathname.startsWith("/sign-up/") ||
    isPublicHostedPath(pathname)
  );
}

function unavailableResponse() {
  return new NextResponse("Judge access is temporarily unavailable.", {
    status: 503,
    headers: {
      "Cache-Control": "no-store",
      "Content-Type": "text/plain; charset=utf-8",
    },
  });
}

function challengeResponse() {
  return new NextResponse(
    "Authentication is required for this fictional demo.",
    {
      status: 401,
      headers: {
        "Cache-Control": "no-store",
        "Content-Type": "text/plain; charset=utf-8",
        "WWW-Authenticate": 'Basic realm="EMORAPY Judge Demo", charset="UTF-8"',
      },
    },
  );
}

function apiUnauthenticatedResponse() {
  const response = errorResponse(
    new ApplicationError("unauthenticated"),
    globalThis.crypto.randomUUID(),
  );
  response.headers.set("Cache-Control", "no-store");
  return response;
}

async function handleClerkRequest(
  currentAuth: ClerkMiddlewareAuth,
  request: NextRequest,
) {
  if (isPublicClerkPath(request.nextUrl.pathname)) {
    return NextResponse.next();
  }

  if (isApiRequestPath(request.nextUrl.pathname)) {
    try {
      const authState = await currentAuth();
      if (!authState.isAuthenticated) {
        return apiUnauthenticatedResponse();
      }
    } catch {
      return unavailableResponse();
    }

    return NextResponse.next();
  }

  await currentAuth.protect();
  return NextResponse.next();
}

const clerkProxy = clerkMiddleware(handleClerkRequest);

async function privateChatDocument(request: NextRequest) {
  try {
    const { resolveCurrentPrincipal } = await import(
      "@/server/auth/current-principal"
    );
    const principal = await resolveCurrentPrincipal(
      request.cookies.get(sessionCookieName)?.value,
    );
    if (principal && canDictatePrivateDraft(request.headers, principal)) {
      return NextResponse.next({
        headers: {
          "Cache-Control": "private, no-store",
          "Permissions-Policy": "camera=(), microphone=(self), geolocation=()",
        },
      });
    }
  } catch {
    // The text composer keeps the default document policy on lookup failure.
  }
  return NextResponse.next();
}

export function proxy(request: NextRequest): NextResponse;
export function proxy(
  request: NextRequest,
  event: NextFetchEvent,
): NextResponse | ReturnType<typeof clerkProxy>;
export function proxy(request: NextRequest, event?: NextFetchEvent) {
  if (request.nextUrl.pathname === homepageMiaSessionPath) {
    // The route independently checks local opt-in and same-origin POST.
    return canUseHomepageMia(request.headers)
      ? NextResponse.next()
      : new NextResponse(null, {
          status: 404,
          headers: { "Cache-Control": "no-store" },
        });
  }
  if (
    request.nextUrl.pathname === avatarPreviewPath ||
    request.nextUrl.pathname === avatarTokenPath
  ) {
    const { status } = avatarDevAccess(request.headers);
    return status === 200
      ? NextResponse.next({ headers: avatarNoStore })
      : avatarDevDenied(status);
  }
  schedulePublicDocumentRequest(request, event);
  if (
    (request.method === "GET" || request.method === "PUT") &&
    request.nextUrl.pathname === "/api/analytics/public-request-preferences"
  ) {
    // Preference only: the PUT handler enforces same-origin and strict choice.
    return NextResponse.next();
  }
  // This one POST route verifies Clerk's signature against a bounded raw body.
  // It does not accept participant commands or inherit an API-prefix bypass.
  if (
    request.method === "POST" &&
    request.nextUrl.pathname === "/api/webhooks/clerk-analytics"
  ) {
    return NextResponse.next();
  }
  if (
    request.method === "GET" &&
    request.nextUrl.pathname === "/api/analytics/public-config"
  ) {
    return NextResponse.next();
  }
  if (isPublicHostedPath(request.nextUrl.pathname)) {
    if (
      request.nextUrl.pathname === "/" &&
      request.nextUrl.searchParams.getAll("mia").length === 1 &&
      request.nextUrl.searchParams.get("mia") === "1" &&
      canUseHomepageMia(request.headers)
    ) {
      return NextResponse.next({
        headers: {
          "Cache-Control": "no-store",
          "Permissions-Policy": "camera=(), microphone=(self), geolocation=()",
        },
      });
    }
    return NextResponse.next();
  }

  try {
    const authEnvironment = parseAuthEnvironment(process.env);
    if (authEnvironment.provider === "disabled") {
      return new NextResponse(
        "Authentication is inactive for this deployment.",
        {
          status: 503,
          headers: {
            "Cache-Control": "no-store",
            "Content-Type": "text/plain; charset=utf-8",
          },
        },
      );
    }
    if (authEnvironment.provider === "clerk") {
      if (!event) return unavailableResponse();
      const runner =
        authEnvironment.principalMode === "production"
          ? clerkMiddleware(handleClerkRequest, {
              authorizedParties: [
                new URL(parseCoreEnvironment(process.env).APP_BASE_URL).origin,
              ],
            })
          : clerkProxy;
      const clerkRequest = isApiRequestPath(request.nextUrl.pathname)
        ? createClerkApiRequest(request)
        : request;
      return runner(clerkRequest, event);
    }

    const environment = parseJudgeAccessEnvironment(process.env);

    if (
      isJudgeAccessAuthorized(request.headers.get("authorization"), environment)
    ) {
      const destination = request.headers.get("sec-fetch-dest");
      if (
        event &&
        request.method === "GET" &&
        request.nextUrl.pathname === "/private" &&
        !request.headers.has("rsc") &&
        (destination === "document" ||
          (destination === null &&
            request.headers.get("accept")?.includes("text/html"))) &&
        request.cookies.has(sessionCookieName) &&
        localPrivateDictationConfigured()
      ) {
        return privateChatDocument(request);
      }
      return NextResponse.next();
    }

    if (isApiRequestPath(request.nextUrl.pathname)) {
      return apiUnauthenticatedResponse();
    }

    return challengeResponse();
  } catch {
    return unavailableResponse();
  }
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
