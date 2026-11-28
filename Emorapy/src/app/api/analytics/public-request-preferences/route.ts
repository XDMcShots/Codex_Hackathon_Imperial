import { NextResponse, type NextRequest } from "next/server";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { publicRequestAnalyticsPreference } from "@/server/analytics/document-request-analytics";
import { hasAnalyticsPreferenceOrigin } from "@/server/analytics/analytics-preference-origin";
import { queryResponse, errorResponse } from "@/server/http/api-envelope";
import { parseJsonRequestBody } from "@/server/http/json-request";
import { ApplicationError } from "@/shared/contracts/application-error";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
function noStore(response: Response) {
  response.headers.set("Cache-Control", "no-store");
  return response;
}
export async function GET(request: NextRequest) {
  return noStore(
    queryResponse({
      choice: publicRequestAnalyticsPreference(request.headers),
    }),
  );
}
export async function PUT(request: NextRequest) {
  try {
    if (!hasAnalyticsPreferenceOrigin(request))
      throw new ApplicationError("forbidden");
    const parsed = z
      .object({ choice: z.enum(["allowed", "denied"]) })
      .strict()
      .safeParse(await parseJsonRequestBody(request));
    if (!parsed.success) throw new ApplicationError("invalid_request");
    const response = NextResponse.json({
      data: { choice: parsed.data.choice },
    });
    response.cookies.set(
      "emorapy.public-request-analytics.v1",
      parsed.data.choice,
      {
        path: "/",
        httpOnly: true,
        sameSite: "lax",
        secure:
          new URL(request.url).protocol === "https:" ||
          process.env.APP_ENV === "production",
        maxAge: 180 * 24 * 60 * 60,
      },
    );
    return noStore(response);
  } catch (error) {
    return noStore(errorResponse(error, randomUUID()));
  }
}
